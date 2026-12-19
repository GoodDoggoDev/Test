import { setupChristmas } from './christmas.js';
import { setupDirect } from './direct-payments.js';
import { requireMember } from './auth.js';

const privateHeaders = {
  'Cache-Control': 'private, no-store, max-age=0',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer'
};
const CLIENT_OBJECT = 'downloads/AuroraClient.exe';
const BYPASS_ROLES = new Set(['admin', 'founder']);

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...privateHeaders, 'Content-Type': 'application/json; charset=utf-8' }
  });
}

const error = (message, status) => json({ error: message }, status);

async function isFreeModeOn(db) {
  const setting = await db.prepare("SELECT value FROM aurora_site_settings WHERE key = 'launcher_free_mode'").first();
  return setting?.value === 'on';
}

async function hasDownloadAccess(db, user, freeMode) {
  // A signed-in, non-banned member can get the launcher during Free Mode.
  if (freeMode || BYPASS_ROLES.has(user.role)) return true;

  const assignedTrial = await db.prepare('SELECT id FROM aurora_trial_keys WHERE discord_id = ? LIMIT 1').bind(user.id).first();
  if (assignedTrial) return true;

  await setupDirect(db);
  const paid = await db.prepare("SELECT k.id FROM aurora_paid_keys k JOIN aurora_direct_orders o ON o.id = k.order_id WHERE o.discord_id = ? AND o.status = 'paid' LIMIT 1").bind(user.id).first();
  if (paid) return true;

  await setupChristmas(db);
  const gift = await db.prepare('SELECT id FROM aurora_christmas_keys WHERE discord_id = ? LIMIT 1').bind(user.id).first();
  return !!gift;
}

async function clientAvailable(env) {
  if (!env.MEDIA || typeof env.MEDIA.head !== 'function') return false;
  try {
    return !!(await env.MEDIA.head(CLIENT_OBJECT));
  } catch {
    return false;
  }
}

// Public status for the download page. It never returns keys or license data.
export async function handleDownloadStatus(request, env) {
  if (request.method !== 'GET') return error('Method not allowed.', 405);
  if (!env.DB) return error('Download service is not configured.', 503);

  try {
    const auth = await requireMember(request, env);
    if (!auth.user && auth.status !== 401) return error(auth.error, auth.status);

    const [freeMode, fileAvailable] = await Promise.all([
      isFreeModeOn(env.DB),
      clientAvailable(env)
    ]);

    if (!auth.user) {
      return json({ signedIn: false, freemode: freeMode, canDownload: false, clientAvailable: fileAvailable });
    }

    const canDownload = await hasDownloadAccess(env.DB, auth.user, freeMode);
    return json({ signedIn: true, freemode: freeMode, canDownload, clientAvailable: fileAvailable });
  } catch (e) {
    console.error('Download status service error:', e?.name || 'Error');
    return error('Download status is temporarily unavailable.', 503);
  }
}

export async function handleDownload(request, env) {
  if (request.method !== 'GET') return error('Method not allowed.', 405);

  try {
    const auth = await requireMember(request, env);
    if (!auth.user) return error(auth.error, auth.status);

    const freeMode = await isFreeModeOn(env.DB);
    if (!await hasDownloadAccess(env.DB, auth.user, freeMode)) {
      return error('An assigned trial, Christmas, or paid key is required when Free Mode is off.', 403);
    }

    if (!env.MEDIA) return error('Download storage is not configured.', 503);
    const file = await env.MEDIA.get(CLIENT_OBJECT);
    if (!file) return error('The client download is not available yet.', 404);

    const headers = {
      ...privateHeaders,
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': 'attachment; filename="AuroraClient.exe"'
    };
    if (Number.isSafeInteger(file.size) && file.size >= 0) headers['Content-Length'] = String(file.size);
    return new Response(file.body, { status: 200, headers });
  } catch (e) {
    console.error('Download service error:', e?.name || 'Error');
    return error('The download is temporarily unavailable.', 503);
  }
}
