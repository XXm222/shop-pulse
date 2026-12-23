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
 const d=load(f);if(d.浏览器环境!==shop||d.店铺!==index.店铺||d.业务日!==index.业务日)throw Error('店号不一致')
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
 const summary=Object.entries(all.生意参谋?.数据概览||{}).map(([指标,值])=>({来源:'生意参谋',指标,值}))
 for(const [source,obj] of [['推广与增长',all.生意参谋?.增长因子],['流量',all.流量?.店铺],['客服全店',all.客服?.全店汇总],['当日新增DSR',all.DSR?.当日新增]]){
 for(const [key,v] of Object.entries(obj||{}))summary.push({业务日:day,来源:source,指标:key,值:v})}
 if(all.主评?.明细)summary.push({业务日:day,来源:'评价管理',指标:'按评价时间筛选的行数',值:all.主评.明细.length})
 if(all.商品排行?.明细)summary.push({业务日:day,来源:'商品排行',指标:'当日商品数',值:all.商品排行.明细.length})
 if(all.体验?.真实体验分)summary.push({来源:'体验分更新日快照',指标:'真实体验分',值:all.体验.真实体验分})
 table('昨日经营汇总',summary)
 const base=all.生意参谋?.数据概览,items=all.商品排行?.明细,old=all.千牛?.昨日经营
 if(base&&items&&old){
 const checks=[]
 for(const [k,s] of [['支付金额','支付金额'],['成功退款金额','退款金额（完结时间）'],['支付件数','支付件数'],['商品加购件数','加购件数']]){
 const ok=items.every(i=>i[k]!=null&&Number.isFinite(Number(i[k])))
 const a=ok?items.reduce((sum,row)=>sum+Math.round(100*Number(row[k])),0)/100:null
 checks.push({指标:s,生意参谋:base[s],另一来源:'商品排行合计',核对值:a,结果:a!==null&&a===Number(base[s])?'一致':'待核'})
 }
 for(const [k,v] of Object.entries(old))checks.push({指标:k,生意参谋:base[k],另一来源:'千牛',核对值:v,结果:v===base[k]?'一致':'差异'})
 table('数据核对',checks)
 }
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

