-- D1162 part A: a passkey removal taking force ends the wallet's vault shares (docs/security.md "A signed-in browser
-- is not signed out when its contract session is cut off"). The contract cuts off every session of the wallet opened
-- before the removal took force (retire.rs `session_cut_off`), but nothing happens in the API at that moment: a
-- device that signed in during the 7-day wait kept its share until the share's own end. Now the API writes one row
-- here when it relays a `retire_root` that succeeded, with the time the contract gave back, and the minute's cron
-- (removal-cutoff.ts) reads the account from the chain once that time has passed and, when the removal is in force,
-- ends the wallet's shares opened before it (links.ts `revokeAccountShares`, bounded by the moment it took force).
--
-- What a row holds: the scope, the root's identity key (public), the root's provider and `sub` (the view's arguments
-- and the shares' path; the wallet directory, 0011, holds the same pair for a passkey root, D1047), when the chain
-- said the removal takes force (`due_at`, ms, moved to the chain's own time when a read finds it still waiting), when
-- the cron reads it next, and what came of it: `ended` (the shares ended, `in_force_at` the chain's moment),
-- `cancelled` (the chain shows no removal: cancelled, voided, or never there), `expired` (still unread 14 days past
-- `due_at`: every share it could have ended has run out). No token, proof, key or address. One row per wallet: a new
-- request after a cancel opens it again. Closed rows are deleted 30 days after they closed (the hourly cron).
--
-- Order: before the API of this build (its `deploy` requires this file's name in `d1_migrations`). Applied by a person
-- on a deployed env (`deploy:prepare` lists it, `deploy:migrate` applies it). An API from before this build never
-- names the table, so it runs unchanged on top of this file. Nothing writes it while an env's `PASSKEYS` is off (the
-- removal routes don't exist). Running it twice fails on the CREATE TABLE, which `d1_migrations` prevents.
CREATE TABLE passkey_removals (
  scope_id      TEXT NOT NULL CHECK (length(scope_id) BETWEEN 1 AND 128),
  root_ik       TEXT NOT NULL CHECK (length(root_ik) = 64),
  provider      TEXT NOT NULL CHECK (length(provider) BETWEEN 1 AND 64),
  sub           TEXT NOT NULL CHECK (length(sub) BETWEEN 1 AND 255),
  due_at        INTEGER NOT NULL CHECK (due_at >= 0),
  next_check_at INTEGER NOT NULL CHECK (next_check_at >= 0),
  state         TEXT NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'ended', 'cancelled', 'expired')),
  checks        INTEGER NOT NULL DEFAULT 0 CHECK (checks >= 0),
  in_force_at   INTEGER CHECK (in_force_at IS NULL OR in_force_at >= 0),
  recorded_at   INTEGER NOT NULL CHECK (recorded_at >= 0),
  closed_at     INTEGER,
  PRIMARY KEY (scope_id, root_ik),
  CHECK ((state = 'waiting') = (closed_at IS NULL)),
  CHECK (state <> 'ended' OR in_force_at IS NOT NULL)
);
CREATE INDEX passkey_removals_due ON passkey_removals (state, next_check_at);
CREATE INDEX passkey_removals_closed ON passkey_removals (closed_at);
