import {requireMember} from './auth.js';
import {setupTrials,assignTrial} from './trial-store.js';
const h={'Cache-Control':'private, no-store','Content-Type':'application/json; charset=utf-8','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'};
const json=(x,status=200)=>new Response(JSON.stringify(x),{status,headers:h});
const b64=bytes=>btoa(String.fromCharCode(...bytes));
const bytes=s=>Uint8Array.from(atob(s),x=>x.charCodeAt(0));
async function keyFor(env){try{const raw=bytes(env.TRIAL_KEY_ENCRYPTION_SECRET||'');if(raw.length!==32)return null;return await crypto.subtle.importKey('raw',raw,{name:'AES-GCM'},false,['encrypt','decrypt'])}catch{return null}}
async function encrypt(key,text){const iv=crypto.getRandomValues(new Uint8Array(12)),cipher=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv},key,new TextEncoder().encode(text)));return 'v1.'+b64(iv)+'.'+b64(cipher)}
async function decrypt(key,text){const [v,i,c]=text.split('.');if(v!=='v1'||!i||!c)throw Error('bad ciphertext');return new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes(i)},key,bytes(c)))}
async function fingerprint(text){return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))),x=>x.toString(16).padStart(2,'0')).join('')}
async function body(request){if(!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')||Number(request.headers.get('content-length')||0)>30000||!request.body)return null;const reader=request.body.getReader(),chunks=[];let n=0;while(true){const {done,value}=await reader.read();if(done)break;n+=value.length;if(n>30000){await reader.cancel();return null}chunks.push(value)}const data=new Uint8Array(n);let pos=0;for(const c of chunks){data.set(c,pos);pos+=c.length}try{return JSON.parse(new TextDecoder().decode(data))}catch{return null}}
export async function handleTrial(request,env){try{const auth=await requireMember(request,env);if(!auth.user)return json({error:auth.error},auth.status);const url=new URL(request.url),method=request.method,path=url.pathname;await setupTrials(env.DB);
 if(path==='/api/trial'&&method==='GET'){
  const mode=await env.DB.prepare("SELECT value FROM aurora_site_settings WHERE key='launcher_free_mode'").first();
  const paused=mode?.value==='on';
  const eligible=await env.DB.prepare('SELECT discord_id FROM aurora_trial_eligible WHERE discord_id=?').bind(auth.user.id).first();
  if(!eligible)return json({status:paused?'disabled':'ineligible',freemode:paused});
  if(!paused)await assignTrial(env.DB,auth.user.id);
  const row=await env.DB.prepare('SELECT ciphertext FROM aurora_trial_keys WHERE discord_id=?').bind(auth.user.id).first();
  if(!row){
   const latestMode=await env.DB.prepare("SELECT value FROM aurora_site_settings WHERE key='launcher_free_mode'").first();
   if(latestMode?.value==='on')return json({status:'disabled',freemode:true});
   return json({status:'waiting'});
  }
  const key=await keyFor(env);
  if(!key)return json({error:'Trial keys are temporarily unavailable.'},503);
  try{return json({status:'ready',key:await decrypt(key,row.ciphertext)})}catch{return json({error:'Trial key could not be opened. Contact an admin.'},503)}
 }
 if(path==='/api/trial/pool'&&['GET','POST'].includes(method)){if(!['admin','founder'].includes(auth.user.role))return json({error:'Forbidden.'},403);if(method==='GET'){const [pool,waiting]=await env.DB.batch([env.DB.prepare('SELECT COUNT(*) AS n FROM aurora_trial_keys WHERE discord_id IS NULL'),env.DB.prepare('SELECT COUNT(*) AS n FROM aurora_trial_eligible e WHERE NOT EXISTS (SELECT 1 FROM aurora_trial_keys k WHERE k.discord_id=e.discord_id)')]);return json({available:pool.results[0].n,waiting:waiting.results[0].n})}
 if(request.headers.get('Origin')!==auth.origin||(request.headers.get('Sec-Fetch-Site')||'same-origin')!=='same-origin')return json({error:'Forbidden.'},403);const key=await keyFor(env);if(!key)return json({error:'Trial encryption is not configured.'},503);const input=await body(request);if(!Array.isArray(input?.keys)||input.keys.length<1||input.keys.length>100)return json({error:'Add between 1 and 100 keys.'},400);const clean=[];for(const v of input.keys){if(typeof v!=='string'||v.length<6||v.length>200||/\s|[\u0000-\u001f\u007f]/.test(v))return json({error:'Each key must be 6–200 characters with no spaces.'},400);clean.push(v)}const unique=[...new Set(clean)],now=Date.now();const rows=await Promise.all(unique.map(async value=>({id:crypto.randomUUID(),fingerprint:await fingerprint(value),ciphertext:await encrypt(key,value)})));const result=await env.DB.batch(rows.map(x=>env.DB.prepare('INSERT OR IGNORE INTO aurora_trial_keys (id,fingerprint,ciphertext,created_at) VALUES (?,?,?,?)').bind(x.id,x.fingerprint,x.ciphertext,now)));return json({added:result.reduce((n,r)=>n+(r.meta?.changes||0),0),duplicates:clean.length-result.reduce((n,r)=>n+(r.meta?.changes||0),0)})}
 return json({error:'Not found.'},404)}catch(e){console.error('Trial service error:',e?.name||'Error');return json({error:'Trial service temporarily unavailable.'},503)}}
