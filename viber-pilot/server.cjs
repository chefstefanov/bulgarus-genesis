'use strict';
const http=require('node:http'), {randomBytes,timingSafeEqual}=require('node:crypto');
const mint=()=>randomBytes(32).toString('base64url');
const env=process.env,card=env.CARD_HTML||'',admin=env.ISSUER_SECRET||'';
if(!card.startsWith('<!doctype html>')||admin.length!==64)throw Error('Pilot configuration missing');

const net=require('node:net'),{createHash}=require('node:crypto'),host=env.INVITE_STORE_HOST;
if(!/^red-[a-z0-9]+$/.test(host||''))throw Error('Missing storage host');
const key=(type,v)=>'infinv2:'+type+':'+createHash('sha256').update(v).digest('hex');
function kv(...args){return new Promise((resolve,reject)=>{
  const conn=net.createConnection({host,port:6379});let response='';
  conn.setTimeout(4000);conn.on('timeout',()=>conn.destroy(Error('Store unavailable')));conn.on('error',reject);conn.on('close',()=>reject(Error('Store closed')));
  conn.on('connect',()=>conn.write('*'+args.length+'\r\n'+args.map(a=>'$'+Buffer.byteLength(a)+'\r\n'+a+'\r\n').join('')));
  conn.on('data',d=>{response+=d.toString('utf8');let newline=response.indexOf('\r\n');if(newline<0)return;const first=response.slice(0,newline);if(first[0]===':'){resolve(Number(first.slice(1)));conn.end()}else if(first[0]==='+'){resolve(first.slice(1));conn.end()}else{conn.destroy(Error('Unexpected store response'))}});
})}
const createToken="local n=tonumber(redis.call('GET',KEYS[1]) or '0'); if n>=10 then return 0 end; if not redis.call('SET',KEYS[2],'1','EX','86400','NX') then return 0 end; redis.call('INCR',KEYS[1]); if n==0 then redis.call('EXPIRE',KEYS[1],86400) end; return 1";
const redeemToken="if redis.call('DEL',KEYS[1])~=1 then return 0 end; redis.call('SET',KEYS[2],'1','EX','86400'); return 1";

const page='<!doctype html><html lang="bg"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta property="og:title" content="BULGARUS INFINITUM · Лична покана"><meta name="robots" content="noindex,nofollow"><title>BULGARUS INFINITUM</title><style>body{margin:0;background:#211710;color:#f8ecd5;font:17px/1.5 system-ui,sans-serif}main{max-width:420px;margin:9vh auto;padding:24px}h1{font:2rem Georgia}button{background:#e8c484;color:#211710;border:0;border-radius:8px;min-height:48px;padding:10px 15px;font:inherit;font-weight:bold}button:disabled{opacity:.55}</style><main><p>BULGARUS · INFINITUM</p><h1>Лична покана</h1><p>Тест за една коледна карта. Без акаунт. Активирайте поканата на телефона, на който искате да четете.</p><button id="open" disabled>Отвори картата</button><p id="status" role="status"></p></main><script src="/activation.js" defer></script></html>';
const js = "const b=document.querySelector('#open'),s=document.querySelector('#status'),token=location.hash.slice(1);if(/^[A-Za-z0-9_-]{43}$/.test(token)){b.disabled=false}else{s.textContent='Не е намерена валидна покана.'}b.onclick=async()=>{b.disabled=true;try{const r=await fetch('/redeem',{method:'POST',headers:{'Content-Type':'text/plain'},body:token});if(r.ok){location.replace('/card');return}s.textContent=await r.text();if(r.status===503)b.disabled=false}catch{s.textContent='Връзката прекъсна. Опитайте отново.';b.disabled=false}};";
function send(res,code,body,type='text/plain; charset=utf-8',extra={}){res.writeHead(code,{'Content-Type':type,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','X-Robots-Tag':'noindex, nofollow','X-Frame-Options':'DENY','Referrer-Policy':'no-referrer',...extra});res.end(body)}
function secretIs(got,expect){const a=Buffer.from(got),b=Buffer.from(expect);return a.length===b.length&&timingSafeEqual(a,b)}
async function small(req){let a='';for await(const chunk of req){a+=chunk.toString('utf8');if(a.length>64)return null}return a}
async function current(req){let val=(req.headers.cookie||'').match(/(?:^|;\s*)__Host-infin=([A-Za-z0-9_-]{43})(?:;|$)/)?.[1];return !!val && (await kv('EXISTS',key('session',val)))===1}
http.createServer(async(req,res)=>{try{
const path=req.url.split('?')[0];if(req.method==='GET'){
if(path==='/')return send(res,200,page,'text/html; charset=utf-8');
if(path==='/activation.js')return send(res,200,js,'text/javascript; charset=utf-8');
if(path==='/health')return send(res,200,'ok');
if(path==='/ready')return send(res,(await kv('PING'))==='PONG'?200:503,'browser-pilot-v2');
if(path==='/card')return (await current(req))?send(res,200,card,'text/html; charset=utf-8',{'Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'; base-uri 'none'"}):send(res,403,'Картата изисква активирана покана в този браузър.');
}
if(req.method==='POST'&&path==='/mint'){
if(!secretIs(req.headers.authorization||'','Bearer '+admin))return send(res,404,'Не е намерено.');
const token=mint();if((await kv('EVAL',createToken,'2','infinv2:daily-count',key('code',token)))!==1)return send(res,429,'Тестовите покани са изчерпани.');return send(res,201,token);
}
if(req.method==='POST'&&path==='/redeem'){
if(await current(req))return send(res,200,'ok');
const token=await small(req);
const session=mint();if(typeof token!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(token)||(await kv('EVAL',redeemToken,'2',key('code',token),key('session',session)))!==1)return send(res,403,'Поканата вече е използвана, изтекла или невалидна.');
return send(res,200,'ok','text/plain; charset=utf-8',{'Set-Cookie':'__Host-infin='+session+'; Path=/; Max-Age=86400; Secure; HttpOnly; SameSite=Lax'});
}
send(res,404,'Не е намерено.');
}catch{if(!res.headersSent)send(res,503,'Услугата временно не е достъпна. Опитайте след малко.');else res.end()}
}).listen(Number(env.PORT||10000),'0.0.0.0');