-- D972 T8, D1097: the queue of passkey relay outcomes that may have reached nobody (docs/security.md "Slots nobody
-- settles"). A passkey relay's refusal used to go unrecorded when the relay answered after its caller hung up and
-- `waitUntil`'s allowance (about 30 s) had run out, or when the 150 s deadline ended the wait after the transaction
-- was sent. Now the relayer object writes one row for every passkey relay that ended in a failure naming a
-- transaction that may have run (a refusal, a timeout, an unread outcome), before it answers. The API's own wait,
-- when it hears the answer in time, takes the row (`on_time`) and records the refusal as before; the minute's cron
-- reads every row still `pending` a minute on, reads the transaction's outcome from the chain, and records it with
-- the same rules (`recorded` or `no_verdict`). Only one of the two takes a row (a conditional UPDATE), so a refusal
-- is recorded once.
--
-- What a row holds: the public transaction hash, the relayer key's public key and nonce (public on chain), what the
-- relayer answered (its code only, never the contract's text, which can echo the request), and `ticket`, the API's
-- own JSON note of where to record: the app (id, org, scope; null for Passport Home), the request id and endpoint, the
-- proof's passkey domain and web address (public: the app's own), whether that pair was in force, and the ids of
-- the two rate limiter objects and the open-relay lease to settle. No proof, token, key, `sub` or IP address: the
-- limiter objects are named by their Durable Object id, never by the address (a test reads every row).
--
-- `attempts` counts the cron's reads that found no outcome yet; `dropped_seen` the runs that found the transaction
-- unknown with the relayer key's nonce already past it (two such runs, a minute or more apart, are "dropped": it
-- never ran); `judge_next` 1 marks a row whose outcome was read but whose judging did not fit the run's call budget
-- (it goes first in the next run, oldest first). Rows are deleted 7 days after they were queued (the hourly cron, on the `queued_at` index). Nothing reads or writes the table while an env's
-- `PASSKEYS` is off, except that cron finding it empty. An API from before this build never names the table, so it
-- runs unchanged on top of this file.
--
-- Order: before the API of this build (its `deploy` requires this file's name in `d1_migrations`). Applied by a person
-- on a deployed env (`deploy:prepare` lists it, `deploy:migrate` applies it). Running it twice fails on the CREATE
-- TABLE, which `d1_migrations` prevents.
CREATE TABLE passkey_late_outcomes (
  near_tx       TEXT PRIMARY KEY CHECK (length(near_tx) BETWEEN 1 AND 64),
  queued_at     INTEGER NOT NULL,
  relayer_pk    TEXT CHECK (relayer_pk IS NULL OR length(relayer_pk) <= 128),
  relayer_nonce TEXT CHECK (relayer_nonce IS NULL OR (length(relayer_nonce) BETWEEN 1 AND 40 AND relayer_nonce NOT GLOB '*[^0-9]*')),
  answered      TEXT NOT NULL CHECK (length(answered) BETWEEN 1 AND 64),
  ticket        TEXT CHECK (ticket IS NULL OR (length(ticket) <= 2048 AND json_valid(ticket))),
  state         TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'on_time', 'recorded', 'no_verdict', 'gave_up', 'unreadable')),
  attempts      INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  dropped_seen  INTEGER NOT NULL DEFAULT 0 CHECK (dropped_seen >= 0),
  judge_next    INTEGER NOT NULL DEFAULT 0 CHECK (judge_next IN (0, 1)),
  settled_at    INTEGER
);
CREATE INDEX passkey_late_outcomes_pending ON passkey_late_outcomes (state, queued_at);
CREATE INDEX passkey_late_outcomes_queued ON passkey_late_outcomes (queued_at);
