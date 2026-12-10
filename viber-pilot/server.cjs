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

/* Temporary role-separated demonstration. Recipe HTML and invite hashes are private
   environment variables, never committed to the public source repository. */
const demoV3={};
for(const role of ['client','partner']){
 const prefix='DEMO_V3_'+role.toUpperCase()+'_';
 const n=Number(env[prefix+'N']||0);
 const parts=Array.from({length:Number.isInteger(n)&&n>0&&n<=50?n:0},(_,i)=>env[prefix+'HTML_'+i]||'');
 const html=parts.join('');
 demoV3[role]={html,hash:env[prefix+'HASH']||'',valid:parts.length===n&&parts.every(Boolean)&&/^<!doctype html>/i.test(html)&&html.includes('</html>')&&((html.match(/data:image\/webp;base64,/g)||[]).length===15)&&(/^[a-f0-9]{64}$/.test(env[prefix+'HASH']||''))&&(role!=='client'||!/partnerRender|partnerDiscount|partnerQty/.test(html))};
}
const demoDeadline=Date.parse(env.DEMO_V3_EXPIRES||'');
const demoTTL=()=>Math.floor((demoDeadline-Date.now())/1000);
const demoKey=(type,role,v)=>'infinv3:'+role+':'+type+':'+createHash('sha256').update(v).digest('hex');
const demoRedeem="if redis.call('SET',KEYS[1],'used','EX',ARGV[1],'NX')==false then return 0 end; redis.call('SET',KEYS[2],'1','EX',ARGV[1]); return 1";
const demoTestHashes={};
let demoChecks={status:'starting'};
function demoCookie(role){return '__Host-infin-'+role}
function demoSessionValue(req,role){const name=demoCookie(role);return (req.headers.cookie||'').split(';').map(s=>s.trim()).find(s=>s.startsWith(name+'='))?.slice(name.length+1)||''}
async function demoSession(req,role){
 const s=demoSessionValue(req,role);
 return /^[A-Za-z0-9_-]{43}$/.test(s)&&demoTTL()>0&&(await kv('EXISTS',demoKey('session',role,s)))===1?s:null;
}
function demoLanding(role){
 const name=role==='client'?'Клиентска карта':'Карта за представител';
 return '<!doctype html><html lang="bg"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta property="og:title" content="BULGARUS INFINITUM · '+name+'"><meta property="og:description" content="Коледно демонстрационно издание. Лична покана."><meta name="robots" content="noindex,nofollow"><title>BULGARUS INFINITUM · '+name+'</title><style>body{margin:0;background:#211710;color:#f8ecd5;font:17px/1.5 system-ui,sans-serif}main{max-width:440px;margin:6vh auto;padding:24px}h1{font:2rem Georgia;color:#e8c484}button{background:#e8c484;color:#211710;border:0;border-radius:8px;width:100%;min-height:48px;padding:12px;font:inherit;font-weight:bold}button:disabled{opacity:.55}small{display:block;color:#cfbaa0;margin-top:18px}</style><main><p>BULGARUS · INFINITUM ∞</p><h1>'+name+'</h1><p>Коледно демонстрационно издание с авторски рецептурни карти. Без регистрация и абонамент.</p><p>Отворете на телефона, на който искате да ползвате личната покана.</p><button id="open" disabled>Отвори картата</button><p id="status" role="status"></p><small>Демонстрационен прототип на BULGARUS, не официално издание на Zepter. Достъпът е ограничен до срока на пилота.</small></main><script src="/demo/activate.js" defer></script></html>';
}
const demoActivation="const b=document.querySelector('#open'),s=document.querySelector('#status'),token=location.hash.slice(1),base=location.pathname.replace(/\\/$/,'');if(/^[A-Za-z0-9_-]{43}$/.test(token)){b.disabled=false}else{s.textContent='Не е намерена валидна покана.'}b.onclick=async()=>{b.disabled=true;try{const r=await fetch(base+'/open',{method:'POST',headers:{'Content-Type':'text/plain'},body:token});if(r.ok){location.replace(base+'/card');return}s.textContent=await r.text();if(r.status===503)b.disabled=false}catch{s.textContent='Връзката прекъсна. Опитайте отново.';b.disabled=false}};";
function demoStamped(role,s){
 const label=role==='client'?'КЛИЕНТСКА КАРТА':'КАРТА ЗА ПРЕДСТАВИТЕЛ';
 const stamp=createHash('sha256').update(s).digest('hex').slice(0,10).toUpperCase();
 const bar='<div style="background:#211710;color:#e8c484;padding:9px 14px;text-align:center;border-bottom:1px solid #80613d;font:13px/1.4 system-ui,sans-serif">BULGARUS · '+label+' · ДЕМО · '+stamp+'<br>Ориентировъчни цени и условия; не се извършват покупки или плащания.</div><div aria-hidden="true" style="position:fixed;right:5px;top:3px;z-index:9999;pointer-events:none;color:#f8ecd5;background:#211710;opacity:.65;font:10px system-ui,sans-serif;padding:2px">BULGARUS '+stamp+'</div>';
 return demoV3[role].html.replace(/<body([^>]*)>/i,(_,attrs)=>'<body'+attrs+'>'+bar);
}
async function demoRoute(req,res,path){
 if(req.method==='GET'&&path==='/demo/activate.js')return send(res,200,demoActivation,'text/javascript; charset=utf-8');
 if(req.method==='GET'&&path==='/demo/status'){
  const ready=demoV3.client.valid&&demoV3.partner.valid&&demoTTL()>0&&(await kv('PING'))==='PONG';
  return send(res,ready&&demoChecks.status==='pass'?200:503,JSON.stringify({version:'demo-v3',configured:ready,checks:demoChecks,clientImages:demoV3.client.valid?15:0,partnerImages:demoV3.partner.valid?15:0,expires:env.DEMO_V3_EXPIRES||null}),'application/json; charset=utf-8');
 }
 const m=path.match(/^\/demo\/(client|partner)(?:\/(open|card))?\/?$/);
 if(!m)return send(res,404,'Не е намерено.');
 const role=m[1],action=m[2]||'',cfg=demoV3[role],ttl=demoTTL();
 if(!cfg.valid||!Number.isFinite(ttl))return send(res,503,'Демонстрационната карта все още не е достъпна.');
 if(ttl<=0)return send(res,410,'Срокът на демонстрационния достъп е изтекъл.');
 if(req.method==='GET'&&action===''){
  if(await demoSession(req,role))return send(res,303,'','text/plain; charset=utf-8',{Location:'/demo/'+role+'/card'});
  return send(res,200,demoLanding(role),'text/html; charset=utf-8');
 }
 if(req.method==='GET'&&action==='card'){
  const s=await demoSession(req,role);
  if(!s)return send(res,403,'Картата изисква активирана покана в този браузър.');
  return send(res,200,demoStamped(role,s),'text/html; charset=utf-8',{'Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"});
 }
 if(req.method==='POST'&&action==='open'){
  if(await demoSession(req,role))return send(res,200,'ok');
  const token=await small(req);
  if(typeof token!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(token))return send(res,403,'Невалидна покана.');
  const hash=createHash('sha256').update(token).digest('hex');
  if(!secretIs(hash,cfg.hash)&&!secretIs(hash,demoTestHashes[role]||''))return send(res,403,'Невалидна покана.');
  const s=mint();
  if((await kv('EVAL',demoRedeem,'2',demoKey('used',role,token),demoKey('session',role,s),String(ttl)))!==1)return send(res,403,'Поканата вече е използвана или е изтекла.');
  return send(res,200,'ok','text/plain; charset=utf-8',{'Set-Cookie':demoCookie(role)+'='+s+'; Path=/; Max-Age='+ttl+'; Secure; HttpOnly; SameSite=Lax'});
 }
 return send(res,405,'Методът не е разрешен.');
}
async function runDemoChecks(port){
 if(!demoV3.client.valid||!demoV3.partner.valid||demoTTL()<=0){demoChecks={status:'not-configured'};return}
 const checks={};const base='http://127.0.0.1:'+port;const tokens={client:mint(),partner:mint()};
 const sessions={};
 for(const role of ['client','partner'])demoTestHashes[role]=createHash('sha256').update(tokens[role]).digest('hex');
 try{
  for(const role of ['client','partner']){
   const p=base+'/demo/'+role;
   const preview=await fetch(p);const previewText=await preview.text();
   checks[role+'_preview']=preview.status===200&&!previewText.includes('data:image/webp;base64,');
   checks[role+'_locked']=(await fetch(p+'/card')).status===403;
   const other=role==='client'?'partner':'client';
   const wrong=await fetch(p+'/open',{method:'POST',body:tokens[other]});
   checks[role+'_wrong_role']=wrong.status===403;
   const claim=await fetch(p+'/open',{method:'POST',body:tokens[role]});
   const cookie=claim.headers.get('set-cookie')||'';
   sessions[role]=cookie.split(';')[0];
   checks[role+'_activation']=claim.status===200&&cookie.includes('Secure')&&cookie.includes('HttpOnly');
   const card=await fetch(p+'/card',{headers:{cookie:sessions[role]}});
   const cardText=await card.text();
   checks[role+'_content']=card.status===200&&(cardText.match(/data:image\/webp;base64,/g)||[]).length===15&&(role==='partner'?/partnerRender/.test(cardText):!/partnerRender|partnerDiscount|partnerQty/.test(cardText));
   checks[role+'_replay']=(await fetch(p+'/open',{method:'POST',body:tokens[role]})).status===403;
   checks[role+'_reopen']=(await fetch(p+'/card',{headers:{cookie:sessions[role]}})).status===200;
   checks[role+'_isolated']=(await fetch(base+'/demo/'+other+'/card',{headers:{cookie:sessions[role]}})).status===403;
  }
  demoChecks={status:Object.values(checks).every(Boolean)?'pass':'fail',...checks};
 }catch(e){demoChecks={status:'fail',...checks,error:'self-check failed'}}
 finally{
  for(const role of ['client','partner']){
   delete demoTestHashes[role];
   try{const s=sessions[role]?.split('=')[1];if(s)await kv('DEL',demoKey('session',role,s));await kv('DEL',demoKey('used',role,tokens[role]))}catch{}
  }
 }
}

http.createServer(async(req,res)=>{try{
const path=req.url.split('?')[0];
if(path.startsWith('/demo/'))return await demoRoute(req,res,path);if(req.method==='GET'){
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
}).listen(Number(env.PORT||10000),'0.0.0.0',()=>{runDemoChecks(Number(env.PORT||10000)).catch(()=>{demoChecks={status:'fail'}})});