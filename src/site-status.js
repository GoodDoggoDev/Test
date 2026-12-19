import { requireMember } from './auth.js';

const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers });

async function setup(db) {
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS aurora_site_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)'),
    db.prepare('CREATE TABLE IF NOT EXISTS aurora_trial_keys (id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL UNIQUE, ciphertext TEXT NOT NULL, discord_id TEXT UNIQUE, created_at INTEGER NOT NULL, assigned_at INTEGER)')
  ]);
}

async function parse(request) {
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json') || Number(request.headers.get('content-length') || 0) > 512 || !request.body) return null;
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > 512) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  try { return JSON.parse(new TextDecoder().decode(bytes)); }
  catch { return null; }
}

export async function handleSiteStatus(request, env) {
  try {
    if (!env.DB) return json({ error: 'Status unavailable.' }, 503);
    if (!['GET', 'PUT'].includes(request.method)) return json({ error: 'Method not allowed.' }, 405);

    if (request.method === 'PUT') {
      const auth = await requireMember(request, env);
      if (!auth.user) return json({ error: auth.error }, auth.status);
      if (!['founder', 'admin'].includes(auth.user.role) || request.headers.get('Origin') !== auth.origin || (request.headers.get('Sec-Fetch-Site') || 'same-origin') !== 'same-origin') {
        return json({ error: 'Forbidden.' }, 403);
      }
      const body = await parse(request);
      if (typeof body?.enabled !== 'boolean') return json({ error: 'Choose on or off.' }, 400);
      await setup(env.DB);
      // Do not reuse the legacy homepage-only `freemode` flag: this new key is
      // deliberately OFF until an admin explicitly enables launcher Free Mode.
      await env.DB.prepare("INSERT INTO aurora_site_settings (key, value) VALUES ('launcher_free_mode', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
        .bind(body.enabled ? 'on' : 'off').run();
      return json({ ok: true, freemode: body.enabled });
    }

    await setup(env.DB);
    const [count, setting] = await env.DB.batch([
      env.DB.prepare('SELECT COUNT(*) AS n FROM aurora_trial_keys WHERE discord_id IS NULL'),
      env.DB.prepare("SELECT value FROM aurora_site_settings WHERE key = 'launcher_free_mode'")
    ]);
    return json({ availableKeys: count.results[0].n, freemode: setting.results[0]?.value === 'on' });
  } catch (error) {
    console.error('Site status error:', error?.name || 'Error');
    return json({ error: 'Status temporarily unavailable.' }, 503);
  }
}
