-- D996 (the Tech Lead's "B" of 2026-12-09, after PR 277's security review): a record of explicitly revoked vault
-- shares that outlives the share's own row. Numbered 0044 (2026-12-09: `feat/signin-no-email-wait`, whose own file
-- was to be 0044, had not merged and takes 0045).
--
-- Why: a share's row is deleted by the cron once the share is revoked or past its end, and 24 hours old
-- (`pruneShares`). From then on every share action about it got `404 unknown_share`, so a browser that came back
-- later could no longer learn that its device had been signed out (Passport Home's "Sign out this device"), and the
-- saved copy of its short addresses (D992) stayed until its 90 days. With this table a share action signed by the
-- share's own session key is still answered `410 share_revoked` after the row is gone (src/vault/endpoints.ts
-- `goneShare`).
--
-- What is kept, and what is not:
--   * `share_key`: HMAC-SHA256 under an API secret of (the app's id, the share's id). The share id itself is not
--     stored and cannot be worked out from it.
--   * `app_id`: the share's app (deleted with the app, as its shares are).
--   * `masked_pk`: the share's Ed25519 session PUBLIC key (32 bytes) XORed with a second HMAC under the same secret,
--     over another label and the same (app id, share id). The question is checked against the share's own key:
--     without it this table could only answer an unsigned "was share X revoked", which is not acceptable.
--     PERSONAL DATA: a session public key links to a person. The contract call that opened the session
--     (`create_session`, or `login`) is a public, permanent transaction that carries the key next to the sign-in
--     token, so anyone holding the key can find the account in chain history. That is why it is stored masked: the
--     database alone, and even the database with the secret, gives no key without the share's id, which is in no
--     table once the share's row is pruned (the browser holds it). The mask does NOT help against someone who has
--     the secret and the share id (a copy of the database from while the share's row still existed has both ids and
--     keys in the clear, as `vault_shares` always had), and it hides neither the app nor the time: the table still
--     says how many devices were signed out of which app, and when. An erasure request does not reach these rows
--     (they are not keyed by person); they go 91 days after the revoke.
--   * `revoked_at`: when (unix ms). The cron deletes a row `REVOKED_SHARE_KEEP_MS` after it (src/vault/revoked-shares.ts).
--   Nothing else about the person or the device: no path, no path hash, no site, no device label, no counter, no
--   wrapped key.
--
-- How it is written: `vault_shares` gets two nullable columns, `revoked_key` (the first HMAC) and `revoked_pk` (the
-- masked key), both worked out by the API when it makes the share (SQLite can compute neither), and a trigger copies
-- them, with the row's app and revoke time, into `revoked_shares` in the very statement that gives the share its
-- revoke time. So EVERY path that revokes a share writes the record atomically, and none can forget to:
--   1. this device's sign-out (POST /v1/vault/revoke: `advanceShare`, kind `revoke`), a newer sign-in replacing the
--      session included (the vault revokes the older share the same way);
--   2. "sign out my other devices" (POST /v1/vault/revoke-all: `revokeAllFrom`);
--   3. Passport Home's "Sign out this device" (`home/revoke.ts` `revokeShareRow`);
--   4. a change of the account's linked sign-in methods (`links.ts` `revokeAccountShares`: every share of the account
--      in the scope);
--   5. the app no longer keeping logins, or the share's site removed from the app (`markRevoked`, at the share's next
--      use: what staff or the app's owner did, taking effect);
--   6. staff's incident command (packages/playbooks `revokeAllShares`: one UPDATE that gives every live share its
--      revoke time, run by hand through wrangler during an incident): one record per share, in that statement.
-- NOT written: a share that merely ran out (its `revoked_at` stays NULL), and the cron's pruning (a DELETE, which the
-- trigger does not see). A share made before this migration, or by an API without the secret, has neither column
-- and leaves no record: for it the question is answered only while its row exists, as before.
--
-- Schema only: two nullable columns with no DEFAULT (SQLite adds them without rewriting a row; every existing share
-- reads NULL), one new table, two indexes, one trigger. No table is rebuilt; no existing index, trigger, CHECK or view
-- changes; no ledger table is touched (the migration's test holds every other table's schema and rows equal across
-- it). Running it twice fails on the ADD COLUMN ("duplicate column name"), which `d1_migrations` prevents.
--
-- Order: before the API of this build (it names both columns in every share it makes; its `deploy` requires this
-- file's name in `d1_migrations`). An older API on this schema is fine: it never names the columns, so its shares
-- leave no record. Applied by a person on a deployed env; `deploy:prepare` lists it.
ALTER TABLE vault_shares ADD COLUMN revoked_key BLOB CHECK (revoked_key IS NULL OR length(revoked_key) = 32);
ALTER TABLE vault_shares ADD COLUMN revoked_pk BLOB CHECK (revoked_pk IS NULL OR length(revoked_pk) = 32);

CREATE TABLE revoked_shares (
  share_key  BLOB    PRIMARY KEY CHECK (typeof(share_key) = 'blob' AND length(share_key) = 32),
  app_id     TEXT    NOT NULL REFERENCES apps (id) ON DELETE CASCADE,
  masked_pk  BLOB    NOT NULL CHECK (typeof(masked_pk) = 'blob' AND length(masked_pk) = 32),
  revoked_at INTEGER NOT NULL CHECK (revoked_at > 0)
) WITHOUT ROWID;

CREATE INDEX revoked_shares_revoked_at ON revoked_shares (revoked_at);
CREATE INDEX revoked_shares_app ON revoked_shares (app_id);

-- Fires once per share, when it gets its revoke time (never when one is cleared or changed, which no code does). A
-- share with only one of the two columns (no code writes such a row) leaves no record rather than an unmasked one.
CREATE TRIGGER vault_shares_revoked_record
AFTER UPDATE OF revoked_at ON vault_shares
WHEN OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL AND NEW.revoked_key IS NOT NULL AND NEW.revoked_pk IS NOT NULL
BEGIN
  INSERT OR IGNORE INTO revoked_shares (share_key, app_id, masked_pk, revoked_at) VALUES (NEW.revoked_key, NEW.app_id, NEW.revoked_pk, NEW.revoked_at);
END;
