# Website Worker: Discord launcher access and live KeyAuth validation

## User flow

1. A member signs in to `auroraclient.cc` with Discord and opens **Your space**.
2. They submit a KeyAuth license key and, if required, a current authenticator code. The Worker verifies the key server-side.
3. D1 stores a domain-separated SHA-256 key fingerprint, the Discord ID, link time, verified expiry, AES-GCM ciphertext of the key, current validation status, and last-check time. The plaintext key and authenticator code are never stored in D1 or returned to the browser. Only the Worker can decrypt the ciphertext with `KEYAUTH_LICENSE_ENCRYPTION_KEY`.
4. The Worker revalidates the key when the member opens or refreshes the license section (and every five minutes while it stays open), before each protected DLL download, and through the scheduled background sweep. Each check uses the KeyAuth app login to refresh expiry plus the Seller API `verify` endpoint to confirm that the license record still exists. The seller-side check catches a deleted license even if a converted KeyAuth user can still log in. Expired or missing/deleted/revoked keys are marked and cannot grant licensed access.

Each key is bound to one Discord account at a time and works on that account’s PCs. The Worker sends a deterministic key-derived HWID, not a physical PC ID. Existing PC-locked keys may need an admin HWID reset before linking. A revoked/deleted link remains in D1 for status/admin management, but it does not authorize access; admin/staff removal immediately deletes its ciphertext and binding.

Launcher pairing uses the same short-lived code in the app and on the website; members compare the codes before approving. The launcher displays the website account name and uploaded profile picture, or the name’s initial if no picture is set.

Legacy rows from the fingerprint-only design cannot be revalidated, since the source keys were discarded. Those members must submit their key once again after the encryption secret is configured. A fresh authenticator code is not stored. If KeyAuth requires a code on every license login, an automatic re-check cannot reuse the one-time code; it reports `verification_required` and licensed access fails closed. Seamless support for those keys needs a separate seller/API or interactive re-auth flow. If KeyAuth is unavailable or returns an unverifiable response, licensed access also fails closed.

## Access policy

- Any non-banned member can connect a Discord account to the launcher, regardless of Free Mode. Pairing is sign-in only and does not grant a protected DLL download.
- `ADMIN_DISCORD_ID` is treated as founder; `founder` and `admin` bypass the license requirement.
- With `launcher_free_mode = 'on'`, any non-banned Discord account can use the launcher regardless of KeyAuth status.
- With Free Mode OFF, all other accounts need a freshly verified, unexpired link before the protected DLL is served. The DLL endpoint enforces this even after Discord pairing succeeds.
- Free Mode is presented publicly as a limited event that runs once a month for one week. While it is ON, new trial-key assignment is paused during sign-in and on the trial endpoint. Existing assigned trial keys remain accessible; eligible accounts created during Free Mode can receive a key after it is turned OFF.
- Optional `co_dev`, `beta_tester`, and `creator` bypasses have been removed; old `launcher_bypass_roles` values are ignored. The `staff` role can manage launcher license links and publish or delete changelog entries, but it does not bypass license checks or grant general admin tools.

## API routes

- `GET /api/changelog` — public, newest-first release notes with automatic server-generated publish dates and pagination.
- `POST /api/changelog` — publish a new release note. Founder, admin, and staff roles only; the Worker supplies the timestamp and does not accept a client-provided post date.
- `DELETE /api/changelog` — permanently delete an entry by `{ "id": "…" }`. Founder, admin, and staff roles only; same-origin protected.
- `GET /api/download/status` — reports Free Mode, launcher-file availability, and the signed-in account’s download eligibility without returning license keys.
- `GET /api/download/client` — serves `AuroraClient.exe`. During Free Mode any signed-in, non-banned account can download; otherwise an assigned trial, Christmas, or paid key is required, with founder/admin bypass.
- `POST /api/launcher/license/link` — member-only KeyAuth verification and Discord binding; same-origin and rate-limited; accepts `{ "key": "…", "code": "…" }`.
- `GET /api/launcher/license/me` — re-checks the signed-in member’s links and returns status/expiry/last-check time, never key material.
- `GET /api/launcher/license/admin?offset=0` — founder/admin/staff listing with username, Discord ID, expiry, status, last-check time, and opaque link ID; never returns the fingerprint or ciphertext.
- `DELETE /api/launcher/license/admin` — founder/admin/staff remove a link by opaque ID; same-origin protected; deletes the row and ciphertext.
- `GET /api/launcher/profile/avatar` — returns only the signed-in launcher's own uploaded website avatar; a missing avatar returns 404 so the launcher can show its initial-based placeholder.
- `/api/launcher/login` remains removed. The launcher does not send KeyAuth credentials; KeyAuth verification stays inside the Worker.
- `/api/launcher/admin/access` reads/writes Free Mode only.

The Worker creates `aurora_launcher_license_links` and its index on first use, and adds the `key_ciphertext`, `key_status`, and `last_checked_at` columns if upgrading a legacy table. `key_status` values include `active`, `expired`, `revoked`, `verification_required`, `unavailable`, and `relink_required`.

## KeyAuth and encryption configuration

The Worker uses the configured KeyAuth application name, owner ID, version, and public response-verification key. Subscription expiry is read from `info.subscriptions[].expiry` as Unix seconds. If a subscription includes its key, only the matching key’s expiry is used; if KeyAuth omits keys, a single unambiguous subscription is accepted. Ambiguous multi-subscription responses fail closed. Explicit `lifetime`, `never`, `permanent`, and `forever` values are supported.

`KEYAUTH_LICENSE_ENCRYPTION_KEY` is required. Generate 32 random bytes as a 64-character hexadecimal value and set it as a Worker secret (`wrangler secret put KEYAUTH_LICENSE_ENCRYPTION_KEY`). Do not put it in `wrangler.toml`, source control, a URL, or frontend code. Keep it backed up and stable; secret loss/rotation requires re-linking unless existing ciphertext is re-encrypted with the previous secret. Never log or return decrypted key data.

`KEYAUTH_SELLER_KEY` is also required as a Cloudflare Worker secret. It is the KeyAuth Seller API key used by the server-side `type=verify` request. Set it with `wrangler secret put KEYAUTH_SELLER_KEY`; never put it in `wrangler.toml`, source control, chat, or the browser. KeyAuth documents this endpoint as GET, so the Worker sends the seller key and license key to KeyAuth over HTTPS in the outbound query. The Worker code does not log or expose them to the browser; verify your provider/logging settings before production rollout.

If KeyAuth hash checking is enabled, separately set the Worker variable `KEYAUTH_APP_HASH` to the current expected 32-character MD5. The init request omits `hash` when it is unset. A physical-HWID-bound key may need an admin reset before the deterministic key-derived HWID is accepted.

`wrangler.toml` already has a five-minute cron. Each scheduled sweep checks up to 10 of the least-recently checked non-revoked records; direct member-page and DLL checks are not delayed by that batch. Existing expired links can be updated if KeyAuth reports a renewed expiry. In the admin view, `lastCheckedAt` indicates freshness.

## Deployment and testing

Deploy the Worker/static assets and set both `KEYAUTH_LICENSE_ENCRYPTION_KEY` and `KEYAUTH_SELLER_KEY` before asking members to re-link. Keep the existing D1 binding `DB`, private R2 binding `LAUNCHER_DLL`, `AUTH_ORIGIN`, `ADMIN_DISCORD_ID`, and Discord OAuth settings. The callback remains `https://auroraclient.cc/api/auth/callback`.

No live KeyAuth, Discord OAuth, Cloudflare D1/R2, or deployment verification has been performed locally. Before rollout, verify KeyAuth signatures/response shapes, expiry updates, and Seller API `verify` results for an active used license and a deleted license (including the `userToo` behavior). Also test 2FA-required behavior, deterministic HWID, D1 uniqueness/migration, Free Mode ON/OFF, bans, admin unlink, and protected DLL delivery with test keys.


## Desktop launcher sign-in

The desktop launcher now uses the same Discord account as the website. It starts a short-lived device pairing at `/api/launcher/discord/start`, opens the returned verification link in the system browser, and polls `/api/launcher/discord/poll` for a scoped launcher session. The launcher does not collect or store KeyAuth license keys; members link and manage those from **Your space → Launcher license** on the website. The Worker checks the linked license and access policy before serving the private DLL.

## Admin and authentication setup

The admin workspace is included in the site and is protected by Worker-side roles. Before deploying, configure the Worker’s Discord OAuth settings and `ADMIN_DISCORD_ID` as secrets, set `AUTH_ORIGIN` to the site origin, and add Discord bot/guild settings if automatic server joining is enabled. Keep KeyAuth and encryption secrets in Worker secret storage; never put them in this repository, browser code, or launcher settings. The attached `wrangler.toml` contains the D1/R2/asset bindings, but the supplied source does not include live OAuth or KeyAuth secrets, so production sign-in and admin access still depend on those values being configured in Cloudflare.
