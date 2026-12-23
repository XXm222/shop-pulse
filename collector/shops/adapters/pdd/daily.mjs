import {read,check,wait,clickText,nextPage,netTap} from './browser.mjs'
import {jobs,capture,metricsOCR,rows,hash,zip,segment,total} from './jobs.mjs'
export function dateAt(ms=Date.now(),offset=-1){return new Date(ms+28800000+86400000*offset).toISOString().slice(0,10)}
export const daily={}
function dayJob(k,fn){daily[k]=[jobs[k][0],jobs[k][1],fn]}
dayJob('首页',async(emit,warn,day)=>{
 const snap=await read(()=>{
 const full=document.body.innerText
 const t=full.split('实时数据更新时间').at(-1).split('累计趋势图')[0].replaceAll(',','').replace(/\s+/g,' ')
 const a={}
 for(const k of ['成交金额','成交订单数','推广花费','商品访客数','商品浏览量','商品评价数']){
 a[k]=t.match(new RegExp(k+' [0-9.]+ (?:趋势 )?昨日 ([0-9.]+)'))?.[1]??null
 }
 const scores={}
 for(const [k,re] of [
  ['综合体验星级',/综合体验星级[^\d]*([\d.]+)/],
  ['店铺评价分排名',/店铺评价分排名[^\d]*([\d.]+%)/],
  ['服务体验分',/服务体验分[^\d]*([\d.]+)/],
  ['商品体检分',/商品体检分[^\d]*([\d.]+)/],
 ]){
  const m=full.match(re)
  if(m)scores[k]=m[1]
 }
 return {date:t.match(/\d{4}-\d\d-\d\d/)?.[0],a,scores}
 })
 check(dateAt(Date.parse(snap.date+'T00:00:00+08:00'))===day,'首页更新日期不对应昨日')
 const coreKeys=['成交金额','成交订单数','商品访客数','商品浏览量','商品评价数']
 check(coreKeys.every(k=>Boolean(snap.a[k])),'昨日首页核心指标尚未显示')
 if(!snap.a['推广花费'])warn('当前子账号无推广权限，首页推广花费留空')
 emit('昨日经营',snap.a)
 if(Object.keys(snap.scores||{}).length)emit('评分快照',snap.scores)
})
dayJob('售后',async(emit,warn,day)=>{
 const t=await segment('售后考核指标','成功退款率',280)
 check(t.includes('\n'+day.slice(5)+'\n')&&await read(d=>document.body.innerText.includes('统计时间：'+d),day),'退款数据尚未更新到昨日')
 const result=capture(t,['成功退款订单数','成功退款金额'])
 check(Object.values(result).every(Boolean),'昨日退款未显示')
 emit('退款',result)
})
dayJob('经营',async(emit,warn,day)=>{
 const s=await segment('进入客服数据','物流数据',700)
 check(s.includes('统计时间：'+day),'客服汇总未更新到昨日')
 const a=capture(s,['3分钟人工回复率','人工接待人数','平均人工响应时长','询单转化率','客服销售额'])
 check(Object.values(a).some(Boolean),'客服汇总缺失')
 emit('客服汇总',a)
})
dayJob('流量',async(emit,warn,day)=>{
 const s=await segment('进入流量数据','售后数据',650)
 check(s.includes('统计时间：'+day),'流量未更新到昨日')
 const a=capture(s,['店铺访客数','店铺浏览量'])
 check(Object.values(a).every(Boolean),'流量未显示');emit('店铺流量',a)
})
daily.流量[0]=jobs.经营[0];daily.流量[1]=jobs.经营[1]
dayJob('搜索',async(emit,warn,day)=>{
 const s=await segment('数据总览','如何优化搜索流量',480)
 check(s.includes('统计时间：'+day),'搜索日期不符')
 const a=capture(s,['整体商品搜索热度','整体搜索销售指数'])
 check(Object.values(a).every(Boolean),'搜索指数未显示');emit('搜索',a)
})
dayJob('评价',jobs.评价[2])
dayJob('推广',jobs.推广[2])
dayJob('商品经营',jobs.商品经营[2])
dayJob('交易',async(emit,warn,day)=>{
 // Network-first: capture plaintext yesData from PDD's own page XHR when collecting yesterday (zero OCR needed!)
 await wait(1800)
 const ov = day === dateAt() ? netTap?.findLatest('queryGoodsPageOverviewForMms', (j) => j?.success && j?.result?.yesData) : null
 const yd = ov?.json?.result?.yesData
 if (yd && yd.payOrdrAmt != null && yd.payOrdrUsrCnt != null) {
  const amt = Number(yd.payOrdrAmt), buyers = Number(yd.payOrdrUsrCnt), uv = Number(yd.guv || 0)
  emit('页面识别', {
   成交买家数: String(yd.payOrdrUsrCnt),
   成交转化率: String(yd.payUvRto ?? ''),
   客单价: buyers > 0 ? (amt / buyers).toFixed(2) : null,
   平均访客价值: uv > 0 ? (amt / uv).toFixed(2) : null,
   成交金额: String(yd.payOrdrAmt),
   成交订单数: String(yd.payOrdrCnt ?? ''),
   商品访客数: String(yd.guv ?? ''),
   商品浏览量: String(yd.gpv ?? ''),
   来源方式: 'CDP网络JSON明文',
  })
  return
 }
 // Fallback to original visual OCR if network payload not captured
 check(await read(()=>{const e=[...document.querySelectorAll('div[class*=date-picker-item-inner]')].find(x=>x.innerText==='昨日'&&x.getBoundingClientRect().width);if(!e)return false;e.click();return true}),'未找到交易昨日栏')
 await wait(2000)
 check(await read(d=>document.body.innerText.split('交易概况').at(-1).split('年度经营情况')[0].includes('统计时间：'+d+'\n'),day),'交易筛选日期不符')
 await metricsOCR(emit,warn,['成交买家数','成交转化率','客单价','成交老买家占比','平均访客价值'])
})
dayJob('活动',async(emit,warn,day)=>{
 const valid=()=>read(d=>{let dates=[...document.querySelectorAll("input")].map(x=>x.value.replaceAll('/','-')).filter(x=>/^20\d\d-/.test(x));return dates.length&&dates.every(x=>x===d)},day)
 check(await valid(),'活动日期不是昨日')
 await jobs.活动[2]((k,v,append)=>{
 if(k==='活动商品')for(const x of v)for(const key of Object.keys(x))if(typeof x[key]==='string')x[key]=x[key].split('\n')[0]
 emit(k,v,append)
 },warn)
 check(await valid(),'活动日期改变')
})
dayJob('进宝',async(emit,warn,day)=>{
 const a=(await rows()).filter(r=>r.length===5&&r[0]===day)
 emit('按成团日预估',a.map(r=>zip(['日期','成交笔数','成交金额','预估支付佣金','预估软件服务费'],r)))
 if(!a.length)warn('当前推广明细无昨日对应行，未按零填充')
})
dayJob('违规',async(emit,warn,day)=>{
 const out=new Map()
 let prev='9999-12-31',done=false
 for(let i=0;i<12;i++){
 const a=(await rows()).filter(r=>r.length===7)
 if(!a.length){check(await total()===0,'未核实通知时间');done=true;break}
 for(const r of a){
 const d=r[2].slice(0,10)
 check(/^\d{4}-\d\d-\d\d$/.test(d)&&d<=prev,'违规通知时间未按倒序排列')
 prev=d
 if(d===day)out.set(hash(r[0]),{违规引用:hash(r[0]),类型:r[1],通知时间:r[2]})
 }
 if(prev<day||!await nextPage()){done=true;break}
 }
 check(done,'超出单日翻页上限')
 emit('昨日通知',[...out.values()])
})
dayJob('粉丝',async(emit,warn,day)=>{
 const s=await segment('粉丝交易数据','近30天趋势图',450)
 check(s.includes('数据更新截止至：'+day)&&await read(()=>[...document.querySelectorAll('*')].some(e=>!e.children.length&&e.innerText==='昨天'&&/checked|selected|active/i.test([e,e.parentElement,e.parentElement.parentElement].map(x=>x.className).join(' ')))),'无法确认粉丝统计为昨天')
 emit('粉丝交易',capture(s,['粉丝订单量','粉丝订单占比','粉丝成交金额']))
})

