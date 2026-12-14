import {createRequire} from 'node:module'
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
const require=createRequire(new URL('./runtime/package.json',import.meta.url))
const {build}=await import(require.resolve('vite/package.json').replace('package.json','dist/node/index.js'))
const base=fileURLToPath(new URL('./runtime/frontend/',import.meta.url))
const dist=fileURLToPath(new URL('./dist/',import.meta.url))
mkdirSync(dist,{recursive:true})
for (const file of ['views.html','views.css']) writeFileSync(join(dist,file),readFileSync(join(base,file)))
const result=await build({root:base,define:{"process.env.NODE_ENV":JSON.stringify("production")},configFile:false,publicDir:false,logLevel:'warn',
 plugins:[{name:'acquisition-history',enforce:'pre',transform(code,id){
   if(!id.endsWith('/modules/lead-sources.ts'))return
   return code.replaceAll('本机 CLI','CLI').replaceAll('本机智能体','智能体').replaceAll('到「集成中心 · 本地 Runner」查看执行日志','联系管理员检查执行服务')
     .replace(/(return jobs;\s*} catch) \{\s*return \[\];(\s*}\s*}\s*function cliAcquireHistoryJob)/,
       '$1 (error) { toast(error instanceof Error ? error.message : "无法读取获客历史", "error"); return [];$2')
 }}],
 build:{write:false,minify:'esbuild',modulePreload:false,lib:{entry:join(base,'acquisition-entry.ts'),name:'acquisitionApp',formats:['iife']},rollupOptions:{output:{inlineDynamicImports:true}}}})
const code=result[0].output.find(x=>x.type==='chunk').code
writeFileSync(join(dist,'features.js'),'export function createFeatures({document,window,fetch,EventSource,localStorage,sessionStorage}) {\n'+code+'\nreturn acquisitionApp;\n}\n')
