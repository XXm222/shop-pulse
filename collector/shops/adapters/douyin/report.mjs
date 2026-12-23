import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
const load=f=>JSON.parse(fs.readFileSync(f,'utf8'))
export function report(dir,previous){
 const index=load(path.join(dir,'任务.json')),tasks=index.任务,shop=index.浏览器环境
 const all={},tables={},csvDir=path.join(dir,'CSV')
 fs.mkdirSync(csvDir,{recursive:true})
 const flatten=(a,p='')=>Object.entries(a).flatMap(([k,v])=>v&&typeof v==='object'&&!Array.isArray(v)?flatten(v,p+k+' / '):[{项目:p+k,值:Array.isArray(v)?v.join('、'):v}])
 const value=x=>x==null?'':String(x)
 const encode=x=>'"'+value(x).replace(/^[\s]*[=+\-@]/,"'$&").replaceAll('"','""')+'"'
 function table(key,rows){if(rows?.length)tables[key]=rows}
 table('采集清单',Object.entries(tasks).map(([模块,t])=>({模块,状态:t.状态,时间:t.结束,记录:Object.entries(t.记录||{}).map(([k,v])=>k+' '+v).join(' · '),备注:(t.说明||[]).join(' / ')})))
 for(const k of Object.keys(tasks)){
 const f=path.join(dir,k+'.json');if(!fs.existsSync(f))continue
 const d=load(f);if(d.官方店号!==index.官方店号||d.浏览器环境!==shop||d.店铺!==index.店铺||d.业务日!==index.业务日)throw Error('店号不一致')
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
 const main=all.抖店?.经营,aux=all.罗盘?.经营,items=all.商品?.明细
 const summary=[]
 for(const [source,obj] of [['抖店首页',main],['电商罗盘费用拆分',all.罗盘?.收支],['滚动考核更新值',all.体验?.评分]]){
 for(const [key,v] of Object.entries(obj||{}))if(source!=='电商罗盘费用拆分'||!Object.hasOwn(main||{},key))summary.push({来源:source,指标:key,值:v})}
 if(all.评价)summary.push({来源:'评价管理',指标:'当日评价数',值:all.评价.总数})
 if(items)summary.push({来源:'电商罗盘',指标:'昨日商品列表行数',值:items.length})
 table('昨日经营汇总',summary)
 const checks=[]
 const eq=(k,source,amount)=>checks.push({指标:k,抖店:main?.[k],另一来源:source,核对值:amount,结果:main?.[k]!=null&&amount!=null&&Number(amount)===Number(main[k])?'一致':'待核'})
 if(main&&items)for(const k of ['成交金额','用户支付金额','成交订单数','结算金额','退款金额（支付时间）']){
 const a=items.every(x=>x[k]!=null&&Number.isFinite(Number(x[k])))?items.reduce((s,x)=>s+Math.round(Number(x[k])*100),0)/100:null
 eq(k.replace('（支付时间）','·支付时间'),'商品合计',a)
 }
 if(aux&&main)for(const k of ['成交金额','成交人数','用户支付金额','客单价','结算金额','成交订单数','商品曝光人数','商品点击人数'])eq(k,'罗盘经营概况',aux[k])
 if(all.罗盘?.成交载体)eq('成交金额','载体合计',all.罗盘.成交载体.reduce((s,x)=>s+Math.round(Number(x.金额)*100),0)/100)
 table('数据核对',checks)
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

