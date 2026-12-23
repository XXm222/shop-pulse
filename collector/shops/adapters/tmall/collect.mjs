import fs from 'node:fs'
import {setTimeout as wait} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
import {report} from './report.mjs'
import {openBitProfile, closeBitProfileIfOwned, readStdinCredentials, attemptPasswordLogin, EXIT_MANUAL_VERIFY, EXIT_AUTH_FAILED, EXIT_MANUAL_LOGIN} from '../../bit_login.mjs'
import {CdpNetworkTap, humanWait} from '../../cdp_network.mjs'
process.chdir(fileURLToPath(new URL('.',import.meta.url)))
process.umask(0o077)
const _cfg = JSON.parse(process.env.SHOP_CONFIG_JSON || '{}')
const _creds = readStdinCredentials()
const now=(offset=0)=>new Date(Date.now()+28800000+offset*86400000).toISOString().slice(0,19).replace('T',' ')
const day=process.env.BUSINESS_DAY||now(-1).slice(0,10),name=_cfg.name||'',dir=process.env.OUTPUT_DIR||('日报/'+day)
const bitSeq=Number(_cfg.bit_seq||4),bitName=_cfg.bit_name||'淘宝',bitApiUrl=_cfg.bit_api_url||'http://127.0.0.1:54345',autoOpen=_cfg.auto_open_window!==false
const envLabel='比特'+bitSeq+'号'
const jobs={},assert=(v,msg)=>{if(!v)throw Error(msg)},stop=(msg,code=2)=>{throw Object.assign(Error(msg),{stop:true,code})}
const api=async(path,data={})=>{
 const r=await (await fetch(bitApiUrl+'/browser/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data),signal:AbortSignal.timeout(30000)})).json()
 if(!r.success)stop('比特客户端未登录或本机接口不可用')
 return r.data
}
let base,tab,ws,n=0,route,netTap,openedProfile=null
const pendingCalls=new Map()
const execContexts=new Map()
const tabs=async()=>await (await fetch(base+'/json/list')).json()
function call(method,params={}){
 return new Promise((resolve,reject)=>{
 const id=++n,timeout=setTimeout(()=>{pendingCalls.delete(id);reject(Object.assign(Error('浏览器失联'),{stop:true}))},16000)
 pendingCalls.set(id,(r)=>{clearTimeout(timeout);if(r.error)reject(Error('页面不可用'));else resolve(r.result)})
 ws.send(JSON.stringify({id,method,params}))
 })
}
async function evaluateIn(ctxId,fn,...args){
 const params={expression:'('+fn.toString()+')(...'+JSON.stringify(args)+')',returnByValue:true}
 if(ctxId!=null)params.contextId=ctxId
 const r=await call('Runtime.evaluate',params)
 if(r.exceptionDetails)throw Error('页面结构变化，请核对')
 return r.result.value
}
async function evaluate(fn,...args){return evaluateIn(null,fn,...args)}
async function state(){
 const r=await evaluate(n=>{
 const s=document.body?.innerText||''
 return {url:location.origin+location.pathname,blocked:/login\.|passport\.|captcha|punish/.test(location.hostname+location.pathname)||/请完成验证|请拖动滑块|登录失效|访问过于频繁/.test(s.slice(0,500)),shop:s.split('\n').includes(n),title:document.title,size:s.length}
 },name)
 if(r.blocked)stop('需登录、验证或平台提示限流，已停止', EXIT_MANUAL_VERIFY)
 return r
}
async function guard(){
 const risk=netTap?.getRiskSignal()
 if(risk)stop('风控急停：'+risk.reason, EXIT_MANUAL_VERIFY)
 const r=await state()
 if(!r||r.url!==route||(!r.shop&&!r.url.startsWith('https://qn.taobao.com/microapp/voc-tmall/')))stop('店铺或页面身份变化')
 if(now(-1).slice(0,10)!==day)stop('跨日停止')
}
async function read(fn,...args){await guard();return evaluate(fn,...args)}
const home='https://myseller.taobao.com/home.htm/QnworkbenchHome/'
const sy='https://sycm.taobao.com',qn='https://qn.taobao.com/microapp/voc-tmall/'
async function go(url){
 if(route){await guard();await humanWait(1000, 2200)}
 await call('Page.navigate',{url})
 await humanWait(2300, 3600)
 for(let i=0;i<15;i++){
 const r=await state()
 if(r.url.replace(/\/$/,'')===url.replace(/\/$/,'')&&r.size>120){
 if(url.startsWith(qn)||r.shop){route=r.url;await wait(650);return}
 }
 await wait(400)
 }
 stop('无法确认商家或目标页面，停止')
}
async function start(){
 const prof=await openBitProfile({bitApiUrl,bitSeq,bitName,autoOpen})
 openedProfile=prof
 base='http://127.0.0.1:'+Number(prof.port)
 tab=await (await fetch(base+'/json/new?about:blank',{method:'PUT'})).json()
 ws=new WebSocket(tab.webSocketDebuggerUrl)
 await new Promise((ok,no)=>{ws.onopen=ok;ws.onerror=no})
 ws.onmessage=e=>{const r=JSON.parse(e.data);if(r.id&&pendingCalls.has(r.id)){const fn=pendingCalls.get(r.id);pendingCalls.delete(r.id);fn(r)}else if(r.method){if(r.method==='Runtime.executionContextCreated'&&r.params?.context)execContexts.set(r.params.context.id,r.params.context);else if(r.method==='Runtime.executionContextDestroyed')execContexts.delete(r.params?.executionContextId);else if(r.method==='Runtime.executionContextsCleared')execContexts.clear();if(netTap)netTap.onEvent(r.method,r.params)}}
 await call('Runtime.enable')
 netTap=new CdpNetworkTap(call)
 await netTap.enable()
 try{
   await go(home)
 }catch(e){
   const cur = await evaluate(()=>({url:location.href}))
   if(/login\.|passport\./i.test(cur?.url||'')){
     const evalLogin = async (fn,...args) => {
       const sub = [...execContexts.values()].reverse().find(c=>/havanalogin|mini_login|login\.taobao|login\.tmall/i.test(String(c.origin||c.name||'')))
       if(sub){try{return await evaluateIn(sub.id,fn,...args)}catch{}}
       return await evaluate(fn,...args)
     }
     const lr = await attemptPasswordLogin(evalLogin, 'tmall', _creds)
     if(lr.status==='ok'){ await go(home) }
     else if(lr.status==='auth_failed') stop(lr.message, EXIT_AUTH_FAILED)
     else if(lr.status==='needs_manual_login') stop(lr.message, EXIT_MANUAL_LOGIN)
     else stop(lr.message, EXIT_MANUAL_VERIFY)
   } else { throw e }
 }
 const titleNow = (await state()).title
 const acceptTaobao = process.env.ALIBABA_ACCEPT_TAOBAO === '1'
 if(titleNow!=='天猫商家中心' && !(acceptTaobao && /淘宝|千牛/.test(titleNow)))stop('不是预期商家中心')
 console.log('已核对'+envLabel+'、天猫商家中心及店名',name)
}
async function setDay(){
 for(let n=0;n<14;n++){
 if(await read(()=>document.body.innerText.includes('统计时间')))break
 await wait(500)
 }
 const selected=await read(d=>{
 let s=document.body.innerText
 if(s.match(/统计时间\s+([^\n]+)/)?.[1].trim()===d)return true
 const b=[...document.querySelectorAll('button')].find(x=>x.innerText==='日'&&x.parentElement.innerText.replace(/\s/g,'').includes('实时'))
 if(!b)return false;b.click();return true
 },day)
 assert(selected,'未找到单日选项')
 await wait(1800)
 for(let i=0;i<14;i++){
 if(await read(d=>document.body.innerText.match(/统计时间\s+([^\n]+)/)?.[1].trim()===d,day))break
 await wait(500)
 }
 await dayCheck()
}
async function dayCheck(){
 assert(await read(d=>document.body.innerText.match(/统计时间\s+([^\n]+)/)?.[1].trim()===d,day),'日期不符，跳过')
}
const overview=(day,shopName)=>{let s=document.body.innerText;if(!s.includes(shopName)||!s.includes('数据概览\n统计时间 '+day+'\n'))return null;let a=s.split('全部指标\n')[1].split('本店同行')[0].split('\n'),m={};for(let [i,k] of a.entries())if(/[\u4e00-\u9fff]/.test(k)&&!k.includes('较上周')&&/^[0-9,.\-%]+$/.test(a[i+1]||''))m[k]=a[i+1]==='-'?null:a[i+1].replaceAll(',','');let b=s.split('统计时间 '+day+'\n日周月\n增长因子')[1]?.split('广告投放详情')[0].split('\n')||[],g={};for(const k of ['广告引导成交金额','直播成交金额','新品成交金额','会员成交金额','总推广花费','点击量','总ROI'])if(b.includes(k))g[k]=b[b.indexOf(k)+1].replaceAll(',','');return {日期:day,数据概览:m,增长因子:g}}
jobs.千牛=[home,async()=>{
 for(let i=0;i<20;i++){
 if(await read(()=>[...document.links].filter(l=>l.hostname==='sycm.taobao.com'&&l.innerText.includes('昨日')).length>=8))break
 await wait(500)
 }
 const acceptTaobao = process.env.ALIBABA_ACCEPT_TAOBAO === '1'
 const data=await read((shopName, allowTb)=>{let s=document.body.innerText;const okTitle=document.title==="天猫商家中心"||(allowTb&&/淘宝|千牛/.test(document.title));if(!s.includes(shopName)||!okTitle)return null;return {店铺:shopName,商家中心:document.title,页面更新时间:s.match(/数据更新时间：([^\n]+)/)?.[1],昨日:Object.fromEntries([...document.links].filter(l=>l.hostname==='sycm.taobao.com'&&l.innerText.includes('昨日')).map(x=>[x.innerText.split('\n')[0],x.innerText.split('昨日').pop().replaceAll(',','')]))}},name,acceptTaobao)
 assert(data?.页面更新时间?.startsWith(now().slice(0,10))&&Object.keys(data.昨日).length>=8,'首页昨日栏缺失')
 return {昨日经营:data.昨日}
}]
jobs.生意参谋=[sy+'/portal/home.htm',async()=>{
 await setDay()
 const d=await read(overview,day,name)
 // Enrich with exact plaintext JSON from SYCM's own growth factor API when captured for this business day
 const gfJson = netTap?.findLatest('/portal/board/grow/factor/overview.json', (j) => {
  const ts = j?.content?.data?.self?.statDate?.value
  return typeof ts === 'number' && new Date(ts + 28800000).toISOString().slice(0, 10) === day
 })?.json?.content?.data?.self
 if (d && gfJson) {
  d.增长因子 = d.增长因子 || {}
  if (gfJson.totalPromoSpend?.value != null) d.增长因子.总推广花费 = Number(gfJson.totalPromoSpend.value).toFixed(2)
  if (gfJson.clicks?.value != null) d.增长因子.点击量 = String(Math.round(Number(gfJson.clicks.value)))
  if (gfJson.tROI?.value != null) d.增长因子.总ROI = Number(gfJson.tROI.value).toFixed(2)
  const adAmt = gfJson.newPortalAdPayAmt?.value ?? gfJson.portalAdPayAmt?.value
  if (adAmt != null) d.增长因子.广告引导成交金额 = Number(adAmt).toFixed(2)
  d.网络校验 = 'CDP网络JSON已复核'
 }
 assert(d?.数据概览?.支付金额&&d.增长因子.总推广花费,'未取到昨日经营或广告指标')
 return d
}]
jobs.商品排行=[sy+'/cc/item_rank',async()=>{
 await setDay()
 const items=[],seen=new Set()
 for(let page=1;page<=80;page++){
 await dayCheck()
 const a=await read(()=>{
 const t=[...document.querySelectorAll('table')].find(t=>t.querySelector('thead')?.innerText.includes('主商品ID'))
 if(!t)return null
 const labels=[...t.querySelectorAll('thead th')].map(x=>x.innerText.trim())
 const next=document.querySelector('li.ant-pagination-next')
 const current=document.querySelector('li.ant-pagination-item-active')
 return {labels,page:current?.innerText||'1',more:next?.getAttribute('aria-disabled')==='false',rows:[...t.querySelectorAll('tbody tr')].filter(t=>t.cells[0].innerText.includes('ID:')).map(r=>[...r.cells].map(c=>c.innerText.trim()))}
 })
 assert(a&&Number(a.page)===page&&a.rows.length>0&&a.labels.includes('支付金额'),'商品页码或列未确认')
 for(const r of a.rows){
 let id=r[0].match(/ID:\s*(\d+)/)?.[1];assert(id&&!seen.has(id),'商品ID缺失或重复')
 seen.add(id)
 const item={商品ID:id,商品:r[0].split('\n')[0]}
 for(let i=1;i<a.labels.length;i++){
 const k=a.labels[i];if(!k||k==='操作')continue
 const v=r[i]?.split('\n')[0].replaceAll(',','');item[k]=v&&v!=='-'?v:null
 }
 items.push(item)
 }
 if(!a.more)return {明细:items}
 await read(()=>document.querySelector('li.ant-pagination-next a').click());await humanWait(2000, 3400)
 }
 throw Error('超出单日页数上限')
}]
function selectMetrics(s,names){
 const a=s.split('\n').map(x=>x.trim())
 return Object.fromEntries(names.map(k=>{let i=a.indexOf(k);const v=i>=0?a[i+1]:null;return [k,v&&/^[0-9,.\-%]+$/.test(v)&&v!=='-'?v.replaceAll(',',''):null]}))
}
jobs.流量=[sy+'/flow/monitor/overview',async()=>{
 await setDay()
 const t=await read(()=>document.body.innerText.split('所有终端').at(-1).split('配置事件')[0])
 const m=selectMetrics(t,['访客数','浏览量','跳失率','人均浏览量','平均停留时长','老访客数','新访客数','关注店铺人数','直播间访客数','短视频访客数','图文访客数','店铺页访客数'])
 assert(m.访客数,'流量未显示');return {店铺:m}
}]
jobs.客户=[sy+'/cc/customer/overview',async()=>{
 await dayCheck()
 let s=await read(()=>document.body.innerText.split('店铺客户资产')[0])
 const a=['客户新访','未购客户回访','已购客户回访'].map((k,i)=>{
 let t=s.split('\n'+k+'\n')[1]||''
 const buyer=['新访成交','回访成交','老客复购'][i]
 return {人群:k,访问:t.split('\n')[0].replaceAll(',',''),成交:selectMetrics(t,[buyer])[buyer],...selectMetrics(t,['支付转化率','支付金额占比','客单价'])}
 })
 assert(a.every(x=>x.成交&&x.访问),'客户分组缺失')
 return {人群:a}
}]
jobs.客服=[sy+'/qos/service/core_monitor/new',async()=>{
 await dayCheck()
 const t=await read(()=>document.body.innerText.split('全店情况').at(-1).split('服务运营建议')[0])
 const a=selectMetrics(t,['咨询率','咨询人数','接待人数','客服销售额','客服销售人数','询单转化率','客户满意率','3分钟人工响应率','客服挽单成功率','客服挽单成功金额','售后3日FCR'])
 assert(a.咨询人数,'客服汇总缺失')
 return {全店汇总:a,延迟统计:[...t.matchAll(/([^\n]+)\n延迟统计/g)].map(m=>m[1])}
}]


jobs.体验=[qn+'serverReport',async()=>{
 await wait(1400)
 const a=await read(d=>{
 const t=document.body.innerText
 if(![...document.querySelectorAll('input')].some(x=>x.value===d)||!t.includes('指标表现\n更新时间：\n'+d))return null
 return {更新日:d,真实体验分:t.match(/真实体验分\n([\d.]+)\n/)?.[1],分项:[...t.matchAll(/([^\n]{2,26})\n（权重([\d.]+%)）\n([^\n]+)/g)].map(m=>({名称:m[1],权重:m[2],值:m[3]}))}
 },day)
 assert(a?.真实体验分&&a.分项.length>=3,'体验分无对应更新日');return a
}]
jobs.DSR=[qn+'evaluation',async()=>{
 await wait(1200)
 const d=await read(day=>{
 const s=document.body.innerText.split('店铺新增 DSR').at(-1).split('商品新增 DSR')[0]
 const r=s.split(day)[1]?.match(/[\d.]+\([^)]*\)/g)?.slice(0,3)
 if(!s.includes(day)||r?.length!==3)return null
 return {描述:r[0],物流:r[1],服务:r[2]}
 },day)
 assert(d,'昨日新增DSR无有效记录');return {当日新增:d}
}]
jobs.主评=[qn+'evaluation/evaluationManagement',async()=>{
 await wait(1100)
 await read(()=>{let x=document.querySelector('input[placeholder="Start date"]');x.focus();for(const type of ['mousedown','mouseup','click'])x.dispatchEvent(new MouseEvent(type,{bubbles:true}))})
 for(let i=0;i<2;i++){
 await wait(500)
 assert(await read(d=>{const e=document.querySelector('td.ant-picker-cell-in-view[title="'+d+'"] .ant-picker-cell-inner');if(!e)return false;e.click();return true},day),'评价日期不可用')
 }
 await wait(1300)
 await read(()=>[...document.querySelectorAll('label')].find(x=>x.innerText==='有内容'&&x.querySelector('input')?.checked)?.click())
 await wait(1800)
 const items=[]
 for(let i=0;i<50;i++){
 const d=await read(d=>{
 const t=document.body.innerText
 const dates=['Start date','End date'].map(k=>document.querySelector('input[placeholder="'+k+'"]')?.value)
 const box=[...document.querySelectorAll('label')].find(x=>x.innerText==='有内容')
 if(!dates.every(x=>x===d)||!box||box.querySelector('input')?.checked)return null
 const items=[...document.querySelectorAll('td.evaluation')].map(e=>{
 const line=e.innerText,product=e.parentElement.querySelector('td.product').innerText.split('\n').filter(Boolean)
 const dt=line.match(/【主评】(20\d\d-\d\d-\d\d \d\d:\d\d:\d\d)/)?.[1]
 const msg=line.split('\n').slice(1).join(' ').replace(/(?:\d[ -]?){7,}|[\w.+-]+@[\w.-]+/g,'[隐去]').slice(0,400)
 const rowText=e.parentElement?.innerText||''
 const stars=e.parentElement?.querySelectorAll('.ant-rate-star-full,[class*="star-full"]').length||0
 const level=stars>0?stars:(/差评|负面/.test(rowText)?1:/中评/.test(rowText)?3:/好评/.test(rowText)?5:null)
 return {时间:dt,商品ID:product.find(x=>x.includes('ID'))?.match(/\d{5,}/)?.[0],商品:product[0],规格:product.slice(2).join(' '),评价:msg.includes('没有填写评论')?null:msg,星级:level}
 })
 return {items,count:Number(t.match(/共\s*(\d+)\s*条/)?.[1]??(t.includes('没有找到相关内容')?0:-1)),pending:t.match(/昨日待处理负面主评\((\d+)\)/)?.[1]??null}
 },day)
 assert(d&&d.items.every(x=>x.时间?.startsWith(day)&&x.商品ID),'评价日期或商品未确认')
 items.push(...d.items)
 if(items.length===d.count)return {昨日待处理负面主评:d.pending,明细:items}
 assert(await read(()=>{let a=document.querySelector('li.ant-pagination-next:not(.ant-pagination-disabled)');if(!a)return false;a.click();return true}),'主评数未核对')
 await wait(1800)
 }
 throw Error('主评超出翻页上限')
}]
const args=process.argv.slice(2)
const keys=args.length?args:Object.keys(jobs)
assert(keys.every(k=>Object.hasOwn(jobs,k)),'未知模块')
fs.mkdirSync(dir,{recursive:true})
const file=k=>dir+'/'+k+'.json'
const load=k=>JSON.parse(fs.readFileSync(file(k)))
function save(k,d){fs.writeFileSync(file(k)+'.tmp',JSON.stringify(d,null,2)+'\n');fs.renameSync(file(k)+'.tmp',file(k))}
const index=fs.existsSync(file('任务'))?load('任务'):{店铺:name,浏览器环境:envLabel,官方店号:null,平台:'tmall',业务日:day,开始时间:now(),任务:{}}
assert(index.业务日===day&&index.店铺===name,'归档日期或店铺不符')
const todo=keys.filter(k=>!index.任务[k]?.完成||!fs.existsSync(file(k)))
if(!todo.length){console.log('昨日已采，不再访问商家后台');report(dir);process.exit()}
const lockFile=dir+'/.running'
fs.writeFileSync(lockFile,String(process.pid),{flag:'wx'})
process.on('exit',()=>fs.rmSync(lockFile,{force:true}))
process.on('SIGINT',()=>process.exit(130))
try{
 delete index.中止
 await start()
 for(const k of todo){
 const [url,fn]=jobs[k]
 const t={入口:url,开始:now(),说明:[],记录:{}}
 try{
 if(route!==url)await go(url)
 const data=await fn()
 await guard()
 if(k==='客服'&&data.延迟统计.length)t.说明.push('延迟统计的项目留空')
 if(k==='体验')t.说明.push('以昨日更新的滚动考核分快照为准，与当日新增DSR分开')
 if(k==='主评')t.说明.push('负面主评为待处理数量，不代表昨日全部差评')
 t.记录=Object.fromEntries(Object.entries(data).map(([k,v])=>[k,Array.isArray(v)?v.length:1]))
 t.状态=t.说明.length?'有待核项':'已读取'
 save(k,{店铺:name,浏览器环境:envLabel,官方店号:null,业务日:day,来源:url,采集时间:now(),数据:data})
 t.完成=true
 }catch(e){t.说明.push(e.message);t.状态='待补采';if(e.stop)throw e}
 finally{t.结束=now();index.任务[k]=t;save('任务',index);console.log(k,t.状态,t.记录,t.说明.join(' '))}
 await wait(700)
 }
}catch(e){index.中止=e.message;console.error(e.message);process.exitCode=e.code||2}
finally{
 ws?.close()
 if(tab&&route)try{const u=(await tabs()).find(x=>x.id===tab.id)?.url;if(u?.split(/[?#]/)[0]===route)await fetch(base+'/json/close/'+tab.id)}catch{}
 await closeBitProfileIfOwned({bitApiUrl,profile:openedProfile})
 index.结束时间=now();save('任务',index);report(dir)
}

