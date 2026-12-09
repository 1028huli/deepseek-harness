import {test} from 'node:test'
import assert from 'node:assert/strict'
import {completedVerificationResults,emailAddresses,geeksendClient,recipientVerification,startEmailVerification} from './email-verification.mjs'

test('Geeksend 先提交后按任务编号查询，只将已完成的邮箱结果写回',async()=>{
  const requests=[]
  const client=geeksendClient({clientId:'test-id',clientSecret:'test-secret'},async(url,options)=>{
    requests.push({path:new URL(url).pathname, body:options.body, headers:options.headers})
    if(requests.length===1)return Response.json({code:1,data:{access_token:'test-token',expire_in:1660}})
    if(requests.length===2)return Response.json({success:true,request_id:'verification-batch'})
    return Response.json({success:true,results:[
      {status:{identifier:'complete'},data:{email:'A@EXAMPLE.TEST',sendStatus:'invalid',smtpStatus:'valid'}},
      {status:{identifier:'complete'},data:{email:'b@example.test',sendStatus:'valid'}},
      {status:{identifier:'complete'},data:{email:'c@example.test',sendStatus:'unknown'}},
      {status:{identifier:'in_progress'},data:{email:'d@example.test',sendStatus:'valid'}},
      {status:{identifier:'not_verified'},data:null}
    ]})
  })
  const addresses=emailAddresses('A@example.test, b@example.test',['a@example.test','c@example.test','d@example.test'])
  const requestId=await client.submit(addresses)
  const results=completedVerificationResults(await client.results(requestId))
  assert.deepEqual([...results],[['a@example.test','invalid'],['b@example.test','valid'],['c@example.test','unknown']])
  assert.deepEqual(requests.map(({path})=>path),[
    '/oauth/access_token','/verify/add_emails_to_verification','/verify/get_emails_verification_status'
  ])
  assert.equal(requests[0].body.get('grant_type'),'client_credentials')
  assert.equal(requests[0].body.get('client_id'),'test-id')
  assert.equal(requests[0].body.get('client_secret'),'test-secret')
  assert.equal(requests[1].headers.Authorization,'Bearer test-token')
  assert.equal(requests[2].headers.Authorization,'Bearer test-token')
  assert.deepEqual(JSON.parse(requests[1].body),{emails:addresses})
  assert.deepEqual(JSON.parse(requests[2].body),{request_id:requestId})
})

test('令牌过期重新认证，提交结果不明时不会直接再次提交',async()=>{
  let auth=0, submissions=0
  const client=geeksendClient({clientId:'test-id',clientSecret:'test-secret'},async(url)=>{
    if(url.endsWith('access_token'))return Response.json({data:{access_token:'token-'+(++auth),expires_in:300}})
    submissions++
    if(submissions===1)return new Response(null,{status:401})
    throw new Error('simulated timeout')
  })
  await assert.rejects(client.submit(['a@example.test']),{rejected:false})
  assert.equal(auth,2)
  assert.equal(submissions,2)
  await assert.rejects(client.submit(Array(11).fill('a@example.test')),RangeError)
  assert.equal(submissions,2)
})

test('发件验证结果按团队和实际邮箱读取，仅使用有效期内的状态',async()=>{
  const pool={async execute(sql,args){
    assert.match(sql,/team_id=\? AND email=\?/)
    return [[{
      'ok@example.test':{status:'valid',fresh:1},
      'bad@example.test':{status:'invalid',fresh:1},
      'expired@example.test':{status:'valid',fresh:0},
      'unknown@example.test':{status:'unknown',fresh:1}
    }[args[1]]].filter(Boolean)]
  }}
  startEmailVerification(pool,'team-a',null)
  assert.equal((await recipientVerification('team-a',' OK@EXAMPLE.TEST ')).status,'valid')
  assert.equal((await recipientVerification('team-a','bad@example.test')).status,'invalid')
  assert.equal((await recipientVerification('team-a','expired@example.test')).status,'unconfigured')
  assert.equal((await recipientVerification('team-a','unknown@example.test')).status,'unknown')
  assert.equal((await recipientVerification('team-b','ok@example.test')).status,'unconfigured')
})
