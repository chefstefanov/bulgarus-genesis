'use strict';
const http=require('node:http'), {randomBytes,timingSafeEqual}=require('node:crypto');
const mint=()=>randomBytes(32).toString('base64url');
const env=process.env,card=env.CARD_HTML||'',admin=env.ISSUER_SECRET||'';
if(!card.startsWith('<!doctype html>')||admin.length!==64)throw Error('Pilot configuration missing');
const codes=new Map(),sessions=new Map(),life=86400000;let issued=0;
const page='<!doctype html><html lang="bg"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta property="og:title" content="BULGARUS INFINITUM · Лична покана"><meta name="robots" content="noindex,nofollow"><title>BULGARUS INFINITUM</title><style>body{margin:0;background:#211710;color:#f8ecd5;font:17px/1.5 system-ui,sans-serif}main{max-width:420px;margin:9vh auto;padding:24px}h1{font:2rem Georgia}button{background:#e8c484;color:#211710;border:0;border-radius:8px;min-height:48px;padding:10px 15px;font:inherit;font-weight:bold}button:disabled{opacity:.55}</style><main><p>BULGARUS · INFINITUM</p><h1>Лична покана</h1><p>Тест за една коледна карта. Без акаунт. Активирайте поканата на телефона, на който искате да четете.</p><button id="open" disabled>Отвори картата</button><p id="status" role="status"></p></main><script src="/activation.js" defer></script></html>';
const js = "const b=document.querySelector('#open'),s=document.querySelector('#status'),token=location.hash.slice(1);if(/^[A-Za-z0-9_-]{43}$/.test(token)){b.disabled=false}else{s.textContent='Не е намерена валидна покана.'}b.onclick=async()=>{b.disabled=true;try{const r=await fetch('/redeem',{method:'POST',headers:{'Content-Type':'text/plain'},body:token});if(r.ok){location.replace('/card');return}s.textContent=await r.text()}catch{s.textContent='Връзката прекъсна. Опитайте отново.';b.disabled=false}};";
function send(res,code,body,type='text/plain; charset=utf-8',extra={}){res.writeHead(code,{'Content-Type':type,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','X-Robots-Tag':'noindex, nofollow','X-Frame-Options':'DENY','Referrer-Policy':'no-referrer',...extra});res.end(body)}
function secretIs(got,expect){const a=Buffer.from(got),b=Buffer.from(expect);return a.length===b.length&&timingSafeEqual(a,b)}
async function small(req){let a='';for await(const chunk of req){a+=chunk.toString('utf8');if(a.length>64)return null}return a}
function current(req){let val=(req.headers.cookie||'').match(/(?:^|;\s*)__Host-infin=([A-Za-z0-9_-]{43})(?:;|$)/)?.[1];return (sessions.get(val)||0)>Date.now()}
http.createServer(async(req,res)=>{try{
const path=req.url.split('?')[0];if(req.method==='GET'){
if(path==='/')return send(res,200,page,'text/html; charset=utf-8');
if(path==='/activation.js')return send(res,200,js,'text/javascript; charset=utf-8');
if(path==='/health')return send(res,200,'ok');
if(path==='/card')return current(req)?send(res,200,card,'text/html; charset=utf-8',{'Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'; base-uri 'none'"}):send(res,403,'Картата изисква активирана покана в този браузър.');
}
if(req.method==='POST'&&path==='/mint'){
if(!secretIs(req.headers.authorization||'','Bearer '+admin))return send(res,404,'Не е намерено.');
if(issued>=3)return send(res,429,'Тестовите покани са изчерпани.');
const token=mint();issued++;codes.set(token,Date.now()+life);return send(res,201,token);
}
if(req.method==='POST'&&path==='/redeem'){
if(current(req))return send(res,200,'ok');
const token=await small(req);
if(typeof token!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(token)||(codes.get(token)||0)<Date.now())return send(res,403,'Поканата вече е използвана, изтекла или невалидна.');
codes.delete(token);const session=mint();sessions.set(session,Date.now()+life);
return send(res,200,'ok','text/plain; charset=utf-8',{'Set-Cookie':'__Host-infin='+session+'; Path=/; Max-Age=86400; Secure; HttpOnly; SameSite=Lax'});
}
send(res,404,'Не е намерено.');
}catch{if(!res.headersSent)send(res,400,'Невалидна заявка.');else res.end()}
}).listen(Number(env.PORT||10000),'0.0.0.0');