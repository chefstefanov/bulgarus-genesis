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
  const s=mint();
  const legacy=secretIs(hash,cfg.hash)||secretIs(hash,demoTestHashes[role]||'');
  const accepted=legacy?await kv('EVAL',demoRedeem,'2',demoKey('used',role,token),demoKey('session',role,s),String(ttl)):await kv('EVAL',claimIssuedLua,'2',issuedKey(role,token),demoKey('session',role,s),String(ttl));
  if(accepted!==1)return send(res,403,'Поканата вече е използвана, изтекла или невалидна.');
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


/* Owner-only distribution portal, separate from recipient activation. */
const ownerHash=env.DEMO_OWNER_HASH||'';
const ownerKey=s=>'infin-owner-v1:'+createHash('sha256').update(s).digest('hex');
const ownerCookie=req=>(req.headers.cookie||'').match(/(?:^|;\s*)__Host-infin-owner=([A-Za-z0-9_-]{43})(?:;|$)/)?.[1]||'';
const ownerActive=async req=>!!ownerCookie(req)&&demoTTL()>0&&(await kv('EXISTS',ownerKey(ownerCookie(req))))===1;
const issuedKey=(role,t)=>'infinv3:'+role+':issued:'+createHash('sha256').update(t).digest('hex');
const issueLua="local n=tonumber(redis.call('GET',KEYS[1]) or '0'); if n>=30 then return 0 end; if not redis.call('SET',KEYS[2],'1','EX',ARGV[1],'NX') then return 0 end; redis.call('INCR',KEYS[1]); if n==0 then redis.call('EXPIRE',KEYS[1],86400) end; return 1";
const claimIssuedLua="if redis.call('DEL',KEYS[1])~=1 then return 0 end; redis.call('SET',KEYS[2],'1','EX',ARGV[1]); return 1";
const ownerCsp={'Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"};
const ownerStyle="*{box-sizing:border-box}body{margin:0;background:#211710;color:#f8ecd5;font:16px/1.5 system-ui,sans-serif}main{max-width:780px;padding:16px;margin:auto}h1,h2,h3{font-family:Georgia,serif;color:#e8c484;font-weight:normal}h1{font-size:clamp(32px,8vw,52px);margin:8px 0}.brand{letter-spacing:.18em;color:#e8c484;font-size:12px}.head,section{border:1px solid #9b723d;background:#302219;border-radius:20px;padding:20px;margin:12px 0}.head{text-align:center;background:radial-gradient(ellipse at 50% 35%,#634723,#211710 70%)}.sig{font:40px Georgia,serif;letter-spacing:.04em;color:#e8c484}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:12px}.grid section{margin:0}.button,button{display:inline-block;min-height:44px;padding:11px 14px;background:#e8c484;color:#211710;border:0;border-radius:9px;font:inherit;font-weight:700;cursor:pointer;text-decoration:none;text-align:center}.secondary{background:#302219;color:#f5d69f;border:1px solid #a68a62}button:disabled{opacity:.5}input{width:100%;padding:10px;font:inherit;background:#211710;color:#f8ecd5;border:1px solid #80613d;border-radius:8px}a{color:#e8c484}.muted,small{color:#cdb89d;font-size:13px}.actions{display:flex;flex-wrap:wrap;gap:8px}.record{border-top:1px solid #80613d;padding:12px 0;display:flex;gap:10px;align-items:center}.record svg{width:72px;flex:none}.tag{border:1px solid #80613d;border-radius:20px;padding:4px 9px;color:#e8c484;font-size:12px}.notice{border-left:3px solid #e8c484;padding-left:12px}[hidden]{display:none!important}button:focus-visible,a:focus-visible,input:focus-visible{outline:2px solid white}";
const escapeHtml=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function indexRows(){
 try {const raw=demoV3.client.html.match(/const R=(\[\[[\s\S]*?\]\]);/)[1];const rows=JSON.parse(raw);if(rows.length!==15||new Set(rows.map(r=>r[0])).size!==15||new Set(rows.map(r=>r[1])).size!==15)return [];return rows.map(r=>r.slice(0,3))}catch{return []}
}
function sigilDraft(code){return '<svg viewBox="0 0 120 100" aria-hidden="true"><g fill="none" stroke="#ad8050"><circle cx="60" cy="50" r="44"/><circle cx="60" cy="50" r="36" opacity=".6"/><path d="M5 50 Q60 10 115 50 Q60 90 5 50" opacity=".55"/></g><text x="60" y="58" font-family="serif" text-anchor="middle" fill="#eac47f" font-size="25">'+escapeHtml(code)+'</text></svg>'}
function ownerLoginPage(){return '<!doctype html><html lang="bg"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>BULGARUS INFINITUM · Собственик</title><style>'+ownerStyle+'</style><main><div class="head"><div class="brand">BULGARUS GENESIS ∞</div><div class="sig">ⰀⰕⰎ</div><h1>INFINITUM</h1><p>Собственически портал</p></div><section><p>Личен вход на собственика. Не препращайте този адрес.</p><button id="login" disabled>Отвори портала</button><p id="status" role="status"></p></section></main><script>const b=document.querySelector("#login"),s=document.querySelector("#status"),t=location.hash.slice(1);b.disabled=!/^[A-Za-z0-9_-]{43}$/.test(t);if(b.disabled)s.textContent="Необходим е личният линк.";b.onclick=async()=>{b.disabled=true;try{const r=await fetch("/owner/login",{method:"POST",body:t});if(r.ok)location.replace("/owner");else{s.textContent=await r.text();b.disabled=false}}catch{s.textContent="Връзката прекъсна.";b.disabled=false}};</script></html>'}
function ownerPage(){
 const index=indexRows().map(r=>'<div class="record" data-recipe>'+sigilDraft(r[1])+'<div><b>'+escapeHtml(r[2])+'</b><br><span class="tag">'+escapeHtml(r[1])+'</span><small> · XMAS-2026-'+escapeHtml(r[0])+'</small></div></div>').join('');
 return '<!doctype html><html lang="bg"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>BULGARUS INFINITUM · Портал</title><style>'+ownerStyle+'</style><main><div class="head"><div class="brand">BULGARUS GENESIS ∞</div><div class="sig">ⰀⰕⰎ</div><h1>INFINITUM</h1><p>Кулинарен Атлас · Управление на карти</p><span class="tag">Собственик · временен пилот</span></div><section class="notice"><b>Твоят преглед не използва поканите.</b><p class="muted">Издавай отделен линк за всеки получател. Не се извършват плащания или автоматично изпращане. Поканите са лични; активирай само на телефона на получателя.</p></section><div class="grid">'+['client','partner'].map(role=>'<section><div class="sig">'+(role==='client'?'ⰓⰅⰜ':'ⰒⰀⰓ')+'</div><h2>'+(role==='client'?'Клиентска карта':'Партньорска карта')+'</h2><p>'+(role==='client'?'15 рецепти, снимки, калкулации, списък за покупки, гост-готвач.':'15 рецепти, партньорски проценти и лицензионни пакети.')+'</p><div class="actions"><a class="button secondary" href="/owner/preview/'+role+'">Преглед</a><button data-issue="'+role+'">Нова покана</button></div><div id="invite-'+role+'" hidden><p><input readonly aria-label="Личен линк" id="url-'+role+'"></p><div class="actions"><button data-copy="'+role+'">Копирай</button><a class="button" id="viber-'+role+'" href="#">Viber</a><button class="secondary" data-share="'+role+'">Сподели</button></div></div></section>').join('')+'</div><p id="status" role="status" aria-live="polite"></p><section><h2>ⰓⰅⰜ · Индекс на изданието</h2><p>15 рецепти. Търси по име, кратък глаголически код или постоянен ID на изданието.</p><input id="search" placeholder="Търсене на рецепта или сигил" aria-label="Търси"><div>'+index+'</div><small>Това са работни знаци от съществуващите карти, не окончателните калиграфски лигатури.</small></section><section><h2>Функции на бъдещия GENESIS</h2><p>ADAPTIVA · лични профили и алергени<br>CULINA MARKET · менюта и доставки<br>DARZALAS · домашна осигуреност и официални препоръки<br>INFINITUM · общ Атлас и платени лицензи</p><span class="tag">Спецификация · не са внедрени в пилота</span></section><button id="logout" class="secondary">Изход от портала</button><p class="muted">Пилот до 26.12.2026 г. 00:00 ч. Българско време. Безплатното хранилище не гарантира постоянство при рестарт. Авторско демо, не официално издание на Zepter.</p></main><script>'+"const $=id=>document.getElementById(id);const msg=$('status');let issued={};function shareText(role){return 'BULGARUS INFINITUM · '+(role==='client'?'Коледно меню':'Партньорска карта')+'\\n'+issued[role]}async function request(path,body){const r=await fetch(path,{method:'POST',headers:{'Content-Type':'text/plain'},body});const s=await r.text();if(!r.ok)throw Error(s);return s}for(const b of document.querySelectorAll('[data-issue]'))b.onclick=async()=>{const role=b.dataset.issue;b.disabled=true;try{const token=await request('/owner/issue',role);if(!/^[A-Za-z0-9_-]{43}$/.test(token))throw Error('Невалидна покана');issued[role]=location.origin+'/demo/'+role+'#'+token;$('url-'+role).value=issued[role];$('invite-'+role).hidden=false;$('viber-'+role).href='viber://forward?text='+encodeURIComponent(shareText(role));msg.textContent='Издадена е нова лична покана. Избери получател във Viber.'}catch(e){msg.textContent=e.message}finally{b.disabled=false}};for(const b of document.querySelectorAll('[data-copy]'))b.onclick=async()=>{const role=b.dataset.copy;try{await navigator.clipboard.writeText(shareText(role));msg.textContent='Копирано за изпращане.'}catch{$('url-'+role).focus();$('url-'+role).select();msg.textContent='Копирай маркирания линк.'}};for(const b of document.querySelectorAll('[data-share]'))b.onclick=async()=>{const role=b.dataset.share;if(navigator.share){try{await navigator.share({text:shareText(role)})}catch{}}else{$('url-'+role).focus();$('url-'+role).select()}};$('logout').onclick=async()=>{try{await request('/owner/logout','');location.replace('/owner')}catch(e){msg.textContent=e.message}};const search=$('search');search.oninput=()=>{const q=search.value.toLowerCase();for(const el of document.querySelectorAll('[data-recipe]'))el.hidden=!el.textContent.toLowerCase().includes(q)};"+'</script></html>'
}
async function ownerRoute(req,res,path){
 if(demoTTL()<=0)return send(res,410,'Пилотът е приключил.');
 if(req.method==='GET'&&path==='/owner')return send(res,200,(await ownerActive(req))?ownerPage():ownerLoginPage(),'text/html; charset=utf-8',ownerCsp);
 if(req.method==='POST'&&path==='/owner/login'){
  const t=await small(req);
  if(!/^[a-f0-9]{64}$/.test(ownerHash)||typeof t!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(t)||!secretIs(createHash('sha256').update(t).digest('hex'),ownerHash))return send(res,403,'Невалиден личен линк.');
  const s=mint(),ttl=Math.min(demoTTL(),86400);
  await kv('SET',ownerKey(s),'1','EX',String(ttl));
  return send(res,200,'ok','text/plain; charset=utf-8',{'Set-Cookie':'__Host-infin-owner='+s+'; Path=/; Max-Age='+ttl+'; Secure; HttpOnly; SameSite=Strict'});
 }
 if(!(await ownerActive(req)))return send(res,403,'Необходим е собственически вход.');
 const role=path.match(/^\/owner\/preview\/(client|partner)$/)?.[1];
 if(req.method==='GET'&&role){
  const cfg=demoV3[role];if(!cfg.valid)return send(res,503,'Картата не е достъпна.');
  const back='<div style="background:#211710;color:#e8c484;padding:12px;text-align:center">СОБСТВЕНИЧЕСКИ ПРЕГЛЕД · без активиране на покана · <a style="color:#e8c484" href="/owner">Към портала</a></div>';
  return send(res,200,cfg.html.replace(/<body([^>]*)>/i,(_,a)=>'<body'+a+'>'+back),'text/html; charset=utf-8',ownerCsp);
 }
 if(req.method==='POST'&&path==='/owner/issue'){
  const role=await small(req);if(!['client','partner'].includes(role)||!demoV3[role].valid)return send(res,400,'Невалидна карта.');
  const t=mint();const n=await kv('EVAL',issueLua,'2','infin-owner:daily-issue',issuedKey(role,t),String(demoTTL()));
  return n===1?send(res,201,t):send(res,429,'Дневният тестов лимит е достигнат.');
 }
 if(req.method==='POST'&&path==='/owner/logout'){
  await kv('DEL',ownerKey(ownerCookie(req)));return send(res,200,'ok','text/plain; charset=utf-8',{'Set-Cookie':'__Host-infin-owner=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Strict'});
 }
 return send(res,404,'Не е намерено.');
}

http.createServer(async(req,res)=>{try{
const path=req.url.split('?')[0];
if(path==='/owner'||path.startsWith('/owner/'))return await ownerRoute(req,res,path);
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