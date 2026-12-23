import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
const load=f=>JSON.parse(fs.readFileSync(f,'utf8'))
export function report(dir,previous){
 const index=load(path.join(dir,'任务.json')),tasks=index.任务,shop=index.店号
 const all={},tables={},csvDir=path.join(dir,'CSV')
 fs.mkdirSync(csvDir,{recursive:true})
 const flatten=(a,p='')=>Object.entries(a).flatMap(([k,v])=>v&&typeof v==='object'&&!Array.isArray(v)?flatten(v,p+k+' / '):[{项目:p+k,值:Array.isArray(v)?v.join('、'):v}])
 const value=x=>x==null?'':String(x)
 const encode=x=>'"'+value(x).replace(/^[\s]*[=+\-@]/,"'$&").replaceAll('"','""')+'"'
 function table(key,rows){if(rows?.length)tables[key]=rows}
 table('采集清单',Object.entries(tasks).map(([模块,t])=>({模块,状态:t.状态,时间:t.结束,记录:Object.entries(t.记录||{}).map(([k,v])=>k+' '+v).join(' · '),备注:(t.说明||[]).join(' / ')})))
 for(const k of Object.keys(tasks)){
 const f=path.join(dir,k+'.json');if(!fs.existsSync(f))continue
 const d=load(f);if(d.店号!==shop||d.业务日!==index.业务日)throw Error('店号不一致')
 all[k]=d.数据
 const basics={}
 for(const [n,v] of Object.entries(d.数据)){
 if(Array.isArray(v)&&v[0]&&typeof v[0]==='object')table(k+'·'+n,v)
 else basics[n]=v
 }
 table(k,flatten(basics))
 }
 if(index.业务日){
 const day=index.业务日
 const summary=[]
 for(const [source,obj] of [['商家首页',all.首页?.昨日经营],['售后数据',all.售后?.退款],['流量',all.流量?.店铺流量],['客服',all.经营?.客服汇总],['搜索',all.搜索?.搜索],['粉丝',all.粉丝?.粉丝交易]]){
 for(const [key,v] of Object.entries(obj||{}))summary.push({业务日:day,来源:source,指标:key,值:v})}
 if(all.评价?.评价)summary.push({业务日:day,来源:'评价管理',指标:'按评价时间筛选的行数',值:all.评价.评价.length})
 if(all.推广?.分商品)summary.push({业务日:day,来源:'商品推广',指标:'当日商品数',值:all.推广.分商品.length})
 table('昨日经营汇总',summary)
 }
 const byId=(a,id)=>a?.filter(x=>x.商品ID===id)??[]
 const sku=all.价格?.单件预估实收
 if(sku?.length){
 const priceKey=x=>x.商品ID+'|'+x.规格
 const m=new Map((all.价格.多件最低预估实收||[]).map(x=>[priceKey(x),x]))
 table('规格价格核对',sku.map(x=>{const y=m.get(priceKey(x));return {商品ID:x.商品ID,商品:x.商品,规格:x.规格,低价风险:x.低价风险,价格来源:x.价格来源,券前价:x.券前价,商家优惠:x.商家优惠,单件实收预估:x.预估实收,多件最低单价:y?.多件最低单价,触发条件:y?.说明,两次单价一致:y?x.预估实收===y.单件预估实收:null}}))
 }
 const rating=all.评价?.评价||[]
 const tagged=rating.map(r=>({...r,问题线索:Object.entries({'气味':/异味|气味|味道大|塑料味|刺鼻/,'尺寸':/尺寸|太小|太短|太窄|不够大/,'保温':/保温|保暖|太薄/,'漏水':/漏水|漏气|渗水/,'结构':/支架|变形|坍塌|塌陷|不稳/,'包装':/包装|破损|少件/}).filter(([,regex])=>regex.test(r.文字||'')).map(([k])=>k).join('、')}))
 if(rating.length)table('星级统计',[1,2,3,4,5].map(star=>{const group=rating.filter(x=>x.星级===star);return {星级:star,已采行数:group.length,有可见文字:group.filter(x=>x.文字).length,含图片元素:group.filter(x=>x.图片元素数>0).length,含视频元素:group.filter(x=>x.视频元素数>0).length}}))
 table('1至3星评价',tagged.filter(r=>r.星级>0&&r.星级<=3))
 table('低价预警',all.价格?.单件预估实收?.filter(r=>r.低价风险))
 if(all.商品?.商品){
 const assembled=all.商品.商品.map(r=>{
 const id=r.商品ID,p=byId(all.价格?.单件预估实收,id),low=p.filter(v=>v.低价风险)
 const refund=byId(all.售后?.近30日高退款商品,id)[0]
 const ad=byId(all.推广?.分商品,id)[0],rev=byId(tagged,id)
 const vals=p.map(z=>z.预估实收).filter(x=>x!==null&&x!=='').map(Number).filter(Number.isFinite)
 return {商品ID:id,商品:r.商品,商品编码:r.商品编码,上架状态:r.状态,创建时间:r.创建时间,近30日销量:r.近30日销量,平台库存:r.平台库存,已采规格:p.length||null,单件最低预估实收:vals.length?Math.min(...vals).toFixed(2):null,预警规格:p.length?low.length:null,推广期花费:ad?.['花费(元)'],推广期净交易额:ad?.['净交易额(元)'],高退款榜单数:refund?.成功退款订单数,榜内退款金额:refund?.成功退款金额,近30天已采评价:rating.length?rev.length:null,已采低星数:rating.length?rev.filter(x=>x.星级>=1&&x.星级<=3).length:null,低星关键词:[...new Set(rev.filter(x=>x.星级<=3).map(x=>x.问题线索).filter(Boolean))].join('、')}
 })
 table('按商品核对',assembled)
 }
 if(previous&&fs.existsSync(path.join(previous,'任务.json'))&&load(path.join(previous,'任务.json')).店号===shop){
 const changes=[]
 for(const [k,group,keys,fields] of [['商品','商品',['商品ID'],['商品','展示价格','平台库存','状态']],['价格','单件预估实收',['商品ID','规格'],['券前价','预估实收','商家优惠','低价风险']],['体验','体验分',['指标'],['值']]]){
 const f=path.join(previous,k+'.json')
 if(!all[k]?.[group]||!fs.existsSync(f))continue
 const key=x=>keys.map(y=>x[y]).join(' / ')
 const map=new Map((load(f).数据[group]||[]).map(x=>[key(x),x]))
 for(const x of all[k][group]){
 const prior=map.get(key(x));if(!prior)continue
 for(const field of fields)if(prior[field]!=null&&x[field]!=null&&prior[field]!==x[field])changes.push({上次时间:load(path.join(previous,'任务.json')).开始时间,对象:key(x),字段:field,原值:prior[field],本次值:x[field]})
 }
 }
 table('两次采集差异',changes)
 }
 if(index.业务日){
 const list=path.join(dir,'.generated-tables.json')
 if(fs.existsSync(list))for(const k of load(list))if(!Object.hasOwn(tables,k)&&path.basename(k)===k)fs.rmSync(path.join(csvDir,k+'.csv'),{force:true})
 fs.writeFileSync(list,JSON.stringify(Object.keys(tables)))
 }
 for(const [k,rows] of Object.entries(tables)){
 if(index.业务日)for(let idx=0;idx<rows.length;idx++)rows[idx]={业务日:index.业务日,...rows[idx]}
 const cols=[...new Set(rows.flatMap(Object.keys))]
 fs.writeFileSync(path.join(csvDir,k+'.csv'),'\ufeff'+[cols,...rows.map(r=>cols.map(c=>r[c]))].map(r=>r.map(encode).join(',')).join('\r\n')+'\r\n')
 }
 const dir0=path.dirname(fileURLToPath(import.meta.url))
 const html=fs.readFileSync(path.join(dir0,'view.html'),'utf8').replace('/*DATA*/',()=>JSON.stringify({index,tables}).replace(/</g,'\\u003c'))
 fs.writeFileSync(path.join(dir,'查看结果.html'),html)
}
if(path.resolve(process.argv[1])===fileURLToPath(import.meta.url))report(process.argv[2],process.argv[3])

