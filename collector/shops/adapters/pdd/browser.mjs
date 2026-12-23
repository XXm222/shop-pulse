import {setTimeout as delay} from 'node:timers/promises'
import {spawnSync} from 'node:child_process'
import {openBitProfile, closeBitProfileIfOwned, readStdinCredentials, attemptPasswordLogin, EXIT_MANUAL_VERIFY, EXIT_AUTH_FAILED, EXIT_MANUAL_LOGIN, EXIT_BIT_UNAVAILABLE} from '../../bit_login.mjs'
import {CdpNetworkTap, humanWait} from '../../cdp_network.mjs'
const _cfg = JSON.parse(process.env.SHOP_CONFIG_JSON || '{}')
const _creds = readStdinCredentials()
export const wait=delay, name=_cfg.name||'', shop=_cfg.shop_id!==undefined?String(_cfg.shop_id):''
export const bitSeq = Number(_cfg.bit_seq || 3), bitName = _cfg.bit_name || '拼多多', bitApiUrl = _cfg.bit_api_url || 'http://127.0.0.1:54345', autoOpen = _cfg.auto_open_window !== false
export class Halt extends Error { constructor(msg, code = 2) { super(msg); this.code = code } }
export const check=(ok,msg)=>{if(!ok)throw Error(msg)}
const request=async(url,opts={})=>{
 const r=await fetch(url,{...opts,signal:AbortSignal.timeout(35000)})
 if(!r.ok)throw new Halt('本机接口不可用 '+r.status)
 return r.json()
}
async function bit(action,data={}){
 const j=await request(bitApiUrl+'/browser/'+action,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)})
 if(!j.success)throw new Halt('请确认比特客户端已登录，操作失败 '+action)
 return j.data
}
let base,ws,tab,seq=0,lastPath,identity=false,openedProfile=null
const calls=new Map()
export let netTap=null
const tabs=()=>request(base+'/json/list')
const close=async id=>fetch(base+'/json/close/'+id,{signal:AbortSignal.timeout(3000)}).catch(()=>{})
async function call(method,params={}){
 if(ws?.readyState!==1)throw new Halt('连接断开')
 return new Promise((ok,no)=>{
 const id=++seq;const timer=setTimeout(()=>{calls.delete(id);no(new Halt('浏览器响应超时'))},16000)
 calls.set(id,m=>{clearTimeout(timer);if(m.error)no(Error('浏览器操作不可用 '+method));else ok(m.result)})
 ws.send(JSON.stringify({id,method,params}))
 })
}
async function ev(js){
 const r=await call('Runtime.evaluate',{expression:js,returnByValue:true})
 if(r.exceptionDetails)throw Error('页面结构不匹配 '+(r.exceptionDetails.exception?.description||'').split('\n')[0].slice(0,80))
 return r.result.value
}
export const read=async(fn,...args)=>{
 const risk=netTap?.getRiskSignal()
 if(risk)throw new Halt('风控急停：'+risk.reason, EXIT_MANUAL_VERIFY)
 const stateNow=await ev(stateExpr())
 if(stateNow.blocked||!stateNow.match||stateNow.path!==lastPath)throw new Halt('会话、验证或页面已变化，请人工检查')
 if(stateNow.denied)throw Error('页面权限缺失')
 const r=await ev('(()=>{if(!document.body.innerText.split("\\n").some(s=>s.trim()==='+JSON.stringify(name)+')||location.pathname!=='+JSON.stringify(lastPath)+')return {halt:true};return {v:('+fn.toString()+')(...'+JSON.stringify(args)+')}})()')
 if(r?.halt)throw new Halt('店铺或页面变更，停止')
 return r.v
}
function state(){
 const t=document.body?.innerText||''
 return {path:location.pathname,host:location.hostname,match:t.split('\n').some(x=>x.trim()==='__SHOP_NAME__'),size:t.length,
 blocked:/^\/(login|verify|captcha)(\/|$)/.test(location.pathname)||/请完成.{0,8}验证|登录已失效|登录已过期|访问过于频繁|请拖动滑块|请重新登录|访问过于频密|当前账号已被限制/.test(t.slice(0,600)+t.slice(-360)),
 denied:/暂无权限访问|没有权限访问|权限缺失|无权访问/.test(t.slice(-380))}
}
const stateExpr = () => '(' + state.toString().replace('__SHOP_NAME__', name.replace(/\\/g, '\\\\').replace(/'/g, "\\'")) + ')()'
export async function go(path,ready,initial=false){
 const money=path==='/cashier/finance/balance'
 const ad=path==='/goods/report/promotion/overView'
 const url='https://'+(ad?'yingxiao':'mms')+'.pinduoduo.com'+path
 if(!initial){
 if(!identity)throw new Halt('未核对店号')
 const risk=netTap?.getRiskSignal()
 if(risk)throw new Halt('风控急停：'+risk.reason, EXIT_MANUAL_VERIFY)
 if(lastPath){
  const here=await ev(stateExpr())
  if(!here.match||here.blocked||here.path!==lastPath)throw new Halt('原页面状态改变或需人工核验')
 }
 await humanWait(900, 1900)
 const a=await call('Page.navigate',{url})
 if(a.errorText)throw new Halt('页面未加载 '+a.errorText)
 }
 await humanWait(2200, 3400)
 let s
 let relogged = false
 for(let i=0;i<18;i++){
 try{s=await ev(stateExpr())}catch{await delay(450);continue}
 if(s.blocked){
   if(ad && identity){
     // Customer-service sub-accounts lack yingxiao.pinduoduo.com promotion access and get redirected to login;
     // reset lastPath so subsequent mms.pinduoduo.com modules navigate cleanly without false state-change halt.
     lastPath=null
     throw Error('无推广中心权限（客服子账号）')
   }
   if(initial && !relogged && /^\/login/.test(s.path)){
     relogged = true
     const loginRes = await attemptPasswordLogin((fn,...a)=>ev('('+fn.toString()+')(...'+JSON.stringify(a)+')'), 'pdd', _creds)
     if(loginRes.status==='ok'){ await call('Page.navigate',{url}); await delay(2500); continue }
     if(loginRes.status==='auth_failed') throw new Halt(loginRes.message, EXIT_AUTH_FAILED)
     if(loginRes.status==='needs_manual_login') throw new Halt(loginRes.message, EXIT_MANUAL_LOGIN)
     throw new Halt(loginRes.message, EXIT_MANUAL_VERIFY)
   }
   throw new Halt('暂停：需要人工登录、验证或等待平台恢复', EXIT_MANUAL_VERIFY)
 }
 if(s.match&&s.size>25&&[new URL(url).hostname,...(money?['cashier.pinduoduo.com']:[])].includes(s.host)){
 lastPath=s.path
 if(s.denied)throw Error('无页面权限')
 if(!ready||await read(k=>document.body.innerText.includes(k),ready)){await delay(500);return}
 }
 await delay(480)
 }
 if(!s?.match){
   if(ad && identity){lastPath=null;throw Error('无推广中心权限（客服子账号）')}
   throw new Halt('无法核对店名或会话，请检查'+bitSeq+'号窗口')
 }
 throw Error('页面未显示预期栏目 '+ready)
}
export async function connect(){
 const prof = await openBitProfile({ bitApiUrl, bitSeq, bitName, autoOpen })
 openedProfile = prof
 const port = prof.port
 base='http://127.0.0.1:'+Number(port)
 tab=await request(base+'/json/new?'+encodeURIComponent('https://mms.pinduoduo.com/home'),{method:'PUT'})
 ws=new WebSocket(tab.webSocketDebuggerUrl)
 await new Promise((ok,no)=>{ws.onopen=ok;ws.onerror=()=>no(new Halt('比特连接失败'))})
 ws.onmessage=({data})=>{let m=JSON.parse(data);if(m.id&&calls.has(m.id)){calls.get(m.id)(m);calls.delete(m.id)}else if(m.method&&netTap){netTap.onEvent(m.method,m.params)}}
 netTap=new CdpNetworkTap(call)
 await netTap.enable()
 await go('/home','实时数据更新时间',true)
 let actual=''
 // 1. Passively read exact mallId from PDD's own /home XHR (works on sub-accounts, zero extra requests)
 const credNet = netTap?.findLatest('querySimpleCredential', (j) => j?.result?.merchantMainSimpleVO?.mallId || j?.result?.individualMerchantSimpleVO?.mallId)
 const vo = credNet?.json?.result?.merchantMainSimpleVO || credNet?.json?.result?.individualMerchantSimpleVO
 if (vo?.mallId) actual = String(vo.mallId)
 if (!actual) {
  for (const e of (netTap?.list() || []).slice().reverse()) {
   const m = JSON.stringify(e.json || {}).match(/"mall(?:Id|_id)"\s*:\s*"?(\d{4,})"?/)
   if (m) { actual = m[1]; break }
  }
 }
 // 2. Fallback to original QR / popup lookup only if shop_id is strictly required and not captured from network
 if (!actual && shop) {
  await read(()=>document.querySelector('.user-info-bottom .mallTitle')?.click())
  await delay(750)
  const qr=await read(()=>document.querySelector('[class*=qr-code_show] canvas')?.toDataURL()?.split(',')[1])
  actual=qr?vision(qr,true):''
  if(!actual){
   const old=new Set((await tabs()).map(t=>t.id))
   const clicked=await read(()=>{const a=[...document.querySelectorAll('span')].find(x=>x.innerText==='打开网页查看店铺');if(!a)return false;a.click();return true})
   if(clicked){
    for(let i=0;i<10;i++){
     await delay(450)
     for(let t of await tabs()){
      if(old.has(t.id)||t.type!=='page'||(t.openerId&&t.openerId!==tab.id))continue
      let u=new URL(t.url)
      if(!['mobile.yangkeduo.com','mobile.pinduoduo.com'].includes(u.hostname))continue
      const m=decodeURIComponent(decodeURIComponent(t.url)).match(/[?&]mall_id=(\d+)(?:$|[&#])/)
      if(m){actual=m[1];if(t.openerId===tab.id||actual===shop)await close(t.id);break}
     }
     if(actual)break
    }
   }
  }
 }
 if(shop && actual && actual!==shop)throw new Halt('商家主页店号核对未通过')
 identity=true
 console.log('比特'+bitSeq+'号 | '+name+' | 店号 '+(actual||'按店名核对')+' 已核对')
}
export async function finish(){
 if(tab)try{const t=(await tabs()).find(x=>x.id===tab.id);if(t&&['mms.pinduoduo.com','yingxiao.pinduoduo.com','cashier.pinduoduo.com'].includes(new URL(t.url).hostname)&&new URL(t.url).pathname===lastPath)await close(tab.id)}catch{}
 ws?.close()
 await closeBitProfileIfOwned({ bitApiUrl, profile: openedProfile })
}
export function vision(png,qr=false){
 if(!process.env.PDD_VISION)return ''
 let o=spawnSync(process.env.PDD_VISION,qr?['--shop']:[],{input:Buffer.from(png,'base64'),timeout:60000})
 return o.status===0?o.stdout.toString().trim():''
}
export async function scan(rect){
 let {data}=await call('Page.captureScreenshot',{format:'png',captureBeyondViewport:true,clip:{...rect,scale:2}})
 return JSON.parse(vision(data)||'[]')
}
export async function clickText(selector,s){
 check(await read((sel,label)=>{let x=[...document.querySelectorAll(sel)].filter(x=>x.innerText.trim()===label);if(x.length!==1)return false;x[0].click();return true},selector,s),'未找到唯一筛选项 '+s)
 await humanWait(1400, 2400)
}
export async function nextPage(){
 const ok=await read(()=>{
 let x=[...document.querySelectorAll('li[data-testid="beast-core-pagination-next"], li.anq-pagination-next')].find(e=>e.getBoundingClientRect().width)
 if(!x||x.getAttribute('aria-disabled')==='true'||/disabled/i.test(x.className))return false
 x.click();return true})
 if(ok)await humanWait(1900, 3300)
 return ok
}
export async function syncBills(){
 const s=await ev('('+state+')()')
 if(!s.match||s.blocked||s.host!=='cashier.pinduoduo.com'||s.path!=='/main/bills')throw new Halt('未核准对账中心身份或路径')
 lastPath=s.path
 if(s.denied)throw Error('对账页无权限')
}
export async function evidence(rect,label){
 const {writeFileSync,mkdirSync}=await import('node:fs')
 const p=process.env.PDD_STORE+'/商品经营核对'
 mkdirSync(p,{recursive:true})
 const {data}=await call('Page.captureScreenshot',{format:'png',captureBeyondViewport:true,clip:{...rect,scale:1}})
 writeFileSync(p+'/'+label+'.png',Buffer.from(data,'base64'))
}
