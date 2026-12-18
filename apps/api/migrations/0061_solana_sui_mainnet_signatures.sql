-- M3b (Solana and Sui mainnet demo sends; docs/architecture.md "Mainnet demo"): a `mainnet_signature` row of
-- `user_events` may name 'solana' or 'sui', and its address is checked by chain. Expand-only for every row an API has
-- written: the one shape valid before and not after is a `key_exported` row naming 'solana' or 'sui' with an address
-- (42 to 56 characters, not that chain's length), and no API writes an address on an export (always NULL). Were one
-- there, its copy would fail the new CHECK and the whole file roll back, the old table untouched. An API from before M3
-- reads and writes the table unchanged. Apply it before the API that records
-- Solana and Sui demo signatures; an API ahead of it answers 503 `event_unavailable` for those reports only (the
-- report is best effort: the signature is not touched), and every other event is recorded as before.
--
-- SQLite can't alter a CHECK, so the table is rebuilt as 0053 did: the same columns, rows, ids and three indexes. The
-- copy checks itself before the DROP (a difference inserts 0, the CHECK refuses it, and the whole file rolls back with
-- the old table untouched: D1 runs the file as one transaction). No trigger, view or foreign key references
-- `user_events`, and it references no table (checked against every migration to 0060, other branches' included).

-- Two CHECKs change:
-- - the address: Solana 32 to 44 characters (the base58 of 32 bytes), Sui exactly 66 ("0x" and 64 lowercase hex), the
--   others 42 to 56 as before (EVM 42, Stellar 56). A `key_exported` row has no address.
-- - a mainnet demo signature names any chain but NEAR (D726: the demo never signs on NEAR); it was Stellar and EVM.
-- `network` (1 to 16 characters) already takes `mainnet`.
CREATE TABLE user_events_new (
  id         INTEGER PRIMARY KEY,
  kind       TEXT NOT NULL CHECK (kind IN ('key_exported', 'mainnet_signature')),
  app_id     TEXT,
  scope_id   TEXT NOT NULL,
  user_id    TEXT CHECK (user_id IS NULL OR (user_id GLOB 'hu_*' AND length(user_id) = 29)),
  chain      TEXT CHECK (chain IS NULL OR chain IN ('stellar', 'evm', 'near', 'solana', 'sui')),
  network    TEXT CHECK (network IS NULL OR (length(network) BETWEEN 1 AND 16)),
  address    TEXT CHECK (address IS NULL OR CASE chain WHEN 'solana' THEN length(address) BETWEEN 32 AND 44 WHEN 'sui' THEN length(address) = 66 ELSE length(address) BETWEEN 42 AND 56 END),
  usd_micros INTEGER CHECK (usd_micros IS NULL OR usd_micros >= 0),
  request_id TEXT NOT NULL,
  at         INTEGER NOT NULL CHECK (at >= 0),
  CHECK (kind <> 'key_exported' OR user_id IS NOT NULL),
  CHECK (kind <> 'mainnet_signature' OR (user_id IS NOT NULL AND address IS NOT NULL AND chain IS NOT NULL AND network IS NOT NULL)),
  CHECK (kind <> 'mainnet_signature' OR chain <> 'near'),
  CHECK (app_id IS NOT NULL OR kind = 'key_exported')
);
INSERT INTO user_events_new (id, kind, app_id, scope_id, user_id, chain, network, address, usd_micros, request_id, at)
  SELECT id, kind, app_id, scope_id, user_id, chain, network, address, usd_micros, request_id, at FROM user_events;
CREATE TABLE events_copy_check (ok INTEGER NOT NULL CHECK (ok = 1));
INSERT INTO events_copy_check (ok)
  SELECT NOT EXISTS (SELECT * FROM user_events EXCEPT SELECT * FROM user_events_new)
     AND NOT EXISTS (SELECT * FROM user_events_new EXCEPT SELECT * FROM user_events)
     AND (SELECT COUNT(*) FROM user_events) = (SELECT COUNT(*) FROM user_events_new);
DROP TABLE events_copy_check;
DROP TABLE user_events;
ALTER TABLE user_events_new RENAME TO user_events;
CREATE INDEX user_events_user ON user_events (user_id, kind, at DESC);
CREATE INDEX user_events_address ON user_events (address, at DESC);
CREATE INDEX user_events_app ON user_events (app_id, kind, at DESC);
