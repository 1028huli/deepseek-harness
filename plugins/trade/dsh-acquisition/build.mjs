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
 build:{write:false,minify:'esbuild',modulePreload:false,lib:{entry:join(base,'acquisition-entry.ts'),name:'acquisitionApp',formats:['iife']},rollupOptions:{output:{inlineDynamicImports:true}}}})
const code=result[0].output.find(x=>x.type==='chunk').code
writeFileSync(join(dist,'features.js'),'export function createFeatures({document,window,fetch,EventSource,localStorage,sessionStorage}) {\n'+code+'\nreturn acquisitionApp;\n}\n')
