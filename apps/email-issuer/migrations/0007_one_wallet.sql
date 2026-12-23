-- Hana ID email issuer: one wallet per person. One person, one app: Google and email with the same address must open
-- the same wallet, so before a new wallet is opened the issuer looks for the other sign-in here. Two new tables, filled
-- once from the match records; nothing existing is changed or dropped, so the code before this migration runs over it
-- unchanged. Neither table holds a readable address. Never read or write them through D1's Sessions API: a replica that
-- lags would miss a mark that was just written.

-- Every address Google has confirmed for a Google account, as the email sign-in's `sub`. A row is never replaced by
-- another address: an account whose address changed is still found under the old one.
CREATE TABLE google_addresses (
  google_sub TEXT NOT NULL CHECK (length(google_sub) BETWEEN 1 AND 255),
  email_sub  TEXT NOT NULL CHECK (email_sub GLOB 'e1.*'),
  hosted     INTEGER NOT NULL CHECK (hosted IN (0, 1)),   -- Google hosted the address at the latest sighting (as email_hints.hosted)
  seen_ms    INTEGER NOT NULL,               -- when the request that asked Google started
  PRIMARY KEY (google_sub, email_sub)
) WITHOUT ROWID;
CREATE INDEX google_addresses_email ON google_addresses (email_sub, google_sub);

-- One row per attempt to open a wallet, written before the login is sent. It names the sign-in only, never the address:
-- the address comes from the table above, so one account's old and new addresses lead to the same mark. Only the attempt
-- that wrote a mark may take it away, and only if it sent nothing; any other mark goes when NEAR proves it is over.
CREATE TABLE wallet_marks (
  scope_id     TEXT NOT NULL,
  sign_in      TEXT NOT NULL CHECK (sign_in GLOB 'google:?*' OR sign_in GLOB 'email:e1.*'),
  mark_id      TEXT NOT NULL CHECK (length(mark_id) = 22),   -- 16 random bytes, base64url, one per attempt
  how          TEXT NOT NULL CHECK (how IN ('check', 'report', 'list', 'directory')),
  at_ms        INTEGER NOT NULL,
  token_end_ms INTEGER NOT NULL,             -- the token's own `exp`, no margin; 0 for 'directory'
  has_wallet   INTEGER NOT NULL DEFAULT 0 CHECK (has_wallet IN (0, 1)),
  no_address   INTEGER NOT NULL DEFAULT 0 CHECK (no_address IN (0, 1)),   -- Google only: its address is unknown
  blocked_ms   INTEGER,                      -- first time this mark kept another sign-in waiting
  PRIMARY KEY (scope_id, sign_in, mark_id)
) WITHOUT ROWID;
CREATE INDEX wallet_marks_sign_in ON wallet_marks (sign_in);
CREATE INDEX wallet_marks_no_address ON wallet_marks (scope_id) WHERE no_address = 1;
CREATE INDEX wallet_marks_attempt ON wallet_marks (scope_id, mark_id);        -- one attempt's own marks
CREATE INDEX wallet_marks_open ON wallet_marks (at_ms) WHERE has_wallet = 0;  -- the hourly count of unknown results

-- What today's match records already know; hosted if any of a pair's records says so. Records older than the 180 days
-- they count for come along too: nothing here lapses, and the code reads this table for a decision only while the wallet
-- check is on. Until then it keeps to email_hints and its 180 days.
INSERT INTO google_addresses (google_sub, email_sub, hosted, seen_ms)
  SELECT google_sub, email_sub, MAX(hosted), MAX(updated_at_ms) FROM email_hints GROUP BY google_sub, email_sub;
