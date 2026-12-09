-- D996 (the Tech Lead's "B" of 2026-12-09, after PR 277's security review): a record of explicitly revoked vault
-- shares that outlives the share's own row. Numbered 0045: 0044 is `0044_late_match_switch.sql` on
-- `feat/signin-no-email-wait` (not merged when this was written); the two touch different tables and apply in either
-- order.
--
-- Why: a share's row is deleted 24 hours after the share was made, revoked or not (`pruneShares`). A browser whose
-- session ran out and that comes back later than that could no longer learn that its device had been signed out
-- (Passport Home's "Sign out this device"), so the saved copy of its short addresses (D992) stayed until its 90 days.
-- With this table the vault's signed question (POST /v1/vault/share-revoked) is still answered after the row is gone.
--
-- What is kept, and what is not:
--   * `share_key`: HMAC-SHA256 under an API secret of (the app's id, the share's id, its session public key). Neither
--     the share id nor the public key is stored, and neither can be worked out from it. Only someone who already
--     holds that share's id AND its session key pair can ask about it (the question is signed by that key).
--   * `app_id`: the share's app (deleted with the app, as its shares are).
--   * `revoked_at`: when (unix ms). The cron deletes a row `REVOKED_SHARE_KEEP_MS` after it (src/vault/revoked-shares.ts).
--   Nothing about the person: no path, no path hash, no origin, no device label, no counter.
--
-- How it is written: `vault_shares` gets a nullable `revoked_key` (the same HMAC, worked out by the API when it makes
-- the share: SQLite cannot compute it), and a trigger copies it into `revoked_shares` in the very statement that gives
-- the share its revoke time. So EVERY path that revokes a share writes the record atomically, and none can forget to:
--   1. this device's sign-out (POST /v1/vault/revoke: `advanceShare`, kind `revoke`), a newer sign-in replacing the
--      session included (the vault revokes the older share the same way);
--   2. "sign out my other devices" (POST /v1/vault/revoke-all: `revokeAllFrom`);
--   3. Passport Home's "Sign out this device" (`home/revoke.ts` `revokeShareRow`);
--   4. a change of the account's linked sign-in methods (`links.ts` `revokeAccountShares`: every share of the account
--      in the scope);
--   5. the app no longer keeping logins, or the share's site removed from the app (`markRevoked`, at the share's next
--      use).
-- NOT written: a share that merely ran out (its `revoked_at` stays NULL), and the cron's pruning (a DELETE, which the
-- trigger does not see). A share made before this migration, or by an API without the secret, has no `revoked_key`
-- and leaves no record: for it the question is answered only while its row exists, as before.
--
-- Schema only: one nullable column with no DEFAULT (SQLite adds it without rewriting a row; every existing share reads
-- NULL), one new table, one index, one trigger. No table is rebuilt; no existing index, trigger, CHECK or view changes;
-- no ledger table is touched (`ledger-check` reads `identical` across it, tested). Running it twice fails on the ADD
-- COLUMN ("duplicate column name"), which `d1_migrations` prevents.
--
-- Order: before the API of this build (it names `revoked_key` in every share it makes; its `deploy` requires this
-- file's name in `d1_migrations`). An older API on this schema is fine: it never names the column, so its shares
-- leave no record. Applied by a person on a deployed env; `deploy:prepare` lists it.
ALTER TABLE vault_shares ADD COLUMN revoked_key BLOB CHECK (revoked_key IS NULL OR length(revoked_key) = 32);

CREATE TABLE revoked_shares (
  share_key  BLOB    PRIMARY KEY CHECK (typeof(share_key) = 'blob' AND length(share_key) = 32),
  app_id     TEXT    NOT NULL REFERENCES apps (id) ON DELETE CASCADE,
  revoked_at INTEGER NOT NULL CHECK (revoked_at > 0)
) WITHOUT ROWID;

CREATE INDEX revoked_shares_revoked_at ON revoked_shares (revoked_at);
CREATE INDEX revoked_shares_app ON revoked_shares (app_id);

-- Fires once per share, when it gets its revoke time (never when one is cleared or changed, which no code does).
CREATE TRIGGER vault_shares_revoked_record
AFTER UPDATE OF revoked_at ON vault_shares
WHEN OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL AND NEW.revoked_key IS NOT NULL
BEGIN
  INSERT OR IGNORE INTO revoked_shares (share_key, app_id, revoked_at) VALUES (NEW.revoked_key, NEW.app_id, NEW.revoked_at);
END;
