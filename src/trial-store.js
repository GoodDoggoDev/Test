// New accounts become trial-eligible, but a key is not assigned while launcher Free Mode is ON.
export async function setupTrials(db) {
  await db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS aurora_site_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)"),
    db.prepare("CREATE TABLE IF NOT EXISTS aurora_trial_eligible (discord_id TEXT PRIMARY KEY, created_at INTEGER NOT NULL)"),
    db.prepare("CREATE TABLE IF NOT EXISTS aurora_trial_keys (id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL UNIQUE, ciphertext TEXT NOT NULL, discord_id TEXT UNIQUE, created_at INTEGER NOT NULL, assigned_at INTEGER)"),
    db.prepare("CREATE TRIGGER IF NOT EXISTS aurora_trial_new_account AFTER INSERT ON aurora_accounts BEGIN INSERT OR IGNORE INTO aurora_trial_eligible (discord_id,created_at) VALUES (NEW.discord_id,NEW.created_at); END")
  ]);
}

// The setting check lives in the UPDATE itself so OAuth callbacks and claim requests
// cannot race an admin turning Free Mode on and assign a new trial key afterwards.
export async function assignTrial(db, id) {
  const result = await db.prepare(`
    UPDATE aurora_trial_keys
    SET discord_id = ?, assigned_at = ?
    WHERE id = (
      SELECT id FROM aurora_trial_keys
      WHERE discord_id IS NULL
      ORDER BY created_at, id
      LIMIT 1
    )
      AND discord_id IS NULL
      AND EXISTS (SELECT 1 FROM aurora_trial_eligible WHERE discord_id = ?)
      AND NOT EXISTS (SELECT 1 FROM aurora_trial_keys WHERE discord_id = ?)
      AND COALESCE(
        (SELECT value FROM aurora_site_settings WHERE key = 'launcher_free_mode'),
        'off'
      ) <> 'on'
  `).bind(id, Date.now(), id, id).run();
  return (result.meta?.changes || 0) > 0;
}
