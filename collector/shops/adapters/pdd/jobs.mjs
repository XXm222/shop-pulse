import {evidence,syncBills,go,read,wait,check,clickText,nextPage,scan,name,netTap} from './browser.mjs'
import {createHash} from 'node:crypto'
export const jobs={}
const idOf=t=>t?.match(/ID[：:]\s*(\d+)/)?.[1]
const rows=()=>read(()=>[...document.querySelectorAll('tbody tr')].filter(t=>t.getBoundingClientRect().width&&t.innerText.trim()).map(t=>[...t.cells].map(c=>c.innerText.trim())))
const number=x=>/^\d[\d,]*(\.\d+)?$/.test(x)?x.replaceAll(',',''):null
const first=s=>s?.split('\n')[0]
const total=()=>read(()=>{const m=document.body.innerText.match(/(?:共有?|共查询到)\s*(\d+)\s*条/);return m?Number(m[1]):null})
const hash=t=>createHash('sha256').update(t).digest('hex').slice(0,20)
const zip=(h,v)=>Object.fromEntries(h.map((k,i)=>[k,/^(?:-|--|—|-%|)$/.test(v[i]??'')?null:v[i]]))
async function pages(label,emit,warn,get,key=x=>x.商品ID,count=null,limit=80){
 let expected=count??await total(), ids=new Set(),seen=new Set()
 if(expected===0){emit(label,[]);return}
 for(let i=0;i<limit;i++){
 const a=await get(i)
 if(!a.length){warn(label+' 无法读取行');break}
 const keys=a.map(key)
 const fingerprint=hash(JSON.stringify(label==='评价'?a.map(x=>x.本次比对键):keys))
 if(seen.has(fingerprint)){warn(label+' 重复页，已停止翻页');break}
 seen.add(fingerprint)
 const keep=a.filter((r,i)=>{let k=keys[i];if(!k||ids.has(k)){warn(label+' 存在重复或无标识的记录');return false}ids.add(k);return true})
 emit(label,keep,true)
 if(ids.size>=expected&&expected!==null)break
 if(!(await nextPage()))break
 }
 if(expected==null||ids.size!==expected)warn(label+' 后台 '+(expected??'总数未知')+'，读到 '+ids.size)
}
jobs.首页=['/home','实时数据更新时间',async(emit,warn)=>{
 const res=await read(((shopName)=>{
const text=document.body.innerText
if(!text.split('\n').includes(shopName)||location.pathname.replace(/\/$/,'')!='/home'||!text.includes('实时数据更新时间')||/请完成验证|登录失效|安全验证/.test(text))return {error:'需核实店铺或登录状态'}
const segment=text.split('实时数据更新时间').pop().split('累计趋势图')[0].replaceAll(',','').replace(/\s+/g,' ')
const time=segment.match(/\d{4}-\d\d-\d\d \d\d:\d\d:\d\d/)?.[0]
const metrics={}
for (const k of ['成交金额','成交订单数','推广花费','商品访客数','商品浏览量','商品评价数']){
const m=segment.match(new RegExp(k+' ([0-9.]+) (?:趋势 )?昨日 ([0-9.]+)'))
if(!m||!time)return {error:'待核对 '+k}
metrics[k]={今日:m[1],昨日:m[2]}
}
return {店铺:shopName,首页更新时间:time,数据:metrics}
}),name)
 check(!res.error,res.error);emit('经营',res)
 emit('评分及待办',await read(()=>{let s=document.body.innerText.split('服务订单').pop().split('实时数据更新时间')[0];return Object.fromEntries(['待付款','待打印','待发货','待收货','退款/售后','发货包裹','待处理工单','售后过期预警','综合体验星级','成长层级','店铺评价分排名','商品体检分','服务体验分','高价商品数','询单转化率','3分钟人工回复率'].map(k=>[k,s.match(new RegExp('(?:^|\\n)'+k+'\\s+([\\d.]+)'))?.[1]??null]))}))
}]
jobs.商品=['/goods/goods_list','商品体检',async(emit,warn)=>{
 emit('状态',await read(()=>document.body.innerText.match(/(?:在售中|已下架|已售罄|发布中|已驳回|草稿箱|已删除商品)\([\d+]+\)/g)))
 await pages('商品',emit,warn,async()=>(await rows()).filter(r=>r.length===10&&idOf(r[1])).map(r=>({
 商品ID:idOf(r[1]),商品:first(r[1]),商品编码:r[1].match(/商品编码[:：]\s*([^\n]+)/)?.[1]??null,展示价格:first(r[2]),活动价:r[2].match(/活动价：([^\n]+)/)?.[1]??null,平台库存:first(r[3]),收藏:first(r[4]),累计销量:first(r[5]),近30日销量:first(r[6]),体检:first(r[7]),创建时间:first(r[8]),状态:r[8].split('\n')[1]??null
 })))
}]
async function priceRows(warn){
 let text=await read(()=>document.body.innerText)
 if(text.includes('展开更多规格')){
 const action=await read(()=>[...document.querySelectorAll('thead a')].find(x=>x.innerText==='展开全部')?.innerText)
 if(action)await clickText('thead a','展开全部')
 }
 let a=[],pid,title
 for(const r of await rows()){
 if(r.length===7||r.length===3){
 if(r.length===7){pid=idOf(r[1]);title=first(r[1])}
 const off=r.length===7?2:0
 if(pid&&r[off])a.push({商品ID:pid,商品:title,规格:first(r[off]),单件预估实收:number(first(r[off+1])),多件最低单价:number(first(r[off+2])),说明:r[off+2].split('\n').slice(1).join(' ')})
 continue
 }
 if(r.length===6&&idOf(r[1])){pid=idOf(r[1]);title=first(r[1])}
 else if(r.length!==2){if(r.join().includes('展开更多规格'))warn('部分规格未展开');continue}
 let spec=r.length===6?r[2]:r[0],info=r.length===6?r[3]:r[1]
 if(!pid||!spec||!info)continue
 let fields=info.split('\n').map(t=>t.trim()).filter(Boolean)
 if(!number(fields[0])||!number(fields.at(-1)))warn('部分规格价格需查看展示原值')
 a.push({商品ID:pid,商品:title,规格:spec.split('\n')[0],低价风险:spec.includes('低价风险'),券前价:number(fields[0]),价格来源:fields[1],商家优惠:number(fields[2]),预估实收:number(fields.at(-1)),原值:fields.join(' | ')})
 }
 return a
}
jobs.价格=['/kit/goods-price-management','单件预估实收',async(emit,warn)=>{
 for(const mode of ['单件预估实收','多件最低预估实收']){
 if(mode.includes('多件')){
 await go('/kit/goods-price-management','单件预估实收')
 check(await read(()=>{const el=[...document.querySelectorAll('*')].find(x=>!x.children.length&&x.innerText==='多件最低预估实收');if(!el)return false;el.click();return true}),'未找到多件切换');await wait(1750);check(await read(()=>document.querySelector('thead').innerText.includes('多件')),'多件表头未确认')
 }
 const expected=await total(),pids=new Set(),seen=new Set()
 for(let i=0;i<45;i++){
 let a=await priceRows(warn)
 check(a.length,'未读取到规格')
 let sig=hash(JSON.stringify(a.map(r=>r.商品ID)))
 if(seen.has(sig)){warn('规格页重复');break}
 seen.add(sig)
 for(let r of a)pids.add(r.商品ID)
 emit(mode,a,true)
 if(pids.size===expected||!await nextPage())break
 }
 if(pids.size!==expected)warn(mode+' 覆盖商品 '+pids.size+'/'+expected)
 }
}]
jobs.商品品质=['/sycm/goods_quality/pilot_goods','近30天品质退款率',async(emit,warn)=>{
 emit('统计时间',await read(()=>document.body.innerText.match(/统计时间：(\d{4}-\d+-\d+)/)?.[1]))
 await pages('品质指标',emit,warn,async()=>{
 let a=[],cur
 for(const r of await rows()){
 if(idOf(r[0])){cur={商品ID:idOf(r[0]),商品:first(r[0]),三级类目综合分:r[1],主营类目综合分:r[2]};a.push(cur)}
 let j=r.findIndex(t=>t.startsWith('近30天'));if(cur&&j>=0)cur[r[j]]=r[j+1]
 }return a})
}]
jobs.评价=['/goods/evaluation/index','用户评价得分',async(emit,warn,day=null)=>{
 const picked=()=>read(()=>[...document.querySelectorAll("div[class*=evaluation_search_btn_checked]")].map(x=>x.innerText))
 if(day){
 await chooseReviewDay(day)
 emit('列表',await read(d=>({范围:d,总数:document.body.innerText.match(/共查询到(\d+)条/)?.[1]??null}),day))
 }else{
 if(!(await picked()).includes('近30天'))await clickText("div[class*=evaluation_search_btn]",'近30天')
 check((await picked()).join()==='近30天','评价日期或过滤条件不符')
 emit('列表',await read(()=>({范围:'近30天，不含默认评价',总数:document.body.innerText.match(/共查询到(\d+)条/)?.[1],概览:document.body.innerText.split('统计时间：').pop().split('今日评价数').slice(0,1)[0].slice(0,65)})))
 }
 const duplicate=new Map()
 const size=!day&&await read(()=>{const x=document.querySelector('[class*=PGT_] input');if(x?.value==='10'){x.click();return true}return false})
 if(size){
 await wait(400)
 const ok=await read(()=>{const x=[...document.querySelectorAll('[class*=ST_itemRendererLabel] span')].find(x=>x.innerText==='20'&&x.getBoundingClientRect().width);if(x){x.click();return true}document.querySelector('[class*=PGT_] input')?.click();return false})
 if(ok)await wait(1900)
 }
 if(!day)check((await picked()).join()==='近30天','评价范围已变化')
 await pages('评价',emit,warn,async(page)=>{
 
 if(day)check(await read(d=>document.body.innerText.includes(d+' ~ '+d),day),'日期筛选失效')
 const a=await read(()=>[...document.querySelectorAll('.evaluation-item-header')].map(h=>{
 let cells=h.closest('table').querySelectorAll('td'),review=cells[1]?.querySelector('div[class*=reviewWrapper]'),good=cells[2]?.children[2]?.innerText||''
 const mask=s=>s.replace(/(?:\d[ -]?){7,}|[\w.+-]+@[\w.-]+|\S{1,8}(?:省|市)\S*(?:区|县|街道|路)\S*/g,'[隐去]')
 let raw=[...(review?.children||[])].filter(x=>!String(x.className).includes('replyTime')).map(x=>x.innerText).join(' ').trim()
 return {原单:cells[2]?.innerText.match(/订单编号[：:]\s*(\d+-\d+)/)?.[1],商品ID:good.match(/ID: ?(\d+)/)?.[1],商品:good.split('\n')[0],规格:good.split('\n').slice(2).join(' '),星级:[...h.querySelectorAll('[data-testid*=star_filled]')].filter(x=>getComputedStyle(x).color==='rgb(255, 84, 84)').length,评价时间:review?.innerText.match(/20\d\d-\d\d-\d\d \d\d:\d\d:\d\d/)?.[0],文字:raw==='该用户未填写文字评价'?null:mask(raw).slice(0,800),标签:cells[3]?.innerText,图片元素数:review?.querySelectorAll('img').length,视频元素数:review?.querySelectorAll('video').length}
 }))
 for(const r of a){if(day)check(r.评价时间?.slice(0,10)===day,'评价行日期不符');if(!r.星级||!r.评价时间||!r.商品ID)warn('评价字段不完整');r.订单引用=r.原单?hash(r.原单):null;delete r.原单;r.本次比对键=hash([r.订单引用,r.商品ID,r.规格,r.评价时间,r.星级,r.文字].join('|'))
 const n=(duplicate.get(r.本次比对键)||0)+1;duplicate.set(r.本次比对键,n)
 r.同键序号=n;r.列表页=page+1
 if(n>1)warn('评价有相同比对键，按列表逐行保留并标序，同键记录待查证')
 }
 return a
 },r=>r.本次比对键+'|'+r.同键序号)
 warn('仅页面可见内容，未下载媒体。比对键不能代替平台评价号；追评、修订和原单对应待核')
}]


const segment=async(start,end,limit=2500)=>read((a,b,n)=>{
 const s=document.body.innerText.split('服务订单').pop()
 const index=s.indexOf(a);if(index<0)return ''
 return s.slice(index).split(b)[0].split('\n消息\n')[0].trim().slice(0,n)
},start,end,limit)
const capture=(s,keys)=>Object.fromEntries(keys.map(k=>[k,s.match(new RegExp(k+'[\\s：:]*([\\d.,万%]+(?:时\\d+分|小时|天\\d+时|单|元|分|星)?)'))?.[1]??null]))
const summ=(route,start,end,keys)=>[route,start,async(emit,warn)=>{
 const s=await segment(start,end)
 check(s.length>5,'未读取到汇总内容')
 emit('指标',capture(s,keys))
 if(/[\uE000-\uF8FF]/.test(s))warn('部分页面数字须以可视报表为准')
 emit('汇总展示',s.replace(/[\uE000-\uF8FF.,]*[\uE000-\uF8FF][\uE000-\uF8FF.,]*/g,'[不可直接读取]'))
}]
jobs.星级=['/sycm/goods_quality/pilot','维度指标表现明细',async(emit,warn)=>{
 emit('概览',await segment('店铺综合体验星级\n统计时间','星级作用'))
 let group
 emit('维度指标',(await rows()).filter(r=>r.length>=3).map(r=>{if(r.length===4)group=r[0];return zip(['维度','指标','表现','下一星级标准'],[group,...r.slice(-3)])}))
}]
jobs.体验=['/sycm/goods_quality/help','基础服务体验分',async(emit,warn)=>{
 const s=await segment('消费者服务体验分\n上次评估时间','服务激励分')
 emit('统计时间',s.match(/时间[:：]\s*([\d-]+)/)?.[1])
 emit('体验分',Object.entries(capture(s,['消费者服务体验分','服务态度体验分','基础服务体验分','商品服务体验分','发货服务体验分','物流服务体验分'])).map(([指标,值])=>({指标,值})))
 emit('问题及求助排行',s.split('店铺服务体验问题').at(-1))
}]
jobs.诊断=['/pg/mall_quality','近30天差评率',async(emit,warn)=>{
 const s=await segment('品质预警统计截止时间','查看商品详情',850)
 emit('概览',s.replace(/\d{6}-\d{8,}/g,'[已隐去]'))
 emit('官方指标',capture(s,['近30天差评数','近30天差评率','近30天负向反馈数','近30天负向反馈率']))
 for(const label of ['预警商品','品质违规商品','其他商品']){
 if(label!=='预警商品'){
 const hit=await read(k=>{let e=[...document.querySelectorAll('*')].find(x=>!x.children.length&&x.innerText===k&&x.getBoundingClientRect().width);if(!e)return false;e.click();return true},label)
 if(!hit){warn(label+' 栏目不可选');continue}
 await wait(1550)
 }
 if(label==='其他商品'){
 const sorted=await read(()=>{const h=[...document.querySelectorAll('thead th')].find(x=>x.innerText.trim()==='差评数');const b=h?.querySelector('[data-testid="beast-core-table-sorter-down"]');if(!b)return false;b.dispatchEvent(new MouseEvent('click',{bubbles:true}));return true})
 if(sorted)await wait(2000)
 }
 await pages(label,emit,warn,async()=>(await rows()).filter(r=>r.length>=9&&idOf(r[0])).map(r=>zip(['商品ID','商品','负向反馈数','负向反馈率','负向反馈率排名','差评数','差评率','差评率排名','预警','其他问题'],[idOf(r[0]),r[0].split('\n')[1],...r.slice(1,9)])),r=>r.商品ID,await read(k=>{
 const tail=document.body.innerText.split('近期商品品质分析').at(-1).split('商品ID')[0]
 const num=tail.split(k).at(-1).trim().match(/^([0-9]+)/)?.[1]
 return num?Number(num):null
 },label))
 }
}]
jobs.售后=['/sycm/goods_quality/detail','成功退款订单数',async(emit,warn)=>{
 const s=await segment('售后考核指标','商品信息')
 emit('概览',s)
 emit('所选日期',capture(s,['成功退款订单数','成功退款金额']))
 emit('近30日',capture(s,['成功退款率','纠纷退款率','平台介入率','品质退款率','平均退款时长']))
 await pages('近30日高退款商品',emit,warn,async()=>(await rows()).filter(r=>r.length===8&&idOf(r[0])).map(r=>zip(['商品ID','商品','成功退款订单数','成功退款金额','纠纷退款数','纠纷退款率','介入订单数','平台介入率','品质退款率'],[idOf(r[0]),first(r[0]),...r.slice(1)])))
}]
jobs.售后风险=['/aftersales/aftersale_list','售后单查询',async(emit,warn)=>{
 const s=await segment('以下为实时数据','售后搜索')
 emit('更新',s.match(/更新时间[：:](.*)/)?.[1])
 emit('待办',capture(s,['24小时内将逾期订单数','24小时内待商家举证','24小时内平台同意退款','24小时内将逾期工单数','投诉预警','待取件即将逾期','待处理即将逾期','待商家取件','待商家处理','待举证即将逾期','平台介入待商家处理','买家催处理','平台处理中','待买家处理','退货待处理']))
 warn('工作台待办可能重叠，未等同于全量订单退款明细')
}]
jobs.物流=['/orders/order/logisticsSurvey','物流指标',async(emit,warn)=>{
 const s=await segment('物流数据\n统计时间','物流指标')
 emit('概览',s);emit('时效',capture(s,['成交到发货','成交到揽件','成交到签收','发货到签收','揽件到签收','物流投诉率','物流详情完整度','发货单量']))
 emit('快递公司',(await rows()).filter(r=>r.length===5).map(r=>zip(['快递公司','发货到签收时','揽收到签收时','物流投诉率(%)','物流DSR'],r)))
}]
jobs.物流异常=summ('/express/service-quality','近30天物流异常订单总览','物流异常订单列表',['物流服务异常率','物流服务异常订单数','虚假发货订单数','物流时效异常订单数','物流投诉订单数','售后退款原因与物流相关订单数'])
jobs.拦截=['/orders/interceptExpress','拦截状态',async(emit,warn)=>{
 emit('总数',await total())
 await pages('拦截记录',emit,warn,async()=>(await rows()).filter(r=>r.length>=5&&r[0]).map(r=>({订单引用:hash(r[0]),快递:r[1].split(/[\d\s]/)[0],拦截状态:r[3],类型:r[4]})),r=>r.订单引用)
}]
jobs.违规=['/pg/violation_list','店铺违规管理',async(emit,warn)=>{
 await pages('违规',emit,warn,async()=>(await rows()).filter(r=>r.length===7).map(r=>zip(['违规引用','类型','通知时间','申诉时间','处理时间','进度'],[hash(r[0]),...r.slice(1,6)])),r=>r.违规引用)
}]
jobs.粉丝=summ('/sycm/fans','粉丝运营数据','近30天趋势图',['当前粉丝总数','本周新增粉丝数','上周新增粉丝数量','粉丝订单量','粉丝订单占比','粉丝成交金额','粉丝复购率'])
jobs.营销预警=['/tool','营销工具',async(emit,warn)=>{
 const s=await segment('营销工具','热门营销工具')
 emit('预警',[...new Set(s.split('\n').filter(l=>/预警|不达标|资损|风险|降权/.test(l)))])
}]
jobs.进宝=['/jinbao/promotionDetail','推广效果汇总',async(emit,warn)=>{
 emit('统计说明','按成团时间，预估结佣；软件服务费未展示时为空')
 await pages('佣金',emit,warn,async()=>(await rows()).filter(r=>/^20\d\d-/.test(r[0])&&r.length===5).map(r=>zip(['日期','成交笔数','成交金额','预估支付佣金','预估软件服务费'],r)),r=>r.日期)
}]
jobs.客服=['/mms-chat/overview','客服数据',async(emit,warn)=>{
 const s=await segment('服务数据','客服明细',900)
 check(!/没有权限|暂时没有权限/.test(s),'无客服绩效权限')
 emit('汇总',capture(s,['3分钟人工回复率','人工接待人数','平均人工响应时长','询单转化率','客服销售额']))
}]


jobs.推广=['/goods/report/promotion/overView','数据明细',async(emit,warn,day=null)=>{
 const ad=()=>read(()=>{
 const s=document.body.innerText,summary=s.match(/合计数据[（(]([\d,]+)\s*条[）)]([^\n]*)/)
 const period=[...document.querySelectorAll('input')].map(x=>x.value).filter(x=>/^20\d\d\//.test(x)).slice(0,2)
 const table=[...document.querySelectorAll('thead')].find(h=>h.innerText.includes('推广商品'))
 const head=table?[...table.querySelectorAll('th')].slice(1).map(x=>x.innerText.trim()).filter(h=>h&&h!=='操作'):[]
 const sumRow=[...document.querySelectorAll('tr')].find(tr=>/合计数据[（(]/.test(tr.innerText))
 const sumCells=sumRow?[...sumRow.cells].slice(1).map(c=>c.innerText.trim()):(summary?.[2]?.replace(/^\t/,'').split('\t').map(x=>x.trim())||[])
 return {period,head,sum:sumCells.slice(0,head.length),count:summary?.[1],items:[...document.querySelectorAll('tbody tr')].filter(t=>t.innerText.includes('商品 ID：')).map(t=>[t.innerText.match(/商品 ID：(\d+)/)?.[1],t.innerText.match(/商品名：([^\n]+)/)?.[1],t.innerText.includes('全店托管')?'全店托管':'未标为托管',...[...t.cells].slice(1,1+head.length).map(c=>c.innerText.trim())])}
 })
 if(day){netTap?.clear();await clickText('div[class*=DateAreaV2_item]','昨日');await wait(1200)}
 let all=await ad()
 if(!all.head.includes('花费(元)')||all.sum.length<all.head.length){await wait(1800);all=await ad()}
 if(day)check(all.period.length===2&&all.period.every(x=>x.replaceAll('/','-')===day),'推广起止日期与昨日不符')
 const netSum=netTap?.findLatest('poseidon/api/report/queryReportRangeData',(j)=>j?.result?.sumReport)?.json?.result?.sumReport
 check(all.period.length===2&&(all.head.includes('花费(元)')||Boolean(netSum)),'未核到推广报表总计')
 const sumObj=all.head.length&&all.sum.length===all.head.length?zip(all.head,all.sum):{}
 // Passively cross-check/fill with PDD's own promotion JSON when captured (zero extra requests)
 if(netSum){
  if(netSum.spend?.value!=null)sumObj['花费(元)']=String(netSum.spend.value)
  if(netSum.gmv?.value!=null)sumObj['交易额(元)']=String(netSum.gmv.value)
  if(netSum.netGmv?.value!=null)sumObj['净交易额(元)']=String(netSum.netGmv.value)
  if(netSum.orderSpendRoiUnified?.value!=null)sumObj['实际投产比']=String(netSum.orderSpendRoiUnified.value)
  if(netSum.orderSpendNetRoi?.value!=null)sumObj['净实际投产比']=String(netSum.orderSpendNetRoi.value)
  if(netSum.click!=null&&!sumObj['点击量'])sumObj['点击量']=String(netSum.click)
  sumObj['网络校验']='CDP网络JSON已复核'
 }
 check(sumObj['花费(元)']!=null,'未核到推广报表总计')
 emit('区间',all.period);emit('商品推广合计',sumObj)
 const expectedCount=all.count?Number(all.count.replaceAll(',','')):null
 if(all.head.length){
  await pages('分商品',emit,warn,async()=>{
  const a=await ad()
  check(a.period.join()===all.period.join()&&a.head.join()===all.head.join(),'推广期间或列发生变化')
  return a.items.map(r=>zip(['商品ID','商品','类型',...all.head],r))
  },r=>[r.商品ID,r.类型,r['花费(元)']??'',r['交易额(元)']??'',r['点击量']??''].join('|'),expectedCount)
 }
 const label='label.anq-radio-button-wrapper'
 const checked=s=>read(k=>[...document.querySelectorAll('label[class*=checked]')].some(x=>x.innerText.trim()===k),s)
 if(day){
 for(const type of ['稳定成本推广','全店托管']){
 await clickText(label,type)
 check(await checked(type),'推广筛选失效')
 const v=await read(d=>{
 const dates=[...document.querySelectorAll('input')].map(x=>x.value).filter(x=>/^20\d\d\//.test(x)).slice(0,2)
 if(dates.length!==2||dates.some(x=>x.replaceAll('/','-')!==d))return null
 return document.body.innerText.split('数据概况').at(-1).match(/花费\(元\)\s*([0-9,.]+)/)?.[1]??null
 },day)
 emit(type,{'原始花费':v})
 if(!v)warn(type+'未返回可核对花费')
 }
 return
 }
 if(!await checked('表格'))await clickText(label,'表格')
 const byDay={}
 for(const type of ['全部','稳定成本推广','全店托管']){
 if(type!=='全部')await clickText(label,type)
 check(await checked(type),'报表类别未切换 '+type)
 const d=await read(()=>{
 const tables=[...document.querySelectorAll('table')]
 const head=tables.find(t=>t.innerText.includes('花费(元)')&&!t.innerText.includes('推广商品'))
 const cells=[...head.rows[0].cells].map(c=>c.innerText.trim())
 const daily=tables.flatMap(t=>[...t.rows].filter(r=>/^20\d\d\//.test(r.cells[0]?.innerText.trim())).map(t=>[...t.cells].map(c=>c.innerText.trim().split('\n')[0])))
 return {cells,daily}
 })
 check(d.daily.length&&d.cells[1]==='花费(元)','推广分天表不可用')
 byDay[type]=d.daily.map(r=>zip(['日期',...d.cells.slice(1).filter(Boolean)],r))
 emit(type+'分天',byDay[type])
 }
 const cents=s=>s&&number(s)?Math.round(Number(number(s))*100):NaN
 for(const r of byDay.全部){
 const pair=['稳定成本推广','全店托管'].map(k=>cents(byDay[k].find(x=>x.日期===r.日期)?.['花费(元)']))
 if(pair[0]+pair[1]!==cents(r['花费(元)']))warn('渠道分项未对平 '+r.日期)
 }
 if(byDay.全部.reduce((sum,r)=>sum+cents(r['花费(元)']),0)!==cents(all.sum[all.head.indexOf('花费(元)')]))warn('分天与区间汇总不符')
}]


jobs.发货风险=['/orders/list','商品总价',async(emit,warn)=>{
 const d=await read(()=>{let t=document.body.innerText;return {临期发货或揽收:t.match(/您有(\d+)笔订单即将超时发货或揽收/)?.[1]??null,即将逾期发货:t.match(/即将逾期发货\s*(\d+)/)?.[1]??null,物流停滞:t.match(/物流停滞\s*(\d+)/)?.[1]??null}})
 emit('提醒',d);warn('平台实时提醒，未批量读取买家或收货信息')
}]
jobs.账单=['/cashier/finance/balance','资金中心',async(emit,warn)=>{
 check(await read(()=>{const a=[...document.querySelectorAll("a")].find(x=>x.innerText==="收支明细"&&x.parentElement.innerText.startsWith("货款账户"));if(!a)return false;a.click();return true}),'无货款入口')
 await wait(2000)
 await syncBills()
 for(let s of ['日汇总','月汇总']){
 await read(k=>{const a=[...document.querySelectorAll('*')].filter(x=>!x.children.length&&x.innerText===k);if(a.length===1)a[0].click()},s)
 await wait(1700)
 const r=await read(()=>({denied:/权限缺失|没有权限|无权限/.test(document.body.innerText),header:document.querySelector('thead')?.innerText,t:[...document.querySelectorAll('tbody tr')].filter(x=>x.cells.length>=8&&/^20\d\d[-/年]/.test(x.cells[0].innerText)).map(x=>[...x.cells].slice(0,8).map(t=>t.innerText.trim()))}))
 check(!r.denied,'货款对账中心缺权限')
 check(r.header?.includes('期初余额')&&r.t.length,'无可核对的汇总行，未取数')
 emit(s,r.t.map(a=>zip(['入账时间','收入','收入笔数','支出','支出笔数','收益','期初余额','期末余额'],a)))
 }
 warn('仅当前账单页面；收支含提现等项目，不能将收益直接作为销售净额')
}]
jobs.经营=['/sycm/evaluation/overview','物流数据',async(emit,warn)=>{
 let s=await segment('成长层级 (每日更新)','\n消息',2000)
 emit('客服汇总',capture(s.split('进入客服数据').pop(),['3分钟人工回复率','人工接待人数','平均人工响应时长','询单转化率','客服销售额']))
 emit('各模块展示',s.replace(/[\uE000-\uF8FF.,]*[\uE000-\uF8FF][\uE000-\uF8FF.,]*/g,'[待核]'))
 if(/[\uE000-\uF8FF]|NaN/.test(s))warn('个别指数无法直接读取，不能记零')
}]
jobs.搜索=summ('/sycm/search_data/traffic','数据总览','如何优化搜索流量',['整体商品搜索热度','整体搜索销售指数'])
jobs.机会=['/goods/goods_list/chance','机会商品',async(emit,warn)=>{
 let s=await segment('机会商品','\n消息',6000)
 emit('可见机会',[...s.matchAll(/([^\n]{2,55})\n¥([\d.]+)\n热度\s*(\d+)/g)].map(m=>({词或商品:m[1],展示价:m[2],热度:m[3]})))
 warn('仅后台推荐首屏，未进入竞品店铺。推荐热度不能当销量')
}]
// OCR 只对数据中心已渲染的商家报表数字区域工作，原图不落盘。
const ocrNum=t=>{let v=t.replace(/[,，\s]/g,'').match(/-?\d+(?:\.\d+)?%?/g);return v?.length===1?v[0]:null}
async function ocrTable(warn,page){
 if(page!=null){
 const move=offset=>read(x=>{let wrap=document.querySelector('tbody tr')?.closest('[class*=TB_scrollXY]');if(wrap)wrap.scrollLeft=x},offset)
 const group=async(i,j,label)=>{
 await wait(350)
 const clips=await read((i,j)=>{
 const res=[]
 const a=[...document.querySelectorAll('tbody tr')].filter(t=>t.cells.length===10&&t.cells[0].innerText.includes('ID'))
 if(!a.length)return null
 for(let z=0;z<a.length;z+=10){const start=a[z].cells[i].getBoundingClientRect(),end=a[Math.min(z+9,a.length-1)].cells[j].getBoundingClientRect()
 res.push({x:Math.floor(start.x+scrollX),y:Math.floor(start.y+scrollY),width:Math.ceil(end.right-start.x),height:Math.ceil(end.bottom-start.y)})}return res
 },i,j)
 for(const [group,clip] of (clips||[]).entries())await evidence(clip,'第'+(page+1)+'页-'+(group+1)+'-'+label)
 }
 await move(0);await group(1,7,'访客至转化率')
 await move(2000);await group(8,8,'收藏')
 await move(0);await wait(230)
 }
 const desc=await read(()=>{
 let heads=[...document.querySelectorAll('thead th')].map(t=>t.innerText.trim().replace(/\s+/g,''))
 const arr=[...document.querySelectorAll('tbody tr')].filter(t=>t.cells.length>2&&/ID[：:]\s*\d+/.test(t.cells[0].innerText))
 const rect=e=>{let r=e.getBoundingClientRect();return {x:r.x+scrollX,y:r.y+scrollY,width:r.width,height:r.height}}
 const records=arr.map(t=>({title:t.cells[0].innerText,cols:[...t.cells].map((c,i)=>({k:heads[i],v:c.innerText.trim(),...rect(c)})).filter(c=>c.k&&!c.k.includes('操作')&&!c.k.includes('商品信息')&&c.width>0)}))
 return records
 })
 const boxes=desc.flatMap(r=>r.cols.filter(c=>/[\uE000-\uF8FF]/.test(c.v)))
 if(boxes.length&&process.env.PDD_VISION){
 const x=Math.floor(Math.min(...boxes.map(c=>c.x))),width=Math.ceil(Math.max(...boxes.map(c=>c.x+c.width))-x)
 for(let y=Math.floor(Math.min(...boxes.map(c=>c.y)));y<Math.max(...boxes.map(c=>c.y+c.height));){
 const set=boxes.filter(c=>c.y>=y&&c.y<y+480)
 if(!set.length){y+=480;continue}
 const height=Math.ceil(Math.max(...set.map(c=>c.y+c.height))-y)
 const words=await scan({x,y,width,height})
 for(const c of set){
 const match=words.filter(w=>w.x*width+x>c.x&&w.x*width+x<c.x+c.width&&w.y*height+y>c.y&&w.y*height+y<c.y+c.height).sort((a,b)=>a.y-b.y)
 const values=match.map(w=>({y:(w.y*height+y-c.y)/c.height,v:w.confidence>=0.4?ocrNum(w.text):null})).filter(w=>w.v!==null)
 c.result=[values.find(w=>w.y<.52)?.v??null,values.find(w=>w.y>=.52)?.v??null]
 }
 y+=height
 }
 }
 if(boxes.length)warn('页面数字使用本地 OCR，全部待复核，空白表示未识别或未展示')
 return desc.map(r=>{
 const a={商品ID:idOf(r.title),商品:first(r.title)}
 for(const c of r.cols){
 if(/[\uE000-\uF8FF]/.test(c.v)){
 a[c.k]=c.result?.[0]??null
 if(c.v.includes('昨日'))a['昨日'+c.k]=c.result?.[1]??null
 }else a[c.k]=c.v
 }
 return a
 })
}
jobs.商品经营=['/sycm/goods_effect','商品明细',async(emit,warn,day=null)=>{
 if(day)for(const idx of [0,1]){
 check(await read(i=>{const y=[...document.querySelectorAll('div[class*=data-pick-group_dateItem]')].filter(x=>x.innerText==='昨日')[i];if(!y)return false;y.click();return true},idx),'未找到昨日商品栏')
 await wait(1400)
 }
 const changed=await read(()=>{const x=document.querySelector('[class*=PGT_] input');if(x&&x.value!=='50'){x.click();return true}return false})
 if(changed){
 await wait(450)
 await read(()=>[...document.querySelectorAll('[class*=ST_itemRendererLabel] span')].find(x=>x.innerText==='50'&&x.getBoundingClientRect().width)?.click())
 await wait(1850)
 }
 emit('页面时间',await read(()=>document.body.innerText.match(/统计时间：([^\n]+)/)?.[1]))
 await pages('商品经营',emit,warn,async i=>{
 if(day)check(await read(d=>document.body.innerText.split('商品明细').at(-1).includes('统计时间：'+d+'\n'),day),'商品明细统计日不符')
 const result=await ocrTable(warn,i)
 if(day)for(const r of result)for(const k of Object.keys(r))if(k.startsWith('昨日'))delete r[k]
 return result
 })
}]
jobs.活动=['/sycm/search_data/activity','商品数据详情',async(emit,warn)=>{
 emit('日期条件',await read(()=>[...document.querySelectorAll("input")].map(x=>x.value).filter(x=>/^20\d\d[-/]/.test(x))))
 await pages('活动商品',emit,warn,()=>ocrTable(warn),r=>r.商品ID+'|'+r.活动类型)
}]
async function metricsOCR(emit,warn,labels){
 const cards=await read(keys=>{let a=[]
 for(const k of keys){
 let label=[...document.querySelectorAll('*')].find(e=>!e.children.length&&e.innerText?.trim()===k&&e.getBoundingClientRect().width)
 let box=label
 for(let n=0;n<6&&box&&!/[\uE000-\uF8FF]/.test(box.innerText);n++)box=box.parentElement
 if(!box||box.innerText.length>125)continue
 let r=box.getBoundingClientRect()
 if(r.width>480||r.height>260||r.width<10)continue
 a.push({k,x:Math.floor(r.x+scrollX),y:Math.floor(r.y+scrollY),width:Math.ceil(r.width),height:Math.ceil(r.height),period:box.innerText.includes('昨日')?'昨日':null})
 }return a},labels)
 const result={}
 for(const {k,period,...rect} of cards){
 const words=await scan(rect)
 const amount=(min,max)=>words.filter(w=>w.confidence>=0.4&&w.y>=min&&w.y<max).map(w=>ocrNum(w.text)).find(Boolean)??null
 const a=[amount(.30,.68),amount(.68,1)]
 result[k]=a[0]??null
 if(period&&!k.startsWith('昨日'))result['昨日'+k]=a[1]??null
 for(const key of [k,'昨日'+k])if(result[key]!=null&&/金额|客单价|访客价值/.test(key)&&!/^\d+\.\d{2}$/.test(result[key]))result[key]=null
 }
 emit('页面识别',result);warn('图像识别数值仅供复核，不得作结算依据。未识别项不填零')
}
jobs.交易=['/sycm/stores_data','交易概况',async(emit,warn)=>{
 emit('页面时间',await read(()=>document.body.innerText.match(/统计时间：([^\n]+)/)?.[1]))
 emit('订单数据',capture(await segment('订单数据\n统计时间','催付数据'),['下单待付款订单数','下单待付款金额','待到账金额']))
 await metricsOCR(emit,warn,['成交金额','成交订单数','成交买家数','成交转化率','客单价','成交老买家占比','昨日关注用户数','昨日退款金额','昨日退款单数','昨日访客价值'])
}]
jobs.流量=['/sycm/search_data/plate','实时数据',async(emit,warn)=>{
 emit('实时',await segment('实时数据','数据总览',250))
 await metricsOCR(emit,warn,['店铺访客数','店铺浏览量','商品访客数','商品浏览量','成交UV价值'])
}]


export {capture,metricsOCR,rows,hash,zip,segment,total}

async function chooseReviewDay(day){
 await clickText('div[class*=evaluation_search_btn]','自定义')
 for(let i=0;i<2;i++){
 check(await read(target=>{
 const t=document.querySelector('[data-today=true]')
 if(!t)return false
 const cells=[...t.closest('table').querySelectorAll('[data-today]')]
 let date=cells[cells.indexOf(t)-1]
 if(!date||Number(date.innerText)!==Number(target.slice(-2))){
 const prev=[...document.querySelectorAll('td[role=date-cell] div[data-today]')].filter(x=>x.compareDocumentPosition(t)&Node.DOCUMENT_POSITION_FOLLOWING&&Number(x.innerText)===Number(target.slice(-2))&&!/disabled|outside/i.test(x.parentElement.className))
 date=prev.at(-1)
 }
 if(!date)return false
 date.click();return true},day),'自定义日期未定位，暂停评价采集')
 await wait(350)
 }
 await clickText('button','确认')
 check(await read(d=>document.body.innerText.includes(d+' ~ '+d),day),'未确认评价筛选为单日')
}

