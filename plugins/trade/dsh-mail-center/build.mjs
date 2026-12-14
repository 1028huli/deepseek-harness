import {createRequire} from 'node:module'
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import {execFileSync} from 'node:child_process'
const require=createRequire(new URL('./runtime/package.json',import.meta.url))
const {build}=await import(require.resolve('vite/package.json').replace('package.json','dist/node/index.js'))
const base=fileURLToPath(new URL('./runtime/frontend/',import.meta.url))
const compose=join(base,'src/modules/mail-center.ts')
for(const [patch,marker] of [
  ['geeksend-compose.patch','"/api/mail-center/geeksend/send"'],
  ['dashboard-navigation.patch','export async function locateMailCenterMessage('],
  ['company-inbox.patch','function bindMailCenterMarkUnread('],
  ['geeksend-account.patch','let companyMailboxMode'],
  ['website-inquiry.patch','MC_INQUIRY_DRAFT_PREFIX'],
  ['company-personalize.patch','function mcPersonalizeContent('],
]){
  if(!readFileSync(compose,'utf8').includes(marker)){
    execFileSync('patch',['--batch','--forward','-p1','-i',fileURLToPath(new URL(patch,import.meta.url))],{cwd:base,stdio:'inherit'})
  }
}
for (const [file,marker] of [['outreach','function renderCloudRun('],['email-return-flow','result.totals?.opened']]) {
  if (!readFileSync(join(base,'src/modules/'+file+'.ts'),'utf8').includes(marker)) {
    execFileSync('patch',['--batch','--forward','-p1','-i',fileURLToPath(new URL('./statistics-'+file+'.patch',import.meta.url))],{cwd:base,stdio:'inherit'})
  }
}
const dist=fileURLToPath(new URL('./dist/',import.meta.url))
mkdirSync(dist,{recursive:true})
for (const file of ['views.html','views.css']) writeFileSync(join(dist,file),readFileSync(join(base,file)))
const result=await build({root:base,define:{"process.env.NODE_ENV":JSON.stringify("production")},configFile:false,publicDir:false,logLevel:'warn',
 build:{write:false,minify:'esbuild',modulePreload:false,lib:{entry:join(base,'mail-entry.ts'),name:'acquisitionApp',formats:['iife']},rollupOptions:{output:{inlineDynamicImports:true}}}})
const code=result[0].output.find(x=>x.type==='chunk').code
writeFileSync(join(dist,'features.js'),'export function createFeatures({document,window,fetch,EventSource,localStorage,sessionStorage}) {\n'+code+'\nreturn acquisitionApp;\n}\n')
