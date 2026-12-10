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

/* SIGIL CODEX: original stroke interpretations of round Glagolitic letters.
   Stable recipe codes remain in the private source cards. No external font is
   needed by a recipient. These are authorial vector compositions, not antique
   artefacts or a claim of historically attested ligatures. */
const roundGlyphs=Object.freeze({
'Ⰰ':'M0 -31 V31 M-26 8 V-3 H26 V8',
'Ⰱ':'M-24 -29 V27 H24 V34 M-24 2 H24 M-7 -29 V2 M10 -29 V2 M24 -29 V2',
'Ⰳ':'M-22 26 L3 -16 C14 -36 -13 -39 -16 -22 C-19 -9 -5 -5 1 -16 M-10 15 C0 1 19 -6 22 9 C29 26 11 31 5 17 C1 9 6 3 12 0',
'Ⰵ':'M-20 -21 Q-2 -39 15 -18 Q34 6 13 24 Q-4 39 -20 20 M-22 -3 H28',
'Ⰹ':'M0 30 V-3 M-1 -3 C-12 -3 -20 -10 -20 -21 C-20 -39 -38 -30 -31 -14 C-27 -4 -16 -10 -19 -23 M1 -3 C12 -3 20 -10 20 -21 C20 -39 38 -30 31 -14 C27 -4 16 -10 19 -23 M-20 -31 H20',
'Ⰽ':'M-19 -31 V-7 H22 M-22 15 H22 M-19 15 V31 M18 -7 V15',
'Ⰾ':'M-25 16 C-40 16 -38 -8 -25 -8 C-7 -8 -8 19 -25 16 M-12 -8 V-19 C-12 -42 12 -42 12 -19 V-8 M-12 -8 H25 C40 -8 40 16 25 16 C8 16 8 -8 25 -8',
'Ⰿ':'M-31 -28 H31 M-14 -28 C-28 -37 -40 -18 -27 -10 C-17 -4 -10 -15 -14 -28 M-1 -28 V14 M-1 -4 C-18 -9 -27 13 -15 25 C-5 35 1 18 -1 4 M1 -4 C18 -9 27 13 15 25 C5 35 -1 18 1 4 M14 -28 C28 -37 40 -18 27 -10 C17 -4 10 -15 14 -28',
'Ⱁ':'M7 0 C-9 -4 -24 -15 -17 -28 C-7 -45 16 -31 17 -16 V16 C17 34 -7 45 -17 28 C-24 15 -9 4 7 0 M17 -17 Q23 0 17 17',
'Ⱂ':'M-28 1 H-9 M-9 31 V-29 H16 C38 -29 34 -1 20 -1 C8 -1 7 -20 16 -29',
'Ⱃ':'M-20 -32 V29 H0 C31 29 32 -9 8 -9 C-8 -9 -20 6 -20 15',
'Ⱄ':'M-15 29 H15 L0 -10 Z M0 6 C-39 6 -39 -34 0 -34 C39 -34 39 6 0 6',
'Ⱅ':'M-21 -23 H21 C42 -23 34 12 21 9 C8 7 6 -20 21 -23 M-21 -23 C-42 -23 -34 12 -21 9 C-8 7 -6 -20 -21 -23',
'Ⱆ':'M-10 0 C-31 -2 -39 -26 -23 -31 C-5 -37 4 -14 -10 0 C-31 2 -39 26 -23 31 C-5 37 4 14 -10 0 M10 0 C31 -2 39 -26 23 -31 C5 -37 -4 -14 10 0 C31 2 39 26 23 31 C5 37 -4 14 10 0 H33',
'Ⱌ':'M-21 -26 C-38 -31 -39 -5 -24 -1 C-13 3 -8 -8 -12 -23 M-14 -25 L-3 31 Q18 3 26 -29',
'Ⱍ':'M-15 -27 L-29 1 H29 L15 -27 M-21 -11 H21 M0 -10 L-11 13 C-26 34 26 34 11 13 L0 -10',
'Ⱎ':'M-27 -24 V20 H27 V-24 M0 -24 V20'
});
const roleCode=role=>role==='client'?'ⰍⰎⰉ':'ⰒⰀⰓ';
function codexSigil(code,klass='',compact=false){
 const letters=Array.from(code);if(letters.length!==3||letters.some(x=>!roundGlyphs[x]))throw Error('Missing Glagolitic stroke');
 const seed=letters.reduce((v,ch)=>v*31+ch.codePointAt(0),11)>>>0;
 const sway=seed%9-4;
 const shapes=[
 [letters[0],53,61+sway,.73,-12],
 [letters[1],90,70,1.16,0],
 [letters[2],127,79-sway,.73,12]
 ];
 const ink=shapes.map(([c,x,y,s,a])=>'<g transform="translate('+x+' '+y+') rotate('+a+') scale('+s+')"><path d="'+roundGlyphs[c]+'"/></g>').join('');
 const ornament='<g fill="none" stroke="#ac8050" stroke-width=".7" opacity=".8"><circle cx="90" cy="70" r="63"/><circle cx="90" cy="70" r="57"/><path d="M7 70 Q42 29 90 12 Q138 29 173 70 Q138 111 90 128 Q42 111 7 70"/></g>';
 const flourish='<path d="M22 86 C36 116 65 117 90 91 C115 65 145 22 160 55 M20 55 C38 21 65 26 90 51 C116 80 141 113 160 86" stroke-width="1.7" opacity=".72"/>';
 return '<svg class="'+klass+'" viewBox="0 0 180 140" role="img" aria-label="Авторски монограм BULGARUS" xmlns="http://www.w3.org/2000/svg"'+(compact?' style="width:136px;max-width:100%;height:auto;display:block;margin:10px auto"':'')+'>'+ornament+'<g fill="none" stroke="#8c5c2d" stroke-width="5.6" stroke-linecap="round" stroke-linejoin="round" opacity=".42" transform="translate(0 1.5)">'+ink+'</g><g fill="none" stroke="#eac47f" stroke-width="3.3" stroke-linecap="round" stroke-linejoin="round">'+ink+flourish+'</g><g fill="#eac47f"><circle cx="90" cy="7" r="1.8"/><circle cx="90" cy="133" r="1.8"/><circle cx="7" cy="70" r="1.8"/><circle cx="173" cy="70" r="1.8"/></g></svg>';
}
function codexDivider(code){
 return '<svg viewBox="0 0 250 45" aria-hidden="true" style="width:220px;max-width:100%;height:auto"><g stroke="#c7a061" fill="none" stroke-width="1.5" stroke-linecap="round"><path d="M5 22 Q30 5 55 22 Q79 39 104 22 M146 22 Q171 5 195 22 Q220 39 245 22 M12 22 H103 M147 22 H238"/><g transform="translate(125 22) scale(.5)"><path d="'+roundGlyphs[Array.from(code)[1]]+'"/></g></g><g fill="#c7a061"><circle cx="20" cy="22" r="2"/><circle cx="230" cy="22" r="2"/></g></svg>';
}
const codexCache={};

function equipmentUpgrade(h){
 const tag="<p class=\"tag\">'+tool+'</p>";
 if(!h.includes(tag))throw Error("Equipment capsule anchor missing");
 h=h.replace(tag,()=>"<p class=\"tag equipmentTag\">'+selectedEquipment(id,tool)+'</p>'+syncroChoiceMarkup(id)+'");
 const anchor="function render(){";
 if(!h.includes(anchor))throw Error("Render anchor missing");
 h=h.replace(anchor,()=>"\nconst SYNCRO_OPTIONS={\"11\":{\"stage\":\"Омекване на нарязани моркови\",\"regular\":\"12–20 мин (за зеленчуковата гарнитура)\",\"fast\":\"4–6 мин (нарязани моркови)\",\"normal\":\"Griller; касерола 3–4 л с обикновен капак\",\"pressure\":\"Съвместим Masterpiece + Syncro-Clik за морковите; Griller; касерола\",\"method\":\"Ускори само омекването на нарязаните моркови в достатъчно течност. Шалотът, глазурата и редукцията се довършват без налягане. Провери мекотата, без да разкашкваш зеленчуците.\"},\"14\":{\"stage\":\"Поширане на круши\",\"regular\":\"20–35 мин\",\"fast\":\"3–6 мин\",\"normal\":\"Masterpiece 5–7 л с обикновен капак; ArtMix Pro студена кана\",\"pressure\":\"Съвместим Masterpiece + Syncro-Clik; ArtMix Pro студена кана\",\"method\":\"Ръководството дава ориентир за круши, не за тази авторска винена рецептура. За първа проба предпочети достатъчно водна течност според инструкцията и започни с по-ниската граница; не използвай концентриран сироп като единствена течност. След спадане на налягането провери формата и мекотата; сиропа редуцирай отделно. Кремът остава по основния метод.\"},\"02\":{\"stage\":\"Варене на предварително накиснат боб\",\"regular\":\"60–90 мин\",\"fast\":\"15–20 мин\",\"normal\":\"Masterpiece 5 л с обикновен капак; Griller; ArtMix Pro студена кана\",\"pressure\":\"Съвместим Masterpiece + Syncro-Clik; Griller; ArtMix Pro студена кана\",\"method\":\"След накисване смени водата. Вари боба в съвместим съд с достатъчно прясна вода според ръководството; ориентирът е за накиснат боб. Напълни най-много до половината. След пълно спадане на налягането провери мекотата, при нужда довари без налягане. Продължи с останалите стъпки на разядката.\"},\"04\":{\"stage\":\"Варене на боба за плънката\",\"regular\":\"60–90 мин (ориентир за накиснат боб)\",\"fast\":\"15–20 мин\",\"normal\":\"Masterpiece 5 л с обикновен капак; касерола 4 л\",\"pressure\":\"Съвместим Masterpiece + Syncro-Clik за боба; касерола за чушките\",\"method\":\"Ускори само варенето на накиснатия боб в прясна вода, до половината от обема на съда. Провери мекотата след пълно спадане на налягането. Напълни чушките и ги довърши по основната технология (25–35 мин под обикновен капак).\"},\"05\":{\"stage\":\"Термична обработка на цвеклото\",\"regular\":\"30–50 мин на пара\",\"fast\":\"15–25 мин\",\"normal\":\"Masterpiece + парна кошница и обикновен капак; VacSy по желание\",\"pressure\":\"Съвместим Masterpiece + Syncro-Clik; VacSy по желание\",\"method\":\"Вместо обикновена пара свари цвеклото със съвместим съд и достатъчно вода според инструкцията. Не монтирай произволна парна приставка под налягане. Провери мекотата след безопасно отваряне; охлади и продължи със салатата.\"},\"07\":{\"stage\":\"Предварително накиснати сушени плодове\",\"regular\":\"25–35 мин (къкрене на ошава)\",\"fast\":\"4–5 мин (само накиснатите сушени плодове)\",\"normal\":\"Masterpiece 4–5 л с обикновен капак\",\"pressure\":\"Съвместим Masterpiece + Syncro-Clik\",\"method\":\"Ориентирът се отнася до цели предварително накиснати сушени плодове. Дюлята и подправките довърши отделно без налягане според мекотата. Не приемай 4–5 мин за време на цялата рецепта.\"},\"09\":{\"stage\":\"Задушаване на пуешкия бут\",\"regular\":\"60–100 мин\",\"fast\":\"25–35 мин\",\"normal\":\"Griller; Masterpiece 7–9 л с обикновен капак; термометър\",\"pressure\":\"Griller; съвместим Masterpiece + Syncro-Clik за бута; отделна касерола за филето; термометър\",\"method\":\"След запечатване на Griller обработи бута отделно с достатъчно бульон. Избери съвместим съд и раздели на партиди при нужда. След спадане на налягането измери поне 74°C в центъра и провери крехкостта; при нужда довърши. Филето остава по основния метод (25–45 мин, поне 74°C в центъра).\"}};\nconst syncroSelections=Object.create(null);\nconst syncroManual=\"https://www.zepter.bg/getattachment/e113f1f6-350d-4fa7-bff0-c2e4af0026aa/synchroclick-.pdf\";\nfunction selectedEquipment(id,original){const a=SYNCRO_OPTIONS[id];if(a)return syncroSelections[id]===\"pressure\"?a.pressure:a.normal;if(id===\"08\")return \"Masterpiece 9–12 л или дълбок съд с обикновен капак; Griller\";return original}\nfunction syncroChoiceMarkup(id){\n const a=SYNCRO_OPTIONS[id];if(!a){if(id===\"08\")return '<div class=\"syncroChoice\"><b>Syncro-Clik · възможна бъдеща алтернатива</b><p class=\"muted\">За този размер и разфасовка брискет няма проверено време. Използвай обикновен дълбок съд с капак, 3–5 ч до крехкост. Вариант под налягане предстои да бъде изпитан.</p></div>';return \"\"}\n const fast=syncroSelections[id]===\"pressure\";\n return '<div class=\"syncroChoice\"><label>Избери технология<select data-syncro=\"'+id+'\"><option value=\"regular\"'+(!fast?' selected':'')+'>Без Syncro-Clik · обикновен съд</option><option value=\"pressure\"'+(fast?' selected':'')+'>Със Syncro-Clik · съвместим съд</option></select></label><div class=\"syncroTiming\" data-syncro-time=\"'+id+'\"><b>'+a.stage+'</b><br>Без капак под налягане: '+a.regular+'<br>Със Syncro-Clik: '+a.fast+'<br><small>Показаните времена са за етапа, не за цялото ястие.</small></div><div class=\"syncroMethod\" data-syncro-method=\"'+id+'\"'+(!fast?' hidden':'')+'><p><b>Адаптация под налягане:</b> '+a.method+'</p><p class=\"muted\">Времето е ориентир на производителя за продукта, без загряване и спадане на налягането. Авторската адаптация не е изпитана. Използвай само разрешените за модела съдове, достатъчно течност, максимум 2/3 обем (боб и ориз максимум 1/2), без пържене под налягане. Не отваряй, докато налягането не спадне напълно. Раздели големите партиди.</p><a target=\"_blank\" rel=\"noopener\" href=\"'+syncroManual+'\">Ръководство на Zepter · Syncro-Clik</a></div></div>';\n}\nfunction waveEquipment(el){if(!el)return;el.classList.remove(\"equipmentSweep\");void el.offsetWidth;el.classList.add(\"equipmentSweep\")}\ndocument.addEventListener(\"toggle\",e=>{const d=e.target;if(d instanceof HTMLDetailsElement&&d.parentElement?.id===\"recipes\"){const tag=d.querySelector(\".equipmentTag\");if(d.open)waveEquipment(tag);else tag?.classList.remove(\"equipmentSweep\")}},true);\ndocument.addEventListener(\"change\",e=>{const id=e.target.dataset.syncro;if(!id||!SYNCRO_OPTIONS[id])return;syncroSelections[id]=e.target.value===\"pressure\"?\"pressure\":\"regular\";const d=document.getElementById(\"r\"+id),tag=d?.querySelector(\".equipmentTag\"),row=R.find(r=>r[0]===id);if(tag&&row){tag.textContent=selectedEquipment(id,row[4]);waveEquipment(tag)}const method=d?.querySelector(\"[data-syncro-method]\");if(method)method.hidden=syncroSelections[id]!==\"pressure\"});\n"+"\n"+anchor);
 h=h.replace("</style>",()=>".equipmentTag{position:relative;overflow:hidden;isolation:isolate;max-width:100%;margin:5px 0;color:#f1d29a;border:1px solid #b68b50;background:#35251a}.equipmentTag::after{content:\"\";position:absolute;inset:0;pointer-events:none;background:linear-gradient(112deg,transparent 12%,#f0c77b22 37%,#ffe8b699 50%,#f0c77b22 63%,transparent 88%);transform:translateX(-150%);z-index:1}.equipmentTag.equipmentSweep::after{animation:equipmentSweep 1.65s ease-out both}.equipmentTag.equipmentSweep{animation:equipmentGlow 1.65s ease-out both}@keyframes equipmentSweep{from{transform:translateX(-150%)}to{transform:translateX(150%)}}@keyframes equipmentGlow{0%,100%{box-shadow:0 0 0 #eac17b00}50%{box-shadow:0 0 15px #eac17b66;border-color:#ffe8b6}}.syncroChoice{border:1px solid #80613d;border-radius:12px;padding:12px;margin:9px 0;background:#281c13}.syncroChoice label{display:block;color:#f1d29a;font-weight:600}.syncroChoice select{display:block;width:100%;margin-top:5px}.syncroTiming{margin:8px 0;font-size:14px}.syncroMethod{border-left:2px solid #b68b50;padding-left:9px;font-size:14px}.syncroMethod a{color:#f3d396}.syncroChoice [hidden]{display:none!important}@media(prefers-reduced-motion:reduce){.equipmentTag.equipmentSweep,.equipmentTag.equipmentSweep::after{animation:none}}"+"</style>");
 // The general SOP remains visible. Explicitly label the standard method so
 // it cannot be mistaken for the pressure timing, and preserve the original.
 h=h.replace("<h3>Технология</h3><p>'+sop+'</p>","<h3>Основна технология · без капак под налягане</h3><p>'+sop+'</p>");
 h=h.replace(/<span class="tag">0[12] · /g,'<span class="tag">');
 if(!h.includes("equipmentSweep")||!h.includes("data-syncro")||!h.includes("equipmentTag"))throw Error("Equipment upgrade incomplete");
 return h;
}

function buildCodexCard(html,role){
 const m=html.match(/const R=(\[\[[\s\S]*?\]\]);/);
 if(!m)throw Error('Missing recipe dataset');
 const rows=JSON.parse(m[1]);
 if(rows.length!==15||new Set(rows.map(r=>r[0])).size!==15||new Set(rows.map(r=>r[1])).size!==15)throw Error('Invalid recipe index');
 const art=Object.fromEntries(rows.map(r=>[r[0],codexSigil(r[1])]));
 if(new Set(Object.values(art)).size!==15)throw Error('Duplicate sigil');
 // Keep the private short code in the original server dataset only.
 // Serve the same recipe ID in its former position for the existing render API.
 const publicRows=rows.map(r=>{const a=r.slice();a[1]=a[0];return a});
 let h=html.replace(m[0],()=> 'const R='+JSON.stringify(publicRows)+';');
 const oldFn=/function recipeSigil\(code,title\)\{[\s\S]*?\}function render\(\)/;
 if(!oldFn.test(h))throw Error('Missing recipe art anchor');
 h=h.replace(oldFn,()=> 'const CODEX_ART='+JSON.stringify(art)+';function recipeSigil(id,title){return CODEX_ART[id]||""}function render()');
 const oldCode="'+recipeSigil(code,title)+'<div class=\"recipeCode\">'+code+'</div>";
 if(!h.includes(oldCode))throw Error('Missing visible code anchor');
 h=h.replace(oldCode,()=> "'+recipeSigil(code,title)+'");
 h=h.replace("'+cat+' · България · '+id+' / 15","'+cat+' · България");
 h=h.replace(/<svg class="coverOrbit"[\s\S]*?<\/svg>/,()=>codexSigil(roleCode(role),'coverOrbit'));
 h=h.replace(/<div class="coverFoot">[\s\S]*?<\/div>/,()=>'<div class="coverFoot">'+codexDivider(roleCode(role))+'</div>');
 h=h.replace(/\.recipeCover \.recipeCode\{[^}]*\}/g,'');
 if(h.includes('class="recipeCode"')||!h.includes('CODEX_ART')||(h.match(/data:image\/webp;base64,/g)||[]).length!==15)throw Error('Public card check failed');
 if(rows.some(r=>h.includes(r[1])))throw Error('Visible short code remains');
 h=equipmentUpgrade(h);
 return {html:h,art,rows:rows.map(r=>r.slice(0,3))};
}
function codexCard(role){
 if(!codexCache[role])codexCache[role]=buildCodexCard(demoV3[role].html,role);
 return codexCache[role];
}
function traceMark(stamp){
 const dots=Array.from(stamp).map((hex,i)=>Array.from({length:4},(_,j)=>'<circle cx="'+(4+i*8+(j%2)*3)+'" cy="'+(4+Math.floor(j/2)*3)+'" r="'+((parseInt(hex,16)&(1<<j))?1.1:.35)+'" fill="#eac47f"/>').join('')).join('');
 return '<svg viewBox="0 0 84 11" aria-hidden="true" width="84" height="11">'+dots+'</svg>';
}

function demoLanding(role){
 const name=role==='client'?'Клиентска карта':'Карта за представител';
 return '<!doctype html><html lang="bg"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta property="og:title" content="BULGARUS INFINITUM · '+name+'"><meta property="og:description" content="Коледно демонстрационно издание. Лична покана."><meta name="robots" content="noindex,nofollow"><title>BULGARUS INFINITUM · '+name+'</title><style>body{margin:0;background:#211710;color:#f8ecd5;font:17px/1.5 system-ui,sans-serif}main{max-width:440px;margin:6vh auto;padding:24px}h1{font:2rem Georgia;color:#e8c484}button{background:#e8c484;color:#211710;border:0;border-radius:8px;width:100%;min-height:48px;padding:12px;font:inherit;font-weight:bold}button:disabled{opacity:.55}small{display:block;color:#cfbaa0;margin-top:18px}</style><main><div style="text-align:center"><p style="letter-spacing:.18em;color:#e8c484">BULGARUS · INFINITUM ∞</p>'+codexSigil(roleCode(role),"",true)+'<div>'+codexDivider(roleCode(role))+'</div><h1>'+name+'</h1></div><p>Коледно демонстрационно издание с авторски рецептурни карти. Без регистрация и абонамент.</p><p>Отворете на телефона, на който искате да ползвате личната покана.</p><button id="open" disabled>Отвори картата</button><p id="status" role="status"></p><small>Демонстрационен прототип на BULGARUS, не официално издание на Zepter. Достъпът е ограничен до срока на пилота.</small></main><script src="/demo/activate.js" defer></script></html>';
}
const demoActivation="const b=document.querySelector('#open'),s=document.querySelector('#status'),token=location.hash.slice(1),base=location.pathname.replace(/\\/$/,'');if(/^[A-Za-z0-9_-]{43}$/.test(token)){b.disabled=false}else{s.textContent='Не е намерена валидна покана.'}b.onclick=async()=>{b.disabled=true;try{const r=await fetch(base+'/open',{method:'POST',headers:{'Content-Type':'text/plain'},body:token});if(r.ok){location.replace(base+'/card');return}s.textContent=await r.text();if(r.status===503)b.disabled=false}catch{s.textContent='Връзката прекъсна. Опитайте отново.';b.disabled=false}};";
function demoStamped(role,s){
 const label=role==='client'?'КЛИЕНТСКА КАРТА':'КАРТА ЗА ПРЕДСТАВИТЕЛ';
 const stamp=createHash('sha256').update(s).digest('hex').slice(0,10).toUpperCase();
 const bar='<div style="background:#211710;color:#e8c484;padding:9px 14px;text-align:center;border-bottom:1px solid #80613d;font:13px/1.4 system-ui,sans-serif">BULGARUS · '+label+' · ЛИЧЕН ЕКЗЕМПЛЯР<br>'+traceMark(stamp)+'<br>Ориентировъчни цени и условия; не се извършват покупки или плащания.</div><div aria-hidden="true" style="position:fixed;right:5px;bottom:3px;z-index:9999;pointer-events:none;background:#211710;opacity:.65;padding:2px">'+traceMark(stamp)+'</div>';
 return codexCard(role).html.replace(/<body([^>]*)>/i,(_,attrs)=>'<body'+attrs+'>'+bar);
}
async function demoRoute(req,res,path){
 if(req.method==='GET'&&path==='/demo/activate.js')return send(res,200,demoActivation,'text/javascript; charset=utf-8');
 if(req.method==='GET'&&path==='/demo/status'){
  const ready=demoV3.client.valid&&demoV3.partner.valid&&demoTTL()>0&&(await kv('PING'))==='PONG';
  return send(res,ready&&demoChecks.status==='pass'?200:503,JSON.stringify({version:'demo-v3',sigilVersion:'round-codex-v1',equipmentVersion:'capsule-syncro-v1',configured:ready,checks:demoChecks,clientImages:demoV3.client.valid?15:0,partnerImages:demoV3.partner.valid?15:0,expires:env.DEMO_V3_EXPIRES||null}),'application/json; charset=utf-8');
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
  checks.equipment_capsule=['client','partner'].every(role=>codexCard(role).html.includes('equipmentTag')&&codexCard(role).html.includes('equipmentSweep'));checks.syncro_choices=['client','partner'].every(role=>codexCard(role).html.includes('Без Syncro-Clik')&&codexCard(role).html.includes('Със Syncro-Clik'));checks.sigil_unique=Object.keys(codexCard('client').art).length===15&&new Set(Object.values(codexCard('client').art)).size===15;checks.sigil_consistent=JSON.stringify(codexCard('client').art)===JSON.stringify(codexCard('partner').art);checks.sigil_invites_distinct=codexSigil(roleCode('client'))!==codexSigil(roleCode('partner'));checks.sigil_codes_hidden=['client','partner'].every(role=>codexCard(role).rows.every(r=>!codexCard(role).html.includes(r[1])));demoChecks={status:Object.values(checks).every(Boolean)?'pass':'fail',...checks};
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
function sigilDraft(code){return codexSigil(code)}
function ownerLoginPage(){return '<!doctype html><html lang="bg"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>BULGARUS INFINITUM · Собственик</title><style>'+ownerStyle+'</style><main><div class="head"><div class="brand">BULGARUS GENESIS ∞</div><div style="text-align:center">'+codexSigil("ⰍⰑⰎ","",true)+'</div><h1>INFINITUM</h1><p>Собственически портал</p></div><section><p>Личен вход на собственика. Не препращайте този адрес.</p><button id="login" disabled>Отвори портала</button><p id="status" role="status"></p></section></main><script>const b=document.querySelector("#login"),s=document.querySelector("#status"),t=location.hash.slice(1);b.disabled=!/^[A-Za-z0-9_-]{43}$/.test(t);if(b.disabled)s.textContent="Необходим е личният линк.";b.onclick=async()=>{b.disabled=true;try{const r=await fetch("/owner/login",{method:"POST",body:t});if(r.ok)location.replace("/owner");else{s.textContent=await r.text();b.disabled=false}}catch{s.textContent="Връзката прекъсна.";b.disabled=false}};</script></html>'}
function ownerPage(){
 const index=indexRows().map(r=>'<div class="record" data-recipe>'+sigilDraft(r[1])+'<div><b>'+escapeHtml(r[2])+'</b><br><span class="tag">'+escapeHtml(r[1])+'</span><small> · XMAS-2026-'+escapeHtml(r[0])+'</small></div></div>').join('');
 return '<!doctype html><html lang="bg"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>BULGARUS INFINITUM · Портал</title><style>'+ownerStyle+'</style><main><div class="head"><div class="brand">BULGARUS GENESIS ∞</div><div style="text-align:center">'+codexSigil("ⰍⰑⰎ","",true)+'</div><h1>INFINITUM</h1><p>Кулинарен Атлас · Управление на карти</p><span class="tag">Собственик · временен пилот</span></div><section class="notice"><b>Твоят преглед не използва поканите.</b><p class="muted">Издавай отделен линк за всеки получател. Не се извършват плащания или автоматично изпращане. Поканите са лични; активирай само на телефона на получателя.</p></section><div class="grid">'+['client','partner'].map(role=>'<section><div style="text-align:center">'+codexSigil(roleCode(role),"",true)+'</div><h2>'+(role==='client'?'Клиентска карта':'Партньорска карта')+'</h2><p>'+(role==='client'?'15 рецепти, снимки, калкулации, списък за покупки, гост-готвач.':'15 рецепти, партньорски проценти и лицензионни пакети.')+'</p><div class="actions"><a class="button secondary" href="/owner/preview/'+role+'">Преглед</a><button data-issue="'+role+'">Нова покана</button></div><div id="invite-'+role+'" hidden><p><input readonly aria-label="Личен линк" id="url-'+role+'"></p><div class="actions"><button data-copy="'+role+'">Копирай</button><a class="button" id="viber-'+role+'" href="#">Viber</a><button class="secondary" data-share="'+role+'">Сподели</button></div></div></section>').join('')+'</div><p id="status" role="status" aria-live="polite"></p><section><h2>ⰓⰅⰜ · Индекс на изданието</h2><p>15 рецепти. Търси по име, кратък глаголически код или постоянен ID на изданието.</p><input id="search" placeholder="Търсене на рецепта или сигил" aria-label="Търси"><div>'+index+'</div><small>Сигилите са авторски векторни композиции по кръгла глаголица. Кодовете са само за вътрешното индексиране.</small></section><section><h2>Функции на бъдещия GENESIS</h2><p>ADAPTIVA · лични профили и алергени<br>CULINA MARKET · менюта и доставки<br>DARZALAS · домашна осигуреност и официални препоръки<br>INFINITUM · общ Атлас и платени лицензи</p><span class="tag">Спецификация · не са внедрени в пилота</span></section><button id="logout" class="secondary">Изход от портала</button><p class="muted">Пилот до 26.12.2026 г. 00:00 ч. Българско време. Безплатното хранилище не гарантира постоянство при рестарт. Авторско демо, не официално издание на Zepter.</p></main><script>'+"const $=id=>document.getElementById(id);const msg=$('status');let issued={};function shareText(role){return 'BULGARUS INFINITUM · '+(role==='client'?'Коледно меню':'Партньорска карта')+'\\n'+issued[role]}async function request(path,body){const r=await fetch(path,{method:'POST',headers:{'Content-Type':'text/plain'},body});const s=await r.text();if(!r.ok)throw Error(s);return s}for(const b of document.querySelectorAll('[data-issue]'))b.onclick=async()=>{const role=b.dataset.issue;b.disabled=true;try{const token=await request('/owner/issue',role);if(!/^[A-Za-z0-9_-]{43}$/.test(token))throw Error('Невалидна покана');issued[role]=location.origin+'/demo/'+role+'#'+token;$('url-'+role).value=issued[role];$('invite-'+role).hidden=false;$('viber-'+role).href='viber://forward?text='+encodeURIComponent(shareText(role));msg.textContent='Издадена е нова лична покана. Избери получател във Viber.'}catch(e){msg.textContent=e.message}finally{b.disabled=false}};for(const b of document.querySelectorAll('[data-copy]'))b.onclick=async()=>{const role=b.dataset.copy;try{await navigator.clipboard.writeText(shareText(role));msg.textContent='Копирано за изпращане.'}catch{$('url-'+role).focus();$('url-'+role).select();msg.textContent='Копирай маркирания линк.'}};for(const b of document.querySelectorAll('[data-share]'))b.onclick=async()=>{const role=b.dataset.share;if(navigator.share){try{await navigator.share({text:shareText(role)})}catch{}}else{$('url-'+role).focus();$('url-'+role).select()}};$('logout').onclick=async()=>{try{await request('/owner/logout','');location.replace('/owner')}catch(e){msg.textContent=e.message}};const search=$('search');search.oninput=()=>{const q=search.value.toLowerCase();for(const el of document.querySelectorAll('[data-recipe]'))el.hidden=!el.textContent.toLowerCase().includes(q)};"+'</script></html>'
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
  return send(res,200,codexCard(role).html.replace(/<body([^>]*)>/i,(_,a)=>'<body'+a+'>'+back),'text/html; charset=utf-8',ownerCsp);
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