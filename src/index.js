import { handleLauncher, checkLauncherLicenseLinks } from './launcher-download.js';
import {handleChristmas} from './christmas.js';
import {handleDirect,checkPendingDirect} from './direct-payments.js';
import {handlePaidInventory} from './paid-inventory.js';
import { handleDownload, handleDownloadStatus } from './download.js';
import { handleSiteStatus } from './site-status.js';
import { handleTrial } from './trial.js';
import { handleSiteContent } from './site-content.js';
import { handleChangelog } from './changelog.js';
import { handleTitles } from './titles.js';
import { handleChat } from './chat.js';
import { handleMembers } from './members.js';
import { handleAuth } from './auth.js';
// Cloudflare Workers visitor counter. D1 database must be bound as DB.
const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store, max-age=0', 'x-content-type-options': 'nosniff' }
});
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const ONLINE_WINDOW = 75000;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/launcher/')) return handleLauncher(request, env);
    if (url.pathname.startsWith('/api/auth/') || url.pathname.startsWith('/api/admin/')) return handleAuth(request, env);
    if (url.pathname.startsWith('/api/christmas/')) return handleChristmas(request, env);
    if (url.pathname.startsWith('/api/direct/')) return handleDirect(request, env, ctx);
    if (url.pathname.startsWith('/api/paid-inventory/')) return handlePaidInventory(request, env);
    if (url.pathname === '/api/download/status') return handleDownloadStatus(request, env);
    if (url.pathname === '/api/download/client') return handleDownload(request, env);
    if (url.pathname === '/api/site-status') return handleSiteStatus(request, env);
    if (url.pathname === '/api/trial' || url.pathname.startsWith('/api/trial/')) return handleTrial(request, env);
    if (url.pathname === '/api/site-content') return handleSiteContent(request, env);
    if (url.pathname === '/api/changelog') return handleChangelog(request, env);
    if (url.pathname === '/api/titles' || url.pathname.startsWith('/api/titles/')) return handleTitles(request, env);
    if (url.pathname === '/api/chat' || url.pathname.startsWith('/api/chat/')) return handleChat(request, env);
    if (url.pathname === '/api/members' || url.pathname.startsWith('/api/members/')) return handleMembers(request, env);
    if (url.pathname !== '/api/visitors') return env.ASSETS.fetch(request);
    if (!env.DB) return json({ error: 'Database binding DB is not configured.' }, 503);
    if (!['GET', 'POST'].includes(request.method)) return json({ error: 'Method not allowed.' }, 405);
    const origin = request.headers.get('Origin');
    if (origin && origin !== url.origin) return json({ error: 'Origin not allowed.' }, 403);
    try {
      await env.DB.prepare('CREATE TABLE IF NOT EXISTS aurora_visitors (id TEXT PRIMARY KEY, last_seen INTEGER NOT NULL)').run();
      await env.DB.prepare('CREATE TABLE IF NOT EXISTS aurora_sessions (session_id TEXT PRIMARY KEY, visitor_id TEXT NOT NULL, last_seen INTEGER NOT NULL)').run();
      if (request.method === 'POST') {
        if (Number(request.headers.get('content-length') || 0) > 512 || !request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) return json({ error: 'Invalid request.' }, 400);
        const text = await request.text();
        if (text.length > 512) return json({ error: 'Invalid request.' }, 400);
        let payload;
        try { payload = JSON.parse(text); } catch { return json({ error: 'Invalid JSON.' }, 400); }
        // Older open tabs do not send a session ID; accept their browser ID as a fallback.
        const session = payload?.session ?? payload?.id;
        if (!payload || !uuid(payload.id) || !uuid(session) || (payload.action && !['heartbeat','leave'].includes(payload.action))) return json({ error: 'Invalid visitor data.' }, 400);
        if (payload.action === 'leave') {
          await env.DB.prepare('DELETE FROM aurora_sessions WHERE session_id = ? AND visitor_id = ?').bind(session, payload.id).run();
        } else {
          const now = Date.now();
          await env.DB.batch([
            env.DB.prepare('INSERT INTO aurora_visitors (id, last_seen) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET last_seen = excluded.last_seen').bind(payload.id, now),
            env.DB.prepare('INSERT INTO aurora_sessions (session_id, visitor_id, last_seen) VALUES (?, ?, ?) ON CONFLICT(session_id) DO UPDATE SET visitor_id = excluded.visitor_id, last_seen = excluded.last_seen').bind(session, payload.id, now)
          ]);
          // Occasionally remove old sessions; never delete the unique-visitor history.
          if (Math.random() < 0.01) await env.DB.prepare('DELETE FROM aurora_sessions WHERE last_seen < ?').bind(now - 86400000).run();
        }
      }
      const counts = await env.DB.prepare('SELECT (SELECT COUNT(*) FROM aurora_visitors) AS total, (SELECT COUNT(DISTINCT visitor_id) FROM aurora_sessions WHERE last_seen >= ?) AS online').bind(Date.now() - ONLINE_WINDOW).first();
      return json({ total: counts.total, online: counts.online, online_window_seconds: 75 });
    } catch (error) {
      console.error('Visitor counter error:', error);
      return json({ error: 'Visitor counter temporarily unavailable.' }, 503);
    }
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(checkPendingDirect(env));
    ctx.waitUntil(checkLauncherLicenseLinks(env));
  }
};
