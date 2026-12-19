import { requireMember } from './auth.js';

// KeyAuth license keys are verified and re-checked inside the Worker only.
// The launcher signs in with Discord and never receives or sends a license key.
const H = {
  'Cache-Control': 'private, no-store, max-age=0',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer'
};
const out = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { ...H, 'Content-Type': 'application/json; charset=utf-8' }
});
const encoder = new TextEncoder();
const hex = value => Array.from(new Uint8Array(value), n => n.toString(16).padStart(2, '0')).join('');
const fromHex = value => new Uint8Array(value.match(/../g).map(x => parseInt(x, 16)));
const sha = async value => hex(await crypto.subtle.digest('SHA-256', typeof value === 'string' ? encoder.encode(value) : value));
const name = 'AuroraClient', ownerid = '4YYm6Ogrv1', version = '1.0';
const publicKey = '5586b4bc69c7a4b487e4563a4cd96afd39140f919bd31cea7d1c6a1e8439422b';
const USER_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ALWAYS_BYPASS_ROLES = ['admin', 'founder'];
const LICENSE_LINK_REQUIRED = 'Free Mode is off. Link a valid KeyAuth license to this Discord account in Your space.';
const PERPETUAL_EXPIRY_MS = 8640000000000000;
const DEVICE_CODE_TTL_MS = 10 * 60 * 1000;
const LAUNCHER_SESSION_MS = 60 * 60 * 1000;

async function keyauth(params, setPhase) {
  setPhase('keyauth-fetch');
  const response = await fetch('https://keyauth.win/api/1.3/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ ...params, name, ownerid }),
    signal: AbortSignal.timeout(12000),
    redirect: 'manual'
  });
  if (!response.ok) {
    console.error('KeyAuth HTTP status:', response.status);
    throw new Error('KeyAuth unavailable');
  }
  setPhase('keyauth-read-response');
  const body = await response.text();
  const signature = response.headers.get('x-signature-ed25519') || '';
  const timestamp = response.headers.get('x-signature-timestamp') || '';
  if (!/^[a-f\d]{128}$/i.test(signature) || !/^\d{1,12}$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) {
    throw new Error('Invalid KeyAuth response');
  }
  setPhase('keyauth-import-public-key');
  const key = await crypto.subtle.importKey('raw', fromHex(publicKey), { name: 'Ed25519' }, false, ['verify']);
  setPhase('keyauth-verify-signature');
  if (!await crypto.subtle.verify('Ed25519', key, fromHex(signature), encoder.encode(timestamp + body))) {
    throw new Error('Invalid KeyAuth signature');
  }
  setPhase('keyauth-parse-response');
  return JSON.parse(body);
}

async function ensureLicenseColumn(db, column, definition) {
  const select = () => db.prepare(`SELECT ${column} FROM aurora_launcher_license_links LIMIT 1`).first();
  try { await select(); return; }
  catch {
    try { await db.prepare(`ALTER TABLE aurora_launcher_license_links ADD COLUMN ${column} ${definition}`).run(); }
    catch (error) {
      // Another request may have completed this idempotent migration concurrently.
      try { await select(); }
      catch { throw error; }
    }
  }
}

async function setup(db) {
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS aurora_launcher_discord_sessions (token_hash TEXT PRIMARY KEY, discord_id TEXT NOT NULL, expires_at INTEGER NOT NULL, device_hash TEXT NOT NULL UNIQUE)'),
    db.prepare("CREATE TABLE IF NOT EXISTS aurora_profiles (discord_id TEXT PRIMARY KEY, bio TEXT NOT NULL DEFAULT '', avatar_key TEXT, banner_key TEXT, updated_at INTEGER NOT NULL)"),
    db.prepare("CREATE TABLE IF NOT EXISTS aurora_launcher_device_codes (device_hash TEXT PRIMARY KEY, user_code_hash TEXT NOT NULL UNIQUE, status TEXT NOT NULL DEFAULT 'pending', denial_code TEXT, discord_id TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, next_poll_at INTEGER NOT NULL DEFAULT 0)"),
    db.prepare('CREATE TABLE IF NOT EXISTS aurora_site_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)'),
    db.prepare('CREATE TABLE IF NOT EXISTS aurora_launcher_pair_rate (bucket_key TEXT PRIMARY KEY, attempts INTEGER NOT NULL, window_started_at INTEGER NOT NULL)'),
    db.prepare("CREATE TABLE IF NOT EXISTS aurora_launcher_license_links (id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL UNIQUE, discord_id TEXT NOT NULL, linked_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, key_ciphertext TEXT, key_status TEXT NOT NULL DEFAULT 'unverified', last_checked_at INTEGER)"),
    db.prepare('CREATE INDEX IF NOT EXISTS aurora_launcher_license_links_discord_idx ON aurora_launcher_license_links (discord_id, expires_at)')
  ]);
  await ensureLicenseColumn(db, 'key_ciphertext', 'TEXT');
  await ensureLicenseColumn(db, 'key_status', "TEXT NOT NULL DEFAULT 'unverified'");
  await ensureLicenseColumn(db, 'last_checked_at', 'INTEGER');
}

async function licenseCryptoKey(env) {
  const secret = typeof env.KEYAUTH_LICENSE_ENCRYPTION_KEY === 'string'
    ? env.KEYAUTH_LICENSE_ENCRYPTION_KEY.trim() : '';
  if (!/^[a-f0-9]{64}$/i.test(secret)) throw new Error('KeyAuth license encryption is not configured.');
  return crypto.subtle.importKey('raw', fromHex(secret), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

function licenseAssociatedData(row) {
  return encoder.encode(`auroraclient-license-v1\0${row.id}\0${row.discord_id}\0${row.fingerprint}`);
}

async function encryptLicenseKey(key, env, row) {
  const cryptoKey = await licenseCryptoKey(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: licenseAssociatedData(row), tagLength: 128 }, cryptoKey, encoder.encode(key));
  return `v1.${hex(iv)}.${hex(ciphertext)}`;
}

async function decryptLicenseKey(row, env) {
  const parts = typeof row.key_ciphertext === 'string' ? row.key_ciphertext.split('.') : [];
  if (parts.length !== 3 || parts[0] !== 'v1' || !/^[a-f0-9]{24}$/i.test(parts[1]) ||
      !/^(?:[a-f0-9]{2}){22,272}$/i.test(parts[2])) throw new Error('Invalid encrypted license record.');
  const cryptoKey = await licenseCryptoKey(env);
  const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromHex(parts[1]), additionalData: licenseAssociatedData(row), tagLength: 128 }, cryptoKey, fromHex(parts[2]));
  return new TextDecoder('utf-8', { fatal: true }).decode(plaintext);
}

async function readJson(request, limit = 4096) {
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) return null;
  if (Number(request.headers.get('content-length') || 0) > limit || !request.body) return null;
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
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

function configuredOrigin(request, env) {
  try {
    const origin = new URL(env.AUTH_ORIGIN).origin;
    return origin.startsWith('https://') && new URL(request.url).origin === origin ? origin : null;
  } catch { return null; }
}

function randomHex(bytes = 32) {
  return hex(crypto.getRandomValues(new Uint8Array(bytes)));
}

function randomUserCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(bytes, value => USER_CODE_ALPHABET[value & 31]).join('');
}

async function rateLimit(db, request, bucket, maxAttempts, windowMs) {
  const now = Date.now();
  // Cloudflare supplies CF-Connecting-IP in production. Only a one-way hash is stored.
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const key = await sha(bucket + '\0' + ip);
  await db.prepare(`INSERT INTO aurora_launcher_pair_rate (bucket_key, attempts, window_started_at)
    VALUES (?, 1, ?)
    ON CONFLICT(bucket_key) DO UPDATE SET
      attempts = CASE WHEN window_started_at <= ? THEN 1 ELSE attempts + 1 END,
      window_started_at = CASE WHEN window_started_at <= ? THEN excluded.window_started_at ELSE window_started_at END`)
    .bind(key, now, now - windowMs, now - windowMs).run();
  const row = await db.prepare('SELECT attempts FROM aurora_launcher_pair_rate WHERE bucket_key = ?').bind(key).first();
  if (Math.random() < 0.02) {
    await db.prepare('DELETE FROM aurora_launcher_pair_rate WHERE window_started_at < ?').bind(now - 86400000).run();
  }
  return Number(row?.attempts || 0) <= maxAttempts;
}

async function policy(db) {
  const mode = await db.prepare("SELECT value FROM aurora_site_settings WHERE key = 'launcher_free_mode'").first();
  return { enabled: mode?.value === 'on' };
}

function effectiveRole(account, env) {
  return account.discord_id === env.ADMIN_DISCORD_ID ? 'founder' : account.role;
}

function normalizedUserCode(value) {
  if (typeof value !== 'string') return '';
  const code = value.toUpperCase().replace(/[-\s]/g, '');
  return /^[A-HJ-NP-Z2-9]{12}$/.test(code) ? code : '';
}

async function startDiscordPairing(request, env, origin) {
  if (request.method !== 'POST') return out({ error: 'Method not allowed.' }, 405);
  if (!await rateLimit(env.DB, request, 'start', 20, 60000)) return out({ error: 'Too many sign-in attempts. Please wait a minute.' }, 429);
  const now = Date.now();
  if (Math.random() < 0.1) {
    await env.DB.prepare("DELETE FROM aurora_launcher_device_codes WHERE expires_at <= ? OR (status IN ('consumed','denied','expired') AND created_at < ?)")
      .bind(now, now - 86400000).run();
  }
  const deviceCode = randomHex(32);
  const deviceHash = await sha(deviceCode);
  const expiresAt = now + DEVICE_CODE_TTL_MS;
  let userCode = '';
  let inserted = false;
  for (let attempt = 0; attempt < 3 && !inserted; attempt++) {
    userCode = randomUserCode();
    try {
      await env.DB.prepare("INSERT INTO aurora_launcher_device_codes (device_hash, user_code_hash, status, created_at, expires_at, next_poll_at) VALUES (?, ?, 'pending', ?, ?, ?)")
        .bind(deviceHash, await sha(userCode), now, expiresAt, now).run();
      inserted = true;
    } catch (error) {
      if (attempt === 2) throw error;
    }
  }
  const verify = new URL('/launcher-link.html', origin);
  verify.searchParams.set('user_code', userCode);
  return out({
    device_code: deviceCode,
    user_code: userCode.match(/.{1,4}/g).join('-'),
    verification_uri: origin + '/launcher-link.html',
    verification_uri_complete: verify.toString(),
    expires_in: Math.floor(DEVICE_CODE_TTL_MS / 1000),
    interval: 3
  });
}

async function approveDiscordPairing(request, env) {
  if (request.method !== 'POST') return out({ error: 'Method not allowed.' }, 405);
  const auth = await requireMember(request, env);
  if (!auth.user) return out({ error: auth.error }, auth.status);
  if (request.headers.get('Origin') !== auth.origin || (request.headers.get('Sec-Fetch-Site') || 'same-origin') !== 'same-origin') {
    return out({ error: 'Forbidden.' }, 403);
  }
  if (!await rateLimit(env.DB, request, 'approve', 30, 60000)) return out({ error: 'Too many pairing attempts. Please wait a minute.' }, 429);
  const body = await readJson(request, 512);
  const userCode = normalizedUserCode(body?.user_code);
  if (!userCode) return out({ error: 'That launcher code is invalid. Start a new sign-in from the app.' }, 400);

  const userCodeHash = await sha(userCode);
  const row = await env.DB.prepare('SELECT status, expires_at, device_hash FROM aurora_launcher_device_codes WHERE user_code_hash = ?').bind(userCodeHash).first();
  if (!row || row.status !== 'pending') return out({ error: 'That launcher code was already used or is invalid. Start a new sign-in from the app.' }, 404);
  const now = Date.now();
  if (row.expires_at <= now) {
    await env.DB.prepare("UPDATE aurora_launcher_device_codes SET status = 'expired' WHERE user_code_hash = ? AND status = 'pending'").bind(userCodeHash).run();
    return out({ error: 'That launcher code expired. Start a new sign-in from the app.' }, 410);
  }

  const role = auth.user.id === env.ADMIN_DISCORD_ID ? 'founder' : auth.user.role;
  const result = await env.DB.prepare("UPDATE aurora_launcher_device_codes SET status = 'approved', discord_id = ? WHERE user_code_hash = ? AND status = 'pending' AND expires_at > ?")
    .bind(auth.user.id, userCodeHash, now).run();
  if (!result.meta?.changes) return out({ error: 'That launcher code was already used or expired.' }, 409);
  return out({ ok: true, username: auth.user.username, role });
}

async function pollDiscordPairing(request, env) {
  if (request.method !== 'POST') return out({ error: 'Method not allowed.' }, 405);
  const body = await readJson(request, 512);
  const deviceCode = typeof body?.device_code === 'string' ? body.device_code : '';
  if (!/^[a-f0-9]{64}$/i.test(deviceCode)) return out({ error: 'Invalid launcher sign-in request.' }, 400);
  const deviceHash = await sha(deviceCode.toLowerCase());
  const row = await env.DB.prepare('SELECT status, denial_code, discord_id, expires_at, next_poll_at FROM aurora_launcher_device_codes WHERE device_hash = ?').bind(deviceHash).first();
  if (!row) return out({ error: 'Launcher sign-in request not found. Start again from the app.' }, 404);
  const now = Date.now();
  if (row.expires_at <= now) {
    await env.DB.prepare("UPDATE aurora_launcher_device_codes SET status = 'expired' WHERE device_hash = ? AND status IN ('pending','approved')").bind(deviceHash).run();
    return out({ error: 'Discord sign-in expired. Start again from the app.' }, 410);
  }
  if (row.status === 'pending') {
    if (Number(row.next_poll_at || 0) <= now) {
      await env.DB.prepare("UPDATE aurora_launcher_device_codes SET next_poll_at = ? WHERE device_hash = ? AND status = 'pending'")
        .bind(now + 2500, deviceHash).run();
    }
    return out({ status: 'pending', interval: 3 });
  }
  if (row.status === 'denied') {
    return out({ code: row.denial_code || 'denied', error: 'Discord sign-in was not approved. Start again from the app.' }, 403);
  }
  if (row.status === 'expired') return out({ error: 'Discord sign-in expired. Start again from the app.' }, 410);
  if (row.status === 'consumed') return out({ error: 'This sign-in request was already used. Start again from the app.' }, 410);
  if (row.status !== 'approved' || !row.discord_id) return out({ error: 'Invalid launcher sign-in state.' }, 409);

  const account = await env.DB.prepare('SELECT discord_id, username, role FROM aurora_accounts WHERE discord_id = ?').bind(row.discord_id).first();
  if (!account) {
    await env.DB.prepare("UPDATE aurora_launcher_device_codes SET status = 'denied' WHERE device_hash = ? AND status = 'approved'").bind(deviceHash).run();
    return out({ error: 'Discord account could not be verified. Start again from the app.' }, 403);
  }
  const role = effectiveRole(account, env);
  if (role === 'banned') {
    await env.DB.prepare("UPDATE aurora_launcher_device_codes SET status = 'denied' WHERE device_hash = ? AND status = 'approved'").bind(deviceHash).run();
    return out({ code: 'banned', error: 'This Discord account is blocked from launcher access.' }, 403);
  }

  const token = randomHex(32);
  const tokenHash = await sha(token);
  const expires = now + LAUNCHER_SESSION_MS;
  const result = await env.DB.batch([
    env.DB.prepare("UPDATE aurora_launcher_device_codes SET status = 'consumed' WHERE device_hash = ? AND status = 'approved' AND expires_at > ?").bind(deviceHash, now),
    env.DB.prepare('INSERT INTO aurora_launcher_discord_sessions (token_hash, discord_id, expires_at, device_hash) SELECT ?, discord_id, ?, device_hash FROM aurora_launcher_device_codes WHERE device_hash = ? AND status = \'consumed\' AND expires_at > ? AND NOT EXISTS (SELECT 1 FROM aurora_launcher_discord_sessions WHERE device_hash = ?)')
      .bind(tokenHash, expires, deviceHash, now, deviceHash)
  ]);
  if (!result[1]?.meta?.changes) return out({ error: 'This sign-in request was already used. Start again from the app.' }, 410);
  const username = typeof account.username === 'string' ? account.username.slice(0, 100) : 'Discord user';
  return out({ status: 'authorized', token, expires, user: { id: account.discord_id, username, role } });
}

async function launcherIdentity(request, env) {
  const token = (request.headers.get('Authorization') || '').match(/^Bearer ([a-f0-9]{64})$/i)?.[1]?.toLowerCase();
  if (!token) return null;
  const tokenHash = await sha(token);
  const row = await env.DB.prepare('SELECT s.discord_id, a.username, a.role, s.expires_at FROM aurora_launcher_discord_sessions s JOIN aurora_accounts a ON a.discord_id = s.discord_id WHERE s.token_hash = ? AND s.expires_at > ?')
    .bind(tokenHash, Date.now()).first();
  if (!row) return null;
  return {
    method: 'discord',
    id: row.discord_id,
    username: row.username,
    role: effectiveRole(row, env),
    expires: row.expires_at
  };
}

async function launcherProfileAvatar(request, env) {
  if (request.method !== 'GET') return out({ error: 'Method not allowed.' }, 405);
  const identity = await launcherIdentity(request, env);
  if (!identity) return out({ error: 'Sign in with Discord to view your launcher profile.' }, 401);
  if (identity.role === 'banned') return out({ error: 'This Discord account is blocked from launcher access.' }, 403);
  if (!env.MEDIA) return new Response(null, { status: 404, headers: H });
  const profile = await env.DB.prepare('SELECT avatar_key FROM aurora_profiles WHERE discord_id = ?').bind(identity.id).first();
  if (typeof profile?.avatar_key !== 'string' || !profile.avatar_key.startsWith(`avatar/${identity.id}/`)) {
    return new Response(null, { status: 404, headers: H });
  }
  const image = await env.MEDIA.get(profile.avatar_key);
  if (!image || !Number.isSafeInteger(image.size) || image.size <= 0 || image.size > 2 * 1024 * 1024) {
    return new Response(null, { status: 404, headers: H });
  }
  const contentType = image.httpMetadata?.contentType;
  if (!['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(contentType)) {
    return new Response(null, { status: 415, headers: H });
  }
  return new Response(image.body, { headers: { ...H, 'Content-Type': contentType, 'Content-Length': String(image.size), 'Content-Disposition': 'inline' } });
}

async function adminAccess(request, env) {
  if (!['GET', 'PUT'].includes(request.method)) return out({ error: 'Method not allowed.' }, 405);
  const identity = await launcherIdentity(request, env);
  if (!identity) return out({ error: 'Sign in with Discord to access launcher controls.' }, 401);
  if (!ALWAYS_BYPASS_ROLES.includes(identity.role) || identity.role === 'banned') return out({ error: 'Forbidden.' }, 403);

  if (request.method === 'GET') {
    const currentPolicy = await policy(env.DB);
    return out({ enabled: currentPolicy.enabled, actor: { username: identity.username, role: identity.role } });
  }

  const body = await readJson(request, 1024);
  if (!body || typeof body.enabled !== 'boolean') return out({ error: 'Choose a valid Free Mode setting.' }, 400);
  await env.DB.prepare("INSERT INTO aurora_site_settings (key, value) VALUES ('launcher_free_mode', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .bind(body.enabled ? 'on' : 'off').run();
  return out({ ok: true, enabled: body.enabled });
}

function publicLicenseLink(row) {
  const expiresAt = Number(row.expires_at);
  const keyStatus = !row.key_ciphertext ? 'relink_required'
    : typeof row.key_status === 'string' && row.key_status ? row.key_status : 'unverified';
  const checkedAt = Number(row.last_checked_at);
  return {
    id: row.id,
    linkedAt: Number(row.linked_at),
    expiresAt,
    perpetual: expiresAt >= PERPETUAL_EXPIRY_MS,
    keyStatus,
    lastCheckedAt: Number.isFinite(checkedAt) && checkedAt > 0 ? checkedAt : null
  };
}

function keyAuthSubscriptionExpiry(response, licenseKey) {
  const subscriptions = response?.info?.subscriptions;
  if (!Array.isArray(subscriptions) || subscriptions.length === 0 || subscriptions.length > 100) return null;
  const keyed = subscriptions.filter(subscription => typeof subscription?.key === 'string' && subscription.key.trim());
  const matching = keyed.length
    ? keyed.filter(subscription => subscription.key.trim().toUpperCase() === licenseKey.toUpperCase())
    : subscriptions.length === 1 ? subscriptions : [];
  if (!matching.length) return null;
  let latest = 0;
  for (const subscription of matching) {
    const raw = subscription?.expiry;
    if (typeof raw === 'string' && /^(lifetime|never|permanent|forever)$/i.test(raw.trim())) {
      latest = PERPETUAL_EXPIRY_MS;
      continue;
    }
    if (!(typeof raw === 'string' && /^\d{1,16}$/.test(raw)) && !(typeof raw === 'number' && Number.isFinite(raw))) continue;
    const seconds = Number(raw);
    if (!Number.isSafeInteger(seconds) || seconds <= 0) continue;
    const expiresAt = seconds >= PERPETUAL_EXPIRY_MS / 1000
      ? PERPETUAL_EXPIRY_MS
      : Math.floor(seconds * 1000);
    if (expiresAt > latest) latest = expiresAt;
  }
  return latest || null;
}

function keyAuthInitParams(env) {
  const params = { type: 'init', ver: version };
  const appHash = typeof env.KEYAUTH_APP_HASH === 'string' ? env.KEYAUTH_APP_HASH.trim() : '';
  if (appHash) {
    if (!/^[a-f0-9]{32}$/i.test(appHash)) throw new Error('Invalid KeyAuth app hash.');
    params.hash = appHash.toLowerCase();
  }
  return params;
}

async function verifyKeyAuthLicense(key, fingerprint, code, env, setPhase, phasePrefix) {
  setPhase(phasePrefix + '-init');
  const init = await keyauth(keyAuthInitParams(env), value => setPhase(phasePrefix + '-init:' + value));
  if (init?.success !== true || typeof init.sessionid !== 'string' || !init.sessionid) throw new Error('KeyAuth initialization failed.');
  const payload = {
    type: 'license',
    sessionid: init.sessionid,
    key,
    hwid: await sha('auroraclient-license-link-hwid-v1\0' + fingerprint)
  };
  if (code) payload.code = code;
  setPhase(phasePrefix + '-auth');
  return keyauth(payload, value => setPhase(phasePrefix + '-auth:' + value));
}

function configuredSellerKey(env) {
  const sellerKey = typeof env.KEYAUTH_SELLER_KEY === 'string' ? env.KEYAUTH_SELLER_KEY.trim() : '';
  if (!sellerKey || sellerKey.length > 512 || /[\u0000-\u001f]/.test(sellerKey)) throw new Error('KeyAuth Seller API is not configured.');
  return sellerKey;
}

async function verifyKeyAuthLicenseExists(key, env, setPhase, phasePrefix) {
  const sellerKey = configuredSellerKey(env);
  const url = new URL('https://keyauth.win/api/seller/');
  url.searchParams.set('sellerkey', sellerKey);
  url.searchParams.set('type', 'verify');
  url.searchParams.set('key', key);
  setPhase(phasePrefix + '-seller-verify');
  const response = await fetch(url.toString(), { method: 'GET', headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(12000), redirect: 'manual' });
  if (!response.ok) throw new Error('KeyAuth Seller API request failed.');
  const body = await response.text();
  if (body.length > 4096) throw new Error('Invalid KeyAuth Seller API response.');
  let result;
  try { result = JSON.parse(body); } catch { throw new Error('Invalid KeyAuth Seller API response.'); }
  if (result?.success === true) return true;
  if (result?.success !== false) throw new Error('Invalid KeyAuth Seller API response.');
  const message = typeof result.message === 'string' ? result.message : '';
  if (/seller[ -]?key|sellerkey/i.test(message)) throw new Error('KeyAuth Seller API credentials were rejected.');
  return false;
}

function failedLicenseStatus(response) {
  const message = typeof response?.message === 'string' ? response.message : '';
  if (/hwid|hardware[ -]?id/i.test(message)) return 'unavailable';
  if (/2fa|two[- ]factor|authenticator|verification code|security code|invalid code|code required/i.test(message)) return 'verification_required';
  if (/expir|inactive|no active subscription|subscription.*(ended|invalid)/i.test(message)) return 'expired';
  return 'revoked';
}

async function persistLicenseCheck(db, row, status, checkedAt, expiresAt = null) {
  if (expiresAt !== null) {
    await db.prepare('UPDATE aurora_launcher_license_links SET key_status = ?, last_checked_at = ?, expires_at = ? WHERE id = ?')
      .bind(status, checkedAt, expiresAt, row.id).run();
    return { ...row, key_status: status, last_checked_at: checkedAt, expires_at: expiresAt };
  }
  await db.prepare('UPDATE aurora_launcher_license_links SET key_status = ?, last_checked_at = ? WHERE id = ?')
    .bind(status, checkedAt, row.id).run();
  return { ...row, key_status: status, last_checked_at: checkedAt };
}

async function revalidateLicenseRow(db, env, row, setPhase = () => {}) {
  if (!row.key_ciphertext) return { ...row, key_status: 'relink_required' };
  const now = Date.now();
  let key;
  try {
    key = await decryptLicenseKey(row, env);
  } catch {
    return persistLicenseCheck(db, row, 'unavailable', now);
  }
  const fingerprint = row.fingerprint;
  try {
    const verified = await verifyKeyAuthLicense(key, fingerprint, '', env, setPhase, 'license-recheck');
    const currentExpiry = keyAuthSubscriptionExpiry(verified, key);
    if (verified?.success !== true) {
      const status = currentExpiry && currentExpiry <= now ? 'expired' : failedLicenseStatus(verified);
      return persistLicenseCheck(db, row, status, now, currentExpiry);
    }
    const exists = await verifyKeyAuthLicenseExists(key, env, setPhase, 'license-recheck');
    if (!exists) return persistLicenseCheck(db, row, 'revoked', now);
    if (!currentExpiry) return persistLicenseCheck(db, row, 'unavailable', now);
    return persistLicenseCheck(db, row, currentExpiry > now ? 'active' : 'expired', now, currentExpiry);
  } catch {
    return persistLicenseCheck(db, row, 'unavailable', now);
  }
}

async function revalidateLicenseRows(db, env, rows, setPhase = () => {}) {
  const checked = [];
  for (const row of rows) checked.push(await revalidateLicenseRow(db, env, row, setPhase));
  return checked;
}

async function checkLauncherLicenseEntitlement(db, env, discordId, setPhase = () => {}) {
  const result = await db.prepare('SELECT id, fingerprint, discord_id, linked_at, expires_at, key_ciphertext, key_status, last_checked_at FROM aurora_launcher_license_links WHERE discord_id = ? ORDER BY linked_at DESC')
    .bind(discordId).all();
  let unavailable = false;
  for (const row of result.results) {
    const checked = await revalidateLicenseRow(db, env, row, setPhase);
    if (checked.key_status === 'active' && Number(checked.expires_at) > Date.now()) return { allowed: true, unavailable: false };
    if (checked.key_status === 'unavailable') unavailable = true;
  }
  return { allowed: false, unavailable };
}

async function myLicenseLinks(request, env, setPhase) {
  if (request.method !== 'GET') return out({ error: 'Method not allowed.' }, 405);
  const auth = await requireMember(request, env);
  if (!auth.user) return out({ error: auth.error }, auth.status);
  if (!await rateLimit(env.DB, request, 'license-status', 20, 60 * 1000)) return out({ error: 'Too many license checks. Please wait a minute.' }, 429);
  const result = await env.DB.prepare('SELECT id, fingerprint, discord_id, linked_at, expires_at, key_ciphertext, key_status, last_checked_at FROM aurora_launcher_license_links WHERE discord_id = ? ORDER BY linked_at DESC LIMIT 50')
    .bind(auth.user.id).all();
  const links = await revalidateLicenseRows(env.DB, env, result.results, setPhase);
  return out({ links: links.map(publicLicenseLink) });
}

async function linkLicense(request, env, setPhase) {
  if (request.method !== 'POST') return out({ error: 'Method not allowed.' }, 405);
  const auth = await requireMember(request, env);
  if (!auth.user) return out({ error: auth.error }, auth.status);
  if (request.headers.get('Origin') !== auth.origin || (request.headers.get('Sec-Fetch-Site') || 'same-origin') !== 'same-origin') {
    return out({ error: 'Forbidden.' }, 403);
  }
  const body = await readJson(request, 1024);
  const key = typeof body?.key === 'string' ? body.key.trim() : '';
  const code = typeof body?.code === 'string' ? body.code.trim() : '';
  if ((body?.code !== undefined && typeof body.code !== 'string') || !/^[\x21-\x7e]{6,256}$/.test(key) || code.length > 32 || !/^[\x21-\x7e]*$/.test(code)) {
    return out({ error: 'Enter a valid KeyAuth key and, if required, a valid authenticator code.' }, 400);
  }
  if (!await rateLimit(env.DB, request, 'license-link', 8, 15 * 60 * 1000)) {
    return out({ error: 'Too many license-link attempts. Please wait 15 minutes before trying again.' }, 429);
  }
  try { await licenseCryptoKey(env); configuredSellerKey(env); }
  catch { return out({ error: 'Automatic KeyAuth checks are not configured yet. Please contact the site administrator.' }, 503); }

  const now = Date.now();
  const fingerprint = await sha('auroraclient-license-v1\0' + key.toUpperCase());
  const current = await env.DB.prepare('SELECT id, discord_id, linked_at, expires_at, key_ciphertext, key_status, last_checked_at FROM aurora_launcher_license_links WHERE fingerprint = ?')
    .bind(fingerprint).first();
  const alreadyLinked = !!current && current.discord_id === auth.user.id;
  if (current && current.discord_id !== auth.user.id && Number(current.expires_at) > now) {
    return out({ error: 'This KeyAuth key is already linked to another Discord account.' }, 409);
  }

  let verified;
  try {
    verified = await verifyKeyAuthLicense(key, fingerprint, code, env, setPhase, 'license-link');
  } catch {
    return out({ error: 'KeyAuth verification is temporarily unavailable. Please try again later.' }, 503);
  }
  if (verified?.success !== true) {
    const status = failedLicenseStatus(verified);
    if (alreadyLinked) await persistLicenseCheck(env.DB, current, status, now);
    const message = typeof verified?.message === 'string' ? verified.message : '';
    if (/hwid|hardware[ -]?id/i.test(message)) {
      return out({ error: 'KeyAuth says this key is locked to a different hardware ID. An admin may need to reset its KeyAuth HWID before you can link it for account-wide use.' }, 409);
    }
    return out({ error: 'KeyAuth rejected this key or authenticator code. Check the details and try again.' }, 401);
  }
  const expiresAt = keyAuthSubscriptionExpiry(verified, key);
  if (!expiresAt) {
    if (alreadyLinked) await persistLicenseCheck(env.DB, current, 'unavailable', now);
    return out({ error: 'KeyAuth verified the key but returned no usable subscription expiry. Please ask an admin to check its KeyAuth subscription.' }, 502);
  }
  if (expiresAt <= now) {
    if (alreadyLinked) await persistLicenseCheck(env.DB, current, 'expired', now, expiresAt);
    return out({ error: 'KeyAuth reports that this license has expired.' }, 401);
  }
  let exists;
  try { exists = await verifyKeyAuthLicenseExists(key, env, setPhase, 'license-link'); }
  catch { return out({ error: 'KeyAuth Seller API could not verify this license. Please try again later or contact the site administrator.' }, 503); }
  if (!exists) {
    if (alreadyLinked) await persistLicenseCheck(env.DB, current, 'revoked', now);
    return out({ error: 'The KeyAuth Seller API no longer finds this license. It may have been deleted or revoked.' }, 401);
  }

  const id = crypto.randomUUID();
  const row = { id, fingerprint, discord_id: auth.user.id };
  const keyCiphertext = await encryptLicenseKey(key, env, row);
  const result = await env.DB.prepare(`INSERT INTO aurora_launcher_license_links (id, fingerprint, discord_id, linked_at, expires_at, key_ciphertext, key_status, last_checked_at)
    VALUES (?, ?, ?, ?, ?, ?, 'active', ?)
    ON CONFLICT(fingerprint) DO UPDATE SET
      id = excluded.id,
      discord_id = excluded.discord_id,
      linked_at = excluded.linked_at,
      expires_at = excluded.expires_at,
      key_ciphertext = excluded.key_ciphertext,
      key_status = 'active',
      last_checked_at = excluded.last_checked_at
    WHERE aurora_launcher_license_links.discord_id = excluded.discord_id
       OR aurora_launcher_license_links.expires_at <= ?`)
    .bind(id, fingerprint, auth.user.id, now, expiresAt, keyCiphertext, now, now).run();
  if (!Number(result.meta?.changes || 0)) {
    const owner = await env.DB.prepare('SELECT discord_id, expires_at FROM aurora_launcher_license_links WHERE fingerprint = ?').bind(fingerprint).first();
    if (owner && owner.discord_id !== auth.user.id && Number(owner.expires_at) > Date.now()) {
      return out({ error: 'This KeyAuth key is already linked to another Discord account.' }, 409);
    }
    return out({ error: 'The license could not be linked. Please retry.' }, 409);
  }
  return out({ ok: true, alreadyLinked, link: publicLicenseLink({ id, key_ciphertext: keyCiphertext, linked_at: now, expires_at: expiresAt, key_status: 'active', last_checked_at: now }) }, alreadyLinked ? 200 : 201);
}

async function adminLicenseLinks(request, env) {
  const auth = await requireMember(request, env);
  if (!auth.user) return out({ error: auth.error }, auth.status);
  if (!['founder', 'admin', 'staff'].includes(auth.user.role)) return out({ error: 'Forbidden.' }, 403);

  if (request.method === 'GET') {
    const url = new URL(request.url);
    const offset = Math.max(0, Math.min(1000000, Number.parseInt(url.searchParams.get('offset') || '0', 10) || 0));
    const rows = await env.DB.prepare(`SELECT l.id, l.discord_id, a.username, l.linked_at, l.expires_at, l.key_ciphertext, l.key_status, l.last_checked_at
      FROM aurora_launcher_license_links l
      LEFT JOIN aurora_accounts a ON a.discord_id = l.discord_id
      ORDER BY l.linked_at DESC LIMIT 50 OFFSET ?`).bind(offset).all();
    return out({
      links: rows.results.map(row => ({
        ...publicLicenseLink(row),
        discordId: row.discord_id,
        username: typeof row.username === 'string' ? row.username.slice(0, 100) : 'Unknown Discord user'
      })),
      offset,
      hasMore: rows.results.length === 50
    });
  }

  if (request.method !== 'DELETE') return out({ error: 'Method not allowed.' }, 405);
  if (request.headers.get('Origin') !== auth.origin || (request.headers.get('Sec-Fetch-Site') || 'same-origin') !== 'same-origin') {
    return out({ error: 'Forbidden.' }, 403);
  }
  if (!await rateLimit(env.DB, request, 'license-unlink', 30, 60 * 60 * 1000)) {
    return out({ error: 'Too many unlink requests. Please try again later.' }, 429);
  }
  const body = await readJson(request, 512);
  const id = typeof body?.id === 'string' ? body.id : '';
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(id)) {
    return out({ error: 'Invalid license link.' }, 400);
  }
  const removed = await env.DB.prepare('DELETE FROM aurora_launcher_license_links WHERE id = ?').bind(id).run();
  if (!Number(removed.meta?.changes || 0)) return out({ error: 'License link not found.' }, 404);
  return out({ ok: true });
}

export async function checkLauncherLicenseLinks(env) {
  if (!env?.DB || typeof env.KEYAUTH_LICENSE_ENCRYPTION_KEY !== 'string' || !/^[a-f0-9]{64}$/i.test(env.KEYAUTH_LICENSE_ENCRYPTION_KEY.trim())) return 0;
  try {
    configuredSellerKey(env);
    await setup(env.DB);
    await licenseCryptoKey(env);
    const rows = await env.DB.prepare(`SELECT id, fingerprint, discord_id, linked_at, expires_at, key_ciphertext, key_status, last_checked_at
      FROM aurora_launcher_license_links
      WHERE key_ciphertext IS NOT NULL AND key_status != 'revoked'
      ORDER BY COALESCE(last_checked_at, 0) ASC, linked_at ASC LIMIT 10`).all();
    for (let index = 0; index < rows.results.length; index += 5) {
      await Promise.allSettled(rows.results.slice(index, index + 5).map(row => revalidateLicenseRow(env.DB, env, row)));
    }
    return rows.results.length;
  } catch (error) {
    console.error('Scheduled KeyAuth license check failed:', error?.name || 'Error');
    return 0;
  }
}

export async function handleLauncher(request, env) {
  let phase = 'start';
  const setPhase = value => { phase = value; };
  try {
    if (!env.DB || !env.LAUNCHER_DLL || !env.AUTH_ORIGIN || !env.ADMIN_DISCORD_ID) return out({ error: 'Launcher service is not configured.' }, 503);
    const origin = configuredOrigin(request, env);
    if (!origin || !/^\d{16,20}$/.test(env.ADMIN_DISCORD_ID)) return out({ error: 'Service unavailable on this host.' }, 503);
    await setup(env.DB);
    const path = new URL(request.url).pathname;

    if (path === '/api/launcher/discord/start') return await startDiscordPairing(request, env, origin);
    if (path === '/api/launcher/discord/approve') return await approveDiscordPairing(request, env);
    if (path === '/api/launcher/discord/poll') return await pollDiscordPairing(request, env);
    if (path === '/api/launcher/profile/avatar') return await launcherProfileAvatar(request, env);
    if (path === '/api/launcher/admin/access') return await adminAccess(request, env);
    if (path === '/api/launcher/license/me') return await myLicenseLinks(request, env, setPhase);
    if (path === '/api/launcher/license/link') return await linkLicense(request, env, setPhase);
    if (path === '/api/launcher/license/admin') return await adminLicenseLinks(request, env);

    if (path === '/api/launcher/dll') {
      if (request.method !== 'GET') return out({ error: 'Method not allowed.' }, 405);
      const identity = await launcherIdentity(request, env);
      if (!identity) return out({ error: 'Authentication required or launcher session expired. Sign in again.' }, 401);
      if (identity.role === 'banned') return out({ error: 'This Discord account is blocked from launcher access.' }, 403);
      const currentPolicy = await policy(env.DB);
      if (!ALWAYS_BYPASS_ROLES.includes(identity.role) && !currentPolicy.enabled) {
        if (!await rateLimit(env.DB, request, 'license-dll:' + identity.id, 12, 60 * 1000)) return out({ error: 'Too many launcher license checks. Please wait a minute.' }, 429);
        const license = await checkLauncherLicenseEntitlement(env.DB, env, identity.id, setPhase);
        if (license.unavailable) return out({ error: 'KeyAuth could not be reached to verify this license. Access is blocked until a check succeeds; please try again shortly.' }, 503);
        if (!license.allowed) return out({ error: LICENSE_LINK_REQUIRED }, 403);
      }
      const file = await env.LAUNCHER_DLL.get('downloads/AuroraClient.dll');
      if (!file) return out({ error: 'DLL not available.' }, 404);
      if (!Number.isSafeInteger(file.size) || file.size <= 0 || file.size > 16 * 1024 * 1024) return out({ error: 'Invalid DLL size.' }, 503);
      const bytes = await file.arrayBuffer();
      if (bytes.byteLength !== file.size) return out({ error: 'Invalid DLL size.' }, 503);
      const digest = await crypto.subtle.digest('SHA-256', bytes);
      return new Response(bytes, { headers: { ...H, 'Content-Type': 'application/octet-stream', 'Content-Length': String(file.size), 'X-Content-SHA256': hex(digest) } });
    }

    return out({ error: 'Not found.' }, 404);
  } catch (error) {
    console.error('Launcher service error:', error?.name || 'Error', 'phase:', phase);
    return out({ error: 'Launcher service temporarily unavailable.' }, 503);
  }
}
