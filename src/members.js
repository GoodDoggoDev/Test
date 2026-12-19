import { titlesFor } from './titles.js';
import { requireMember } from './auth.js';
const headers = { 'Cache-Control':'private, no-store', 'X-Content-Type-Options':'nosniff', 'Referrer-Policy':'no-referrer' };
const json = (body,status=200) => new Response(JSON.stringify(body),{status,headers:{...headers,'Content-Type':'application/json; charset=utf-8'}});
const userId = id => typeof id==='string' && /^\d{16,20}$/.test(id);
const itemId = id => typeof id==='string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);
const canWrite = (request, origin) => request.headers.get('Origin')===origin && (request.headers.get('Sec-Fetch-Site')||'same-origin')==='same-origin';
async function setup(db){await db.batch([
  db.prepare("CREATE TABLE IF NOT EXISTS aurora_profiles (discord_id TEXT PRIMARY KEY, bio TEXT NOT NULL DEFAULT '', avatar_key TEXT, banner_key TEXT, updated_at INTEGER NOT NULL)"),
  db.prepare('CREATE TABLE IF NOT EXISTS aurora_statuses (id TEXT PRIMARY KEY, author_id TEXT NOT NULL, message TEXT NOT NULL, created_at INTEGER NOT NULL)'),
  db.prepare('CREATE TABLE IF NOT EXISTS aurora_comments (id TEXT PRIMARY KEY, profile_id TEXT NOT NULL, author_id TEXT NOT NULL, message TEXT NOT NULL, created_at INTEGER NOT NULL)'),
  db.prepare('CREATE TABLE IF NOT EXISTS aurora_member_limits (key TEXT PRIMARY KEY, last_used INTEGER NOT NULL)')
]);}
async function smallJson(request){if(!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')||Number(request.headers.get('content-length')||0)>4096)return null;const t=await request.text();if(t.length>4096)return null;try{return JSON.parse(t)}catch{return null}}
function cleanText(value,max,allowEmpty=false){if(typeof value!=='string')return null;const text=value.replace(/\r\n?/g,'\n').trim();if((!allowEmpty&&!text)||Array.from(text).length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text))return null;return text}
async function readLimited(request,max){const length=Number(request.headers.get('content-length')||0);if(length>max||!request.body)return null;const reader=request.body.getReader(),chunks=[];let size=0;while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>max){await reader.cancel();return null}chunks.push(value)}const all=new Uint8Array(size);let i=0;for(const c of chunks){all.set(c,i);i+=c.length}return all}
function imageType(bytes){if(bytes.length<12)return null;const eq=(at,arr)=>arr.every((v,i)=>bytes[at+i]===v);if(eq(0,[0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]))return'image/png';if(eq(0,[0xff,0xd8,0xff]))return'image/jpeg';const ascii=(a,b)=>String.fromCharCode(...bytes.slice(a,b));if(ascii(0,6)==='GIF87a'||ascii(0,6)==='GIF89a')return'image/gif';if(ascii(0,4)==='RIFF'&&ascii(8,12)==='WEBP')return'image/webp';return null}
async function acquire(db,key,interval){const now=Date.now();const result=await db.prepare('INSERT INTO aurora_member_limits (key,last_used) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET last_used=excluded.last_used WHERE aurora_member_limits.last_used <= ?').bind(key,now,now-interval).run();return (result.meta?.changes||0)>0}
function publicRole(row,env){return row.discord_id===env.ADMIN_DISCORD_ID?'founder':row.role}
export async function handleMembers(request,env){
 const url=new URL(request.url), path=url.pathname, method=request.method;
 try {
  const auth=await requireMember(request,env);if(!auth.user)return json({error:auth.error},auth.status);
  if(!['GET','POST','PUT','DELETE'].includes(method))return json({error:'Method not allowed.'},405);
  if(method!=='GET'&&!canWrite(request,auth.origin))return json({error:'Forbidden.'},403);
  await setup(env.DB);
  const me=auth.user,parts=path.split('/').filter(Boolean),tail=parts.slice(2);
  if(tail.length===0&&method==='GET'){
   const raw=Number.parseInt(url.searchParams.get('offset')||'0',10),offset=Math.min(100000,Math.max(0,Number.isFinite(raw)?raw:0));
   const result=await env.DB.prepare('SELECT a.discord_id,a.username,a.role,p.bio,p.avatar_key FROM aurora_accounts a LEFT JOIN aurora_profiles p ON p.discord_id=a.discord_id ORDER BY a.created_at DESC LIMIT 31 OFFSET ?').bind(offset).all();
   const tags=await titlesFor(env.DB,result.results.slice(0,30).map(r=>r.discord_id));const list=result.results.slice(0,30).map(r=>({id:r.discord_id,username:r.username,role:publicRole(r,env),bio:r.bio||'',hasAvatar:!!r.avatar_key,titles:tags[r.discord_id]||[]}));
   return json({members:list,hasMore:result.results.length>30,nextOffset:offset+list.length});
  }
  if(tail.length===1&&tail[0]==='me'&&method==='PUT'){
   const body=await smallJson(request),bio=cleanText(body?.bio,280,true);if(bio===null)return json({error:'Bio must be 280 characters or fewer.'},400);
   await env.DB.prepare("INSERT INTO aurora_profiles (discord_id,bio,updated_at) VALUES (?,?,?) ON CONFLICT(discord_id) DO UPDATE SET bio=excluded.bio,updated_at=excluded.updated_at").bind(me.id,bio,Date.now()).run();return json({ok:true});
  }
  if(tail.length===2&&tail[0]==='me'&&['avatar','banner'].includes(tail[1])&&method==='PUT'){
   if(!env.MEDIA)return json({error:'Image uploads are not configured yet.'},503);
   if(!await acquire(env.DB,'upload:'+me.id,15000))return json({error:'Please wait a few seconds before uploading again.'},429);
   const max=tail[1]==='avatar'?2*1024*1024:5*1024*1024;const bytes=await readLimited(request,max);if(!bytes||!bytes.length)return json({error:tail[1]==='avatar'?'Choose an image up to 2 MB.':'Choose an image up to 5 MB.'},400);
   const type=imageType(bytes),claimed=(request.headers.get('content-type')||'').split(';')[0].trim().toLowerCase();if(!type||type!==claimed)return json({error:'Use a PNG, JPEG, GIF, or WebP image.'},400);
   const column=tail[1]==='avatar'?'avatar_key':'banner_key';const previous=await env.DB.prepare('SELECT '+column+' AS object_key FROM aurora_profiles WHERE discord_id = ?').bind(me.id).first();
   const key=tail[1]+'/'+me.id+'/'+crypto.randomUUID();await env.MEDIA.put(key,bytes,{httpMetadata:{contentType:type}});
   try{await env.DB.prepare('INSERT INTO aurora_profiles (discord_id, '+column+', updated_at) VALUES (?, ?, ?) ON CONFLICT(discord_id) DO UPDATE SET '+column+' = excluded.'+column+', updated_at = excluded.updated_at').bind(me.id,key,Date.now()).run()}catch(error){await env.MEDIA.delete(key);throw error}
   if(previous?.object_key&&previous.object_key!==key){try{await env.MEDIA.delete(previous.object_key)}catch{console.error('Could not delete replaced image')}}return json({ok:true});
  }
  if(tail.length===2&&tail[0]==='me'&&tail[1]==='status'&&method==='POST'){
   const body=await smallJson(request),message=cleanText(body?.message,300);if(message===null)return json({error:'Status must be between 1 and 300 characters.'},400);
   if(!await acquire(env.DB,'status:'+me.id,15000))return json({error:'Please wait a few seconds before posting again.'},429);
   await env.DB.prepare('INSERT INTO aurora_statuses (id,author_id,message,created_at) VALUES (?,?,?,?)').bind(crypto.randomUUID(),me.id,message,Date.now()).run();return json({ok:true},201);
  }
  if(tail.length===2&&['comments','statuses'].includes(tail[0])&&itemId(tail[1])&&method==='DELETE'){
   const isComment=tail[0]==='comments',table=isComment?'aurora_comments':'aurora_statuses';const row=await env.DB.prepare('SELECT * FROM '+table+' WHERE id = ?').bind(tail[1]).first();if(!row)return json({error:'Post not found.'},404);
   const allowed=['admin','founder'].includes(me.role)||row.author_id===me.id||(isComment&&row.profile_id===me.id);if(!allowed)return json({error:'Forbidden.'},403);
   await env.DB.prepare('DELETE FROM '+table+' WHERE id = ?').bind(tail[1]).run();return json({ok:true});
  }
  if(tail.length>=1){
   const target=tail[0]==='me'?me.id:tail[0];if(!userId(target))return json({error:'Invalid account.'},400);
   const account=await env.DB.prepare('SELECT a.discord_id,a.username,a.role,p.bio,p.avatar_key,p.banner_key FROM aurora_accounts a LEFT JOIN aurora_profiles p ON p.discord_id=a.discord_id WHERE a.discord_id = ?').bind(target).first();if(!account)return json({error:'Member not found.'},404);
   if(tail.length===2&&['avatar','banner'].includes(tail[1])&&method==='GET'){
    const key=tail[1]==='avatar'?account.avatar_key:account.banner_key;if(!key||!env.MEDIA)return new Response(null,{status:404,headers});const object=await env.MEDIA.get(key);if(!object)return new Response(null,{status:404,headers});const contentType=object.httpMetadata?.contentType;if(!['image/png','image/jpeg','image/gif','image/webp'].includes(contentType))return new Response(null,{status:415,headers});return new Response(object.body,{headers:{...headers,'Content-Type':contentType,'Content-Security-Policy':"default-src 'none'; sandbox",'Content-Disposition':'inline'}});
   }
   if(tail.length===2&&tail[1]==='comments'&&method==='POST'){
    const body=await smallJson(request),message=cleanText(body?.message,300);if(message===null)return json({error:'Comment must be between 1 and 300 characters.'},400);
    if(!await acquire(env.DB,'comment:'+me.id,10000))return json({error:'Please wait a few seconds before commenting again.'},429);
    await env.DB.prepare('INSERT INTO aurora_comments (id,profile_id,author_id,message,created_at) VALUES (?,?,?,?,?)').bind(crypto.randomUUID(),target,me.id,message,Date.now()).run();return json({ok:true},201);
   }
   if(tail.length===1&&method==='GET'){
    const [statuses,comments]=await env.DB.batch([
      env.DB.prepare('SELECT id,author_id,message,created_at FROM aurora_statuses WHERE author_id = ? ORDER BY created_at DESC LIMIT 30').bind(target),
      env.DB.prepare('SELECT c.id,c.profile_id,c.author_id,c.message,c.created_at,a.username FROM aurora_comments c JOIN aurora_accounts a ON a.discord_id=c.author_id WHERE c.profile_id = ? ORDER BY c.created_at DESC LIMIT 50').bind(target)
    ]);
    const tags=await titlesFor(env.DB,[target]);return json({profile:{id:account.discord_id,username:account.username,role:publicRole(account,env),bio:account.bio||'',hasAvatar:!!account.avatar_key,hasBanner:!!account.banner_key,titles:tags[target]||[]},statuses:statuses.results,comments:comments.results,viewer:{id:me.id,role:me.role}});
   }
  }
  return json({error:'Not found.'},404);
 }catch(error){console.error('Members service error:',error?.name||'Error');return json({error:'Members service temporarily unavailable.'},503)}
}
