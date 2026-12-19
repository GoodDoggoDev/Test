import { requireMember } from './auth.js';

const HEADERS = {
  'Cache-Control': 'no-store, max-age=0',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin'
};
const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { ...HEADERS, 'Content-Type': 'application/json; charset=utf-8' }
});
const WRITER_ROLES = new Set(['founder', 'admin', 'staff']);
// New entries use UUIDs; accept bounded legacy IDs too so older posts remain deletable.
const validEntryId = value => Number.isSafeInteger(value)
  || (typeof value === 'string'
    && value.length > 0 && value.length <= 200 && value.trim().length > 0
    && !/[\u0000-\u001f\u007f]/.test(value));
const PAGE_SIZE = 20;
const MAX_BODY_BYTES = 32 * 1024;

async function readJson(request) {
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) return null;
  if (Number(request.headers.get('content-length') || 0) > MAX_BODY_BYTES || !request.body) return null;
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
}

function cleanSingleLine(value, max, optional = false) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if ((!optional && !text) || Array.from(text).length > max || /[\r\n\u0000-\u001f\u007f]/.test(text)) return null;
  return text;
}

function cleanBody(value) {
  if (typeof value !== 'string') return null;
  const text = value.replace(/\r\n?/g, '\n').trim();
  if (!text || Array.from(text).length > 6000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) return null;
  return text;
}

async function setup(db) {
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS aurora_changelog (
      id TEXT PRIMARY KEY,
      version TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      content TEXT NOT NULL DEFAULT '',
      author_id TEXT NOT NULL,
      author_name TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )`),
    db.prepare('CREATE TABLE IF NOT EXISTS aurora_changelog_limits (discord_id TEXT PRIMARY KEY, last_posted_at INTEGER NOT NULL)')
  ]);

  // Repair a pre-existing partial changelog table instead of letting one missing
  // column make the public feed return a generic 503.
  const schema = await db.prepare('PRAGMA table_info(aurora_changelog)').all();
  if (!Array.isArray(schema.results)) throw new Error('Could not inspect changelog table schema.');
  const columns = new Set(schema.results.map(column => String(column.name).toLowerCase()));
  const required = [
    ['id', "TEXT NOT NULL DEFAULT ''"],
    ['version', "TEXT NOT NULL DEFAULT ''"],
    ['title', "TEXT NOT NULL DEFAULT ''"],
    ['body', "TEXT NOT NULL DEFAULT ''"],
    ['content', "TEXT NOT NULL DEFAULT ''"],
    ['author_id', "TEXT NOT NULL DEFAULT ''"],
    ['author_name', "TEXT NOT NULL DEFAULT ''"],
    ['created_at', 'INTEGER NOT NULL DEFAULT 0']
  ];
  for (const [name, declaration] of required) {
    if (!columns.has(name)) {
      await db.prepare(`ALTER TABLE aurora_changelog ADD COLUMN ${name} ${declaration}`).run();
    }
  }
  const completeSchema = await db.prepare('PRAGMA table_info(aurora_changelog)').all();
  if (!Array.isArray(completeSchema.results)) throw new Error('Could not confirm changelog table schema.');
  await db.prepare('CREATE INDEX IF NOT EXISTS aurora_changelog_created_idx ON aurora_changelog (created_at DESC, id DESC)').run();
  return completeSchema.results;
}

function trustedWrite(request, origin) {
  return request.headers.get('Origin') === origin
    && (request.headers.get('Sec-Fetch-Site') || 'same-origin') === 'same-origin';
}

function quoteIdentifier(value) {
  return '"' + String(value).replace(/"/g, '""') + '"';
}

function requiredLegacyDefault(column, entry, now) {
  const name = String(column.name).toLowerCase();
  const type = String(column.type || '').toUpperCase();
  if (/^(published|is_published|is_public|visible|active|enabled)$/.test(name)) return /INT|BOOL|REAL|NUM/.test(type) ? 1 : 'published';
  if (/slug/.test(name)) return entry.id;
  if (/(created|published|posted|updated|timestamp|(^|_)date|(^|_)time)/.test(name)) {
    return /TEXT|CHAR|CLOB/.test(type) ? new Date(now).toISOString() : now;
  }
  if (/status|state/.test(name)) return 'published';
  if (/INT|BOOL|REAL|NUM|DECIMAL/.test(type)) return 0;
  if (/BLOB/.test(type)) return new Uint8Array();
  return '';
}

async function insertEntry(db, columns, entry, user) {
  const valuesByName = new Map([
    ['id', entry.id], ['version', entry.version], ['release', entry.version], ['release_name', entry.version], ['tag', entry.version],
    ['title', entry.title], ['body', entry.body], ['content', entry.body], ['notes', entry.body], ['changes', entry.body],
    ['description', entry.body], ['message', entry.body], ['text', entry.body], ['summary', entry.body],
    ['author_id', user.id], ['discord_id', user.id], ['user_id', user.id], ['created_by', user.id], ['poster_id', user.id],
    ['author_name', user.username], ['author', user.username], ['username', user.username], ['created_by_name', user.username],
    ['created_at', entry.created_at], ['published_at', entry.created_at], ['posted_at', entry.created_at],
    ['updated_at', entry.created_at], ['timestamp', entry.created_at], ['created', entry.created_at],
    ['status', 'published'], ['state', 'published'], ['published', 1], ['is_published', 1], ['is_public', 1], ['visible', 1], ['active', 1], ['enabled', 1],
    ['slug', entry.id]
  ]);
  const insertColumns = [], values = [];
  for (const column of columns) {
    const name = String(column.name), key = name.toLowerCase();
    const hasDefault = column.dflt_value !== null && column.dflt_value !== undefined && String(column.dflt_value).toUpperCase() !== 'NULL';
    if (valuesByName.has(key)) {
      insertColumns.push(quoteIdentifier(name));
      values.push(valuesByName.get(key));
    } else if (Number(column.pk) > 0 && /INT/.test(String(column.type || '').toUpperCase())) {
      // Leave an unrecognized integer primary key to SQLite's rowid generator.
      continue;
    } else if (Number(column.notnull) && !hasDefault) {
      insertColumns.push(quoteIdentifier(name));
      values.push(requiredLegacyDefault(column, entry, entry.created_at));
    }
  }
  if (!insertColumns.some(name => name.toLowerCase() === '"id"')) throw new Error('Changelog table has no writable entry id column.');
  const sql = `INSERT INTO aurora_changelog (${insertColumns.join(', ')}) VALUES (${insertColumns.map(() => '?').join(', ')})`;
  return db.prepare(sql).bind(...values).run();
}

export async function handleChangelog(request, env) {
  if (!env.DB) return json({ error: 'Changelog database is not configured.' }, 503);
  if (!['GET', 'POST', 'DELETE'].includes(request.method)) return json({ error: 'Method not allowed.' }, 405);

  let stage = 'schema setup';
  try {
    const changelogColumns = await setup(env.DB);

    if (request.method === 'GET') {
      stage = 'feed query';
      const url = new URL(request.url);
      const rawOffset = Number.parseInt(url.searchParams.get('offset') || '0', 10);
      const offset = Math.min(100000, Math.max(0, Number.isFinite(rawOffset) ? rawOffset : 0));
      const result = await env.DB.prepare(`
        SELECT id, version, title, COALESCE(NULLIF(body, ''), content, '') AS body, author_name, created_at
        FROM aurora_changelog
        ORDER BY created_at DESC, id DESC
        LIMIT ? OFFSET ?
      `).bind(PAGE_SIZE + 1, offset).all();
      if (!Array.isArray(result?.results)) throw new Error('D1 returned an invalid changelog result set.');
      const entries = result.results.slice(0, PAGE_SIZE);
      return json({ entries, hasMore: result.results.length > PAGE_SIZE, nextOffset: offset + entries.length });
    }

    stage = 'publisher authentication';
    const auth = await requireMember(request, env);
    if (!auth.user) return json({ error: auth.error }, auth.status);
    if (!WRITER_ROLES.has(auth.user.role)) return json({ error: 'Only the founder, admins, and approved staff can manage changelog entries.' }, 403);
    if (!trustedWrite(request, auth.origin)) return json({ error: 'Forbidden.' }, 403);

    if (request.method === 'DELETE') {
      const payload = await readJson(request);
      if (!validEntryId(payload?.id)) return json({ error: 'Invalid changelog entry.' }, 400);
      stage = 'delete entry';
      const deleted = await env.DB.prepare('DELETE FROM aurora_changelog WHERE id = ?').bind(payload.id).run();
      if (!(deleted.meta?.changes || 0)) return json({ error: 'Changelog entry not found.' }, 404);
      return json({ ok: true });
    }

    const payload = await readJson(request);
    if (!payload) return json({ error: 'Send a valid JSON changelog entry.' }, 400);
    const version = cleanSingleLine(payload.version ?? '', 40, true);
    const title = cleanSingleLine(payload.title, 120);
    const body = cleanBody(payload.body);
    if (version === null) return json({ error: 'Version or release label must be 40 characters or fewer.' }, 400);
    if (title === null) return json({ error: 'Add a title of up to 120 characters.' }, 400);
    if (body === null) return json({ error: 'Add change notes of up to 6,000 characters.' }, 400);

    const now = Date.now();
    stage = 'publish cooldown';
    const cooldown = await env.DB.prepare(`
      INSERT INTO aurora_changelog_limits (discord_id, last_posted_at)
      VALUES (?, ?)
      ON CONFLICT(discord_id) DO UPDATE SET last_posted_at = excluded.last_posted_at
      WHERE aurora_changelog_limits.last_posted_at <= ?
    `).bind(auth.user.id, now, now - 5000).run();
    if (!(cooldown.meta?.changes || 0)) return json({ error: 'Please wait a few seconds before publishing another update.' }, 429);

    const entry = {
      id: crypto.randomUUID(),
      version,
      title,
      body,
      author_name: auth.user.username,
      created_at: now
    };
    stage = 'publish entry';
    const inserted = await insertEntry(env.DB, changelogColumns, entry, auth.user);
    if (!(inserted.meta?.changes || 0)) throw new Error('The changelog entry was not inserted.');
    return json({ ok: true, entry }, 201);
  } catch (error) {
    const detail = String(error?.cause?.message || error?.message || error).slice(0, 240);
    console.error(`Changelog service error during ${stage}:`, error?.name || 'Error', detail);
    return json({ error: 'Changelog service is temporarily unavailable.' }, 503);
  }
}
