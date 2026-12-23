if(process.argv[2]!=="--full")throw Error("全量快照须显式指定 --full");process.argv.splice(2,1)
import fs from 'node:fs'
import path from 'node:path'
import {connect,go,finish,Halt,shop,name,wait,read} from './browser.mjs'
import {jobs} from './jobs.mjs'
import {fileURLToPath} from 'node:url'
process.umask(0o077)
const root=path.dirname(fileURLToPath(import.meta.url))
const args=process.argv.slice(2)
const stamp=()=>new Date(Date.now()+28800000).toISOString().slice(0,19).replace('T',' ')
const chosen=args.length?args:Object.keys(jobs)
if(args[0]==='--list'){console.log(Object.keys(jobs).join(' '));process.exit()}
if(!chosen.every(k=>Object.hasOwn(jobs,k)))throw Error('无此采集项，运行 --list 查看')
const lock=path.join(root,'.running')
try{fs.writeFileSync(lock,String(process.pid),{flag:'wx'})}catch{throw Error('已有采集进程或遗留锁。确认进程结束后清除 .running')}
process.on('exit',()=>{try{fs.unlinkSync(lock)}catch{}})
process.on('SIGINT',()=>process.exit(130))
process.on('SIGTERM',()=>process.exit(143))
const dir=process.env.PDD_RESULT||path.join(root,'结果',stamp().replace(/[ :]/g,'-'))
fs.mkdirSync(dir,{recursive:true})
process.env.PDD_STORE=dir
console.log(dir)
let summary={店铺:name,店号:shop,开始时间:stamp(),时区:'Asia/Shanghai',任务:{}}
function save(file,obj){
 const to=path.join(dir,file+'.json')
 fs.writeFileSync(to+'.tmp',JSON.stringify(obj,null,2)+'\n')
 fs.renameSync(to+'.tmp',to)
}
try{
 await connect()
 for(const key of chosen){
 const [route,marker,fn]=jobs[key]
 const item=summary.任务[key]={入口:route,开始:stamp(),状态:'进行中'}
 save('任务',summary)
 const data={店号:shop,店铺:name,入口:route,采集开始:item.开始,数据:{},注意:[]}
 function emit(label,val,append=false){
 if(append)(data.数据[label]??=[]).push(...val);else data.数据[label]=val
 data.最近读取=stamp();save(key,data)
 }
 const warn=msg=>{if(!data.注意.includes(msg))data.注意.push(msg)}
 try{
 if(route!=='/home')await go(route,marker)
 else if(key!==chosen[0])await go(route,marker)
 await fn(emit,warn)
 if(!Object.keys(data.数据).length)throw Error('未读到数据')
 item.状态=data.注意.length?'有待核项':'已读取'
 }catch(e){
 item.状态=e instanceof Halt?'停止':e.message.includes('权限')?'缺权限':'未完成'
 warn(e.message)
 if(e instanceof Halt)throw e
 }finally{
 item.结束=stamp();item.说明=data.注意;item.记录=Object.fromEntries(Object.entries(data.数据).map(([k,v])=>[k,Array.isArray(v)?v.length:1]))
 data.状态=item.状态;save(key,data);save('任务',summary)
 console.log(item.结束,key,item.状态,JSON.stringify(item.记录),item.说明.join(' / '))
 }
 await wait(800)
 }
}catch(e){summary.中止=e.message;console.error(e.message);process.exitCode=2}
finally{await finish();summary.结束时间=stamp();save('任务',summary)}

const {report}=await import('./report.mjs')
const baseDir=path.dirname(dir)
const history=fs.readdirSync(baseDir).sort().reverse().find(n=>/^20\d\d-/.test(n)&&path.join(baseDir,n)!==dir&&fs.existsSync(path.join(baseDir,n,'任务.json')))
report(dir,history?path.join(baseDir,history):undefined)
console.log('本地报表',path.join(dir,'查看结果.html'))
