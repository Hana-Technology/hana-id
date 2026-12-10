-- Hana ID email issuer: removal notices (docs/passkey-spec.md "Removing a passkey: the design of its own piece",
-- section 6 "Who is told"; D1005, D1017). Two new tables; nothing existing is changed or dropped, so the issuer runs
-- over this schema before and after its own deploy: the old code never names these tables, and the new code over the
-- old schema only fails to send a notice (logged as a code), never a sign-in.

-- Which identity key an email identity is in a scope (`sha256("hana-id/identity/v1" ‖ scope ‖ "email" ‖ sub)`, hex):
-- the chain lists an account's members by key and provider, never by `sub`, so this is how a notice finds the address
-- of an email sign-in (then `user_emails`). Written when the address verifies a code for the scope, best effort after
-- the answer. It holds no address; `uid-erase` removes a person's rows with their directory rows.
CREATE TABLE email_identity_keys (
  scope_id      TEXT NOT NULL,
  identity_key  TEXT NOT NULL CHECK (length(identity_key) = 64),
  sub           TEXT NOT NULL,
  first_seen_ms INTEGER NOT NULL,
  PRIMARY KEY (scope_id, identity_key)
);
CREATE INDEX email_identity_keys_sub ON email_identity_keys (sub);

-- One row per notice sent: one per wallet (scope, root), sign-in told (member) and request. `epoch` is the account's
-- epoch the request was made at; `requested_at_ms` the removal's own time on chain, or 0 for a notice sent when the
-- token was issued (nothing on chain yet). Both are in the key: a notice sent at issue (0) never stands in for the
-- notice of a request that is on chain, so asking for a code and letting it lapse can't make the real removal silent.
-- Identity keys only (they are public on chain): no address, no `sub`.
CREATE TABLE removal_notices (
  scope_id        TEXT NOT NULL,
  root_key        TEXT NOT NULL CHECK (length(root_key) = 64),
  member_key      TEXT NOT NULL CHECK (length(member_key) = 64),
  epoch           INTEGER NOT NULL,
  requested_at_ms INTEGER NOT NULL,
  sent_at_ms      INTEGER NOT NULL,
  PRIMARY KEY (scope_id, root_key, member_key, epoch, requested_at_ms)
);
CREATE INDEX removal_notices_request ON removal_notices (scope_id, root_key, member_key, requested_at_ms);
