import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {connect,go,finish,Halt,shop,name,wait,check} from './browser.mjs'
import {dateAt,daily} from './daily.mjs'
import {report} from './report.mjs'
process.umask(0o077)
const args=process.argv.slice(2)
if(args[0]==='--full'){await import('./snapshot.mjs');process.exit()}
if(args[0]==='--list'){console.log('昨日可采：'+Object.keys(daily).join(' '));process.exit()}
const force=args.includes('--refresh'),given=args.filter(x=>x!=='--refresh')
check(!force||given.length,'请指定昨日需要刷新的具体模块')
const keys=[...new Set(given.length?given:Object.keys(daily))]
check(keys.every(k=>Object.hasOwn(daily,k)),'不支持昨日筛选的模块，未启动采集。运行 --list 查看')
const day=process.env.BUSINESS_DAY||dateAt(),root=path.dirname(fileURLToPath(import.meta.url))
const dir=process.env.OUTPUT_DIR||path.join(root,'日报',shop,day)
const now=()=>new Date(Date.now()+28800000).toISOString().slice(0,19).replace('T',' ')
const lock=path.join(dir,'.running')
fs.mkdirSync(dir,{recursive:true})
try{fs.writeFileSync(lock,String(process.pid),{flag:'wx'})}catch{throw Error('请检查正在运行的采集进程或 .running 锁')}
process.on('exit',()=>{try{fs.unlinkSync(lock)}catch{}})
process.on('SIGINT',()=>process.exit(130))
process.on('SIGTERM',()=>process.exit(143))
const file=k=>path.join(dir,k+'.json')
const load=k=>JSON.parse(fs.readFileSync(file(k),'utf8'))
function save(k,v){fs.writeFileSync(file(k)+'.tmp',JSON.stringify(v,null,2)+'\n');fs.renameSync(file(k)+'.tmp',file(k))}
const summary=fs.existsSync(file('任务'))?load('任务'):{店铺:name,店号:shop,业务日:day,时区:'Asia/Shanghai',开始时间:now(),任务:{}}
check(summary.业务日===day&&summary.店号===shop,'历史结果标识错误')
function valid(k){
 try{let d=load(k);return d.业务日===day&&d.店号===shop&&d.完成===true&&Object.keys(d.数据).length>0&&summary.任务[k]?.完成===true}catch{return false}
}
const todo=keys.filter(k=>force||!valid(k))
console.log('业务日',day,'已跳过',keys.length-todo.length,'待采',todo.join(' ')||'无')
if(!todo.length){
 if(!fs.existsSync(path.join(dir,'查看结果.html')))report(dir)
 console.log('昨日已采，无需连接浏览器。',dir)
 process.exit()
}
delete summary.中止
const assertDay=()=>{if(dateAt()!==day)throw new Halt('北京时间跨日，停止混写')}
let last=''
try{
 await connect();last='/home'
 for(const k of todo){
 const [route,marker,job]=daily[k],item={入口:route,开始:now(),记录:{},说明:[]}
 const data={店号:shop,店铺:name,业务日:day,采集开始:item.开始,入口:route,数据:{},注意:item.说明}
 const emit=(key,val,append=false)=>{if(append)(data.数据[key]??=[]).push(...val);else data.数据[key]=val}
 const warn=s=>{if(!item.说明.includes(s))item.说明.push(s)}
 const temp=fs.mkdtempSync(path.join(dir,'.stage-'))
 process.env.PDD_STORE=temp
 try{
 assertDay()
 if(route!==last)await go(route,marker)
 last=route
 await job(emit,warn,day)
 assertDay()
 check(Object.keys(data.数据).length>0,'暂无可核数据')
 check(!item.说明.some(x=>/重复页|无法读取行|读到 |渠道分项未对平/.test(x)),'缺少当日明细，待补采')
 if(k==='评价')check(data.数据.列表.总数!==null&&Number(data.数据.列表.总数)===data.数据.评价.length,'评价总数未核对')
 if(k==='推广'){
 const a=data.数据
 const cents=v=>Number.isFinite(parseFloat(v))?Math.round(Number(String(v).split(',').join(''))*100):NaN
 const totalC=cents(a.商品推广合计?.['花费(元)']),s1=cents(a.稳定成本推广?.原始花费),s2=cents(a.全店托管?.原始花费)
 if(Number.isFinite(totalC)&&Number.isFinite(s1)&&Number.isFinite(s2)&&Math.abs(totalC-(s1+s2))>5){
  warn('推广分项合计('+(s1+s2)/100+')与总花费('+totalC/100+')存在差异')
 }
 }
 item.记录=Object.fromEntries(Object.entries(data.数据).map(([n,v])=>[n,Array.isArray(v)?v.length:1]))
 item.状态=data.状态=item.说明.length?'有待核项':'已读取'
 item.结束=data.最近读取=now()
 item.完成=data.完成=true
 const evidence=path.join(temp,'商品经营核对')
 if(fs.existsSync(evidence)){
 const dest=path.join(dir,'商品经营核对')
 if(fs.existsSync(dest))fs.renameSync(dest,path.join(temp,'old'))
 fs.renameSync(evidence,dest)
 }
 save(k,data);summary.任务[k]=item
 }catch(e){
 last='';item.状态=e instanceof Halt?'停止':'待补采';item.完成=false;item.结束=now();warn(e.message)
 if(valid(k)){summary.任务[k].说明.push('刷新未成功，保留上次结果 '+e.message)}
 else{summary.任务[k]=item;save(k,{...data,数据:{},完成:false,状态:item.状态})}
 if(e instanceof Halt)throw e
 }finally{
 fs.rmSync(temp,{recursive:true,force:true});save('任务',summary)
 console.log(k,item.状态,JSON.stringify(item.记录),item.说明.join(' '))}
 await wait(600)
 }
}catch(e){summary.中止=e.message;console.error(e.message);process.exitCode=e.code||2}
finally{
 await finish()
 summary.结束时间=now();save('任务',summary);report(dir)
 console.log(path.join(dir,'查看结果.html'))
}

