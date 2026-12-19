import {setupTrials,assignTrial} from './trial-store.js';
// Discord OAuth and website roles. No Discord credentials are included in this file.
const SESSION_COOKIE = '__Host-aurora_session';
const STATE_COOKIE = '__Host-aurora_oauth';
const CONTINUE_COOKIE = '__Host-aurora_continue';
const SESSION_SECONDS = 60 * 60 * 24 * 7;
const roles = ['user', 'trial_user', 'beta_tester', 'creator', 'co_dev', 'staff', 'admin', 'founder', 'banned'];
const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...headers, 'Content-Type': 'application/json; charset=utf-8' } });
const cookie = (name, value, age) => `${name}=${value}; Path=/; Max-Age=${age}; HttpOnly; Secure; SameSite=Lax`;
const getCookie = (request, name) => (request.headers.get('Cookie') || '').split(';').map(v => v.trim()).find(v => v.startsWith(name + '='))?.slice(name.length + 1) || '';
const random = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), n => n.toString(16).padStart(2, '0')).join('');
async function hash(value) { const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)); return Array.from(new Uint8Array(b), n => n.toString(16).padStart(2, '0')).join(''); }
function redirect(location, cookies = []) { const h = new Headers({ ...headers, Location: location }); for (const c of cookies) h.append('Set-Cookie', c); return new Response(null, { status: 302, headers: h }); }
function failRedirect(origin, continuation = 'site') {
  const target = continuation === 'launcher'
    ? '/launcher-link.html?auth_error=1'
    : continuation === 'download' ? '/?auth_error=1#download' : '/?auth_error=1#account';
  return redirect(origin + target, [cookie(STATE_COOKIE, '', 0), cookie(CONTINUE_COOKIE, '', 0)]);
}
async function initialize(db) {
  await db.prepare("CREATE TABLE IF NOT EXISTS aurora_accounts (discord_id TEXT PRIMARY KEY, username TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'user', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)").run();
  await db.prepare('CREATE TABLE IF NOT EXISTS aurora_auth_sessions (token_hash TEXT PRIMARY KEY, discord_id TEXT NOT NULL, expires_at INTEGER NOT NULL)').run();
  await setupTrials(db);
}
async function session(request, env) {
  const token = getCookie(request, SESSION_COOKIE);
  if (!/^[a-f0-9]{64}$/.test(token)) return null;
  const row = await env.DB.prepare('SELECT a.discord_id, a.username, a.role FROM aurora_auth_sessions s JOIN aurora_accounts a ON a.discord_id = s.discord_id WHERE s.token_hash = ? AND s.expires_at > ?').bind(await hash(token), Date.now()).first();
  if (!row) return null;
  const owner = row.discord_id === env.ADMIN_DISCORD_ID;
  return { id: row.discord_id, username: row.username, role: owner ? 'founder' : row.role, owner };
}
function trustedOrigin(request, origin) { return request.headers.get('Origin') === origin && (request.headers.get('Sec-Fetch-Site') || 'same-origin') === 'same-origin'; }
async function smallJson(request) {
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json') || Number(request.headers.get('content-length') || 0) > 1024) return null;
  const text = await request.text(); if (text.length > 1024) return null;
  try { return JSON.parse(text); } catch { return null; }
}
export async function handleAuth(request, env) {
  const url = new URL(request.url), path = url.pathname;
  if (!env.DB) return reply({error:'Database binding is not configured.'},503);
  if (!env.DISCORD_CLIENT_ID || !env.DISCORD_CLIENT_SECRET || !env.ADMIN_DISCORD_ID || !env.AUTH_ORIGIN) return reply({error:'Discord sign-in is not configured.'},503);
  let origin; try { origin = new URL(env.AUTH_ORIGIN).origin; } catch { return reply({error:'Account origin is not configured.'},503); }
  if (!origin.startsWith('https://') || url.origin !== origin || !/^\d{16,20}$/.test(env.ADMIN_DISCORD_ID)) return reply({error:'Account configuration is invalid for this host.'},503);
  const callback = origin + '/api/auth/callback';
  const joinConfigured = /^\d{16,20}$/.test(env.DISCORD_GUILD_ID || '') && !!env.DISCORD_BOT_TOKEN;
  try {
    await initialize(env.DB);
    if (path === '/api/auth/login' && request.method === 'GET') {
      const state = random();
      // Continue only to fixed same-origin destinations after Discord sign-in.
      const requestedContinuation = url.searchParams.get('continue');
      const continuation = ['launcher', 'download'].includes(requestedContinuation) ? requestedContinuation : 'site';
      const authorize = new URL('https://discord.com/oauth2/authorize');
      authorize.search = new URLSearchParams({client_id:env.DISCORD_CLIENT_ID, redirect_uri:callback, response_type:'code', scope:joinConfigured?'identify guilds.join':'identify', state}).toString();
      return redirect(authorize.toString(), [cookie(STATE_COOKIE, state, 600), cookie(CONTINUE_COOKIE, continuation, 600)]);
    }
    if (path === '/api/auth/callback' && request.method === 'GET') {
      const state = url.searchParams.get('state') || '', expected = getCookie(request, STATE_COOKIE), code = url.searchParams.get('code') || '';
      const storedContinuation = getCookie(request, CONTINUE_COOKIE);
      const continuation = ['launcher', 'download'].includes(storedContinuation) ? storedContinuation : 'site';
      if (!/^[a-f0-9]{64}$/.test(state) || state !== expected || !code || code.length > 1024 || url.searchParams.has('error')) return failRedirect(origin, continuation);
      const tokenResponse = await fetch('https://discord.com/api/oauth2/token', {method:'POST', headers:{'Content-Type':'application/x-www-form-urlencoded'}, body:new URLSearchParams({client_id:env.DISCORD_CLIENT_ID,client_secret:env.DISCORD_CLIENT_SECRET,grant_type:'authorization_code',code,redirect_uri:callback})});
      if (!tokenResponse.ok) return failRedirect(origin, continuation);
      const tokens = await tokenResponse.json();
      if (typeof tokens.access_token !== 'string') return failRedirect(origin, continuation);
      const profileResponse = await fetch('https://discord.com/api/users/@me', {headers:{Authorization:'Bearer ' + tokens.access_token}});
      if (!profileResponse.ok) return failRedirect(origin, continuation);
      const profile = await profileResponse.json();
      if (typeof profile.id !== 'string' || !/^\d{16,20}$/.test(profile.id) || typeof profile.username !== 'string') return failRedirect(origin, continuation);
      const name = (typeof profile.global_name === 'string' && profile.global_name.trim() ? profile.global_name : profile.username).slice(0,100);
      const now = Date.now(), raw = random();
      await env.DB.batch([
        env.DB.prepare("INSERT INTO aurora_accounts (discord_id, username, role, created_at, updated_at) VALUES (?, ?, 'user', ?, ?) ON CONFLICT(discord_id) DO UPDATE SET username=excluded.username, updated_at=excluded.updated_at").bind(profile.id,name,now,now),
        env.DB.prepare('INSERT INTO aurora_auth_sessions (token_hash, discord_id, expires_at) VALUES (?, ?, ?)').bind(await hash(raw),profile.id,now+SESSION_SECONDS*1000)
      ]);
      // Server joining requires Discord's explicit guilds.join consent. A failed join never blocks website sign-in.
      let joinNotice = '';
      const account = await env.DB.prepare('SELECT role FROM aurora_accounts WHERE discord_id = ?').bind(profile.id).first();
      if (account?.role !== 'banned' || profile.id === env.ADMIN_DISCORD_ID) { try { await assignTrial(env.DB,profile.id); } catch { console.error('Trial assignment temporarily unavailable'); } }
      if (account?.role !== 'banned' || profile.id === env.ADMIN_DISCORD_ID) {
        if (joinConfigured) {
          try {
            const response = await fetch('https://discord.com/api/v10/guilds/' + env.DISCORD_GUILD_ID + '/members/' + profile.id, {
              method:'PUT', headers:{Authorization:'Bot ' + env.DISCORD_BOT_TOKEN,'Content-Type':'application/json'},
              body:JSON.stringify({access_token:tokens.access_token}), signal:AbortSignal.timeout(8000)
            });
            if (response.status !== 201 && response.status !== 204) { console.error('Discord server join failed:', response.status); joinNotice='?join_error=1'; }
          } catch { console.error('Discord server join unavailable'); joinNotice='?join_error=1'; }
        } else { joinNotice='?join_unavailable=1'; }
      }
      const destination = continuation === 'launcher'
        ? origin + '/launcher-link.html'
        : origin + '/' + joinNotice + (continuation === 'download' ? '#download' : '#account');
      return redirect(destination, [cookie(STATE_COOKIE,'',0),cookie(CONTINUE_COOKIE,'',0),cookie(SESSION_COOKIE,raw,SESSION_SECONDS)]);
    }
    if (path === '/api/auth/me' && request.method === 'GET') { const user = await session(request,env); return user ? reply({user}) : reply({user:null}); }
    if (path === '/api/auth/logout' && request.method === 'POST') {
      if (!trustedOrigin(request, origin)) return reply({error:'Forbidden.'},403);
      const token=getCookie(request,SESSION_COOKIE);
      if (/^[a-f0-9]{64}$/.test(token)) await env.DB.prepare('DELETE FROM aurora_auth_sessions WHERE token_hash = ?').bind(await hash(token)).run();
      return new Response(null,{status:204,headers:{...headers,'Set-Cookie':cookie(SESSION_COOKIE,'',0)}});
    }
    if (path === '/api/admin/accounts' && request.method === 'GET') {
      const user=await session(request,env); if (!user || !['admin','founder'].includes(user.role)) return reply({error:'Forbidden.'},403);
      const offset = Math.max(0, Math.min(1000000, Number.parseInt(url.searchParams.get('offset') || '0',10) || 0));
      const data=await env.DB.prepare('SELECT discord_id, username, role FROM aurora_accounts ORDER BY created_at DESC LIMIT 50 OFFSET ?').bind(offset).all();
      return reply({accounts:data.results.map(a=>({id:a.discord_id,username:a.username,role:a.discord_id===env.ADMIN_DISCORD_ID?'founder':a.role,owner:a.discord_id===env.ADMIN_DISCORD_ID})),offset,hasMore:data.results.length===50});
    }
    if (path === '/api/admin/role' && request.method === 'POST') {
      if (!trustedOrigin(request,origin)) return reply({error:'Forbidden.'},403);
      const user=await session(request,env); if (!user || !['admin','founder'].includes(user.role)) return reply({error:'Forbidden.'},403);
      const body=await smallJson(request); if (!body || typeof body.id !== 'string' || !/^\d{16,20}$/.test(body.id) || !roles.includes(body.role)) return reply({error:'Invalid role or account.'},400);
      const target=await env.DB.prepare('SELECT role FROM aurora_accounts WHERE discord_id = ?').bind(body.id).first();
      if (!target) return reply({error:'Account not found.'},404);
      if (body.id===env.ADMIN_DISCORD_ID) return reply({error:'The configured owner role cannot be changed here.'},403);
      const result = await env.DB.prepare('UPDATE aurora_accounts SET role = ?, updated_at = ? WHERE discord_id = ?').bind(body.role,Date.now(),body.id).run();
      if (!result.meta?.changes) return reply({error:'Role could not be changed.'},403);
      return reply({ok:true});
    }
    return reply({error:'Not found.'},404);
  } catch (error) { console.error('Account service error:', error?.name || 'Error'); return reply({error:'Account service temporarily unavailable.'},503); }
}

// Shared authentication for member-only routes. Does not expose session tokens.
export async function requireMember(request, env) {
  if (!env.DB || !env.AUTH_ORIGIN || !env.ADMIN_DISCORD_ID) return { error: 'Account service is not configured.', status: 503 };
  let origin;
  try { origin = new URL(env.AUTH_ORIGIN).origin; } catch { return { error: 'Account service is not configured.', status: 503 }; }
  if (!origin.startsWith('https://') || new URL(request.url).origin !== origin) return { error: 'Account service is unavailable on this host.', status: 503 };
  await initialize(env.DB);
  const user = await session(request, env);
  if (!user) return { error: 'Sign in to view members.', status: 401 };
  if (user.role === 'banned') return { error: 'This account is banned from member features.', status: 403 };
  return { user, origin };
}
