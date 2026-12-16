-- Sui as the directory's fifth wallet chain (Sui phase 1; docs/architecture.md "Wallet directory"). Two CHECKs widen
-- and one unique index is added, as 0052 did for Solana: expand-only for every API that reads or writes these tables.
-- Apply it before the API that writes Sui rows; an API ahead of it still works (a Sui wallet write is its own
-- statement and its failure leaves the other rows written; a Sui export is recorded with no chain), but no Sui address
-- is recorded until it is applied.
--
-- SQLite can't alter a CHECK, so each table is rebuilt: same columns, rows, keys and indexes. Each copy checks itself
-- before the DROP (a difference inserts 0, the CHECK refuses it, and the whole file rolls back with the old tables
-- untouched: D1 runs the file as one transaction). No table, trigger or view references either one
-- (`end_user_wallets` references `end_users`, which this file doesn't touch).

-- `end_user_wallets`: `chain` gains 'sui', whose `address` is exactly 66 characters ("0x" and 64 lowercase hex, the
-- BLAKE2b-256 of the flag and Ed25519 key); Solana keeps 32 to 44 and the other chains 42 to 64.
CREATE TABLE end_user_wallets_new (
  user_id       TEXT NOT NULL REFERENCES end_users (user_id) ON DELETE CASCADE,
  chain         TEXT NOT NULL CHECK (chain IN ('stellar', 'evm', 'near', 'solana', 'sui')),
  address       TEXT NOT NULL CHECK (CASE chain WHEN 'solana' THEN length(address) BETWEEN 32 AND 44 WHEN 'sui' THEN length(address) = 66 ELSE length(address) BETWEEN 42 AND 64 END),
  key_index     INTEGER NOT NULL CHECK (key_index >= 0 AND key_index < 2147483648),
  first_seen_at INTEGER NOT NULL CHECK (first_seen_at >= 0),
  last_used_at  INTEGER NOT NULL CHECK (last_used_at >= first_seen_at),
  PRIMARY KEY (user_id, chain, address)
);
INSERT INTO end_user_wallets_new (user_id, chain, address, key_index, first_seen_at, last_used_at)
  SELECT user_id, chain, address, key_index, first_seen_at, last_used_at FROM end_user_wallets;
CREATE TABLE wallets_copy_check (ok INTEGER NOT NULL CHECK (ok = 1));
INSERT INTO wallets_copy_check (ok)
  SELECT NOT EXISTS (SELECT * FROM end_user_wallets EXCEPT SELECT * FROM end_user_wallets_new)
     AND NOT EXISTS (SELECT * FROM end_user_wallets_new EXCEPT SELECT * FROM end_user_wallets)
     AND (SELECT COUNT(*) FROM end_user_wallets) = (SELECT COUNT(*) FROM end_user_wallets_new);
DROP TABLE wallets_copy_check;
DROP TABLE end_user_wallets;
ALTER TABLE end_user_wallets_new RENAME TO end_user_wallets;
CREATE INDEX end_user_wallets_address ON end_user_wallets (address);
-- One NEAR account per user and key index (D762), as 0019 made it; one Solana address, as 0052 made it.
CREATE UNIQUE INDEX end_user_wallets_one_near ON end_user_wallets (user_id, key_index) WHERE chain = 'near';
CREATE UNIQUE INDEX end_user_wallets_one_solana ON end_user_wallets (user_id, key_index) WHERE chain = 'solana';
-- One Sui address per user and key index, NEAR's rule (D762) for the same reason: an honest vault always derives the
-- same one for a path, so a second, different one is a client that holds some other key. The API refuses it before
-- writing (`sui_address_mismatch`); this index makes that hold for concurrent writes too.
CREATE UNIQUE INDEX end_user_wallets_one_sui ON end_user_wallets (user_id, key_index) WHERE chain = 'sui';

-- `user_events`: a `key_exported` row may name 'sui' (the export window's label). A mainnet demo signature never does
-- (the demo covers Stellar and EVM only, and Sui is testnet only), and its address stays 42 to 56 characters.
CREATE TABLE user_events_new (
  id         INTEGER PRIMARY KEY,
  kind       TEXT NOT NULL CHECK (kind IN ('key_exported', 'mainnet_signature')),
  app_id     TEXT,
  scope_id   TEXT NOT NULL,
  user_id    TEXT CHECK (user_id IS NULL OR (user_id GLOB 'hu_*' AND length(user_id) = 29)),
  chain      TEXT CHECK (chain IS NULL OR chain IN ('stellar', 'evm', 'near', 'solana', 'sui')),
  network    TEXT CHECK (network IS NULL OR (length(network) BETWEEN 1 AND 16)),
  address    TEXT CHECK (address IS NULL OR (length(address) BETWEEN 42 AND 56)),
  usd_micros INTEGER CHECK (usd_micros IS NULL OR usd_micros >= 0),
  request_id TEXT NOT NULL,
  at         INTEGER NOT NULL CHECK (at >= 0),
  CHECK (kind <> 'key_exported' OR user_id IS NOT NULL),
  CHECK (kind <> 'mainnet_signature' OR (user_id IS NOT NULL AND address IS NOT NULL AND chain IS NOT NULL AND network IS NOT NULL)),
  CHECK (kind <> 'mainnet_signature' OR chain NOT IN ('near', 'solana', 'sui')),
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
