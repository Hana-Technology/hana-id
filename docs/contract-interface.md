# hana-signer contract interface (batch A, A.2, B, governance and email login)

Last verified: one note per branch in `docs/verified/`; `pnpm docs:verified <file>` prints the newest.

The exact on-chain interface of `contracts/hana-signer`. The API, scripts, console and SDK must match this file.
If the code and this file disagree, the code is wrong: raise it. Batch A.2 (`docs/batch-a2-shared-client.md`) added
shared clients, `allow_shared`, `disable_shared_login`, `apply_pending_config`, the `scope_id` argument of
`create_session`, and binds every nonce to the contract account. **Every byte layout changed in A.2.** Batch B
(`docs/batch-b-spec.md`) added `create_session_and_derive` and reserved `key_index ≥ 2^31`; no layout, path or
state changed (see [Changed in batch B](#changed-in-batch-b)). The governance batch (`docs/governance-spec.md`,
D33, D80–D86) delays issuer-key changes behind a watchdog, adds pause, timelocked upgrades, owner transfer and
surplus withdrawal, and migrates state to layout v2 in place; no byte layout, path or derivation changed, so **no
address changes** (see [Changed in the governance batch](#changed-in-the-governance-batch)). The email login batch
(`docs/email-login-spec.md`, D4, D119, D121–D123; built in `docs/email-login-build-plan.md` batch 1) adds
self-issued issuers with a signer policy and JWS JSON tokens, accounts of linked sign-in methods, and migrates state
to layout v3 in place; no existing byte layout, path or derivation changed, and an identity in no account opens
exactly the path it opened before, so **no address changes** (see [Changed in the email login
batch](#changed-in-the-email-login-batch-v3)). The exit client batch (H6, D468, D480–D494) adds Hana Home's permanent
exit clients and migrates state to layout v4 in place, again with **no address changes** (see [Changed in the exit client
batch](#changed-in-the-exit-client-batch-v4-h6)). sandbox-dev (testnet) ran v4 from 2026-11-09 to 2026-12-09, with
the Google and email exit clients in force, ran v5 from 2026-12-09 to 2026-12-14, and **runs v7 since 2026-12-14**
(below); nothing is on mainnet. Its code hash was `3tPsYzYPi9UqZ3QsoxGiaukSSDx8w2Krs1VS5ygAUyhh` until 2026-12-08,
then `2Vv9ihzaKq1fWbP3isJgTtZJy8cJjUEg2PkVc7rUCKB3` (the toolchain step and the identity-key refusal, D969, one
governed upgrade, `state_version` still 4) until 2026-12-09, then `7VG1jN2vFCGijaaZVqEfRihXRRikDSRQW9aGTqWEjnSU` (v5,
`state_version` 5) until 2026-12-14, then `HFWuVq9Jb27GXgW22ZAFgtTHRNeWjkyreBv3VcsxapE` (v7, `state_version` 7) until 2026-12-18, and since then is `FU7KVxU2WYjL3SwvMCtweNjsPtArcnfNMp5hvzSEJEgA` (v7, 730,648 bytes; `operations.md` "What sandbox-dev
runs").
The toolchain step (2026-12-04, PR 197; deployed to sandbox-dev 2026-12-08) builds the same v4 source
with near-sdk 5.30.2 and Rust 1.95.0 (from 5.24.0 and 1.85.1): no method, event, state layout, byte layout, path or
derivation changed, so **no address changes**; the sandbox test
`v4_upgrade_across_the_toolchain_step_changes_no_state_byte_or_path` upgrades the old build to the new one in place and
finds every storage byte, view and path the same. One accepted input changed, inside near-sdk: its `PublicKey` now
also parses `ml-dsa-65:` keys (1,952 bytes), and its error for a key of the wrong length now reads `invalid length of
the public key: got N bytes (expected 32 for ed25519, 64 for secp256k1, 1952 for ml-dsa-65)` (was `invalid length of
the public key, expected 32 got N`). A `PublicKey` argument reaches the contract only through the owner-only
`add_updater_key`, `delete_updater_key` and `new`; the bytes of keys already stored are unchanged. Were an ml-dsa-65
updater key ever stored, the old build could not read the state, so a rollback to it would fail and change nothing.
Whether to accept ed25519 keys only is left to the passkey contract change (`passkey-spec.md` "To confirm").
The way back on sandbox-dev is another governed upgrade, of the old build over the new one (the same sandbox test runs it).
Layout v5 (built 2026-12-08; on sandbox-dev from 2026-12-09 to 2026-12-14, code hash `7VG1jN2v…`; instant sign-in option B,
D982 piece 2) adds wallet fingerprints: a
session on a wallet's path records, once per chain, a 32-byte salted hash of the wallet's address
(`record_wallet_fingerprints`, `get_wallet_fingerprints`), and the view `get_session_opened`. It migrates v4 state in
place, adding only an empty map; **no path, key or address changes** ([Changed in the wallet fingerprint
upgrade](#changed-in-the-wallet-fingerprint-upgrade-v5-d982)). It is a governed upgrade by a person
(`operations.md` "Upgrading the signer to v5").

**Layout numbers: one number, one layout.** v3 is email login, v4 the exit client, v5 wallet fingerprints, v6
passkeys, v7 removing a passkey (on sandbox-dev since 2026-12-14). The parked branch `feat/second-signer-s1` (the governed signer-policy change) is a
local branch, not pushed; its decisions, D565 and D630–D639, are on that branch only, not in this repository's
`decisions.md`. It was written on 2026-11-10 against v4 and also calls its layout v5, events `1.4.0` and
`STATE_VERSION = 5`. It must not
merge as it is: `migrate` checks the number, so two layouts under one number leave only the byte length to tell them
apart, and that branch has no step from this v5. **v6 is the passkey change** (decided by the Tech Lead, 2026-12-09,
D998; **built 2026-12-09; no env runs v6**, sandbox-dev went v5 → v7: piece 3 of `passkey-spec.md`, [Changed in the passkey upgrade](#changed-in-the-passkey-upgrade-v6-d998)), which also raises the longest session to 7 days (D999). The second
signer therefore becomes **v7** before it merges: `pending_signer_policy` appended after the passkey change's
fields, a `migrate` that reads a copy of the exact v6 struct and keeps the earlier steps, its events renumbered
after the passkey change's, and its tests, fixtures and docs with them. Any later layout takes the next free number,
and its `migrate` reads the layout before it.

**Layout v6: passkeys (built 2026-12-09, piece 3 of `passkey-spec.md`; in the v7 code on sandbox-dev since
2026-12-14, where passkeys stay off).** A session's proof may be a passkey proof: a text that starts `passkey:`, checked entirely by the contract (`src/webauthn.rs`, the
verifier, and `src/passkeys.rs`, the state around it). Its identity is provider `passkey` with `sub` = the hex
fingerprint of the passkey's public key, which the contract records from the passkey's first proof and never
changes. Everything is under [Passkeys (v6)](#passkeys-v6) and [Changed in the passkey
upgrade](#changed-in-the-passkey-upgrade-v6-d998). **No existing path, key or address changes**: a token login
builds its path from the same four values as before, and a test pins the bytes
(`existing_token_logins_ask_the_mpc_for_exactly_the_paths_they_always_did`). Until the owner sets a passkey address
(`set_passkey_origins`) no passkey proof is accepted and no passkey client can be registered, so the upgrade alone
lets no passkey in. The proof's byte form, the challenge and the identity rule are in `passkey-spec.md` ("The
proof's byte form", "What the passkey signs", "The identity rule"); the verifier's entry point and tests are in
`architecture.md` "Passkey proofs: the contract's verifier", what is and is not checked in `security.md` "Passkey
proofs in the contract".

Conventions:

- All methods take and return JSON. `Vec<u8>` byte arrays are JSON arrays of numbers (`[1,2,3]`), never base64.
- `u64` / `u32` values are JSON numbers (all values used here fit in 2^53).
- Enums use serde's default externally-tagged form (a unit variant is a bare string).
- `‖` means byte concatenation. `u64 LE` / `u32 LE` are little-endian fixed-width integers. Strings are UTF-8.
- `b64url` is base64url **without padding** (RFC 4648 §5), as used by JWT and Google's `nonce` claim.
- `sha256` is SHA-256 over the raw bytes.
- `borsh(x)` is the [Borsh](https://borsh.io) encoding (see "Borsh encodings" below for every type used).
- Panic messages are listed so callers can map them; a panic aborts the whole call (no state change).
- Methods not marked payable reject any attached deposit (`Method ... doesn't accept deposit`).
- Gas: `derive_key` forwards a fixed 20 Tgas to the MPC and needs ≥ 50 Tgas attached. The API's per-method defaults
  (`apps/api/src/gas.ts`, overridable per env with `GAS_<METHOD>_TGAS`): `create_session` 100 Tgas,
  `create_session_and_derive` 150 (250 with a `link_jwt`), `link_identity` 250, `cancel_link` and `unlink_identity` 150
  (D155, from email login batch 6), `derive_key` 60, `revoke_session` 20, owner-pool methods 50. Measured on testnet (`docs/context.md`): `create_session`
  and `derive_key` each burn ~20 Tgas over all receipts. `create_session_and_derive` is measured in the sandbox with
  the mock MPC (email-login batch 2), not yet on testnet: ≈ 20.5 Tgas in the signer's receipt, 22–23 Tgas in all with a
  Google token (≈ 20.2 and 22.3 on the toolchain-step build; [Gas of the email login
  calls](#gas-of-the-email-login-calls-sandbox), [Gas and size after the toolchain
  step](#gas-and-size-after-the-toolchain-step-sandbox-2026-12-04), [Upgrades](#upgrades)). 300 Tgas
  always works. View methods cost nothing. Governance calls (sandbox, `contracts/integration-tests/tests/governance.rs`):
  the updater key sends 30 Tgas to `set_issuer_key`, `propose_issuer_key_removal` and `execute_issuer_key_change`
  (its allowance is 1 NEAR); `execute_upgrade` needs 300 Tgas (see [Upgrades](#upgrades)); owner calls through the
  DAO attach 100 Tgas per `FunctionCall` action. Email login and links (v3): measured per call in
  [Gas of the email login calls](#gas-of-the-email-login-calls-sandbox); a combined login with `link_jwt` needs ≈ 59
  Tgas with 2048-bit keys and ≈ 156 with 4096-bit ones (the largest the contract accepts): attach 250 (D155; the
  API sets it in build-plan batch 6).

## Types (JSON)

```jsonc
// Owner
{"Near":{"account_id":"alice.testnet"}}
{"Oidc":{"provider":"google","sub":"110248495921238986420"}}

// OwnerAuth (how the caller proves it is a scope owner)
"Near"                                   // predecessor must be an Owner::Near of the scope
{"Oidc":{"jwt":"eyJhbGciOiJSUzI1NiIs..."}} // ID token of an Owner::Oidc, see "Owner-action nonce"

// Change
{"AddClient":{"provider":"google","aud":"123-abc.apps.googleusercontent.com"}}
{"SetOwners":{"owners":[{"Near":{"account_id":"alice.testnet"}}]}}
{"SetAllowShared":{"allow":true}}          // only allow = true is accepted (disable with disable_shared_login)

// Session (create_session / get_session)
{"path":"s1#google#110248495921238986420#0","scope_id":"s1","expires_at_ms":1800003600000,"max_uses":3,"used":0}

// Scope (get_scope)
{
  "id": "s1",
  "owners": [{"Near":{"account_id":"alice.testnet"}}],
  "clients": [["google","123-abc.apps.googleusercontent.com"]],   // [provider, aud] pairs; may be [] if allow_shared
  "allow_shared": false,                                          // tokens of a shared client may log in to this scope
  "pending": [{"id":0,"change":{"AddClient":{"provider":"google","aud":"456-def.apps.googleusercontent.com"}},"unlock_at_ms":1800172800000}],
  "action_nonce": 1,
  "created_at_ms": 1800000000000
}

// Config (get_config)
{
  "owner": "hana-id-admin-dev1.testnet",
  "mpc": "v1.signer-prod.testnet",
  "ckd_domain_id": 2,
  "console_audiences": [["google","console.apps.googleusercontent.com"]],  // in force now (matured pending ones included)
  "pending_console_audiences": [{"provider":"google","aud":"console2.apps.googleusercontent.com","effective_at_ms":1800172800000}],
  "sponsors": ["hana-id-relayer-dev1.testnet"],
  "shared_clients": [["google","hana-shared.apps.googleusercontent.com"]],  // in force now (matured pending ones included), in the order they took effect
  "pending_shared_clients": [{"provider":"google","aud":"hana-shared2.apps.googleusercontent.com","effective_at_ms":1800172800000}],
  "change_delay_ms": 172800000,                 // the delay in force now
  "pending_change_delay": null,                 // or {"change_delay_ms":60000,"effective_at_ms":1800172800000}
  "public_registration": false,
  "issuer_key_delay_ms": 7200000,               // in force now
  "pending_issuer_key_delay": null,             // a decrease: {"change_delay_ms":3600000,"effective_at_ms":...} (field name kept from batch A: it is the new value)
  "governance_delay_ms": 259200000,             // in force now
  "pending_governance_delay": null,             // same shape
  "paused": false,
  "unpaused_at_ms": 0,                          // the last unpause (0: never)
  "changes_unlock_floor_ms": 0,                 // no execute_change before this: the last unpause + change_delay_ms then
  "sessions_valid_from_ms": 0,                  // sessions opened before this can't derive (set_sessions_valid_from_ms)
  "unrecorded_wallets": false,                  // true after a migration from pre-v3 state until accept_unrecorded_wallets: links refused
  "exit_clients": [["google","hana-exit.apps.googleusercontent.com"],["email","hana-home"]],  // v4: in force now (matured pending ones included)
  "pending_exit_clients": [],                   // v4: not yet in force (D482: governance_delay_ms)
  "retire_delay_ms": 604800000,                 // v7: the wait of a passkey's removal, in force now (set_retire_delay_ms)
  "pending_retire_delay": null,                 // v7: a decrease: {"change_delay_ms":600000,"effective_at_ms":...} (same shape; the field is the new value)
  "exit_window": {"window_start_ms":1800000000000,"current":2,"previous":0}  // v4: exit sessions this UTC hour and the hour before (alert only, D487)
}

// Issuer (get_issuer) — key material is not returned, only active key ids
{"provider":"google","iss_values":["https://accounts.google.com","accounts.google.com"],"kids":["a1b2...","c3d4..."]}

// Active keys with material (get_issuer_keys), kid order; null for an unknown issuer
[{"kid":"a1b2...","n":"<JWK n, base64url, leading zeros stripped>","e":"AQAB"}]

// Pending key changes (get_key_changes), in proposal order, all issuers
[
  {"id":7,"provider":"google","kid":"e5f6","op":"Add","n":"<JWK n, base64url, leading zeros stripped>","e":"AQAB",
   "by":"hana-signer-dev1.testnet","proposed_at_ms":1800000000000,"executable_at_ms":1800007200000},
  {"id":8,"provider":"google","kid":"a1b2","op":"Remove","n":null,"e":null,
   "by":"hana-signer-dev1.testnet","proposed_at_ms":1800000000000,"executable_at_ms":1800007200000},
  // a self-issued issuer's key addition also names its signer (the field is absent on every other change)
  {"id":9,"provider":"email","kid":"<RFC 7638 thumbprint>","op":"Add","n":"...","e":"AQAB","signer":"hana",
   "by":"hana-council.sputnikv2.testnet","proposed_at_ms":1800000000000,"executable_at_ms":1800259200000}
]

// Signer policy of a self-issued issuer (get_self_issued); null for any other provider
{"provider":"email","signers":[{"id":"hana","kids":["<primary>","<standby>"]}],"required":1,
 "overlap_until_ms":null}                       // set for 10 min after a governed upgrade changed the policy

// Identity (get_identity): where (scope, provider, sub) stands
{"key":"8982b5c1…07",                            // identity key, hex
 "status":"own",                                 // "own" (opens its own path) | "member" (opens root's path) | "pending"
 "opened":true,                                  // its own path was derived ("has a wallet")
 "root":null,                                    // {"provider","sub"} of the account root, for member and pending
 "effective_at_ms":null,                         // pending: when logins start working (unpause floor counted); member: when it became effective
 "account_epoch":0,                              // epoch of its account (0: none); link nonces commit to it
 "retirement":null}                              // v7: the removal of its account's root, as in Account below, or null

// Retirement (v7; in get_identity and get_account): the removal of an account's root passkey, or null
{"requested_by":"<hex>",                         // identity key of who asked: the root or an active member
 "requested_at_ms":1800000000000,
 "effective_at_ms":1800604800000,                // waiting: when it takes force (unlock floor counted); in force: when it took force
 "in_force":false,                               // at this block's time; the same answer whether or not a call recorded it
 "in_force_at_ms":null,                          // the moment it took force, or null while it waits
 "recorded":false}                               // that moment is stored: only then is the removal final (see "Removing a passkey (v7)")

// Account (get_account): the account an identity is in (as root or member), or null
{"root":{"provider":"google","sub":"110248495921238986420"},
 "members":[{"key":"<hex>","provider":"email","effective_at_ms":1800086400000,"active":false,"auto":true}],
 "epoch":1,
 "unlinked":["<hex>"],                           // identities automatic linking must not re-add
 "retirement":null}                              // v7: Retirement above, or null

// Governance (get_governance)
{
  "state_version": 3,
  "watchdogs": [{"account_id":"hana-id-watchdog-dev1.testnet","confirm_from_ms":1800259200000}],  // may confirm from then on
  "keys_slow_until_ms": 0,                      // time-based key activation waits at least until here (raised by remove_watchdog)
  "updater_keys": ["ed25519:6E8s..."],          // keys the contract added on its own account (their AddKey succeeded)
  "pending_updater_keys": [],                   // requested keys whose AddKey hasn't resolved yet (normally empty)
  "updater_methods": ["set_issuer_key","propose_issuer_key_removal","execute_issuer_key_change"],  // every updater key's exact method list
  "pending_upgrade": {"code_hash":"8Tf3...","proposed_at_ms":1800000000000,"executable_at_ms":1800259200000},  // or null
  "pending_owner": {"owner":"hana-council.sputnikv2.testnet","acceptable_at_ms":1800259200000},             // or null
  "pending_withdrawal": {"receiver":"hana-id-ops.testnet","amount":"10000000000000000000000000","executable_at_ms":1800259200000}  // or null; amount in yoctoNEAR
}
```

Identifiers:

- **scope_id**: assigned by the contract: `"s"` + lowercase base36 of a counter starting at 1 (`s1` … `s9`, `sa` … `sz`,
  `s10`, …). The only other id is the reserved `"global"` (Hana's own app, `admin_register_scope` only). Scope ids
  therefore match `^[a-z0-9]+$`.
- **provider**: `^[a-z0-9_-]{1,32}$` (e.g. `google`). Never contains `#`.
- **aud** (client id): 1..=256 bytes. **sub**: 1..=255 bytes, must not contain `#`.
- **path** (MPC derivation path): `{scope_id}#{provider}#{sub}#{key_index}`, key_index in decimal without leading
  zeros. Example `s1#google#110248495921238986420#0`. Changing anything in this format changes every address. The
  `(provider, sub)` is the session's **path identity**: the token's own identity, or, for a member of an account, the
  account root's ([Accounts and links](#accounts-and-links)). An identity in no account opens exactly this path.
  Email identities: `s1#email#e1.<43 base64url characters>#0`.
- **identity key** (`ik`): `sha256("hana-id/identity/v1" ‖ borsh(scope_id) ‖ borsh(provider) ‖ borsh(sub))`, 32
  bytes, hex in JSON (64 lowercase characters). Account state and link events are keyed by it.
- **key_index**: `u32`, `0 ..= 2^31 − 1` (`0x7fff_ffff`). Values `≥ 2^31` are reserved (for a later rotation or
  versioning scheme): `create_session` and `create_session_and_derive` refuse them, and so do the API and the SDK.
  The MVP uses 0 only.
- **signer account id**: `env::current_account_id()`, the account the contract is deployed on (e.g.
  `hana-signer-dev1.testnet`). Every nonce commits to it, so a token used on one deployment can't be replayed on
  another.

Limits: 1..=5 owners per scope, 0..=10 clients per scope (at least one client **or** `allow_shared`), ≤ 5 shared
clients (effective + pending), ≤ 10 pending changes per scope (≤ 2 queued by a sponsor on a scope without clients),
≤ 10 RSA keys per issuer,
≤ 4 iss values per issuer, ≤ 10 console audiences, ≤ 10 sponsors, JWT ≤ 7168 bytes, kid ≤ 128 bytes,
session ≤ 7 days (24 h until layout v6, D999), `max_uses` 1..=500, `key_index` < 2^31, `change_delay_ms` ≤ 7 days. Governance: ≤ 6 pending key
changes over all issuers (active + pending additions ≤ 10 per issuer), ≤ 3 watchdogs, ≤ 2 updater keys,
`issuer_key_delay_ms` ≤ 7 days, `governance_delay_ms` ≤ 30 days. Email login: one self-issued issuer (`email`), ≤ 3 signers
per policy, ≤ 8 keys per self-issued issuer (active + pending additions), ≤ 3 signatures per JWS JSON token, ≤ 3
members per account (one sign-in method per provider, the root's included), ≤ 8 remembered unlinked identities per
account, link `salt` 16..=64 bytes.

## Token verification (all methods that take a JWT)

A JWT is accepted when, in this order:

0. The contract is not paused (`Paused`, see [Pause](#pause)).
1. It has three dot-separated base64url parts and is ≤ 7168 bytes (`JWT too large`, `JWT must have three parts`,
   `Malformed base64url`, `Malformed JWT header`, `Malformed JWT claims`). Header needs `alg` and `kid`; claims need
   `iss`, `aud` (a single string), `sub`, `exp`; `nonce` is optional at parse time.
2. `iss` is one of a configured issuer's `iss_values` → that issuer's `provider` (`Unknown token issuer`).
3. `kid` is one of that issuer's **active** keys (`Unknown signing key`). A kid with a pending change is not
   active until the change executes or a watchdog confirms it.
4. `alg` is supported: only `RS256` today (`Unsupported JWT algorithm`).
5. The signature verifies (RSASSA-PKCS1-v1_5 / SHA-256 over `header.payload`) (`Invalid token signature`).
6. `exp * 1000 > block_timestamp_ms` (`Token expired`).
7. `sub` is 1..=255 bytes without `#` (`Invalid sub`); `aud` is 1..=256 bytes (`Invalid aud`).

**Self-issued issuers (email) take the JWS General JSON Serialization instead** (RFC 7515 §7.2.1), and every other
issuer the compact form only (`Wrong token format for this issuer` either way). A token starting with `{` is parsed
as `{"payload":"<b64url(claims)>","signatures":[{"protected":"<b64url({\"alg\":\"RS256\",\"kid\":\"…\"})>","signature":"<b64url>"}, …]}`:

1. ≤ 7168 bytes (`JWT too large`); exactly the members `payload` and `signatures` at the top level and `protected` and
   `signature` in each entry: no flattened form, no unprotected `header`, no duplicate members (`Malformed JWS`);
   1..=3 entries (`Malformed JWS`, `Too many signatures`); claims as above (`Malformed base64url`, `Malformed JWT
   claims`); each protected header has `alg` and `kid` (`Malformed JWS header`) and no `crit` (`Unsupported JWS
   header`; e.g. RFC 7797 `b64`, which would change what is signed).
2. `iss` → provider as above, and the provider must be self-issued.
3. For each entry in order: its `kid` differs from every other entry's (`Duplicate signature kid`); it is an
   **active** key of the issuer whose signer counts now (listed in the policy, or in the previous policy while the
   overlap lasts) (`Unknown signing key`); `alg` is `RS256` (`Unsupported JWT algorithm`); the signature over
   `protected ‖ "." ‖ payload` (ASCII) verifies (`Invalid token signature`). **One bad entry fails the token.**
4. The distinct signers of the entries number at least the policy's `required`, or, while `now < overlap_until_ms`,
   at least the previous policy's count among its signers (`Not enough signatures`). Two keys of one signer count
   once.
5. Then steps 6–7 above (`Token expired`, `Invalid sub`, `Invalid aud`).

The verified token yields `(provider, aud, sub, nonce)`; `(provider, aud)` is the token's **client**. Each method
then checks `nonce` against the commitment below (`... nonce ...` panics). Tokens are public once used on-chain; every use is bound by its nonce to
one purpose, so a published token can't be reused for anything else.

**No claim allow-list on chain.** Claims other than the ones above are ignored, whatever they are: the contract
accepts a token carrying `email`, `name`, `hd` or any other claim, on any method. This is deliberate: the contract
stays permissive and keeping personal data off the chain is an API and vault rule (batch B's claim allow-list,
`token_has_pii`). It binds every token the API relays (`/v1/login`, `/v1/sessions`, the link routes and
`/v1/owner-actions`'s owner tokens and client proofs, always on, D271, D274); a direct caller can still put any
valid token on chain.

## Byte layouts (nonces, commitments, signed messages)

Every layout below is implemented twice: in Rust (`registry.rs`, `sessions.rs`) and independently in JS
(`contracts/hana-signer/scripts/gen-fixtures.mjs`, which also signs the unit-test tokens). The JS writes the worked
examples below (preimage hex and nonce) to `src/test_fixture.json`, and the Rust tests check their own preimages,
nonces and signed messages against them byte for byte. An SDK can also compare its session messages with the
`session_message(counter, payload)` view. A mismatch shows up on chain only as a nonce panic or
`Invalid session signature`.

All nonces are `b64url(sha256(preimage))` (43 characters). `signer` below is borsh(signer account id) =
borsh(`env::current_account_id()` as a String).

### Session nonce (`create_session`, `create_session_and_derive`)

```
preimage = "hana-id/session/v1"
         ‖ borsh(signer account id)
         ‖ borsh(scope_id)
         ‖ session_public_key (32 bytes, raw)
         ‖ expires_at_ms  u64 LE
         ‖ key_index      u32 LE
         ‖ max_uses       u32 LE
         ‖ salt           (16..=64 bytes, raw)
```

`scope_id` is the `scope_id` argument of `create_session` (the app's scope); `max_uses` is committed, so a
front-runner can't open the session with another cap. Since batch B the Hana vault computes this nonce from its
pinned signer account and the app's scope (`@hana-id/core` `sessionNonce`), and the login page recomputes it before
sending it to Google.

### Register proof (`register_scope`)

```
preimage = "hana-id/register/v1"
         ‖ borsh(signer account id)
         ‖ borsh(owners: Vec<Owner>)
         ‖ borsh(clients: Vec<(String provider, String aud)>)   // the proofs' clients, in client_proofs order
         ‖ allow_shared u8 (0x00 | 0x01)
```

One token per client being registered; each token's `(provider, aud)` is a client, all with this same nonce. A
shared-only registration (`client_proofs: []`, `allow_shared: true`) needs no token and so no nonce.

### Client proof (`propose_change` with `AddClient`)

```
preimage = "hana-id/client-proof/v1" ‖ borsh(signer account id) ‖ borsh(scope_id) ‖ action_nonce u64 LE
```

`action_nonce` is the scope's current value (before the call increments it). The token's `(provider, aud)` must
equal the `AddClient` change.

### Owner-action nonce (`OwnerAuth::Oidc`)

```
preimage = "hana-id/owner-action/v1"
         ‖ borsh(signer account id)
         ‖ borsh(scope_id)
         ‖ borsh(method_name)        // "propose_change" | "cancel_change" | "remove_client" | "disable_shared_login"
         ‖ borsh(args without auth)
         ‖ action_nonce u64 LE
```

`borsh(args without auth)` is every argument of the call except `auth`, in declaration order, each Borsh-encoded and
concatenated (no extra length prefix around the whole):

| method | args without auth |
|---|---|
| `propose_change` | `borsh(scope_id: String) ‖ borsh(change: Change) ‖ borsh(client_proof: Option<String>)` |
| `cancel_change` | `borsh(scope_id: String) ‖ borsh(change_id: u64)` |
| `remove_client` | `borsh(scope_id: String) ‖ borsh(provider: String) ‖ borsh(aud: String)` |
| `disable_shared_login` | `borsh(scope_id: String)` |

(`scope_id` therefore appears twice in the preimage: once after the signer, once as the first argument.) `Change` is a
Borsh enum: `AddClient` = 0 {provider, aud}, `SetOwners` = 1 {owners: `Vec<Owner>`, `Near` = 0 {account_id},
`Oidc` = 1 {provider, sub}}, `SetAllowShared` = 2 {allow: u8}; `Option<String>` is 0, or 1 then the string. The TS port
is `@hana-id/console-core` `ownerActionArgsBorsh` / `ownerActionNonce` / `clientProofNonce`, tested against
`test_fixture.json`; the API's owner-action precheck recomputes both nonces with it before relaying.

For `propose_change(AddClient)` the owner token therefore commits to the exact client-proof JWT: obtain the client
proof first, then the owner token. `action_nonce` is the scope's current value; any successful `propose_change`,
`cancel_change`, `remove_client` or `disable_shared_login` on the scope (with either auth kind) increments it, and so
does every `execute_change` (anyone may call it). So a used owner token can never be replayed, a token published by a
call that failed only because of the scope's state can't be replayed once that state changes, and a token (or client
proof) prepared before another action or an execute must be re-obtained.

### Session message (`derive_key`, `create_session_and_derive`, `revoke_session`)

The session key (Ed25519) signs:

```
session_message(counter, payload) = "hana-id-session-v1:" ‖ counter u64 LE ‖ sha256(payload)
```

**Renamed** in A.2 from `hana-embed-session-v1:`.

- `derive_key`: `payload` = the CKD payload `"hana-id-ckd-v1:" ‖ pk1 ‖ ":" ‖ pk2` (UTF-8 of the two strings exactly as
  passed; unchanged in A.2).
- `create_session_and_derive`: the same message as `derive_key`, always with `counter = 1`; with `link_jwt`, the
  linked CKD payload instead (D133).
- `revoke_session`: `payload = "revoke"`.
- `create_session` (v3, D137): the proof of possession, `counter = 0`, `payload = "hana-id-create-v1:" ‖
  sha256(session nonce preimage)` (the preimage of "Session nonce" above, for this call's parameters). Counter 0
  is never accepted by `derive_key` or `revoke_session`, so the proof can't spend a session.
- `record_wallet_fingerprints` (v5, D982): `counter = 0`, `payload` = the write payload below. Counter 0 counts no use.
- `counter` must equal `used + 1` (derive, revoke). The view `session_message(counter, payload)` returns these bytes.

### Wallet fingerprint write (`record_wallet_fingerprints`, v5)

```
payload = "hana-id-wallet-fp-v1:" ‖ borsh(signer) ‖ borsh(path) ‖ generation u32 LE ‖ derivation_version u32 LE
          ‖ count u32 LE ‖ count × ( borsh(chain) ‖ entry (32 bytes) )
message = session_message(0, payload)        (59 bytes)
```

`signer` is this contract's account and `path` the session's stored path (a linked member's session stores the
account root's path); the contract supplies both and its own `generation` (`FINGERPRINT_GENERATION`, 1), so a
signature is good for one wallet on one deployment. `count` is 1 to 3 and the entries are in the fixed order
`stellar`, `evm`, `near` (a subset keeps it). The payload's prefix differs from every other payload a session key
signs (`hana-id-ckd-v1:`, `hana-id-ckd-link-v1:`, `hana-id-create-v1:`, `revoke`). The entry itself is computed off
chain from the address and a salt the contract never sees: SHA-256(`"hana-id/wallet-fingerprint/v1"` ‖ 0x00 ‖ salt
(32) ‖ borsh(signer) ‖ borsh(path) ‖ generation u32 LE ‖ derivation_version u32 LE ‖ borsh(chain) ‖ borsh(address))
(`architecture.md` "Wallet fingerprints"). The contract's tests rebuild every entry, payload, message and signature
of `packages/core/test/vectors/wallet-fingerprint-v1.json` byte for byte (`src/tests/email/fingerprints.rs`).

### Vault message (off-chain only; the contract never accepts it)

The session key also signs requests to the API's vault endpoints (batch B, `docs/batch-b-spec.md` "Vault message
layout"). The contract has no method that takes one; it is listed here so that its domain is never reused:

```
vault_message(share_id, counter, payload) = "hana-id-vault-v1:" ‖ borsh(signer account id) ‖ borsh(app_id)
                                          ‖ share_id (16 bytes) ‖ counter u64 LE ‖ sha256(payload)
```

`app_id` is the API's app id (D1 `apps.id`), not the CKD `app_id`. The prefix differs from `"hana-id-session-v1:"`,
so a vault signature never verifies as a `derive_key`, `create_session_and_derive` or `revoke_session` signature
(`Invalid session signature`; unit and sandbox tests check this with the worked example below).

### Identity token messages (off-chain only; the contract never accepts them)

The partner identity token (`docs/identity-token-spec.md`, D120, D127; `docs/api.md` "Identity token") adds two
off-chain messages, listed here so their domains are never reused. Nothing on chain changes, and the contract never
accepts the token itself (it is ES256 under a key the contract never holds; `verify_token` takes RS256 issuer keys):

```
identity_message = "hana-id-identity-v1:" ‖ borsh(signer account id) ‖ borsh(app_id) ‖ session_public_key (32)
                   ‖ issued_at_ms u64 LE ‖ nonce (16) ‖ sha256(payload)     signed by the session key (Ed25519)
wallet_proof     = "hana-id/identity-wallet/v1" ‖ 0x00 ‖ borsh(signer account id) ‖ borsh(app_id)
                   ‖ session_public_key (32) ‖ borsh(chain) ‖ borsh(address)  signed by the chain key
```

The identity prefix differs from `"hana-id-session-v1:"` and `"hana-id-vault-v1:"`, so a mint signature never
verifies as a session message. A wallet proof is a 0x00-separated text domain: no Stellar transaction hash or SEP-53
message, and no EVM transaction (keccak of RLP) or EIP-191 message, has that shape. Worked examples:
`packages/core/test/vectors/identity-v1.json`.

### Identity key, link nonces and the linked CKD payload (email login; `link_identity`, `cancel_link`, `unlink_identity`, `link_jwt`)

Implemented in Rust (`links.rs`, `sessions.rs`) and independently in JS (`scripts/gen-email-fixtures.mjs`, which
writes the worked examples below to `src/email_fixture.json`; the Rust tests compare byte for byte). `root_ik`,
`new_ik`, `member_ik`, `session_ik`, `joiner_ik` and `target_root_ik` are raw 32-byte identity keys; `signer` is the
signer contract's account id, as everywhere (not an email signer id).

```
identity key = sha256("hana-id/identity/v1" ‖ borsh(scope_id) ‖ borsh(provider) ‖ borsh(sub))
link_new     = "hana-id/link-new/v1"     ‖ borsh(signer) ‖ borsh(scope_id) ‖ root_ik ‖ borsh(new provider) ‖ epoch u64 LE ‖ salt
link_account = "hana-id/link-account/v1" ‖ borsh(signer) ‖ borsh(scope_id) ‖ root_ik ‖ new_ik ‖ epoch u64 LE ‖ salt
link_change  = "hana-id/link-change/v1"  ‖ borsh(signer) ‖ borsh(scope_id) ‖ borsh("cancel" | "unlink") ‖ root_ik ‖ member_ik ‖ epoch u64 LE ‖ salt
auto_link    = "hana-id/auto-link/v1"    ‖ borsh(signer) ‖ borsh(scope_id) ‖ sha256(session nonce preimage) ‖ session_ik
               ‖ join u8 ‖ joiner_ik ‖ target_root_ik ‖ target epoch u64 LE ‖ mode u8
linked CKD payload = "hana-id-ckd-link-v1:" ‖ sha256(link_jwt) ‖ mode u8 ‖ pk1 ‖ ":" ‖ pk2
```

- `link_new` is the nonce of the **new** identity's token (its `sub` isn't known when the popup asks for it, so it
  commits to the provider); `link_account` that of the token of an active identity of the account. `root_ik` is the
  root of that identity's account (the identity itself if it is in none). `epoch` is the account's (0: no account
  yet); `salt` 16..=64 bytes, the method's `salt` argument.
- `link_change` is the nonce of the token that proves who cancels or unlinks.
- `auto_link` is the nonce of the self-issued `link_jwt` of `create_session_and_derive`: the hash of **this call's**
  session nonce preimage, `session_ik` = the identity key of the session token (not of the path identity), then the
  **join** the issuer decided (D133): `join` 1 = the session identity joins the link identity's account (case A), 2 =
  the link identity joins the session identity's account (cases B, C); `joiner_ik` the joining identity;
  `target_root_ik` the root of the account it joins; the epoch of that account (0 for none yet); `mode` 1 for
  `link_immediate`, else 0. The contract recomputes the join from chain state and checks the nonce, so a token can
  only make the exact join it was minted for. The email issuer computes it; nothing else should ever mint a token with
  this nonce.
- The **linked CKD payload** replaces the plain CKD payload in the counter-1 session message of a
  `create_session_and_derive` that carries `link_jwt` (D133): `sha256(link_jwt)` is over the exact `link_jwt` string
  sent, `mode` is `link_immediate`. Its own domain and its fixed-length fields before the strings keep it from ever
  equalling a plain payload.

**Worked examples** (`node contracts/hana-signer/scripts/gen-email-fixtures.mjs --doc`; same conventions as the
worked examples below, salt `[9; 16]`, the session preimage is the session nonce example's):

**Identity key: scope s1, provider "google", sub "1098765432" (the key is sha256 of the preimage)**

```
domain "hana-id/identity/v1"  68616e612d69642f6964656e746974792f7631
borsh(scope_id) "s1"          020000007331
borsh(provider) "google"      06000000676f6f676c65
borsh(sub) "1098765432"       0a00000031303938373635343332
ik = sha256                   8982b5c1e573b4e0d83402db6be98f0153f32c9568423342c6734d7e787ae607
```

**Identity key: scope s1, provider "email", sub "e1.7IruQ0pNsF3Ut6d1cNQiqYXVZTwdGYkaUIN8viJdvZE"**

```
domain "hana-id/identity/v1"                                 68616e612d69642f6964656e746974792f7631
borsh(scope_id) "s1"                                         020000007331
borsh(provider) "email"                                      05000000656d61696c
borsh(sub) "e1.7IruQ0pNsF3Ut6d1cNQiqYXVZTwdGYkaUIN8viJdvZE"  2e00000065312e374972755130704e7346335574366431634e5169715958565a54776447596b6155494e3876694a64765a45
ik = sha256                                                  e2604fc38c4cf47fc03824687ec4a69653243aa5511b98c8b659084b0a2c7ece
```

**link_new: scope s1, root = the google identity key above, new provider "email", epoch 7, salt [9; 16]**

```
domain "hana-id/link-new/v1"         68616e612d69642f6c696e6b2d6e65772f7631
borsh(signer) "hana-signer.testnet"  1300000068616e612d7369676e65722e746573746e6574
borsh(scope_id) "s1"                 020000007331
root_ik (32 bytes)                   8982b5c1e573b4e0d83402db6be98f0153f32c9568423342c6734d7e787ae607
borsh(new provider) "email"          05000000656d61696c
epoch u64 LE (7)                     0700000000000000
salt (16 bytes)                      09090909090909090909090909090909
nonce                                ecyEONGVaq_QVDWlpzrcygYnGM6uIGajCR1zLgGJvpg
```

**link_account: scope s1, root = the google identity key, new = the email identity key, epoch 7, salt [9; 16]**

```
domain "hana-id/link-account/v1"     68616e612d69642f6c696e6b2d6163636f756e742f7631
borsh(signer) "hana-signer.testnet"  1300000068616e612d7369676e65722e746573746e6574
borsh(scope_id) "s1"                 020000007331
root_ik (32 bytes)                   8982b5c1e573b4e0d83402db6be98f0153f32c9568423342c6734d7e787ae607
new_ik (32 bytes)                    e2604fc38c4cf47fc03824687ec4a69653243aa5511b98c8b659084b0a2c7ece
epoch u64 LE (7)                     0700000000000000
salt (16 bytes)                      09090909090909090909090909090909
nonce                                _wne28aQrbIMOj3SndQQnzeYpD7uboRaDSg_o3unFvA
```

**link_change "cancel": scope s1, root = the google identity key, member = the email identity key, epoch 8, salt [9; 16]**

```
domain "hana-id/link-change/v1"      68616e612d69642f6c696e6b2d6368616e67652f7631
borsh(signer) "hana-signer.testnet"  1300000068616e612d7369676e65722e746573746e6574
borsh(scope_id) "s1"                 020000007331
borsh(action) "cancel"               0600000063616e63656c
root_ik (32 bytes)                   8982b5c1e573b4e0d83402db6be98f0153f32c9568423342c6734d7e787ae607
member_ik (32 bytes)                 e2604fc38c4cf47fc03824687ec4a69653243aa5511b98c8b659084b0a2c7ece
epoch u64 LE (8)                     0800000000000000
salt (16 bytes)                      09090909090909090909090909090909
nonce                                ALgWcNGrd3TkHC_4TMMFWp36nTwRF4gkdR3MNERRPoM
```

**link_change "unlink": as above with action "unlink"**

```
domain "hana-id/link-change/v1"      68616e612d69642f6c696e6b2d6368616e67652f7631
borsh(signer) "hana-signer.testnet"  1300000068616e612d7369676e65722e746573746e6574
borsh(scope_id) "s1"                 020000007331
borsh(action) "unlink"               06000000756e6c696e6b
root_ik (32 bytes)                   8982b5c1e573b4e0d83402db6be98f0153f32c9568423342c6734d7e787ae607
member_ik (32 bytes)                 e2604fc38c4cf47fc03824687ec4a69653243aa5511b98c8b659084b0a2c7ece
epoch u64 LE (8)                     0800000000000000
salt (16 bytes)                      09090909090909090909090909090909
nonce                                vNwwBtTfNKUROgGODgguR4yUQPMj0vm_Hh6y1VOfL8U
```

**auto_link, case A: scope s1, the session nonce preimage of the session nonce example (key 7), session identity = the google identity key, join 1 (the session identity joins), joiner = the google key, target root = the email key, target epoch 3, mode 1 (link_immediate)**

```
domain "hana-id/auto-link/v1"              68616e612d69642f6175746f2d6c696e6b2f7631
borsh(signer) "hana-signer.testnet"        1300000068616e612d7369676e65722e746573746e6574
borsh(scope_id) "s1"                       020000007331
sha256(session nonce preimage) (32 bytes)  6626c420e609ef05ddb3153fee121d0ffb297805bccfb7264a0a0887c5dec6c1
session_ik (32 bytes)                      8982b5c1e573b4e0d83402db6be98f0153f32c9568423342c6734d7e787ae607
join u8 (1)                                01
joiner_ik (32 bytes)                       8982b5c1e573b4e0d83402db6be98f0153f32c9568423342c6734d7e787ae607
target_root_ik (32 bytes)                  e2604fc38c4cf47fc03824687ec4a69653243aa5511b98c8b659084b0a2c7ece
target epoch u64 LE (3)                    0300000000000000
mode u8 (1)                                01
nonce                                      1vZXk5ghaSRT_J4fuAfXQeeLiwdqg0GV7C2yhqiO3h0
```

**auto_link, case B: as above with join 2 (the link identity joins), joiner = the email key, target root = the google key, mode 0 (after change_delay_ms)**

```
domain "hana-id/auto-link/v1"              68616e612d69642f6175746f2d6c696e6b2f7631
borsh(signer) "hana-signer.testnet"        1300000068616e612d7369676e65722e746573746e6574
borsh(scope_id) "s1"                       020000007331
sha256(session nonce preimage) (32 bytes)  6626c420e609ef05ddb3153fee121d0ffb297805bccfb7264a0a0887c5dec6c1
session_ik (32 bytes)                      8982b5c1e573b4e0d83402db6be98f0153f32c9568423342c6734d7e787ae607
join u8 (2)                                02
joiner_ik (32 bytes)                       e2604fc38c4cf47fc03824687ec4a69653243aa5511b98c8b659084b0a2c7ece
target_root_ik (32 bytes)                  8982b5c1e573b4e0d83402db6be98f0153f32c9568423342c6734d7e787ae607
target epoch u64 LE (3)                    0300000000000000
mode u8 (0)                                00
nonce                                      3yN6rNWXt9zQQKQAXZyRlq8HCs9JOQlN21gWCZ6pulo
```

**Session message for a bare create_session (proof of possession): counter 0, payload "hana-id-create-v1:" ‖ sha256(the session nonce preimage of the session nonce example, key 7)**

```
domain "hana-id-session-v1:"  68616e612d69642d73657373696f6e2d76313a
counter u64 LE (0)            0000000000000000
sha256(payload)               9a4cb9b247a068248d1acff378ea700a497efdbcd4e2f1d6e6edfa81277e66fb
```

**Linked CKD payload: link_jwt {"payload":"e30","signatures":[]}, mode 1, pk1 "bls12381g1:A", pk2 "bls12381g2:B"**

```
domain "hana-id-ckd-link-v1:"  68616e612d69642d636b642d6c696e6b2d76313a
sha256(link_jwt) (32 bytes)    c7d93281214ca8fcb93b51a290eed68bddebfe7e64e4d018d5e75a2cc01519e3
mode u8 (1)                    01
pk1 "bls12381g1:A"             626c73313233383167313a41
":"                            3a
pk2 "bls12381g2:B"             626c73313233383167323a42
```

### Borsh encodings used above

| Type | Encoding |
|---|---|
| `String` (incl. account ids) | `u32 LE` byte length ‖ UTF-8 bytes |
| `u8` / `bool` | 1 byte (`0x00` / `0x01`) |
| `u32` / `u64` | 4 / 8 bytes LE |
| `Option<String>` | `0x00` (None) or `0x01` ‖ borsh(String) |
| `Vec<T>` | `u32 LE` count ‖ each element |
| `(String, String)` | borsh(first) ‖ borsh(second) |
| `Owner::Near { account_id }` | `0x00` ‖ borsh(account_id as String) |
| `Owner::Oidc { provider, sub }` | `0x01` ‖ borsh(provider) ‖ borsh(sub) |
| `Change::AddClient { provider, aud }` | `0x00` ‖ borsh(provider) ‖ borsh(aud) |
| `Change::SetOwners { owners }` | `0x01` ‖ borsh(Vec<Owner>) |
| `Change::SetAllowShared { allow }` | `0x02` ‖ allow (`0x00` / `0x01`) |

### Worked examples

Generated by `node contracts/hana-signer/scripts/gen-fixtures.mjs --doc` (also stored under `layouts` in
`src/test_fixture.json`, which the Rust tests check). Each line is one field in hex; the preimage is the lines
concatenated in order, and `nonce = b64url(sha256(preimage))`. Signer account id `hana-signer.testnet`; client ids
are `app-c.apps.googleusercontent.com` etc.; the session key is the Ed25519 public key of the 32-byte seed `07…07`.

**Session nonce: scope s1, session key = Ed25519 public key of seed [7; 32], expires 1800003600000, key_index 0, max_uses 3, salt [9; 16]**

```
domain "hana-id/session/v1"           68616e612d69642f73657373696f6e2f7631
borsh(signer) "hana-signer.testnet"   1300000068616e612d7369676e65722e746573746e6574
borsh(scope_id) "s1"                  020000007331
session_public_key (32 bytes)         ea4a6c63e29c520abef5507b132ec5f9954776aebebe7b92421eea691446d22c
expires_at_ms u64 LE (1800003600000)  803e9318a3010000
key_index u32 LE (0)                  00000000
max_uses u32 LE (3)                   03000000
salt (16 bytes)                       09090909090909090909090909090909
nonce                                 ZibEIOYJ7wXdsxU_7hIdD_speAW8z7cmSgoIh8XexsE
```

**Register proof: owners [Oidc google/owner-111, Near carol.testnet], clients [google app-c], allow_shared false**

```
domain "hana-id/register/v1"         68616e612d69642f72656769737465722f7631
borsh(signer) "hana-signer.testnet"  1300000068616e612d7369676e65722e746573746e6574
borsh(owners) (2)                    020000000106000000676f6f676c65090000006f776e65722d313131000d0000006361726f6c2e746573746e6574
borsh(clients) (1)                   0100000006000000676f6f676c65200000006170702d632e617070732e676f6f676c6575736572636f6e74656e742e636f6d
allow_shared u8 (false)              00
nonce                                WcMdJbl3q0qXzEVxgYB-yX8eFV2ejKVwZpNss9giSIw
```

**Client proof: scope s1, action_nonce 0**

```
domain "hana-id/client-proof/v1"     68616e612d69642f636c69656e742d70726f6f662f7631
borsh(signer) "hana-signer.testnet"  1300000068616e612d7369676e65722e746573746e6574
borsh(scope_id) "s1"                 020000007331
action_nonce u64 LE (0)              0000000000000000
nonce                                5nh7P_dNPCQFltyJ0cTH6EiLvBkSYapJXxZs_c8N3hk
```

**Owner action: remove_client(s1, google, app-a2), action_nonce 0**

```
domain "hana-id/owner-action/v1"     68616e612d69642f6f776e65722d616374696f6e2f7631
borsh(signer) "hana-signer.testnet"  1300000068616e612d7369676e65722e746573746e6574
borsh(scope_id) "s1"                 020000007331
borsh(method) "remove_client"        0d00000072656d6f76655f636c69656e74
borsh(args without auth)             02000000733106000000676f6f676c65210000006170702d61322e617070732e676f6f676c6575736572636f6e74656e742e636f6d
action_nonce u64 LE (0)              0000000000000000
nonce                                Wmis02hrYwgcGDlFuifhD_Sj-mxZYzcxsCnOfKwtf9M
```

**Owner action: propose_change(s1, {"SetAllowShared":{"allow":true}}, null), action_nonce 0**

```
domain "hana-id/owner-action/v1"     68616e612d69642f6f776e65722d616374696f6e2f7631
borsh(signer) "hana-signer.testnet"  1300000068616e612d7369676e65722e746573746e6574
borsh(scope_id) "s1"                 020000007331
borsh(method) "propose_change"       0e00000070726f706f73655f6368616e6765
borsh(args without auth)             020000007331020100
action_nonce u64 LE (0)              0000000000000000
nonce                                dtFhwpx29WjdMb_v1mjn62mMAnCK5l9vzYgr3ncOloI
```

**Owner action: disable_shared_login(s1), action_nonce 1**

```
domain "hana-id/owner-action/v1"      68616e612d69642f6f776e65722d616374696f6e2f7631
borsh(signer) "hana-signer.testnet"   1300000068616e612d7369676e65722e746573746e6574
borsh(scope_id) "s1"                  020000007331
borsh(method) "disable_shared_login"  1400000064697361626c655f7368617265645f6c6f67696e
borsh(args without auth)              020000007331
action_nonce u64 LE (1)               0100000000000000
nonce                                 PSxo7hRPOnC6VHSCKt4xP05Z11_0pHcXnFx6KdhDkMI
```

**CKD payload: pk1 "bls12381g1:A", pk2 "bls12381g2:B"**

```
"hana-id-ckd-v1:" ‖ pk1 ‖ ":" ‖ pk2  68616e612d69642d636b642d76313a626c73313233383167313a413a626c73313233383167323a42
```

**Session message for derive_key: counter 1, payload = the CKD payload above**

```
domain "hana-id-session-v1:"  68616e612d69642d73657373696f6e2d76313a
counter u64 LE (1)            0100000000000000
sha256(payload)               0960891c21e35062fd240c1bed987623f83ee726cad22b05e2f450e7a3100f14
```

**Session message for revoke_session: counter 2, payload "revoke"**

```
domain "hana-id-session-v1:"  68616e612d69642d73657373696f6e2d76313a
counter u64 LE (2)            0200000000000000
sha256(payload)               777ac4ea0a6e6f4d1301fd1cf8aa9183f44f435be43c75a6615ba307c266e5a7
```

**Vault message (off-chain only, never a session message): app "app_test", shareId 01…10, counter 1, payload "unlock"**

```
domain "hana-id-vault-v1:"           68616e612d69642d7661756c742d76313a
borsh(signer) "hana-signer.testnet"  1300000068616e612d7369676e65722e746573746e6574
borsh(appId) "app_test"              080000006170705f74657374
shareId (16 bytes)                   0102030405060708090a0b0c0d0e0f10
counter u64 LE (1)                   0100000000000000
sha256(payload)                      787600ebe6d6c75b6bc0b2db0bfd6aeec78897b67d3192e2208bc8b714237841
```

## Methods

Caller roles: **owner** = `config.owner` (Hana admin; a Sputnik DAO council outside local envs, see
[Owner = Sputnik DAO](#owner--sputnik-dao)), **self** = the contract account itself (its updater key, a
function-call key the contract installed), **watchdog** = an account in `get_governance().watchdogs`, **scope
owner** = authenticated via `OwnerAuth`, **anyone**.

### Init

#### `new(owner, mpc, ckd_domain_id, change_delay_ms, issuer_key_delay_ms, governance_delay_ms, watchdogs, updater_keys)` — init, once

```json
{"owner":"hana-council.sputnik-dao.near","mpc":"v1.signer-prod.testnet","ckd_domain_id":2,"change_delay_ms":172800000,
 "issuer_key_delay_ms":7200000,"governance_delay_ms":259200000,
 "watchdogs":["hana-id-watchdog.near"],"updater_keys":["ed25519:6E8s..."]}
```

Panics: `change_delay_ms must be at most 7 days`, `issuer_key_delay_ms must be at most 7 days`,
`governance_delay_ms must be at most 30 days`, `Too many watchdogs` (> 3), `Already a watchdog` (duplicate),
`Too many updater keys` (> 2), `Already an updater key` (duplicate), `Updater key is small-order or not canonical`
(v5, D987: an Ed25519 key that is small-order or not canonically encoded). Starts with no issuers, no scopes,
`public_registration = false`, no sponsors, no console audiences, no shared clients, `paused = false`,
`state_version = 3`, no self-issued issuer, no accounts. Watchdogs given here may confirm at once (`confirm_from_ms = 0`). Each updater key is added to
the contract account by the contract itself, exactly as `add_updater_key` does (a promise; the key is pending until
the callback confirms its `AddKey` succeeded, and dropped if it failed), so the mainnet creation batch is `DeployContract` + `new(...)` + `DeleteKey(creation
key)`, signed by the creation key, with no `AddKey` action of its own (see [Changed in the governance
batch](#changed-in-the-governance-batch) for why this differs from the spec draft).

### Config (owner only, `Only the owner can do this`)

| Method | Args example | Notes |
|---|---|---|
| `set_sponsors(sponsors)` | `{"sponsors":["relayer.testnet"]}` | Replaces the list. ≤ 10 (`Too many sponsors`). Function-call access keys can't attach deposits, so a relayer calling `register_scope` / `propose_change` with such a key must be a sponsor. |
| `set_console_audiences(audiences)` | `{"audiences":[["google","console.apps.googleusercontent.com"]]}` | Replaces the target list (≤ 10, `Too many console audiences`; `Invalid provider`, `Invalid aud`, `Duplicate console audience`). Audiences dropped from the list stop counting **at once**; new ones are **pending** until `now + change_delay_ms` (D86), the same window a new shared client gets, since a console audience's tokens authorise OIDC owner actions. Pending ones already in the list keep their `effective_at_ms`. The owner-token check counts only audiences in force. Event `console_audiences_set` (lists after the call). |
| `set_change_delay_ms(change_delay_ms)` | `{"change_delay_ms":172800000}` | ≤ 7 days. An increase applies now. A **decrease** applies only after the current delay has passed (`pending_change_delay`), so the admin can't shorten a timelock to act on scopes faster than owners were promised. Already queued changes keep their `unlock_at_ms`. |
| `enable_public_registration()` | `{}` | One way: false → true, never back. No-op if already true. Event `public_registration_enabled`. |
| `set_shared_clients(clients)` | `{"clients":[["google","hana-shared.apps.googleusercontent.com"]]}` | Replaces the shared-client list (see below). |
| `set_exit_clients(clients)` | `{"clients":[["google","hana-exit.apps.googleusercontent.com"],["email","hana-home"]]}` | Replaces the exit-client list (see [Exit clients](#exit-clients)). |

`set_owner` is **gone** (`MethodNotFound`): the owner changes only through `propose_owner` / `accept_owner`
([Owner transfer](#owner-transfer)). The delays `issuer_key_delay_ms` and `governance_delay_ms` are set under
[Delays](#delays).

Not owner-only: `apply_pending_config()` (`{}`, **anyone**) folds matured pending config into state: pending shared
clients and console audiences whose `effective_at_ms` has passed, and pending decreases of `change_delay_ms`,
`issuer_key_delay_ms` and `governance_delay_ms` whose time has come. Nothing depends on calling it: every read and
check already treats matured entries as in force ("lazy").

Views: `get_config()` → Config.

#### Shared clients

A **shared client** is a `(provider, aud)` Hana runs for partners without their own OAuth client (since batch B its
only redirect URI is Hana's `{authOrigin}/login/callback`). Its tokens are not tied to one scope: `create_session`
(and `create_session_and_derive`) takes the scope from its `scope_id` argument, which the session nonce commits to,
and accepts it only for scopes with `allow_shared`. Hana's vault computes that nonce only for a parent page the app
allows (see Security notes).

`set_shared_clients(clients)`, owner only, sets the target list (≤ 5, `Too many shared clients`):

- Clients in force now but not in the list are **removed at once**; pending ones not in the list are dropped.
- Clients not in force and not pending become **pending** with `effective_at_ms = now + change_delay_ms` (the delay
  in force now). Pending clients already in the list keep their `effective_at_ms`. `get_config()` shows them in
  `pending_shared_clients` until then, and in `shared_clients` from then on. In-force order is the order they took
  effect (`effective_at_ms`, ties in the order they were added); it is the same whether or not anyone has called
  `apply_pending_config`, so "the first shared client" is well defined.
- Each client: `Invalid provider`, `Invalid aud`, `Unknown issuer` (provider must be a configured issuer),
  `Duplicate shared client`, `Client is already registered` (it is a client of some scope),
  `Client was recently removed from another scope` (quarantined by a `remove_client`: until its `free_at_ms`, or
  longer while the old scope's re-add is pending, see `remove_client`), `Client is pending in a scope` (some scope has
  a pending `AddClient` for it; the listing works again once every such change is executed or cancelled).
- Disjointness also holds the other way: a client that is shared **or pending shared** can never become a scope
  client (`Client is a shared client` from `admin_register_scope`, `register_scope`, `propose_change(AddClient)` and
  `execute_change(AddClient)`).
- Event `shared_clients_set` with the resulting lists.

#### Exit clients

Hana Home's own login clients (D468, D484, H6): a token of an exit client in force opens a session in **any existing
scope**, whatever that scope's `clients` and `allow_shared` say (`exit_scope`, in `create_session` and
`create_session_and_derive` only), for the user's own wallet (the path is computed as for any login: `aud` never enters
it). Its sessions are limited on chain: at most `MAX_EXIT_SESSION_MS` (30 minutes, `Exit session expiry must be within
30 minutes`) and `MAX_EXIT_USES` (3 uses, `Exit session max_uses must be 1-3`), and they can't carry a `link_jwt` (`An
exit session can't carry a link`). The link methods and owner auth don't accept exit tokens: `session_scope` is
unchanged, so they answer `Token is for an unregistered app` / `Token is not for the Hana console`. A paused contract
refuses exits too (`Paused`). A partner has no method that touches the list.

`set_exit_clients(clients)`, owner only (≤ 4, `Too many exit clients`, `MAX_EXIT_CLIENTS`), sets the list:

- Clients in the new list and not listed now become pending: `effective_at_ms = now + governance_delay_ms` (D482: the
  upgrade delay, because an exit client reaches every scope), shown in `pending_exit_clients`, and in `exit_clients`
  from then on (matured entries count at once; `apply_pending_config` folds them). A pending client reserves the client
  at once. Clients already listed or pending keep their state. It takes no proof: it can run before anything mints the
  tokens (the email entry is `("email", "hana-home")`, D474).
- Clients **not** in the new list (in force or still pending) stop working at once and are **retired for good** (D483):
  `RemovedClient { scope_id: "#exit", free_at_ms: u64::MAX, reserved_by: None }`. A retired exit client can never return to
  the exit list (`Client was an exit client and is retired`), join a scope (same panic) or become a shared client or a
  console audience (same panic).
- Each listed client: provider valid (`Invalid provider`, `Invalid aud`), `Unknown issuer` if the provider doesn't exist,
  `Duplicate exit client`, `Client is already registered` (a scope client), `Client is a shared client`, `Client is
  pending in a scope`, `Client is a console audience` (in force or pending), `Client was recently removed from another
  scope`, `Client was a shared client and is retired`, `Client was an exit client and is retired`.
- Disjointness the other way: an exit client (in force or pending) can't become a shared client or console audience
  (`Client is an exit client`, from `set_shared_clients` and `set_console_audiences`), nor a scope client (`Client is an
  exit client`, from `admin_register_scope`, `register_scope`, `propose_change(AddClient)` and `execute_change(AddClient)`);
  a retired exit client panics `Client was an exit client and is retired` there as well.
- **The audience shape**: at registration, propose and execute, a self-issued provider's client must be exactly
  `{provider}:{scope_id}` (`A self-issued client must be its provider and scope`), so `("email", "hana-home")` can never be
  a scope client, even before the exit list is set and with a valid proof (D474, D494).
- Event `exit_clients_set` with the resulting lists.

`exit_session_opened` is emitted once per exit session (`create_session`, `create_session_and_derive`), and `get_config().exit_window` counts it (D487: alert only, never refuses, a saturating counter).

### Issuers

| Method | Who | Args example |
|---|---|---|
| `set_issuer(provider, iss_values)` | owner | `{"provider":"google","iss_values":["https://accounts.google.com","accounts.google.com"]}` |
| `set_issuer_key(provider, kid, n, e, signer)` | owner **or self** (owner only for a self-issued issuer) | `{"provider":"google","kid":"a1b2","n":"<JWK n, base64url>","e":"AQAB"}` → returns the key change id (`u64`). `signer` (optional, absent = `null`) is required for a self-issued issuer and refused for any other: `{"provider":"email","kid":"<thumbprint>","n":"…","e":"AQAB","signer":"hana"}` |
| `mark_self_issued(provider)` | owner | `{"provider":"email"}` (one way) |
| `get_self_issued(provider)` | view | → signer policy (Types above) or `null` |
| `propose_issuer_key_removal(provider, kid)` | owner **or self** | `{"provider":"google","kid":"a1b2"}` → returns the key change id |
| `execute_issuer_key_change(id)` | **anyone**, once due, not while paused | `{"id":7}` |
| `confirm_issuer_key_change(id)` | a watchdog whose `confirm_from_ms ≤ now` | `{"id":7}` |
| `cancel_issuer_key_change(id)` | owner or any watchdog | `{"id":7}` |
| `remove_issuer_key(provider, kid)` | **owner only** | `{"provider":"google","kid":"a1b2"}` → returns `true` if an active key was removed |
| `get_issuer(provider)` | view | → Issuer (active kids) or `null` |
| `get_issuer_keys(provider)` | view | → `[{"kid","n","e"}]` (active keys with their material, JWK base64url, leading zeros stripped, kid order) or `null` for an unknown issuer. For the watchdog's active-key check (`docs/governance-spec.md` step 5); `verify_token` doesn't use it |
| `get_key_changes()` | view | → pending key changes (Types above) |

Issuer keys enter or leave the active set only through a public, cancellable delay (D33): a posted change waits
`issuer_key_delay_ms` (anyone may then execute it) unless a watchdog that checked it against the issuer's published
JWKS confirms it earlier; the owner or any watchdog cancels. Only the owner removes a key at once. `verify_token`
reads active keys only, so logins cost the same gas as before.

- `set_issuer` creates or updates; keys are kept on update. Each iss value 1..=256 bytes, 1..=4 values, and no iss
  value may belong to another provider (`iss value already used by another provider`).
- `set_issuer_key` **queues** an `Add`. Validation as before: `Invalid kid` (empty or > 128 bytes), `n`, `e` JWK
  base64url (plain base64 also accepted; `Malformed key component`), RSA modulus 2048..=4096 bits after stripping
  leading zeros (`RSA modulus must be 2048-4096 bits`), exponent 1..=8 bytes, odd, > 1 (`Invalid RSA exponent`),
  issuer must exist (`Unknown issuer`). Then: `Kid is already active` (an active kid is never overwritten: remove
  it first), `Kid already has a pending change` (one pending change per provider and kid), `Too many pending key
  changes` (6 over all issuers), `Too many keys for this issuer` (active + pending additions ≤ 10). The owner's posts
  wait like the updater's (D86). Event `issuer_key_proposed` (with `n`, `e` base64url, so a monitor can compare with
  the JWKS without a view).
- Every proposal gets `executable_at_ms = max(now + issuer_key_delay_ms, keys_slow_until_ms, no watchdog ? now +
  governance_delay_ms : 0)`, where "no watchdog" means no watchdog may confirm yet (none, or only ones whose
  `confirm_from_ms` is still ahead): with no watchdog that has been public for the governance delay, nothing activates
  faster than an upgrade could. So adding a first watchdog (possibly a compromised owner's yes-man) doesn't shorten new
  key changes until its confirm power starts; changes queued meanwhile keep their longer time.
- `propose_issuer_key_removal` queues a `Remove`: `Unknown issuer`, `No such key` (kid not active), `Kid already has
  a pending change`, `Too many pending key changes`, `Cannot remove the last key of an issuer` (active keys minus
  pending removals must stay ≥ 1, so a stuck sync never empties the registry). Event `issuer_key_removal_proposed`.
- `execute_issuer_key_change`: `Paused`, `No such key change`, `Key change is still delayed`, then re-checks against
  the current keys (`Add`: `Unknown issuer`, `Kid is already active`, `Too many keys for this issuer`; `Remove`: `No
  such key`, `Cannot remove the last key of an issuer`). On a failed re-check nothing changes and the change stays
  pending until cancelled. Applies and drops the change; event `issuer_key_set` / `issuer_key_removed` with `how:
  "delay"`. The updater key may call it (the API executes matured changes).
- `confirm_issuer_key_change`: `Only a watchdog can do this`, `This watchdog can't confirm yet` (a watchdog added by
  `add_watchdog` may confirm only from `now + governance_delay_ms`), `No such key change`, then the same re-checks.
  Applies at once, **also while paused** (a checked Google key may go live while frozen). Event with `how:
  "confirmed"` and `by`.
- `cancel_issuer_key_change`: `Only the owner or a watchdog can do this` (a watchdog that can't confirm yet may still
  cancel), `No such key change`. Event `issuer_key_change_cancelled`.
- `remove_issuer_key`: owner only (`Only the owner can do this`; no longer self), `Unknown issuer`. Immediate; may
  remove an issuer's **last** key (a deliberate owner action: DoS only). Also drops a pending change for that kid
  (event `issuer_key_change_cancelled` with `by` = the owner). Returns `false` if the kid wasn't active. Event
  `issuer_key_removed {provider, kid, how: "owner"}` only when an active key was removed.
- Other panics: `Only the owner or the contract account can do this` (propose methods), `Invalid provider`,
  `An issuer needs 1 to 4 iss values`, `Invalid iss value` (empty or > 256 bytes), `Duplicate iss value`.

#### Self-issued issuers (email login, D121)

An issuer whose keys Hana itself holds (the email issuer) is marked **self-issued**, one way. Hana could mint any
user's token with such a key, so the contract bounds who installs its keys and how tokens are signed:

- `mark_self_issued(provider)`: owner (`Only the owner can do this`), `Invalid provider`, `Only the email issuer can
  be self-issued` (`SELF_ISSUABLE = ["email"]`, D134: marking Google, for instance after removing its keys, would stop
  every Google login until a governed upgrade), `Unknown issuer`, `Issuer is already self-issued` (a second call can't
  reset a policy), `Issuer already has keys` (active or pending: every key of a self-issued issuer is posted under the
  rules below, with its signer). Sets the policy `{signers: ["hana"], required: 1}`. Event `issuer_self_issued
  {provider}`.
- `set_issuer_key` for it: `Only the owner posts keys for this issuer` (the updater key, "self", is refused; so is its
  `propose_issuer_key_removal`), `Unknown signer` (`signer` missing or not in the policy), `Too many keys for this
  issuer` (8, active + pending additions), `Key is already registered` (the modulus of an active or pending key of the
  issuer, whatever the exponent or signer: one RSA key never counts as two signers). For any other issuer `signer`
  must be absent (`Only a self-issued issuer takes a signer`). Event `issuer_key_proposed` gains `signer`.
- Its key changes wait at least `governance_delay_ms` on top of the usual rule (`executable_at_ms = max(the rule
  above, now + governance_delay_ms)`), and `confirm_issuer_key_change` refuses them (`Keys of a self-issued issuer
  can't be confirmed early`): no outside JWKS vouches for Hana's keys, so the watchdog can only cancel (it pins every
  signer's thumbprints). The owner and watchdogs cancel as usual; `remove_issuer_key` stays immediate (DoS only).
  Executing an addition re-checks `Key is already registered` and `Unknown signer`.
- **Signer policy.** `signers` (≤ 3 ids, each with its active keys) and `required` (distinct signers a token needs).
  Its tokens are JWS JSON ([Token verification](#token-verification-all-methods-that-take-a-jwt)). **No method changes
  the signer list or `required`**: only a governed upgrade's `migrate` does (internal `set_signer_policy(provider,
  signers, required, new_keys, overlap)`: 1..=3 distinct signer ids, `required` 1..=signers, new keys installed with
  their signers and checked exactly as `set_issuer_key` checks keys (leading zeros stripped, 2048–4096 bits, odd
  exponent other than 1, a modulus new to the issuer: a zero-padded copy of a key can't pose as a second signer); event
  `signer_policy_set {provider, signers, required, overlap_until_ms}`). With `overlap = true` (adding a signer, Level
  1) it opens a 10-minute overlap (`overlap_until_ms = now + 600 000`, the email token lifetime) during which tokens
  satisfying the previous policy still pass; signers dropped from the policy keep their keys (still listed by
  `get_issuer_keys`, never counted once the overlap ends) until the owner removes them. With `overlap = false`
  (replacing a compromised signer) there is no overlap, every dropped signer's keys are removed at once (D136), and
  new keys may only go to signer ids the previous policy didn't list (`A replacing policy adds keys only for new signer
  ids`: keeping the id `cosign` with a new key would leave the compromised old `cosign` key counting). Either way,
  pending key additions (`AddForSigner`) of signers that leave the policy are cancelled (`issuer_key_change_cancelled`
  with `by` = the contract), so they can't revive if a later upgrade lists the id again (D138).
  1-of-1 at launch; Level 1 (a co-signer, 2-of-2) is one such upgrade, public for `governance_delay_ms`.
- `get_self_issued(provider)` → `{provider, signers: [{id, kids}], required, overlap_until_ms}` (`overlap_until_ms`
  only while the overlap lasts), `null` for a provider that isn't self-issued. The watchdog pins it.

### Governance

#### Delays

| Method | Who | Args example | Notes |
|---|---|---|---|
| `set_issuer_key_delay_ms(issuer_key_delay_ms)` | owner | `{"issuer_key_delay_ms":7200000}` | ≤ 7 days (`issuer_key_delay_ms must be at most 7 days`). An increase applies now; a **decrease** applies after `governance_delay_ms` (`pending_issuer_key_delay`). Queued key changes keep their `executable_at_ms`. |
| `set_governance_delay_ms(governance_delay_ms)` | owner | `{"governance_delay_ms":259200000}` | ≤ 30 days (`governance_delay_ms must be at most 30 days`). An increase applies now; a decrease after the **current** governance delay. Queued upgrades, owner transfers and withdrawals keep their times. |

| `set_retire_delay_ms(retire_delay_ms)` (v7) | owner | `{"retire_delay_ms":604800000}` | The wait of a passkey's removal ([Removing a passkey (v7)](#removing-a-passkey-v7)). Between the link wait in force (`change_delay_ms`) and 30 days (`Retire delay must be between the link wait and 30 days`). An increase applies now; a **decrease** after `governance_delay_ms` (`pending_retire_delay`). A waiting removal keeps the time it was given. From v7 `set_change_delay_ms` refuses a link wait above the removal wait or a scheduled decrease of it (`The link wait can't be longer than the removal wait`). 7 days in a new deployment and after the v7 migration. |

All three emit `delay_changed {which: "issuer_key" | "governance" | "retire", value_ms, effective_at_ms}` (`effective_at_ms` = now
for an increase). An increase also cancels a pending decrease. `change_delay_ms` is unchanged. Values: sandbox-dev
120 000 / 60 000; mainnet 7 200 000 (provisional, D80) / 259 200 000.

#### Watchdogs

| Method | Who | Args example | Notes |
|---|---|---|---|
| `add_watchdog(account_id)` | owner | `{"account_id":"hana-id-watchdog-dev1.testnet"}` | ≤ 3 (`Too many watchdogs`), `Already a watchdog`. Cancel, pause and updater-key deletion apply at once (DoS only); confirm power from `confirm_from_ms = now + governance_delay_ms`, so a compromised owner can't add a yes-man that confirms a forged key faster than an upgrade. Event `watchdog_added {account_id, confirm_from_ms}`. |
| `remove_watchdog(account_id)` | owner | `{"account_id":"hana-id-watchdog-dev1.testnet"}` | Immediate (`Not a watchdog`). Sets `keys_slow_until_ms = max(keys_slow_until_ms, now + governance_delay_ms)` and raises every pending key change's `executable_at_ms` to at least that: silencing the watchdogs never installs a key faster than an upgrade. A remaining watchdog's confirmations still activate keys early. Event `watchdog_removed {account_id, keys_slow_until_ms}`. |

#### Pause

| Method | Who | Notes |
|---|---|---|
| `pause()` | owner or any watchdog | Sets `paused`. No-op if already paused. Event `paused {by}`. The watchdog pauses on its own only when a key Google doesn't publish is active on chain (D82). |
| `unpause()` | owner only | At once, no governance delay (D82). No-op if not paused. Sets `unpaused_at_ms = now` and `changes_unlock_floor_ms = max(itself, now + change_delay_ms)`: no `execute_change` before then, so every scope change pending across the pause gets a full timelock after it (OIDC owners can't cancel while paused). Event `unpaused {changes_unlock_floor_ms}`. |
| `set_sessions_valid_from_ms(sessions_valid_from_ms)` | owner only | `{"sessions_valid_from_ms":1800000060001}`. Sessions opened before it can't derive (`No such session`), can't be revoked, and `get_session` returns `null` for them; their keys stay in use until they expire. Raised only (`sessions_valid_from_ms can only be raised`), never past the block time (`sessions_valid_from_ms can't be in the future`). Allowed while paused. The API reads it from `get_config` every minute and refuses the vault's unlock of a share whose session was opened before it (D1077, with each share's open time from `get_session_opened`; staff's `admin <env> floor:refresh` reads it at once after this call). For a forged issuer key that was active: set it just after the pause (no session opens while paused) before unpausing, or the sessions the key opened keep deriving for up to `MAX_SESSION_MS` (docs/operations.md, `forged_active_key`). A session opened by v1 code (no stored creation time) counts as opened at `expires_at_ms − 24 h` (`V1_MAX_SESSION_MS`: the longest session v1 code gave, whatever `MAX_SESSION_MS` is now), the earliest it can have been. Event `sessions_valid_from_set {sessions_valid_from_ms}`. |

While paused these panic `Paused` (checked first): every token path (`verify_token`, so `create_session`,
`create_session_and_derive`, `register_scope` (also without proofs), `propose_change` with a client proof and every
`OwnerAuth::Oidc` action), `derive_key`, and the executors `execute_change`, `execute_issuer_key_change`,
`execute_withdrawal` (nothing that may rest on a forged token matures into force while frozen). Still allowed:
`confirm_issuer_key_change`, `cancel_issuer_key_change`, key proposals, `revoke_session`, `prune_sessions`,
`OwnerAuth::Near` actions without a token, every owner and governance method (including `execute_upgrade` and
`accept_owner`), views. Pause can't post keys, change code or move anything: the worst it does is stop logins until
the owner unpauses.

Pausing alone doesn't undo what a forged key already did: sessions it opened derive again after the unpause unless the
owner raises `sessions_valid_from_ms` past the pause first, and scope changes proposed with its tokens wait a full
`change_delay_ms` after the unpause (`changes_unlock_floor_ms`) for their OIDC owners to cancel.

#### Updater keys

The signer account manages its own access keys: outside sandbox-dev it has no full-access key, so only the contract
can add or delete keys on it.

| Method | Who | Args example | Notes |
|---|---|---|---|
| `add_updater_key(public_key)` | owner | `{"public_key":"ed25519:6E8s..."}` | ≤ 2 keys, pending and confirmed together (`Too many updater keys`), `Already an updater key` (either list), `Updater key is small-order or not canonical` (v5, D987; Ed25519 keys only). Adds the key to the contract account as a function-call key with exactly `UPDATER_METHODS` = `set_issuer_key`, `propose_issuer_key_removal`, `execute_issuer_key_change`, receiver the contract account, allowance 1 NEAR. Method list, receiver and allowance are constants: the contract can never add a full-access key or a key for any other method. The key is in `pending_updater_keys` until the `AddKey` receipt resolves. Returns (via its callback `on_updater_key_added`, `#[private]`) `true` if the `AddKey` succeeded, and the callback moves the key to `updater_keys`; on failure (e.g. the key is already on the account, with any permission, possibly as a full-access key) the callback drops it, emits `updater_key_add_failed {public_key}` and returns `false`. Event `updater_key_added {public_key}` when requested. |
| `delete_updater_key(public_key)` | owner or any watchdog | `{"public_key":"ed25519:6E8s..."}` | `DeleteKey` on the contract account. A watchdog may delete only confirmed keys in `updater_keys` (`Not an updater key`), never a pending one: until its `AddKey` succeeds the key may be one already on the account with another permission. The owner may delete any key on the account (cleanup of an untracked key without a full-access key); deleting a pending key also drops it, so its callback never tracks it. Event `updater_key_deleted {public_key, by}`. The watchdog deletes every updater key the moment it sees a forged proposal from the contract account (one call per key, or one transaction with two actions). |

`updater_keys` lists the keys whose `AddKey` succeeded; deploy tooling compares it (and `updater_methods`) with
`view_access_key_list` and treats any other key as a blocker.

#### Upgrades

| Method | Who | Args | Notes |
|---|---|---|---|
| `propose_upgrade(code_hash)` | owner | `{"code_hash":"8Tf3..."}` (base58 sha256 of the wasm, NEAR's account `code_hash` format) | `executable_at_ms = now + governance_delay_ms`. Replaces a pending upgrade (event `upgrade_cancelled` for the old one). Event `upgrade_proposed {code_hash, executable_at_ms}`. Nobody but the owner can cancel (no guardian at launch, D84). Mainnet: a reproducible build whose hash, commit and build command are published first (D86). |
| `cancel_upgrade()` | owner | `{}` | `No pending upgrade`. Event `upgrade_cancelled {code_hash}`. |
| `execute_upgrade()` | **anyone**, once due | **raw wasm bytes** as the input (not JSON) | `No pending upgrade`, `Upgrade is still delayed`, `Code doesn't match the proposed hash` (`sha256(input)`). Not blocked by pause (a fix must be deployable). Clears `pending_upgrade`, emits `upgrade_executed {code_hash}`, and returns one promise to the contract account with two actions: `DeployContract(code)` then `FunctionCall migrate({}, 0 deposit, 50 Tgas)`. They are one receipt: if the new code's `migrate` panics (or doesn't exist), the deploy is rolled back with it and the old code stays. The pending upgrade is consumed either way (re-propose a fixed build); `upgrade_executed` is logged by the committed execute receipt, so success is the deploy receipt's outcome, `state_migrated` in its logs, and `view_account.code_hash`. Attach 300 Tgas; the transaction must fit NEAR's 1.5 MiB limit; the account balance must cover the new code's storage. |
| `migrate()` | the contract account only (`#[private]`, `#[init(ignore_state)]`) | — | Called by `execute_upgrade`'s deploy receipt on the **new** code. This version (layout v5, D982): on a v5 state with `state_version == 5` (a later v5 fix), keeps it, event `state_migrated {from_version: 5, to_version: 5}`; on a v4 state (the exact v4 root struct, `src/migrate.rs` `HanaSignerV4`, checked against `src/v4_state_fixture.json` built by the v4 code) with `state_version == 4`, keeps every field and appends the empty fingerprint map, event `{4, 5}`; on a v3 state (`HanaSignerV3`, the v3 fixture) with `state_version == 3`, v3 → v4 → v5 in one step, event `{3, 5}`; anything else panics `Unexpected state version`, reverting the deploy. A v5 state doesn't parse as v4, so a later upgrade back to v4 code fails in v4's `migrate` and is reverted (the way back is a fixed v5). Each future version ships its own `migrate` reading a copy of the previous layout. (v2 state was migrated by the v3 code; v4 dropped that path, D494.) |

There is no v1 migration any more: `migrate_v1` and the v1 layout copy were removed with v3 (build-plan batch 2), since
no deployment is on v1 (sandbox-dev is v2); `deploy-contract` refuses a v1 contract (D154).

**v2 → v3** (sandbox, `contracts/integration-tests/tests/governance.rs`
`v2_to_v3_upgrade_through_the_dao_keeps_every_view_and_path`, 2026-11-02): from a v2 deployment built by the v2 code
(`V2_COMMIT` = develop 26fb70a; `cargo near build non-reproducible-wasm --no-abi` of it, as `deploy-contract` builds,
gives sandbox-dev's code hash `3TSDwkMqPUhZtzFCvvaJ39nQWXUQK4LExPhsaS9tScoz` on the machine that deployed it) owned
by a 2-of-3 Sputnik DAO: `propose_upgrade` through the DAO, `execute_upgrade` by anyone once due, `state_migrated
{2, 3}`. Every v2 view is unchanged (`get_config` only gains `unrecorded_wallets: true`, `get_governance` only
changes `state_version`), sessions, pending changes and pending key proposals survive, every path stays (old
sessions and new logins derive the v2 paths), and so does the state no view shows: a removed client's quarantine,
a pending AddClient's reservation (`pending_adds`: it can't be made shared), the scope counter (the next
registration gets the next id) and the session queue (`prune_sessions` removes the v2 sessions once expired). Links fail `Links wait until the owner accepts the wallets opened before
v3` until the DAO calls `accept_unrecorded_wallets`; the email issuer and an email client are then set up through
the DAO and the scope owner; the v2 code can't be upgraded back (its `migrate` panics `Unexpected state version`).

Gas (sandbox): `execute_upgrade` of the 611.0 KB v3 wasm built as `deploy-contract` builds it (`--no-abi`, the
artifact the upgrade test runs) burns 100 Tgas over all receipts, 29 of them in the execute receipt (attach 300);
v3 → v3 with the 621.8 KB build with its ABI burns 102. Logins on v3
against v2 (Google, no link, mock MPC, `login_gas_of_v3_against_v2`; the test fails above +3 Tgas):
`create_session_and_derive` 22.1 → 22.6 Tgas at an identity's first login (the `opened` insert) and 22.2 → 22.5
later; `create_session` 19.8 → 20.4 Tgas (with the proof of possession, D137). The spec's +1–2 Tgas estimate holds
(+0.3 to +0.6 Tgas).

#### Owner transfer

| Method | Who | Notes |
|---|---|---|
| `propose_owner(owner)` | owner | `{"owner":"hana-council.sputnikv2.testnet"}`. `acceptable_at_ms = now + governance_delay_ms`; replaces a pending proposal (`owner_proposal_cancelled {owner}` for the old one first, as `propose_upgrade` and `propose_withdrawal` do). Event `owner_proposed {owner, acceptable_at_ms}`. |
| `cancel_owner_proposal()` | owner | `No pending owner change`. Event `owner_proposal_cancelled {owner}`. |
| `accept_owner()` | the proposed account | `Not the proposed owner` (also when nothing is pending), `Owner change is still delayed`. Proves the new owner (a DAO) can call the contract before it gets control. Event `owner_changed {old, new}`. |

#### Surplus withdrawal (D86)

| Method | Who | Notes |
|---|---|---|
| `propose_withdrawal(receiver, amount)` | owner | `{"receiver":"hana-id-ops.testnet","amount":"10000000000000000000000000"}` (yoctoNEAR string). `Withdrawal amount must be positive`. `executable_at_ms = now + governance_delay_ms`; replaces a pending one (`withdrawal_cancelled` for the old one). Event `withdrawal_proposed {receiver, amount, executable_at_ms}`. |
| `cancel_withdrawal()` | owner | `No pending withdrawal`. Event `withdrawal_cancelled {receiver, amount}`. |
| `execute_withdrawal()` | **anyone**, once due | `No pending withdrawal`, `Withdrawal is still delayed`, `Paused`, `Withdrawal would leave too little` unless `account_balance − amount ≥ storage_usage × storage_byte_cost + SIGNER_RESERVE` (5 NEAR, provisional), checked at execution. Transfers `amount` to `receiver`. Event `withdrawal_executed {receiver, amount}`. |

#### Governance views

| Method | Returns |
|---|---|
| `get_governance()` | Governance (Types above) |
| `get_key_changes()` | pending key changes (Types above) |
| `get_config()` | Config, including the delays in force, pending decreases, `paused`, `unpaused_at_ms`, `changes_unlock_floor_ms`, `sessions_valid_from_ms` and pending console audiences |

#### Owner = Sputnik DAO

The owner is a Sputnik DAO v2 account (D81): the wasm and the policy are pinned in `contracts/sputnik/`
(`pin.json`: commit, sha256 and `code_hash` of the code the testnet factory deploys; `policy.json`: one `council`
role, 2 of 3 votes for every proposal kind, no `Everyone` role, no `RemoveProposal`). Each owner call is a DAO
`FunctionCall` proposal to the signer (method, base64 JSON args, 0 deposit, 100 Tgas), executed when the second
vote lands; the contract checks only `predecessor == owner`. A proposal whose call panics in the contract ends
`Failed` in the DAO.

### Registry

#### `admin_register_scope(owners, clients, scope_id, allow_shared)` — owner, only while `public_registration == false`

```json
{"owners":[{"Near":{"account_id":"hana-id-admin-dev1.testnet"}}],
 "clients":[["google","123-abc.apps.googleusercontent.com"]],
 "scope_id":"global","allow_shared":false}
```

`scope_id`: `null` (contract assigns `sN`) or `"global"` (only allowed value). `allow_shared` (required bool):
whether shared-client tokens may log in to this scope; `clients` may be `[]` when it is `true`. Returns the scope id
(`"s1"`).
No proofs. Contract pays storage. Panics: `Admin registration is closed: public registration is enabled`,
`Only "global" can be chosen as a scope id`, `Scope already exists`, owner/client validation (below).
Event `scope_registered`.

#### `register_scope(owners, client_proofs, allow_shared)` — anyone, only while `public_registration == true`, payable

```json
{"owners":[{"Oidc":{"provider":"google","sub":"1102..."}}],"client_proofs":["eyJ...","eyJ..."],"allow_shared":false}
{"owners":[{"Near":{"account_id":"partner.testnet"}}],"client_proofs":[],"allow_shared":true}
```

Each proof is a verified token whose nonce is the Register proof above (committing to the owners, the full client
list in `client_proofs` order, and `allow_shared`); the clients are the proofs' `(provider, aud)`. `client_proofs`
may be empty only when `allow_shared` is true (a shared-only scope needs no proof: scope ids are contract-assigned,
so there is nothing to squat). Returns the scope id. Client validation (below) runs before the nonce check. Storage: the caller attaches ≥ the storage the call adds
(`bytes × storage_byte_cost`: 263 bytes ≈ 0.0026 NEAR for one client and two owners; attach 0.01 NEAR); the excess is refunded to the caller. Callers in
`sponsors` are exempt and any deposit they attach is refunded in full. A **shared-only** registration (`client_proofs:
[]`) by a non-sponsor also prepays `2 × 1501 = 3002` bytes, the most that sponsors may later queue for free on a scope
without clients (see `propose_change`): ≈ 3104 bytes ≈ 0.031 NEAR in all for one NEAR owner; attach 0.05 NEAR.
Panics: `Paused` (first, with or without proofs), `Public registration is not enabled`,
`Proof nonce doesn't commit to this registration`, `Attached deposit doesn't cover storage: need N yoctoNEAR`, plus
client/owner validation. Event `scope_registered`.

Owner validation: 1..=5 owners (`A scope needs 1 to 5 owners`), no duplicates (`Duplicate owner`), valid provider and
sub for `Oidc` owners. Client validation: ≤ 10 (`A scope has at most 10 clients`), at least one unless
`allow_shared` (`A scope needs a client or shared login`), valid provider and aud (`Invalid provider`, `Invalid aud`),
provider must be a configured issuer (`Unknown issuer`), no duplicates (`Duplicate client`), not registered anywhere
(`Client is already registered`), not a shared or pending shared client (`Client is a shared client`), not
quarantined after a `remove_client` (`Client was recently removed from another scope`). All of it applies to
`admin_register_scope` too.

#### `propose_change(scope_id, auth, change, client_proof)` — scope owner, payable

```json
{"scope_id":"s1","auth":"Near",
 "change":{"AddClient":{"provider":"google","aud":"456-def.apps.googleusercontent.com"}},
 "client_proof":"eyJ..."}
{"scope_id":"s1","auth":"Near","change":{"SetAllowShared":{"allow":true}},"client_proof":null}
```

Returns the change id (`u64`, = the scope's `action_nonce` before the call; unique within the scope). Queues the
change with `unlock_at_ms = now + change_delay_ms`. Increments `action_nonce`.

- `AddClient` needs `client_proof` (`AddClient needs a client_proof`; Client proof above, token `(provider, aud)` must equal the change:
  `Client proof is for another client`, `Client proof nonce doesn't match`); the client must not be registered
  anywhere (`Client is already registered`), not a shared or pending shared client (`Client is a shared client`), not
  an exit client or pending exit client (`Client is an exit client`) or retired one (`Client was an exit client and is
  retired`), of the exact shape for a self-issued provider (`A self-issued client must be its provider and scope`,
  `{provider}:{scope_id}`), not quarantined by a removal from **another** scope (`Client was recently removed from another scope`; the scope it was
  removed from may re-add it at once, and a re-add proposed before `free_at_ms` keeps the client reserved for this
  scope until it is executed or cancelled), not already pending in this scope (`Client is already pending`), and the
  scope must have room (`A scope has at most 10 clients`). While pending, the client can't be made a shared client.
- `SetOwners`: owners validated as above; `client_proof` must be `null` (`client_proof is only for AddClient`).
- `SetAllowShared`: the only way to **enable** shared login on an existing scope (timelocked, so co-owners can cancel).
  `allow` must be `true` (`SetAllowShared can only enable shared login; use disable_shared_login`); panics
  `Shared login is already enabled`, `Change is already pending`; `client_proof` must be `null`.
- ≤ 10 pending (`Too many pending changes`). On a scope without clients a **sponsor** may queue a change only while
  fewer than 2 are pending (`Too many sponsored pending changes for a scope without clients`); a non-sponsor, who
  pays, may queue up to 10. Storage paid like `register_scope` (sponsors exempt). For `AddClient`
  the charge also covers the client index record that `execute_change` will add (40 + 1 + borsh((provider, aud)) +
  borsh(scope_id) bytes), since `execute_change` is free to call: ≈ 156 bytes ≈ 0.0016 NEAR for a Google client in
  `s1`; attach 0.01 NEAR (an `AddClient` also adds a small pending-add counter record, freed at execute or cancel).
  Nothing is refunded if the change is cancelled.
- Event `change_proposed`.

#### `execute_change(scope_id, change_id)` — anyone

```json
{"scope_id":"s1","change_id":0}
```

Not while paused (`Paused`, checked first). Applies a pending change once `now >= unlock_at_ms` and `now >= changes_unlock_floor_ms` (`Change is still timelocked`; `get_scope` already shows each pending change's `unlock_at_ms` raised to that floor). Re-checks: `AddClient` client
still unregistered (`Client is already registered`), not quarantined for another scope
(`Client was recently removed from another scope`), not shared (`Client is a shared client`) and room in the scope
(`A scope has at most 10 clients`); `SetOwners` re-validated; `SetAllowShared` sets `allow_shared = true` (no-op if
already on). On a failed
re-check the change stays pending until an owner cancels it. **Increments `action_nonce`** (since A.2), so owner
tokens and client proofs made before the execute go stale. Panics: `No such scope`, `No such change`.
Event `change_executed`.

#### `cancel_change(scope_id, auth, change_id)` — scope owner

```json
{"scope_id":"s1","auth":{"Oidc":{"jwt":"eyJ..."}},"change_id":0}
```

Removes a pending change (any owner may cancel any pending change, including one proposed by a removed owner).
Cancelling a re-add that reserved a quarantined client releases the reservation. Increments `action_nonce`. Event
`change_cancelled`.

#### `remove_client(scope_id, auth, provider, aud)` — scope owner

```json
{"scope_id":"s1","auth":"Near","provider":"google","aud":"456-def.apps.googleusercontent.com"}
```

Immediate: the client stops resolving to the scope at once. The client id is then **quarantined** until
`free_at_ms = now + change_delay_ms` (the delay in force at removal): until then only this scope may take it back
(`propose_change(AddClient)` here is allowed at once, with the usual timelock), and every other path
(`register_scope`, `admin_register_scope`, `propose_change` / `execute_change` in another scope) fails with
`Client was recently removed from another scope`; so does `set_shared_clients`. If this scope proposes the re-add
before `free_at_ms`, the client stays reserved for it after `free_at_ms` too, until that change is executed or
cancelled: the re-add's timelock always ends after the quarantine, and nobody may take the client in between. So a
single owner can't move a client out of a shared scope into another scope (or have it made shared) faster than the
timelock other owners rely on. The last client may be removed only when the scope has
`allow_shared` (it then becomes shared-only). Panics: `Client is not in this scope`,
`Cannot remove the last client of a scope without shared login`. Increments `action_nonce`. Event `client_removed`
(with `free_at_ms`).

#### `disable_shared_login(scope_id, auth)` — scope owner

```json
{"scope_id":"s1","auth":"Near"}
```

Immediate: sets `allow_shared = false`, so shared-client tokens stop opening sessions in this scope at once (sessions
already open stay valid until they expire or are revoked). Panics: `Shared login is not enabled`,
`Cannot disable shared login: the scope has no clients`. A pending `SetAllowShared` is left pending (cancel it with
`cancel_change`). Increments `action_nonce`. Event `shared_login_disabled`.

#### Owner auth panics

Apply to `propose_change`, `cancel_change`, `remove_client` and `disable_shared_login` (an `Oidc` auth or a client proof also panics `Paused` while paused):
`No such scope`, `Caller is not a NEAR owner of this scope` (Near), `Token is not for the Hana console`
(Oidc: token `(provider, aud)` not among the console audiences **in force**: a pending addition doesn't count), `Token is not from an owner of this scope`,
`Owner token nonce doesn't match this action` (wrong args, wrong method, or replay: `action_nonce` moved on).

#### Registry views

| Method | Args | Returns |
|---|---|---|
| `get_scope(scope_id)` | `{"scope_id":"s1"}` | Scope or `null`. Each pending change's `unlock_at_ms` is when `execute_change` accepts it: its own timelock or `changes_unlock_floor_ms`, whichever is later |
| `scope_for_client(provider, aud)` | `{"provider":"google","aud":"123-abc..."}` | `"s1"` or `null` |

### Sessions and CKD

#### `create_session(jwt, scope_id, session_public_key, expires_at_ms, salt, key_index, max_uses, signature)` — anyone

```json
{"jwt":"eyJ...","scope_id":"s1","session_public_key":[234,74,...32 bytes],"expires_at_ms":1800003600000,
 "salt":[9,9,9,9,9,9,9,9,9,9,9,9,9,9,9,9],"key_index":0,"max_uses":3,"signature":[...64]}
```

Returns Session. Checks, in order: `Paused`, `Session key must be a 32-byte Ed25519 public key`, `Session key is
small-order or not canonical` (v5, D987: one of the eight small-order points, either x = 0 point with the sign bit
set, or an encoding whose y is not below 2^255 − 19; [Security notes](#security-notes-for-reviewers)), `Salt must be 16-64 bytes`,
`Session expiry must be within 7 days` (now < expires_at_ms ≤ now + 7 days; until layout v6 the text was
`Session expiry must be within 24 hours` and the bound 24 h, D999), `max_uses must be 1-500`,
`key_index must be below 2^31` (batch B),
`Session key already in use` (an unexpired session, including a revoked one, exists for this key), token
verification, scope resolution for the token's client `(provider, aud)`:

1. A registered scope client → its scope must equal `scope_id`, else `Token is for another app`.
2. Else a shared client in force now (pending ones don't count) → scope `scope_id` must exist (`No such scope`) and
   have `allow_shared` (`Scope does not allow shared login`).
3. Else `Token is for an unregistered app`.

Then `Token nonce doesn't commit to this session` (Session nonce above, with this `scope_id`). Then the path
identity (email login, v3): the token's identity key X in this scope; if X is a **pending** member of an account,
`Sign-in method link is pending`; if X is an active member (or a pending one past its `effective_at_ms` and
`changes_unlock_floor_ms`, which this call marks active, event `identity_link_activated`), the account root's
`(provider, sub)`; otherwise X's own. Path = `{scope_id}#{path provider}#{path sub}#{key_index}`, the same whether
the token came from the scope's own client or a shared one (Google's `sub` is the same across client ids); for an
identity in no account exactly the v2 path. Then prunes up to 3 expired sessions. Not payable; the contract pays
session storage (≈ 250 bytes, freed by pruning). `create_session` alone does **not** record a wallet (`opened`):
`derive_key` does (D130).

Last, the **proof of possession** (v3, D137): `signature` = Ed25519 by the session key over `session_message(0,
"hana-id-create-v1:" ‖ sha256(session nonce preimage))` (`Bad session key`, `Session key is small-order or not
canonical`, `Signature must be 64 bytes`, `Invalid session signature`). The proof is bound to this call's parameters (signer, scope, session key, expiry, key_index,
max_uses, salt), so one seen in a transaction can't open the key with any other ones; its domain differs from every
other signed payload. Only the key
holder can open a session on its key, so a token copied from a published login (a case-A login with a link, say) can't
be used to occupy its session key with a plain session. A v2 caller without `signature` fails to deserialize; the API's
split-path relay sends it (build-plan batch 6).

The stored record (borsh) is `path ‖ scope_id ‖ expires_at_ms u64 ‖ max_uses u32 ‖ used u32 ‖ revoked u8 ‖
created_at_ms u64` (`sessions.rs` `StoredSession`). Sessions opened by v1 code end after `revoked` (no creation
time); v2 code reads both forms and writes a v1 record back in the v1 form, so no session needed migrating. The next
layout change of sessions keeps that codec.

**Exit clients** (H6, D468). A token of an exit client in force (`get_config().exit_clients`) is accepted for any existing
scope, whatever its `clients` and `allow_shared` (panic `No such scope` if it doesn't exist), limited to
`expires_at_ms ≤ now + 30 min` and `max_uses ≤ 3`, with no `link_jwt`; it emits `exit_session_opened`. See
[Exit clients](#exit-clients). The path is the same as through any other client: `aud` never enters it (golden tests in
`src/tests/email.rs`, `golden_paths_are_the_same_through_own_client_shared_client_and_exit`).

#### `derive_key(session_public_key, counter, signature, pk1, pk2)` — anyone

```json
{"session_public_key":[...32],"counter":1,"signature":[...64],"pk1":"bls12381g1:...","pk2":"bls12381g2:..."}
```

`signature` = Ed25519 over `session_message(counter, "hana-id-ckd-v1:" ‖ pk1 ‖ ":" ‖ pk2)`. Panics:
`Paused` (first),
`No such session` (missing, revoked, or opened before `sessions_valid_from_ms`), `Session expired`, `Session use limit reached`,
`Wrong counter (replayed or out of order)`, `Bad session key`, `Session key is small-order or not canonical` (v5, D987;
for a session stored before the upgrade), `Signature must be 64 bytes`, `Invalid session signature`,
`BLS key too long` (pk1/pk2 > 512 bytes), `BLS key is the identity point` (pk1 is exactly
`bls12381g1:83VnBdpeT9ioHuUTBD2zcitXg7JqNiebUs5yxDaYaLgZYDLLk2gayHrJKNyRt4vBQB` or pk2 exactly
`bls12381g2:2995BcogDeU9PQxbssLWhG9J76ubezYVpjbceWnwcmRs9ypA2vYDikf8mpuzankQX6WMsDockieKarmDerS2xTPzR1dktiHiGkjvPpRYpDip6unu4WgtPqeCPtxqppMzuGwy`,
the point at infinity, D969: see [Security notes](#security-notes-for-reviewers), "The app key is never the
identity"; checked with the length, before the use is counted, so no MPC request is made), `Sign-in method is linked to an account` (the path's own
identity is now a member, pending or active, of an account: a session it opened on its own path before joining can't
make a second wallet, D136). Increments `used`, records the path identity's key in `opened` if it isn't there yet (it "has a
wallet"; ≈ 113 bytes once per identity, contract-paid), then calls the MPC:

```json
// mpc.request_app_private_key, 1 yoctoNEAR (paid by the contract), 20 Tgas
{"request":{"derivation_path":"s1#google#1102...#0","app_public_key":{"AppPublicKeyPV":{"pk1":"...","pk2":"..."}},"domain_id":2}}
```

Returns the MPC's result unchanged: `{"big_y":"bls12381g1:...","big_c":"bls12381g1:..."}`.

#### `create_session_and_derive(jwt, scope_id, session_public_key, expires_at_ms, salt, key_index, max_uses, signature, pk1, pk2, link_jwt, link_immediate)` — anyone

```json
{"jwt":"eyJ...","scope_id":"s1","session_public_key":[...32],"expires_at_ms":1800003600000,
 "salt":[9,9,9,9,9,9,9,9,9,9,9,9,9,9,9,9],"key_index":0,"max_uses":1,
 "signature":[...64],"pk1":"bls12381g1:...","pk2":"bls12381g2:..."}
```

Batch B's one-transaction login (`POST /v1/login`): exactly `create_session` with the first seven arguments, then
`derive_key(session_public_key, 1, signature, pk1, pk2)`, in one receipt:

```rust
self.create_session(jwt, scope_id, session_public_key.clone(), expires_at_ms, salt, key_index, max_uses);
self.derive_key(session_public_key, 1, signature, pk1, pk2)
```

`link_jwt` (string) and `link_immediate` (bool), both optional (missing = `null`; callers that send neither are
unaffected), make email login's **automatic link** inside the login, after the session nonce check and before the
path is chosen ([Accounts and links](#accounts-and-links), "Automatic links"). `link_immediate` without `link_jwt`
panics `link_immediate needs a link_jwt`. **With a link, `signature` is over `session_message(1, linked CKD
payload)`** (`"hana-id-ckd-link-v1:" ‖ sha256(link_jwt) ‖ mode u8 ‖ pk1 ‖ ":" ‖ pk2`, see "Identity key, link nonces and the linked CKD payload" above),
not the plain CKD payload (D133): only the session key holder decides whether a link is attached, which token and in
which mode. A replayed or front-run login therefore can't gain a link (a stolen email key can't attach its own
identity to a published Google login), and a case-A login can't be stripped of its link (which would derive the Google
identity's own path and split the person into two wallets): either fails `Invalid session signature`. The vault
checks the link token and recomputes its `auto_link` nonce before it signs. With a link the call needs more gas: one
more RS256 verification and the account writes burn ≈ +18 Tgas in the signer's receipt (38.5 against 20.5 Tgas;
the spec estimated +8–12); ≈ 59 Tgas is the floor with the 20 Tgas forwarded to the MPC. With 4096-bit keys (the
largest `set_issuer_key` accepts) each verification costs ≈ 67 Tgas and the floor is ≈ 156, above the spec's 150:
attach **250 Tgas** (D155); [Gas of the email login calls](#gas-of-the-email-login-calls-sandbox).

- No counter argument (always 1) and no callback. `signature` is over `session_message(1, CKD payload)`.
- Panics: every `create_session` panic, in its order, then every `derive_key` panic. Any of them aborts the whole
  call: no session, no queue entry, no MPC request. So a bad signature, a 63-byte signature, a signature over
  another counter or other BLS keys, `BLS key too long` or `BLS key is the identity point` (D969) leaves the token
  reusable for a corrected call.
- The transaction result is the MPC's `{big_y, big_c}`, as for `derive_key`. On success the session has `used = 1`.
- If the MPC receipt fails (a later receipt, executor = the MPC account), the session stays committed with
  `used = 1`. Only a session with `max_uses ≥ 2` can then retry, with `derive_key` and counter 2.
- Replaying the same arguments fails with `Session key already in use`. A bare `create_session` with the same token
  can no longer be front-run by anyone but the session key holder (D137). A front-run replay of the whole combined call
  opens the session and spends counter 1 exactly as signed (its MPC answer is encrypted to the caller's `pk1`/`pk2`,
  useless to anyone else); with `max_uses = 1` that use is gone.
- **Recovery rule for callers (D137).** When a combined login fails `Session key already in use`, a caller that meant
  the session to carry a link must **never** derive on it with the plain payload (that would derive the token's own
  path without the link): it revokes it (`revoke_session`, counter 1, `"revoke"`) and starts over with a fresh session
  key, a fresh token and a fresh link token. Without a link, deriving with counter `used + 1` stays fine.
- **Payable since v6**, as `create_session` is: a passkey proof's caller pays for the storage it adds
  ([Passkeys (v6)](#passkeys-v6), "Who pays"). A token login is charged nothing and gets any deposit back in full,
  so callers that attach nothing are unaffected. Prunes up to 3 expired sessions, as `create_session` does.
- **`jwt` may be a passkey proof** (v6). Then `signature` is over `session_message(1, passkey CKD payload)` and the
  rest is as for a token ([Passkeys (v6)](#passkeys-v6)). With a passkey proof a `link_jwt` is only the backup chosen
  at sign-up, never an automatic link, and `link_immediate` is refused (`A sign-up backup takes no link_immediate`;
  [The backup chosen at sign-up](#the-backup-chosen-at-sign-up-d1029); until 2026-12-11 any link was refused, `A
  passkey login can't carry a link`).
- `create_session` (now with its proof of possession) and `derive_key` stay callable on their own (the split flow).

#### `revoke_session(session_public_key, counter, signature)` — anyone

`signature` over `session_message(counter, "revoke")`, `counter == used + 1`. The session becomes unusable at once
and `get_session` returns `null`; a tombstone is kept until `expires_at_ms` so its (public) token can't be replayed
to reopen it, then pruned. Panics: `No such session`, `Wrong counter (replayed or out of order)`, `Session key is
small-order or not canonical` (v5, D987),
`Invalid session signature`.

#### `prune_sessions(limit)` — anyone

`{"limit":100}` → number of sessions deleted (`u32`). `limit` is capped at 100. Pops up to `limit` entries from the
expiry FIFO (insertion order) while the head has expired; entries whose session is already gone or was replaced are
skipped (and count towards `limit`). Because the FIFO is in insertion order, an expired session can wait behind a
longer-lived one for at most 7 days (the longest session, D999; 24 h until layout v6).

**Expired sessions and the queue.** The same holds for the three entries each new session prunes: only the head is
looked at. Sessions opened through the API end within 24 hours; a session opened by a direct call may last 7 days,
and while it is the head nothing behind it is deleted, ended or not. A direct caller of a passkey proof has paid
for its session's bytes ("Who pays" under "Passkeys (v6)"); a direct caller of a token has not, and needs a real token for each session.
What this costs is the signer's balance (`mainnet-readiness.md` rows 4.25 and 4.27), never a sign-in.

#### Passkeys (v6)

`passkey-spec.md` designs this; here is what the contract does (layout v6, D998; `src/passkeys.rs`).

**Where a passkey proof is accepted.** As the `jwt` of `create_session` and `create_session_and_derive`; and, from
layout v7 (D1013), an **ordinary** proof as the proof of a sign-in acting on its own account: `account_jwt` of
`link_identity`, `jwt` of `cancel_link`, `unlink_identity`, `retire_root` and `cancel_retire_root` (a registering
proof panics `A registering proof is not accepted here`; [Removing a passkey (v7)](#removing-a-passkey-v7)).
Nowhere else. Every other place that takes a token panics `A passkey proof is not accepted here` for a text that
starts `passkey:`: the NEW identity of `link_identity` (`new_jwt`), `link_jwt`, an owner's `OwnerAuth::Oidc`, a
client proof and a register proof (a passkey as the new identity waits for the links piece, `passkey-spec.md` "To
confirm" 22; in layout v6 the three link methods refused a passkey proof as either party). The `link_jwt` of a
passkey login is the sign-up backup's token and is a token too. No token can carry the provider `passkey` either: `set_issuer("passkey", …)` panics `The provider
name passkey is reserved`, `set_self_issued` takes only `email`, and the token check asserts the provider is not
`passkey` (`No token can carry the passkey provider`).

**What is checked, in order**, when `jwt` starts `passkey:`: the session's own checks as for a token (`Paused`, the
session key, the salt, `Session expiry must be within 7 days`, `max_uses`, `key_index`, `Session key already in
use`; before them, in `create_session_and_derive`, `A sign-up backup takes no link_immediate`), then the proof (`webauthn::verify` with the block time in
milliseconds, the pairs in force and the contract's own records): any refusal panics with **exactly** one of the 37
texts of `webauthn::Refusal::message` and nothing else (no source location; the list is
`apps/api/src/passkey/verifier-panics.ts`, generated from the source). Then, as for a token: the client
`("passkey", aud)` resolves to a scope (`Token is for an unregistered app`, `Token is for another app`), or is the
exit client `("passkey", "hana-home")`; the nonce the passkey signed must be the session's (`Token nonce doesn't
commit to this session`: the nonce preimage holds this contract's account, the scope, the session key, the expiry,
`key_index`, `max_uses` and the salt, so a proof made for another deployment, scope or session key opens nothing
here); the session key's signature. The identity is `("passkey", sub)` with `sub` = hex(SHA-256(
`"hana-id/passkey-sub/v1"` ‖ alg ‖ key)), and the path `{scope_id}#passkey#{sub}#{key_index}`.

**Replay.** A proof verifies again for as long as its `expires_at_ms` allows (at most an hour). What stops a second
use is what stops a token's: the nonce fixes the session key and the session's expiry, a session key can't be used
again while its session lives, and both session methods need the session key's signature over the proof's exact
text (below), so a copied proof opens nothing for anyone but the session key's holder.

**The session key's signatures for a passkey session** (the token payloads are unchanged):

- `create_session_and_derive`: `session_message(1, "hana-id-ckd-passkey-v1:" ‖ sha256(jwt) ‖ 0x00 ‖ pk1 ‖ ":" ‖
  pk2)`, `jwt` being the proof's whole text, `passkey:` included. (The byte after the hash says whether a link
  follows: 0 with none; with the sign-up backup it is `0x01 ‖ sha256(link_jwt)`, [The backup chosen at
  sign-up](#the-backup-chosen-at-sign-up-d1029).)
- `create_session`: `session_message(0, "hana-id-create-passkey-v1:" ‖ sha256(session nonce preimage) ‖
  sha256(jwt))`.
- `derive_key`, `revoke_session` and `record_wallet_fingerprints` on a passkey session: exactly as on any session.

Both are checked against `packages/core/test/vectors/passkey-proof-v1.json` (`payloads`), byte for byte.

**The record.** A registering proof's key is stored under `(cred, key_id)` (`cred` = SHA-256 of the credential id,
`key_id` = the fingerprint whose hex is the `sub`) in the same receipt as its first use, **only if nothing is
there**; an RS256 key's `key_id` also joins the list under its `cred`. A record is never overwritten and never
deleted, by anyone, and no method takes one as an argument: the only writer is a verified registering proof, whose
place is worked out from the key it holds. A second registering proof of the same passkey signs in and writes
nothing. Event `passkey_recorded {cred, alg}`. An ordinary proof is verified against the record at the place it
names (`No such passkey` when there is none).

**Who pays** (D1002, as changed after the security review of PR 292). Both session methods are payable. The caller
of a passkey proof is charged `storage_byte_cost` × (the bytes the record added + 73 bytes for the path's wallet
mark `opened` when that mark is not there yet, which a later `derive_key` writes at no charge + **the bytes of the
session itself**, its record and its queue entry, measured: 278 and the scope's id twice, 282 for a two-character
scope id). So a first ES256 sign-up in such a scope is 143 + 73 + 282 bytes, an RS256 one 563 + 73 + 282 (0.00498
and 0.00918 NEAR at 10^19 yoctoNEAR a byte), and **every later session 282** (0.00282 NEAR). A sponsor (the
relayer) pays nothing and gets any deposit back; anyone else must attach at least the cost (`Attached deposit
doesn't cover storage: need N yoctoNEAR`), the rest is refunded. **A token session is charged nothing, as before
v6**, whoever calls. A direct caller of a passkey proof therefore pays for every byte the call stores, and for a
little more in two cases: a caller who opens bare sessions without ever deriving is charged the 73 bytes each time
(the mark is still missing), and the session's bytes are freed when it is pruned and not paid back. Never less.
The charge is a price, not a rent: see "expired sessions and the queue" under `prune_sessions` for how long a
session's bytes can stay.

**Passport Home.** `("passkey", "hana-home")` may be an exit client (`set_exit_clients`; `A passkey exit client
must be hana-home` for any other `aud`; `Unknown issuer` until a passkey address is in force). One rule more than a
token's: a passkey proof through the exit client opens a scope only where the passkey already reaches a wallet
(`Nothing to open here` otherwise), because passkey identities cost nothing to make. The exit limits (30 minutes, 3
uses, the counter and event) apply.

**The registry.** A scope accepts passkeys when its clients include `("passkey", "passkey:<scope_id>")`.
`propose_change(AddClient)` for it takes **no** `client_proof` (`A passkey client takes no client_proof`), needs a
passkey address in force (`No passkey domain is in force`), must have that exact `aud` (`A passkey client must be
passkey and its scope`), and waits `change_delay_ms` like any client; `admin_register_scope` may list it under the
same shape rule; `register_scope` cannot (it needs a client proof for each client, and a passkey proof is never
one). `remove_client` switches it off at once. `("passkey", …)` can never be a shared client or a console audience
(`A passkey client can't be a shared client`, `A passkey client can't be a console audience`).

**The passkey addresses.** `set_passkey_origins(pairs, expected)`, owner only, allowed while paused: `{"pairs":
[["auth.example","https://auth.example"]], "expected": []}`, at most 4 pairs `[rp_id, origin]` (`Too many passkey
addresses`, `Duplicate passkey address`). The call replaces the list:

- `expected` is the whole list as the caller read it from `get_passkey_config`: every pair in force and every pair
  waiting, as `[rp_id, origin]`, sorted by `rp_id` and then `origin` (as bytes), none twice. If that is not exactly
  the list on chain when the call runs, the call is refused and changes nothing: `The passkey addresses changed
  since they were read` (checked after the owner check and before `pairs` is looked at). Whether a pair is in force
  or waiting is not compared. Why: the call replaces the whole list and an owner call can run long after it was
  written (a council proposal runs after its votes), so a proposal written before another change to the list would
  otherwise undo that change without naming it (D1001 item 14). The staff command fills it in;

- a pair that is new waits `governance_delay_ms` (the delay in force at the call) and is shown in
  `pending_origins`; pairs already in force or waiting keep their state and time;
- a pair left out (in force or waiting) stops counting at once: its users can't sign in with a passkey until it is
  added back (and waits again). No record, wallet or session is touched;
- shape, each refused with its text: `rp_id` is a lowercase domain name of two labels or more, or `localhost`
  (`Invalid passkey domain`); `origin` is `https://host[:port]`, or `http://localhost[:port]`, with nothing after it
  and never the scheme's own port (`A passkey address must be https, or http://localhost, with no path`); the
  origin's host is `rp_id` or a name under it (`A passkey address must be on its passkey domain or a name under
  it`);
- event `passkey_origins_set {origins, pending_origins}` (the state after the call).

A proof must name a pair in force at the block's time: its authenticator data holds SHA-256 of an `rp_id`, and its
client data the `origin`, of **one** listed pair.

| View | Args | Returns |
|---|---|---|
| `get_passkey_config()` | none | `{"origins":[["auth.example","https://auth.example"]],"pending_origins":[{"rp_id","origin","effective_at_ms"}]}`: `origins` are the pairs in force now (matured additions included); each pending entry is an **addition** that joins `origins` at its time and replaces nothing |
| `get_passkey(cred, key_id)` | `{"cred":"<64 hex>","key_id":"<64 hex>"}` | `{"alg":1\|2,"key":"<hex>"}` or `null`. `alg` 1 = ES256 (the 33-byte compressed point), 2 = RS256 (267 bytes: the modulus length, the modulus, the exponent length, 65537). `cred and key_id are 64 lowercase hex characters` otherwise |
| `get_rsa_passkeys(cred, from, limit)` | `{"cred":"<64 hex>","from":0,"limit":100}` | the `key_id`s (hex) of the RSA passkeys recorded under `cred`, oldest first, at most 100 a call. Anyone holding an RSA key can add an entry under any `cred`; entries never move or leave |

`get_config` and `get_governance` are unchanged in shape (`state_version` is 6).

#### Session views

| Method | Args | Returns |
|---|---|---|
| `get_session(session_public_key)` | `{"session_public_key":[...32]}` | Session or `null` (also `null` once revoked, or when opened before `sessions_valid_from_ms`) |
| `session_key_in_use(session_public_key)` | `{"session_public_key":[...32]}` | `bool`: `true` while a session for this key (revoked or not) has not expired, i.e. when `create_session` would panic `Session key already in use` |
| `session_message(counter, payload)` | `{"counter":1,"payload":[...]}` | bytes to sign (`Vec<u8>`) |
| `get_session_opened(session_public_key)` (v5) | `{"session_public_key":[...32]}` (read by the API when a vault share is made, D1077) | `u64` or `null`: the time the session was opened (`created_at_ms`, stored since v2) while it is live; `null` for no session, a revoked one, one opened before `sessions_valid_from_ms`, an expired one (unlike `get_session`, which still shows an expired session until it is pruned), or one opened by v1 code (no time stored). `get_session`'s answer is unchanged |

#### Wallet fingerprints (v5, D982)

Instant sign-in, option B (`instant-signin-spec.md` "Contract changes"): a session on a wallet's path records, per
chain, a 32-byte salted hash of the wallet's address, so a later sign-in can check addresses read from the API
before the key arrives. The contract never sees an address or a salt. Nothing here touches a session's use count,
a path, an account, `opened` or the MPC request.

`record_wallet_fingerprints(session_public_key, signature, derivation_version, entries)` — anyone, payable.

```json
{"session_public_key":[...32],"signature":[...64],"derivation_version":1,
 "entries":[{"chain":"stellar","entry":[...32]},{"chain":"evm","entry":[...32]},{"chain":"near","entry":[...32]}]}
```

→ `["recorded","same","different"]`, one per entry, in order: `recorded` (written now, event
`wallet_fingerprint_recorded`), `same` (already there with these bytes), `different` (already there with other bytes;
nothing changes, event `wallet_fingerprint_refused`). **Written once:** under (the path's identity key, `key_index`,
generation, `derivation_version`) each chain has at most one entry, never changed or deleted; a refusal for one
entry never panics the call, so the others are still recorded. Any live session on the path may write, once it has
been used at least once (a combined login, or a `derive_key`, whatever the MPC answered); a write counts no use and
may be repeated. Checks in this order, each a panic: `Paused`; `No such session` (missing, revoked, or opened before
`sessions_valid_from_ms`); `Session expired`; `Session has not been used`; `Unknown derivation version` (only 1;
never 0); `A write carries 1 to 3 entries`, `Unknown chain`, `A chain appears twice`, `Entries out of order (stellar,
evm, near)`, `An entry can't be all zeros` (32 zero bytes: an unset buffer, never a real entry; written once it
would block the chain for good); `Bad session key` (not 32 bytes; in practice `No such session` comes first),
`Session key is small-order or not canonical` (D987),
`Signature must be 64 bytes`, `Invalid session signature` (over the message above); then storage: a sponsor (the
relayer) pays nothing and gets any deposit back; another caller must attach the storage it adds (`Attached deposit
doesn't cover storage`, the rest refunded). The events are logged only after the storage charge, as the call's
last step, so a call that fails logs none of them. Byte arguments are JSON number arrays only; an entry of another length, or bytes as base64 or
hex, fail JSON decoding (`Failed to deserialize input from JSON`). The relayer's session-pool key can't call it yet
(the API piece adds the method to the pool, an access-key change).

`get_wallet_fingerprints(path, derivation_version)` — view, needs no session: `{"path":"s1#google#1234#0",
"derivation_version":1}` → `{"generation":1,"entries":[{"chain":"stellar","entry":[...32]},...]}` for the current
generation, in the fixed chain order, `[]` when there are none. `path` must be `{scope_id}#{provider}#{sub}#{key_index}`
with a valid provider and sub and `key_index` in plain decimal (no sign, no leading zero) below 2^31, else
`Invalid path`.

Constants (changed only by an upgrade; no owner method): `FINGERPRINT_GENERATION` 1, `FINGERPRINT_CHAINS`
`stellar`, `evm`, `near`, `FINGERPRINT_DERIVATION_VERSIONS` [1].

Gas and storage (sandbox, `contracts/integration-tests/tests/fingerprints.rs`, 2026-12-08): a first write of three
entries burns 3.42 Tgas in all (3.07 in the signer's receipt; the test fails above 6), the same write again 2.92; the
API is to attach 30. One wallet path's record of three chains holds 211 bytes (a 45-byte key, a 126-byte value, the
protocol's 40 per record), ≈ 0.0021 NEAR at 10^19 yocto per byte, once; a chain added later +43 bytes.

### Accounts and links

Email login's account linking (`docs/email-login-spec.md` "Automatic linking"; D119, D122). Per scope, identities
form **accounts**: a root (the identity whose own path is the wallet) and ≤ 3 members, one sign-in method per provider
(the root's included). A member opens the root's path; an identity is in at most one account per scope; links never
cross scopes. An identity **has a wallet** when its own path was derived (`opened`, recorded by `derive_key`, D130).
Every link change (join, cancel, unlink) bumps the account's `epoch`, which every link nonce commits to; an account
record is never deleted, so the epoch never restarts. Activation of a pending member is not a link change (no bump).

State (v3): `links` (member ik → `{root, effective_at_ms}`), `accounts` (root ik → `{root_provider, root_sub, members:
[{key, provider, effective_at_ms, active, auto}], unlinked: [ik] ≤ 8, epoch}`), `opened` (set of ik), `self_issued`,
`unrecorded_wallets`.

**Pre-v3 wallets (D135).** A deployment migrated from v1 or v2 state has wallets that were derived before `opened`
existed, so "has a wallet" can't be trusted there: `migrate` sets `unrecorded_wallets = true` (`get_config`), and
every link (automatic and `link_identity`) panics `Links wait until the owner accepts the wallets opened before v3`
until the owner calls `accept_unrecorded_wallets()` (owner, one way, event `unrecorded_wallets_accepted`; a no-op
once accepted). sandbox-dev accepts after its v3 upgrade (its pre-v3 wallets are test data); a deployment created
with `new` (mainnet) starts with `false` and never needs it. Logins without a link are unaffected.

**Automatic links** (`create_session_and_derive` with `link_jwt`, signed as above). X = the session token's identity
(already checked: not pending), E = the link token's. Checks, in order: `Links wait until the owner accepts the wallets
opened before v3`; token verification of `link_jwt` (a self-issued issuer's JWS
JSON; `Link token must come from a self-issued issuer`), its client opens sessions in this scope (`Token is for
another app`, `Token is for an unregistered app`, `Scope does not allow shared login`), `Identities must differ`, E
pending (`Sign-in method link is pending`), X and E already in one account (`Sign-in method is already linked`),
both reach a wallet (`Both sign-in methods already have a wallet`; an active member reaches its root's), then the
case:

| E reaches a wallet | X | Result |
|---|---|---|
| yes (case A) | no wallet and in no account (`Sign-in method is already linked` otherwise) | X joins E's account **at once**, `auto: true`; `link_immediate` must be `true` (`This link must be immediate`); the session opens E's root's path |
| no (cases B, C) | any (it has or gets a wallet in this call) | E (in no account, `Sign-in method is already linked` otherwise) joins X's account (X's root's), at once with `link_immediate`, else pending until `max(now + change_delay_ms, changes_unlock_floor_ms)`; the session opens X's root's path |

then the nonce (`auto_link` over this session's nonce preimage, X, the join just decided (`join`, joiner, target
root), the target account's epoch and the mode; `Link token nonce doesn't match`: a token minted for case A can't
execute as case B after the chain state changed, D133), the mode (case A), an unlinked pair (`This sign-in method was unlinked`: either identity
is in the other's account's `unlinked`), room (`Account is full`, `Account already has a sign-in method of this
kind`). Events `identity_linked` (at once) or `identity_link_proposed` (pending); the link is counted (D200, never
refused). Any panic reverts the whole login,
including a bad session signature later in the same call (no link is ever left behind). Contract-paid storage.

| Method | Who | Args | Effect |
|---|---|---|---|
| `link_identity(scope_id, account_jwt, new_jwt, epoch, salt)` | anyone with both tokens; **payable** (as `register_scope`: the caller pays the added storage, sponsors pay nothing, excess refunded) | `{"scope_id":"s1","account_jwt":"…","new_jwt":"…","epoch":0,"salt":[…16..64]}` | the new identity N joins the account of A (`account_jwt`), pending until `max(now + change_delay_ms, changes_unlock_floor_ms)`; returns that time (`u64`); event `identity_link_proposed` (`auto: false`) |
| `cancel_link(scope_id, jwt, member_key, epoch, salt)` | the pending identity itself or an active identity of the account; payable | `member_key` = hex ik | removes a pending member; event `identity_link_cancelled` |
| `unlink_identity(scope_id, jwt, member_key, epoch, salt)` | the root or the member itself; payable | same | removes an active member and adds it to the account's `unlinked` (≤ 8, oldest dropped); event `identity_unlinked` |
| `get_identity(scope_id, provider, sub)` | view | | Identity (Types above) |
| `get_account(scope_id, provider, sub)` | view | | Account (Types above) or `null` |
| `identity_key(scope_id, provider, sub)` | view | | hex ik |
| `accept_unrecorded_wallets()` | owner | `{}` | one way: lets links be made after a migration from pre-v3 state (D135) |
| `set_link_thresholds(per_scope_per_hour, total_per_hour)` | owner | `{"per_scope_per_hour":50,"total_per_hour":500}` | the hourly alarm thresholds ([below](#link-volume-the-hourly-counter-d200)) |
| `get_link_stats()` | view | | the link counter ([below](#link-volume-the-hourly-counter-d200)) |

Panics (each method checks in this order where they apply):

- `link_identity`: `Paused`; `Links wait until the owner accepts the wallets opened before v3`; `Salt must be 16-64 bytes`; token panics (`account_jwt` first); `Token is for another
  app` (either token's client must open sessions in `scope_id`); `Link nonce doesn't match` (`new_jwt` = `link_new`,
  `account_jwt` = `link_account`, root = A's root, this `epoch` and `salt`); `Identities must differ`; `Sign-in method
  link is pending` (A); `Sign-in method already has a wallet` (N in `opened`); `Sign-in method is already linked` (N a
  member, or a root with members); `Account is full`; `Account already has a sign-in method of this kind`; `Wrong
  epoch` (`epoch` ≠ the account's); `Attached deposit doesn't cover storage: need … yoctoNEAR`.
- `cancel_link`: `Paused`; salt; token panics; `Token is for another app`; `Invalid identity key` (not 64 lowercase
  hex characters); `No such member` (no link record); `Link nonce doesn't match` (`link_change` "cancel", root = the
  member's root); `Sign-in method is not in this account` / `Sign-in method link is pending` (the caller, unless it is
  the member itself); `Wrong epoch`; `No such member` (the member is active, or past its time: unlink it instead).
  Cancelling does **not** mark the pair `unlinked` (user decision 2026-10-30, D132): the match stays, so automatic
  linking may propose it again and a matched person still never gets a second wallet.
- `unlink_identity`: `Paused`; salt; token panics; `Token is for another app`; `Invalid identity key`; `No such member`
  (neither a member nor a root); `Link nonce doesn't match` ("unlink"); `Sign-in method is not in this account` (the
  caller is in no account with it) / `Only the root or the member itself can unlink` (another member); `Wrong epoch`;
  `Cannot unlink the root`; `No such member` (pending: cancel it instead).
- Views: `Invalid provider`, `Invalid sub`.

Unlinking (or cancelling) stops **future** sessions of the member on the root's path. After an unlink the
member opens its own path again (a new wallet unless it had one). Until layout v7 the sessions the member had
already opened kept deriving until they ended. **From v7 an unlink ends them** (D1005 question 4, D1013):
`unlink_identity` writes the block time under the root's key (`wallet_sessions_from`), and `derive_key` and
`record_wallet_fingerprints` refuse a session on that wallet's path that was opened before it (`This session was
opened before a sign-in was removed, sign in again`). The contract can't tell whose sign-in opened a session, so
this ends **every** session on the wallet's path opened before the unlink, the root's and the other members' too:
they sign in again. A session opened **in the same millisecond as the unlink** (the same block) is refused too
(decided 2026-12-10, D1013): so is a sign-in that derives in the rest of that block; from the next block a new
session works. `get_session` and `get_session_opened` read a refused session as absent; `revoke_session` still takes
it. A cancel (of a member still waiting) cuts nothing: a waiting member never opened a session on the path.

**The account's own proof may be a passkey's (v7, D1013 option A).** `account_jwt` of `link_identity` and `jwt` of
`cancel_link` and `unlink_identity` are a token or an **ordinary** passkey proof (`passkey:…`, [Passkeys
(v6)](#passkeys-v6)) of the acting sign-in. For a passkey proof the four values the checks use are provider
`passkey`, the proof's `aud` (`passkey:<scope_id>`), its `sub`, and as the nonce the base64url (no padding) of the
proof's 32 nonce bytes, which must equal the same `link_account` or `link_change` nonce a token would carry: no new
byte layout. A registering proof panics `A registering proof is not accepted here`. A proof whose `aud` is
`hana-home` is refused as a token for the wrong app is (`Token is for an unregistered app`): the scope is found
through the scope's clients, never the exit list. The proof's own checks and panics are the verifier's
([Passkeys (v6)](#passkeys-v6)). The NEW identity of `link_identity` (`new_jwt`) and `link_jwt` stay tokens: a
passkey there panics `A passkey proof is not accepted here`. So a wallet whose root is a passkey can be given an
email or Google backup after sign-up, which is what a removal needs; a passkey as the new identity and the sign-up
backup are the links piece's.

#### Removing a passkey (v7)

`passkey-spec.md` "Removing a passkey: the design of its own piece" designs this (D1005); here is what the contract
does (layout v7, D1013; `src/retire.rs`). **No path changes**: the wallet's path keeps the removed passkey's
`provider` and `sub` for good, and the MPC is asked for the same path as before.

A wallet whose **root is a passkey** can have that passkey removed: after a wait it stops being a way in, and the
account's active members (its *backups*) go on opening the same path. A removal does **not** take the wallet's key
back: whoever opened the wallet was sent the key of its path, and that key never changes.

| Method | Who | Args | Effect |
|---|---|---|---|
| `retire_root(scope_id, jwt, epoch, salt)` | the root passkey or an active member, by its proof; anyone sends it; **payable** (as `link_identity`) | `{"scope_id":"s1","jwt":"…","epoch":2,"salt":[…16-64 bytes]}` | asks for the removal; returns `effective_at_ms` = now + `retire_delay_ms` in force; bumps the epoch; event `root_retiring` |
| `cancel_retire_root(scope_id, jwt, epoch, salt)` | the root or an active member; payable | same | deletes a waiting removal at once; bumps the epoch; event `root_retire_cancelled` |
| `set_retire_delay_ms(retire_delay_ms)` | owner | | [Delays](#delays) |

**The proof.** `jwt` is a token of an active member, or an ordinary passkey proof of the root, as in the paragraph
above. Its nonce is the `link_change` nonce ([Identity key, link nonces…](#identity-key-link-nonces-and-the-linked-ckd-payload-email-login-link_identity-cancel_link-unlink_identity-link_jwt))
with the action `retire-root` or `cancel-retire-root`, the root's identity key, and **in the `member` field the
actor's own identity key** (the root's again when the passkey acts). Vectors:
`packages/core/test/vectors/passkey-removal-v1.json`.

**Panics, in order** (both methods): `Paused`; `Salt must be 16-64 bytes`; the proof's or token's own panics (`A
registering proof is not accepted here`); `Token is for another app` / `Token is for an unregistered app`; `Link
nonce doesn't match`; `Only a passkey can be removed from its wallet` (the root is not a passkey); `Sign-in method
link is pending` (the actor is a member still waiting); `Wrong epoch`; then `retire_root`: `A removal is already
waiting`, `This sign-in was removed from its wallet` (one is in force), `A wallet must keep one sign-in` (no active
member); `cancel_retire_root`: `No removal is waiting`, `This sign-in was removed from its wallet` (in force: it
can't be cancelled); `Attached deposit doesn't cover storage: need … yoctoNEAR`.

**In force is a function of time**, the same for every reader. A removal is in force when its moment is recorded
(`in_force_at_ms`), or when `now >= max(effective_at_ms, changes_unlock_floor_ms)` **and** the account has an
active member. Taking force bumps no epoch and needs no call. The first successful call that touches the account
afterwards (a member's sign-in, a link method, the two methods above) stores the moment it took force (never its own
time) and emits `root_retired`; nothing is refused or allowed because of that write. `recorded: false` in the view
means the removal could still go back to waiting if the contract is paused and unpaused first (the unlock floor
rises, as it does for a waiting member); a recorded one never does. **The call that records it also marks every
member that is active at that moment (past its own wait and the unlock floor) active for good**, as that member's
own sign-in would (`"active": true` in `get_account`, event `identity_link_activated`), and so does a member's
leaving (`unlink_identity`, `cancel_link`) while a removal is in force: a recorded removal always has a backup
that a later unpause does not send back to waiting, so the wallet is never closed to everyone (D1013, decided
2026-12-10). A member still waiting at that moment is not marked. A removal that comes due while the account has
no active member is not in force, reads as `null`, and the next successful call deletes it
(`root_retire_cancelled`, `by: null`).

**Voiding.** `unlink_identity` and `cancel_link` delete a waiting removal in the same call when they leave the
account without an active member (`root_retire_cancelled`, `by` = the caller).

**Once in force:**

- the passkey opens no session: `create_session` and `create_session_and_derive` panic `This sign-in was removed
  from its wallet`, through the app's client and through Passport Home alike; a refused call records nothing;
- it acts on no link: the same panic as the actor of `link_identity`, `cancel_link`, `unlink_identity`,
  `retire_root`, `cancel_retire_root`;
- sessions on the wallet's path **opened before the moment it took force** are refused by `derive_key` and
  `record_wallet_fingerprints` (`This session was opened before a sign-in was removed, sign in again`), the
  backups' too; one opened at or after that moment works (this cutoff is strictly "before"; the unlink's also
  takes its own millisecond). The views read a refused session as absent;
- the root's power to unlink other members passes to the **oldest active member** (lowest `effective_at_ms`, then
  the lower identity key); computed at each call, never stored;
- the last active member can't be unlinked (`A wallet must keep one sign-in`);
- the root's kind no longer fills its slot when a member is added (a passkey as a new member is the links piece's);
- the passkey's record (`get_passkey`) is never deleted, and the account's `root` stays the passkey.

**State (v7):** `retired` (root ik → `{requested_by, requested_at_ms, effective_at_ms, in_force_at_ms}`, 56 bytes
of value; storage key 17), `wallet_sessions_from` (root ik → the time of the last unlink; key 18), `retire_delay_ms`
and `pending_retire_delay`. A removal adds one entry of 129 bytes of account storage (measured); recording that it
took force rewrites the same bytes. The caller pays for a removal as for a link (a sponsor pays nothing); the
unlink time is 81 bytes (40 of overhead, a 33-byte key, 8 bytes), added once per wallet and paid the same way.

**Gas (sandbox, 2026-12-10, near-sandbox 2.13.4):** `retire_root` and `cancel_retire_root` cost what a
`cancel_link` with the same kind of proof costs: 4.4 Tgas in the signer's receipt with an ES256 passkey proof, 20.0
Tgas with a 2048-bit Google token (budgets in the test: 6 and 25). `link_identity` with an ES256 passkey proof as
the account's and a Google token as the new identity: 22.0 Tgas (with two 2048-bit tokens: 37.6). `unlink_identity` by an
ES256 root: 4.6 Tgas. The API attaches 150 Tgas to `retire_root` and to `cancel_retire_root`, as to `cancel_link` (`apps/api/src/gas.ts`, D1021), and both are in the session pool's method list.

#### Link volume: the hourly counter (D200)

Every **new link** is counted: the combined login with a `link_jwt` (case A or B, immediate or pending) and
`link_identity`. Not `cancel_link`, `unlink_identity` or a pending member's lazy activation. Counts are kept in fixed
UTC hours (`window_start_ms = floor(block_ms / 3_600_000) * 3_600_000`), one per scope and one in total; the current
hour and the previous one are kept. **Nothing is ever refused**: the thresholds are alarm levels only.

- **Thresholds.** When a count is at or above its threshold after a link, the window records it: the scope goes into
  `flagged_scopes` (once per window, ≤ 64 in the order flagged; then `flagged_scopes_truncated: true`), or
  `total_threshold_reached` becomes `true`; the first crossing per window emits `link_threshold_reached`. Defaults 50
  per scope and 500 in total per hour (provisional until real traffic is measured). A burst across an hour boundary is
  split between two windows: read `previous` too.
- **`set_link_thresholds(per_scope_per_hour, total_per_hour)`** — owner (`Only the owner can do this`), each
  1..=100000 (`Link thresholds must be 1 to 100000`). A lower value applies at once; a higher one could hide an attack
  and applies only after `governance_delay_ms`, as the delay setters' decreases do: the lowered parts of the pair apply
  now, the whole pair from `effective_at_ms`, and a later call replaces the scheduled raise (setting the values in
  force cancels it). Event `link_thresholds_set`. Never relayed (scripts `OWNER_METHODS`, the API's
  `GOVERNANCE_METHODS`, the sandbox access-key test).
- **`get_link_stats()`** — view:

  ```json
  {"window_ms":3600000,
   "thresholds":{"per_scope_per_hour":50,"total_per_hour":500},
   "pending_thresholds":null,
   "links_total":12,
   "current":{"window_start_ms":1800000000000,"total":3,"total_threshold_reached":false,"flagged_scopes":["s4"]},
   "previous":null}
  ```

  `thresholds` are the ones in force (a matured raise included); `pending_thresholds` is a raise not yet in force
  (`{"per_scope_per_hour","total_per_hour","effective_at_ms"}`) or `null`; `links_total` counts new links since v3.
  `current` is always the hour of the block (zeros when it has no links yet; a rollover shows without a write);
  `previous` is the hour before, or `null` when it had no links. `total_threshold_reached` is also computed against the
  thresholds in force (`total >= total_per_hour`), so a lowered threshold shows at once; `flagged_scopes` lists only
  scopes recorded by a link. `flagged_scopes_truncated` appears (as `true`) only in a window whose list is full.
- **Storage.** Per scope, only scopes with links in the current or previous hour keep a count: each scope's first
  link in an hour queues it, and every counted link deletes up to 4 queued counts older than the previous hour.
  Contract-paid (or the `link_identity` caller's, with the rest of its storage).
- **Watchdog.** It reads `get_link_stats` each run and alerts when a threshold is reached and on a scheduled raise
  (D200).

#### The backup chosen at sign-up (D1030)

`passkey-spec.md` "A backup chosen at sign-up" designs this (D966 decision 6); built 2026-12-11 with **no new method
and no layout change** (`links.rs` `signup_link`). A passkey's `create_session_and_derive` may carry, as `link_jwt`,
the token of the backup the user chose (Google, email, any issuer of the scope); the backup joins the passkey's new
account **active at once**, where a link made later waits `change_delay_ms`.

- **Nonce** (the token's `nonce` claim, base64url of SHA-256 of): `"hana-id/signup-backup/v1" ‖ borsh(signer
  account) ‖ borsh(scope_id) ‖ sha256(session nonce preimage) ‖ passkey_ik`, `passkey_ik` = `ik(scope_id,
  "passkey", sub)` (32 bytes). TypeScript: `signupBackupNonce`, `signupBackupNonceFor` (`packages/core/src/links.ts`);
  vectors `packages/core/test/vectors/passkey-signup-backup-v1.json`.
- **Signature:** the session key signs the passkey CKD payload with the link, `"hana-id-ckd-passkey-v1:" ‖
  sha256(jwt) ‖ 0x01 ‖ sha256(link_jwt) ‖ pk1 ‖ ":" ‖ pk2`.
- **Checked, in order:** first of all `link_immediate` must be absent (`A sign-up backup takes no link_immediate`);
  the session's own checks; the passkey proof as for any passkey login (an exit session panics `An exit session can't carry
  a link`); then `Wallets created before v3 haven't been recorded yet`; the passkey's identity has no wallet, no link
  and no account in the scope (`A sign-up backup needs a new wallet`); the token (`verify_token`: a passkey proof
  panics `A passkey proof is not accepted here`); its client resolves to this scope through the registry, never the
  exit list (`Token is for another app`, `Token is for an unregistered app`); its nonce (`Link token nonce doesn't
  match`); the backup has no wallet (`Sign-in method already has a wallet`) and is in no account, as a member or a
  root (`Sign-in method is already linked`); the account's member limit. Any refusal reverts the whole call: no
  record, no session.
- **Then:** the account `{root: ("passkey", sub), members: [backup], epoch: 1}` with the member `active: true`,
  `auto: false`, `effective_at_ms` = the block time; the link counter counts it; event `identity_linked` with `auto:
  false`; the session opens the passkey's own path and derives (counter 1), which writes the wallet mark. The unlock
  floor of an unpause (`changes_unlock_floor_ms`) doesn't apply, as for an immediate automatic link, so a link
  freeze doesn't stop a sign-up backup; the wallet is new, so there is no freeze to honour.
- **Any issuer, at once.** Unlike an immediate `auto_link` (self-issued tokens only), the backup may be a Google
  token, active with no wait (D1028 row 1). Whoever obtains a victim's Google token with a nonce they chose (a
  compromised partner page, a shared client) can make it an active backup of their own new passkey wallet, only if
  that Google account has no wallet and is in no account in the scope (`security.md`).
- **Who pays:** a direct caller pays the account, the member's record and the link counter's entries with the rest;
  sponsors nothing. Not charged, as in `link_identity`: the root struct's link-counter window, 18 bytes for the hour's
  first link, plus 4 + the scope id's length when the link flags its scope (once per scope per hour).
- **Afterwards** the backup is an ordinary active member: it signs in at once, can ask for the passkey's removal (which
  waits its own `retire_delay_ms`) and holds the root's power once a removal is in force; the passkey can unlink it.
  A later backup is `link_identity`'s, with the wait.
- **Gas** (sandbox, 2026-12-11, through the relayer with the API's 150 Tgas; budget = the signer's receipts):

  | Call | Signer | In all | Budget (signer) |
  |---|---|---|---|
  | ES256 sign-up (registering proof) with a Google backup | 26.94 Tgas | 29.06 | 34 |
  | RS256 sign-up (registering proof) with a Google backup | 39.59 Tgas | 41.75 | 50 |

  Against a sign-up without a backup (8.76 and 21.38 Tgas, "Gas, storage and size of the passkey calls" below) the backup adds the Google token's check (about 18
  Tgas, as a Google login's) and the account. Within the API's 150 Tgas.

### Gas of the email login calls (sandbox)

Measured 2026-11-02 in the near-workspaces sandbox with the mock MPC (`contracts/integration-tests`: `cargo test
--test email -- --nocapture | grep '^GAS'`, and `--test governance`) on a v3 deployment created with `new`, with
2048-bit RSA keys (Google's size, and the spec's email key) and again with 4096-bit keys for every token
(`gas_with_4096_bit_keys`; `set_issuer_key` accepts 2048 to 4096 bits, `issuers.rs` `checked_rsa_key`). Figures are
Tgas burnt in hana-signer's own receipt; the transaction adds ≈ 0.3–0.4 and a login's MPC receipt ≈ 2. A login also
forwards 20 Tgas to the MPC, so it needs its signer receipt + 20 attached. Testnet figures come with build-plan batch
8.

| Call | 2048-bit | 4096-bit | Attach (D155) |
|---|---|---|---|
| `set_issuer("email", [iss])` (owner) | 2.2 | — | DAO default 100 |
| `mark_self_issued("email")` (owner) | 2.0 | — | DAO default 100 |
| `set_issuer_key("email", …, signer: "hana")` (owner) | 2.4–2.5 | — | 30 |
| `execute_issuer_key_change` (email key, anyone) | 2.2 | — | 30 |
| `accept_unrecorded_wallets()` (owner, through the DAO, flipping the flag) | 1.9 (the DAO vote: 8.5 in all) | — | DAO default 100 |
| `create_session` (email token) | 20.1 | 68.8 | the API's 50: **too little at 4096 bits** |
| `create_session_and_derive` (email or Google token, no link) | 20.5–20.6 | 69.2–69.3 | the API's 100: 89 needed at 4096 bits |
| `create_session_and_derive` (a member's login that activates a pending link) | 20.9 | — | 100 |
| `create_session_and_derive` + `link_jwt` (case A, case B at once or delayed) | 38.8–38.9 | 136.4 | **250** (≈ 59 / ≈ 157 needed) |
| … the link that reaches a threshold (event `link_threshold_reached`) | 39.0 | — | 250 |
| `link_identity` (two tokens, relayed by a sponsor) | 37.6 | 134.9 | **250** |
| `set_link_thresholds` (owner; a lowering or a scheduled raise) | 2.1 | — | DAO default 100 |
| `cancel_link` | 19.8 | 68.5 | **150** |
| `unlink_identity` | 19.8 | 68.5 | **150** |

The hourly link counter (D200) adds ≈ 0.3 Tgas to each call that makes a link (38.5 → 38.8 for a linked login, 37.2 →
37.6 for `link_identity`; a scope's first link in an hour also queues it for cleanup), ≈ 0.05 to the other logins.
One RS256 verification costs ≈ 17–18 Tgas at 2048 bits and ≈ 67 at 4096 (the modular exponentiation in wasm), which
is most of every token-taking call. The spec's estimates were low (`link_identity` ≈ 25–35, `cancel_link` /
`unlink_identity` ≈ 15, the link in a login +8–12 Tgas) and its 150 Tgas for a linked login is enough only with
2048-bit keys. The values in the last column cover the 4096-bit worst case with ≥ 1.6 times the need (unused gas is
refunded; the prepaid gas only counts against the relayer key's allowance while the call runs). The plain logins'
old API values (50 and 100) didn't cover 4096-bit keys: batch 6 raised them to 100 and 150 (`apps/api/src/gas.ts`,
D155, D232).
An email token at 2-of-2 (Level 1) adds one more verification to every call that takes it: raise the attached gas
with that upgrade.

### Gas and storage of the exit client (sandbox, H6)

`cargo test --test governance login_gas_of_v4_against_v3_and_of_an_exit_login -- --nocapture | grep -E '^(GAS|STORAGE)'`, a
Google login (2048-bit test key). Each call is hana-signer's own receipt plus the transaction, as in the table above.

| | Own client (v3 vs v4) | Exit client (v4) |
|---|---|---|
| `create_session_and_derive` | 22.56 → 22.58 Tgas (+0.017; +0.033 on a later login) | 22.91 Tgas (+0.23 over the own client on v4) |
| `create_session` | 20.42 → 20.45 Tgas (+0.03) | 20.68 Tgas (+0.21 over the own client) |

The design estimated 0.01 Tgas extra per call (the larger root state) and under 0.1 Tgas for the exit event; the small
over-run is the exit path's extra scope read and event, still far under the 150 Tgas attached (`apps/api/src/gas.ts`).
Root state: `STATE` is 24 bytes larger on v4 with empty lists (two `u32` lengths and the 16-byte `exit_window`), and 82 bytes
larger with one Google client still in `pending_exit_clients` (a 36-character test id). Computed, not measured: Home's two
clients with a real 72-character Google id come to about 150 bytes pending and 130 once folded (the design estimated about 250).
`execute_upgrade` v3 → v4 through the DAO: 105 Tgas in all, 30.5 Tgas in its own receipt (deploy + `migrate`, a 624 KB
wasm). Account storage after the upgrade grew by the wasm's change (about 12 KB, 0.12 NEAR).

### Gas and size after the toolchain step (sandbox, 2026-12-04)

The same v4 source built with near-sdk 5.30.2 and Rust 1.95.0 instead of 5.24.0 and 1.85.1. Measured with the whole
sandbox suite run on both builds (`cargo test -- --test-threads=8 --nocapture`, every `GAS` line compared) and side by
side by `cargo test --test governance login_gas_across_the_toolchain_step -- --nocapture` (two deployments of the
same source, one per build; it fails if the new build burns more than 0.5 Tgas over the old one in any call). **No
call costs more** (one run-to-run wobble of +0.05 aside): every figure fell, so every attached value keeps at least
its old margin. The tables above stay as measured on the build of their time; subtract the change below. The branch
was first built with near-sdk 5.31.0 (D966 item 1 says why it moved to 5.30.2); its figures were within 0.2 Tgas of
these, the last column.

| Call (2048-bit keys unless said), Tgas | Before | After (5.30.2) | Change | 5.31.0 |
|---|---|---|---|---|
| `create_session_and_derive` (Google, no link), all receipts / the signer's | 22.56 / 20.50 | 22.29 / 20.22 | −0.28 | 22.28 / 20.21 |
| `create_session` (Google), all / the signer's | 20.43 / 20.07 | 20.14 / 19.78 | −0.29 | 20.16 / 19.80 |
| `derive_key`, all / the signer's | 5.02 / 2.99 | 4.94 / 2.91 | −0.08 | 4.94 / 2.91 |
| `create_session_and_derive` + `link_jwt` (case A), all | 40.97 | 40.44 | −0.53 | 40.47 |
| `link_identity`, all | 38.00 | 37.49 | −0.51 | 37.45 |
| `create_session` (4096-bit email token), all | 69.25 | 67.38 | −1.87 | 67.32 |
| `create_session_and_derive` + `link_jwt` (4096-bit, case B), all | 138.55 | 134.73 | −3.82 | 134.72 |
| `link_identity` (4096-bit), all | 135.33 | 131.56 | −3.77 | 131.62 |
| Owner calls (`set_issuer`, `mark_self_issued`, `set_issuer_key`, `set_link_thresholds`), all | 2.39–2.73 | 2.30–2.61 | ≈ −0.1 | 2.30–2.61 |
| `execute_upgrade` v4 → v4 (deploy + `migrate`), all / its own receipt | 106.8 / 31.0 (635 KB) | 98.8 / 28.6 (585 KB) | −8.0 | 98.7 / 28.7 |

One RS256 verification is ≈ 1.9 Tgas cheaper at 4096 bits (≈ 65 instead of ≈ 67) and ≈ 0.2 at 2048. The wasm is
smaller: 588,229 bytes as `deploy-contract` builds it (`--no-abi`; was 639,334; 588,542 on 5.31.0) and 599,989 with
the ABI (was 651,193; 600,303 on 5.31.0), so the account needs about 0.51 NEAR less storage after the upgrade. Code
hash of the `--no-abi` build, Rust 1.95.0 and cargo-near 0.22.0 on macOS: `G3ywnF7wk5dcH2ky9n5Hnxwuvw38cS8FNuHdA344e9rA`
(a build elsewhere may differ: no reproducible build yet, `mainnet-readiness.md` row 3.3). The ABI, the 73 exports and
the NEP-330 metadata are unchanged. The new wasm imports seven more host functions, all linked by near-sdk into
every `Promise` and never called by this contract: `promise_batch_action_add_gas_key_with_full_access`,
`_add_gas_key_with_function_call`, `_transfer_to_gas_key`, `_deploy_global_contract`,
`_deploy_global_contract_by_account_id`, `_use_global_contract` and `_use_global_contract_by_account_id`; it uses
bulk-memory instructions (the old one used sign extension only), and near-sdk 5.30.2 declares protocol 85 as its
minimum (mainnet runs 88, testnet 89). `env::p256_verify`, which passkeys need, is in 5.30.2 (since 5.29.1); the
contract doesn't call it yet, so the wasm doesn't import it. Storage per session, account and link is unchanged
(same layout: `v4_upgrade_across_the_toolchain_step_changes_no_state_byte_or_path`; the root `STATE` is 897 B on v3
and 921 B on v4 with either build).

**The identity-key refusal (D969, 2026-12-04; ships in the same upgrade).** Two exact string comparisons in
`derive_with`. Measured with `login_gas_across_the_toolchain_step` on `next` @ `afaff4a7` and then on this change, same
machine: `derive_key` 4.942 → 4.943 Tgas in all (2.914 → 2.915 in the signer's receipt), +0.001;
`create_session_and_derive` (first login) 22.281 → 22.326 (20.211 → 20.256). Most of that second figure is not the
check: `create_session`, which never reaches it, moved +0.030 between the same two runs, and the pinned old build,
which didn't change, moved up to +0.021; the check itself costs about what it does in `derive_key`. Every attached
value keeps its margin. The wasm grows by 371 bytes: 588,600 bytes as `deploy-contract` builds it (`--no-abi`; was
588,229) and 600,368 with the ABI (was 599,989). Code hash of the `--no-abi` build, Rust 1.95.0 and cargo-near 0.22.0
on macOS: `2Vv9ihzaKq1fWbP3isJgTtZJy8cJjUEg2PkVc7rUCKB3` (was `G3ywnF7wk5dcH2ky9n5Hnxwuvw38cS8FNuHdA344e9rA`; the
same caveat on other machines). The ABI's body (69 functions and the schema) is byte-identical to the previous build's.
This is the code sandbox-dev runs since the governed upgrade of 2026-12-08: the Tech Lead's build matched it, 588,600
bytes, and `view_account.code_hash` reads it.

### Gas of a passkey verification (sandbox, 2026-12-09)

Measured in `contracts/integration-tests/tests/webauthn.rs` on near-sandbox 2.13.4, through the test-only
`contracts/webauthn-probe` (hana-signer's `webauthn.rs` itself, compiled with the same toolchain, SDK and release
profile behind a plain method; no method of hana-signer reaches the module yet). Each figure is the verification
alone: the receipt of a call that verifies, less the receipt of the same call doing nothing with the same arguments
(≈ 1.3 Tgas). The test fails above the budget.

| Proof | Verification | Budget |
|---|---|---|
| ES256 ordinary (a later sign-in) | 1.62 Tgas (1.71 with 512 bytes of authenticator data) | 2.2 |
| ES256 registering (a sign-up) | 4.77 Tgas | 6.0 |
| RS256 registering / ordinary | 17.10 / 17.11 Tgas | 21.5 |
| The largest proof (RS256 registering, `aud` 128 bytes, authenticator data 512, client data 1,024; 3,088 bytes of text) | 17.51 Tgas | 22.0 |
| The same with a wrong signature (refused at the last check) | 17.32 Tgas | 22.0 |
| The same, expired (refused before any hash or signature check) | 0.40 Tgas | 0.6 |

The parts: the host's `p256_verify` with its SHA-256, 1.36 Tgas (the contract's form checks in front of it cost
under 0.01); the check that an ES256 key is on the curve, 3.20 Tgas (big-number arithmetic in wasm, made only for a
registering proof); one 2048-bit RS256 check, 16.78 Tgas. So nothing a caller can put in a proof makes its
verification cost more than about 17.5 Tgas, and a proof refused at the signature costs what an accepted one does.
These are not the gas of a passkey sign-in: the calls that will carry a proof (the record's read or write, the
session, the MPC) are piece 3's to measure. The same test file records what the host function does with each kind
of bad input (`passkey-spec.md` "To confirm" 1).

### Gas, storage and size of the passkey calls (sandbox, 2026-12-09)

Measured in `contracts/integration-tests/tests/passkeys.rs` on near-sandbox 2.13.4 with the mock MPC, through the
relayer's function-call key with the gas the API attaches. "Signer" is the gas burnt in hana-signer's own receipts;
"in all" adds the transaction's conversion and the mock MPC. The test fails above the budget.

| Call | Signer | In all | Budget (signer) |
|---|---|---|---|
| `create_session_and_derive`, a Google token (for comparison) | 20.42 Tgas | 22.51 | |
| `create_session_and_derive`, ES256 sign-up (registering proof, writes the record) | 8.76 Tgas | 10.86 | 11 |
| `create_session_and_derive`, ES256 sign-in (ordinary proof) | 5.31 Tgas | 7.40 | 11 |
| `create_session`, ES256 sign-in | 4.77 Tgas | 5.13 | |
| `create_session_and_derive`, RS256 sign-up | 21.38 Tgas | 23.50 | 27 |
| `create_session_and_derive`, RS256 sign-in | 20.72 Tgas | 22.83 | 27 |
| `create_session`, RS256 sign-in | 20.18 Tgas | 20.55 | |
| The largest proof a caller can make (RS256 registering, authenticator data 512 bytes, client data 1,024; 2,931 characters) | 21.82 Tgas | 24.03 | 28 |
| The same refused at the signature (its last check) | 19.39 Tgas | 19.87 | 28 |
| An expired proof (refused before any hash or signature check) | 5.28 Tgas | 5.65 | |
| `set_passkey_origins`, one pair (into an empty list) | 2.12 Tgas | 2.43 | |
| `set_passkey_origins`, two pairs, one of them new (one pair `expected`) | 2.17 Tgas | 2.49 | |
| `execute_upgrade` v5 → v6 (deploy + `migrate`) | 32.63 Tgas | 113.05 | 300 attached |

So a passkey login never costs the relayer more than a Google login does, and the API's 150 Tgas (with the 20
forwarded to the MPC) is ample.

**Storage** (10^19 yoctoNEAR a byte): a passkey record ES256 **143 bytes** (one entry: 40 + a 65-byte key + a
38-byte value); RS256 **563 bytes** (the record 377, its list entry 109, the list's count 77; the count is written
once per `cred`). A whole ES256 sign-up adds 498 bytes (the record, the session, its queue entry, the wallet mark),
an RS256 one 918; the session and its queue entry are pruned after it ends, the record and the mark stay. The root
struct grows 23 bytes in `migrate` (two empty lists, three map prefixes).

(Measured again 2026-12-09 after the session's bytes were added to a passkey caller's charge: a passkey session
measures its storage, about 0.1 Tgas; a token login is unchanged.)

**Size:** 690,931 bytes as deployed (`cargo near build non-reproducible-wasm --no-abi`), 16.5% of the 4 MiB limit;
v5 was 626,599 (+64,332: the verifier, which v5's build left out because nothing reached it, and the wiring). The
test fails above 800 KiB.

## Events (NEP-297)

Logged as `EVENT_JSON:{"standard":"hana-id","version":"1.6.0","event":"<name>","data":[{...}]}` (`data` is a
one-element array, as in NEP-171). Version `1.1.0` (governance batch, D86) is additive over `1.0.0`: new events,
and `issuer_key_set` / `issuer_key_removed` gain fields and are now emitted when a key enters or leaves the active
set (execution or confirmation, or an owner removal), no longer when a key is posted. Version `1.2.0` (email login)
is additive over `1.1.0`: the self-issued and link events below, and `issuer_key_proposed` gains `signer` for a
self-issued issuer's key. Link events carry identity keys in hex, never `sub`s. Version `1.3.0` (the exit client, H6) is
additive over `1.2.0`: `exit_clients_set` and `exit_session_opened`. Version `1.4.0` (wallet fingerprints, v5, D982)
is additive over `1.3.0`: `wallet_fingerprint_recorded` and `wallet_fingerprint_refused`. Version `1.5.0`
(passkeys, v6, D998) is additive over `1.4.0`: `passkey_origins_set` and `passkey_recorded`. Version `1.6.0`
(removing a passkey, v7, D1013) is additive over `1.5.0`: `root_retiring`, `root_retired`, `root_retire_cancelled`,
and `delay_changed` gains the `which` value `retire`.

| event | data |
|---|---|
| `scope_registered` | `{"scope_id","owners":[Owner],"clients":[[provider,aud]],"allow_shared":bool,"by":"account","admin":bool}` |
| `change_proposed` | `{"scope_id","change_id","change":Change,"unlock_at_ms","by":Owner}` |
| `change_executed` | `{"scope_id","change_id","change":Change}` |
| `change_cancelled` | `{"scope_id","change_id","by":Owner}` |
| `client_removed` | `{"scope_id","provider","aud","free_at_ms","by":Owner}` |
| `shared_login_disabled` | `{"scope_id","by":Owner}` |
| `shared_clients_set` | `{"shared_clients":[[provider,aud]],"pending_shared_clients":[{"provider","aud","effective_at_ms"}]}` (state after the call) |
| `console_audiences_set` | `{"console_audiences":[[provider,aud]],"pending_console_audiences":[{"provider","aud","effective_at_ms"}]}` (state after the call) |
| `public_registration_enabled` | `{}` |
| `issuer_key_proposed` | `{"id","provider","kid","n","e","executable_at_ms","by":"account","signer"?}` (`n`, `e` JWK base64url, leading zeros stripped; `signer` for a self-issued issuer only) |
| `issuer_self_issued` | `{"provider"}` |
| `signer_policy_set` | `{"provider","signers":[id],"required","overlap_until_ms"}` (only from a governed upgrade's `migrate`) |
| `identity_linked` / `identity_link_proposed` | `{"scope_id","root","member","provider","effective_at_ms","auto":bool}` (keys hex; `identity_linked` = active at once) |
| `identity_link_activated` | `{"scope_id","root","member","provider"}` (a pending member's first login after its time) |
| `identity_link_cancelled` / `identity_unlinked` | `{"scope_id","root","member","provider","by":"<hex ik of the caller's identity>"}` |
| `unrecorded_wallets_accepted` | `{}` (the owner let links be made after a migration from pre-v3 state) |
| `link_threshold_reached` | `{"scope_id":"s4"\|null,"window_start_ms","count"}` (the first link in this hour after which a scope's count, or the total (`scope_id: null`), is at or above its threshold, D200; the link was made) |
| `link_thresholds_set` | `{"per_scope_per_hour","total_per_hour","effective_at_ms","in_force":{"per_scope_per_hour","total_per_hour"}}` (the requested pair, when it is all in force, and what is in force now: a raise waits `governance_delay_ms`) |
| `issuer_key_removal_proposed` | `{"id","provider","kid","executable_at_ms","by":"account"}` |
| `issuer_key_set` | `{"provider","kid","id","how":"delay"\|"confirmed","by"?}` (`by` = the watchdog, for `"confirmed"` only) |
| `issuer_key_removed` | `{"provider","kid","id","how":"delay"\|"confirmed","by"?}` or `{"provider","kid","how":"owner"}` |
| `issuer_key_change_cancelled` | `{"id","provider","kid","by":"account"}` (also when `remove_issuer_key` drops a pending change) |
| `delay_changed` | `{"which":"issuer_key"\|"governance"\|"retire","value_ms","effective_at_ms"}` |
| `root_retiring` (v7) | `{"scope_id","root":"<hex ik>","by":"<hex ik>","effective_at_ms"}`: a removal was asked (`retire_root`) |
| `root_retired` (v7) | `{"scope_id","root":"<hex ik>","in_force_at_ms"}`: a call recorded that a removal took force; `in_force_at_ms` is the moment it took force, not the call's time. Emitted once per removal, by the first successful call that touches the account after it took force |
| `root_retire_cancelled` (v7) | `{"scope_id","root":"<hex ik>","by":"<hex ik>"\|null}`: a waiting removal was cancelled (`cancel_retire_root`), or voided because the account was left without an active backup (`by`: who unlinked or cancelled the member; `null` when a later call found it due with no backup) |
| `watchdog_added` / `watchdog_removed` | `{"account_id","confirm_from_ms"}` / `{"account_id","keys_slow_until_ms"}` |
| `updater_key_added` / `updater_key_deleted` / `updater_key_add_failed` | `{"public_key"}` / `{"public_key","by"}` / `{"public_key"}` |
| `paused` / `unpaused` | `{"by"}` / `{"changes_unlock_floor_ms"}` |
| `sessions_valid_from_set` | `{"sessions_valid_from_ms"}` |
| `upgrade_proposed` / `upgrade_cancelled` / `upgrade_executed` | `{"code_hash","executable_at_ms"}` / `{"code_hash"}` / `{"code_hash"}` |
| `state_migrated` | `{"from_version","to_version"}` (logged by `migrate` in the deploy receipt: the upgrade really happened) |
| `exit_clients_set` | `{"exit_clients":[[provider,aud]],"pending_exit_clients":[{"provider","aud","effective_at_ms"}]}` |
| `exit_session_opened` | `{"scope_id","provider","aud","identity_key":"<hex>","expires_at_ms","max_uses"}`: one per exit session; never a `sub` |
| `wallet_fingerprint_recorded` / `wallet_fingerprint_refused` | `{"identity_key":"<hex>","key_index","generation","derivation_version","chain"}`: one per entry written, or per entry refused because the chain already holds other bytes; never a `sub`, a path or an entry |
| `passkey_origins_set` (v6) | `{"origins":[[rp_id,origin]],"pending_origins":[{"rp_id","origin","effective_at_ms"}]}` (state after the call) |
| `passkey_recorded` (v6) | `{"cred":"<hex>","alg":1\|2}`: a passkey's key was recorded (its first registering proof). Never the `sub` or the key. Logged before the session's later checks, so, as for every event, read it from successful receipts only |
| `owner_proposed` / `owner_proposal_cancelled` / `owner_changed` | `{"owner","acceptable_at_ms"}` / `{"owner"}` / `{"old","new"}` |
| `withdrawal_proposed` / `withdrawal_cancelled` / `withdrawal_executed` | `{"receiver","amount","executable_at_ms"}` / `{"receiver","amount"}` / `{"receiver","amount"}` (amount in yoctoNEAR, a string) |

**Read events from successful receipts only.** NEAR keeps the logs of a receipt that fails: whatever a call logged
before it panicked stays in that receipt's outcome although its state changes are reverted (sandbox,
`tests/fingerprints.rs`: `propose_change` logs `change_proposed` before its storage charge, which then refuses a
deposit-less call, and the failed outcome still carries the event). Some methods log before a check that can still
fail (`propose_change`, `register_scope`, the link methods, which all charge storage last), so a consumer (the
watchdog, the API, an indexer) must skip a receipt whose status is a failure. `record_wallet_fingerprints` logs its
events after its last check, so it never logs for a write that didn't happen.

`by: Owner` is the authenticated owner (`{"Near":{...}}` or `{"Oidc":{...}}`); in the governance events `by` is an
account id. Enabling shared login shows up as `change_proposed` / `change_executed` with a `SetAllowShared` change.
Not every state change has an event (e.g. `set_sponsors`, `set_change_delay_ms`, `set_issuer`): monitors diff
`get_config` / `get_governance` as well.

## Monitoring hand-off (batch C admin portal)

The governance spec puts a "Security & monitoring" view and a pending-upgrades page in the admin portal (D83, D86),
built on batch C's admin Worker, which does not exist yet. The contract side of that view is exactly these
read-only sources, which the portal (and the watchdog service) read through their own RPC; nothing here needs a
signer key:

| Portal item | Source on chain |
|---|---|
| Pending issuer-key changes, proposer, countdown | `get_key_changes()` (`executable_at_ms`); match against Google's JWKS by comparing `n`, `e` with the JWKS entry of the same `kid` |
| Active keys | `get_issuer("google").kids`; with key material `get_issuer_keys("google")` (compare with the JWKS like a pending change) |
| Pause state, who paused and when | `get_config().paused`, `.unpaused_at_ms` (also shows a pause and unpause between two reads), `.changes_unlock_floor_ms`, `.sessions_valid_from_ms`; the `paused {by}` / `unpaused` / `sessions_valid_from_set` events (block time = when) |
| The owner council's members and vote rules | `view_account(<owner>).code_hash` and the DAO's `get_policy()`: must be exactly the manifest's council, 2 of 3 for every kind (D81); the watchdog alerts critical on any change |
| Watchdogs and their confirm power | `get_governance().watchdogs` (`confirm_from_ms`), `keys_slow_until_ms`; events `watchdog_added` / `watchdog_removed` |
| Updater keys against the account's key list | `get_governance().updater_keys` and `updater_methods` against RPC `view_access_key_list(<signer>)`: any other key, or a function-call key with other methods, receiver or a larger allowance, is a finding |
| Pending upgrade (code hash, countdown) | `get_governance().pending_upgrade`; events `upgrade_proposed` / `upgrade_cancelled` / `upgrade_executed` / `state_migrated`; after execution `view_account(<signer>).code_hash`. The watchdog alerts critical on `pending_upgrade` and on a signer code hash that differs from its last run's (`code_hash`: also new code whose pending phase fell between two of its runs, or deployed with a full-access key; not code swapped and swapped back between two runs) |
| Pending owner transfer, withdrawal, delay decreases, console-audience additions | `get_governance().pending_owner`, `.pending_withdrawal`; `get_config().pending_issuer_key_delay`, `.pending_governance_delay`, `.pending_change_delay`, `.pending_console_audiences`, `.pending_retire_delay` (v7) |
| Passkey addresses and pending additions (v6) | `get_passkey_config()` (`origins`, `pending_origins`); event `passkey_origins_set`. The watchdog alerts critical on any change (`passkey_origins`, `pending_passkey_origins`) |
| Watchdog actions log (cancels, confirms, pauses, updater-key deletions) with transaction links | the NEP-297 events above with `by` = a watchdog account: `issuer_key_change_cancelled`, `issuer_key_set` / `issuer_key_removed` with `how: "confirmed"`, `paused`, `updater_key_deleted`; transaction hash from the RPC receipt |

The portal's other items (heartbeat, the watchdog's verdicts, alert history and acks) come from the watchdog
service's `GET /status`, `GET /alerts`, `GET /actions` and `POST /alerts/:id/ack` (`apps/watchdog/README.md` "Status
endpoint"), not from the contract. Owner actions waiting for council votes come from the DAO (`get_policy`,
`get_last_proposal_id`, `get_proposals`).

The API serves all of the table above in one read-only answer, `GET /v1/governance` (`docs/api.md`), normalised,
with each pending key change's JWKS verdict, the access keys checked against `updater_keys` / `updater_methods`, and
the JWKS cron's own last run; the portal may read it instead of the views (it runs on Hana's main Cloudflare account,
like the admin Worker, so it is no more independent than the portal itself). `scripts/admin.ts <env>
governance:status --json` is an operator-side reference snapshot of the same chain state plus the council's open
proposals, with the findings to show (`docs/operations.md` "Governance status for the admin portal").

## Changed in the removal upgrade (v7, D1013)

Layout v7, migrated **in place** by `migrate` (`execute_upgrade`); built 2026-12-10 on branch
`feat/passkey-removal-contract`. The upgrade is in `operations.md` "Upgrading the signer to v7 (removing a passkey)".
**On sandbox-dev since 2026-12-14** (v5 → v7 in one upgrade; nothing on mainnet): the build below, code hash
`HFWuVq9Jb27GXgW22ZAFgtTHRNeWjkyreBv3VcsxapE`, 724,329 bytes; the council's proposal #21, proposed by council-a and
approved by council-a and council-b; `execute_upgrade` transaction `DW6ZuggCRZ5iE4LbxcGqkcKdPcoS1wuwfmgZhHANa98d`;
`state_version` 5 → 7. sandbox-dev's removal wait is 10 minutes (`set_retire_delay_ms` 600000, proposal #22, in force
from 2026-12-14T05:26:17.297Z); the default stays 7 days. Passkeys stay off there, so no removal can be asked yet
(`operations.md` "Upgrading the signer to v7", "Done on sandbox-dev on 2026-12-14").

- **New:** `retire_root`, `cancel_retire_root`, `set_retire_delay_ms` ([Removing a passkey (v7)](#removing-a-passkey-v7));
  `retirement` in `get_identity` and `get_account`; `retire_delay_ms` and `pending_retire_delay` in `get_config`;
  events `root_retiring`, `root_retired`, `root_retire_cancelled` (version `1.6.0`).
- **Changed:** `link_identity` (`account_jwt`), `cancel_link` and `unlink_identity` (`jwt`) take an ordinary passkey
  proof of the acting sign-in (in v6: `A passkey proof is not accepted here`). `unlink_identity` ends the sessions
  on the wallet's path that were opened before it, and `derive_key` and `record_wallet_fingerprints` gain the
  refusal `This session was opened before a sign-in was removed, sign in again`. `set_change_delay_ms` refuses a
  link wait above the removal wait. With no removal and no unlink after the upgrade, every call answers as before.
- **Unchanged:** every existing method's arguments, results and byte layouts; every token and proof check; **every
  path and every key derivation**. A session opened before the upgrade derives after it with the same counter and
  gets the same key.
- **State:** appended to the root struct, in this order: the two map prefixes (storage keys 17 and 18),
  `retire_delay_ms: u64`, `pending_retire_delay: Option<{change_delay_ms, effective_at_ms}>`: exactly 19 bytes. No
  existing entry is read, moved or rewritten.
- **`migrate`:** reads the state as v7 (kept as it is), else v6, else v5, v4, v3, each whole and by its own struct,
  and emits `state_migrated {from_version, to_version: 7}`. From v6 it keeps every field and adds the two maps
  empty, `retire_delay_ms` = 7 days and no pending change. An older state goes through the v6 step first, with its
  refusal `The provider name passkey is taken` (v6 section below); a v6 state is not checked for the name again (v6
  code reserved it). v5 → v7 in one upgrade leaves the same bytes as v5 → v6 → v7 in two (tested in the crate and in
  the sandbox). Anything else: `Unexpected state version`.
- **No way back to the v6 code:** its `migrate` cannot read the v7 state (`Unexpected state version`, the deploy
  reverts). A fix is a newer build.
- **Not in this layout** (the links piece): a passkey as the NEW identity of a link, or as `link_jwt`. The sign-up
  backup (`signup_link`) came later with no layout change ([The backup chosen at
  sign-up](#the-backup-chosen-at-sign-up-d1029)).

Sandbox (`contracts/integration-tests/tests/passkeys.rs`): v5 → v7 directly on a deployment in use (sandbox-dev's
case), and v5 → v6 → v7 with the code of commit `8d990a88` in between, a passkey wallet opened on v6 and sessions
from before each step: every storage entry but the root struct identical, every view equal but `state_version` and
the new fields (which read "no removal, 7 days"), each session derives the key it did before, the v6 code can't
return; then on the upgraded deployment a backup is added, the passkey is removed, and the backup opens the same
path. `execute_upgrade` v6 → v7: 118 Tgas of 300. Wasm: 722,935 bytes (706.0 KB, 17.2% of the 4 MiB limit),
32,004 more than the v6 code of commit `8d990a88` built here.

**The v7 build on serde_json 1.0.157** (2026-12-14, D975 and D981: the three serde_json advisories fixed by a lockfile
change, no source change): `next` @ `54b91303` with hana-signer's `Cargo.lock` moved from 1.0.154 to 1.0.157, built
with `cargo near build non-reproducible-wasm --no-abi` (Rust 1.95.0, cargo-near 0.22.0, macOS arm64): 724,329 bytes
(17.3% of the 4 MiB limit; the same source on 1.0.154: 724,028), sha256
`0429b4aed4ee4211025cf122fec88defcd150654584e55369d3857ce4f25f5ef`, code hash
`HFWuVq9Jb27GXgW22ZAFgtTHRNeWjkyreBv3VcsxapE`. With the ABI: 739,077 bytes. This is the build the v5 → v7 upgrade
carries (`operations.md` "Upgrading the signer to v7"), and the one sandbox-dev runs since 2026-12-14
(`contract:prepare` built the same hash there); a later commit to the contract's source gives another hash.

**The v7 build on Rust's standard allocator** (2026-12-17, D1150; on sandbox-dev since 2026-12-18: council proposal #26, `execute_upgrade` transaction `7GjUvGXYk1MvokSSywTyPdZzzpgAeYhKGkimBhnWqc3P`, `contract:verify` all PASS): the same v7 source with
`default-features = false` on near-sdk 5.30.2 in `contracts/hana-signer/Cargo.toml`, which drops near-sdk's only
default feature, `wee_alloc` (unmaintained, RUSTSEC-2022-0054). The wasm then uses Rust's standard allocator
(dlmalloc). wee_alloc and the 5 crates only it pulled in (`memory_units`, `cfg-if` 0.1, `winapi` and its two target
crates) leave the crate's `Cargo.lock`. No method, event, view, state byte, path or derivation changes, so **no
address changes**; `STATE_VERSION` stays 7 and the upgrade's `migrate` is a 7 → 7 no-op. Built with `cargo near build
non-reproducible-wasm --no-abi` (Rust 1.95.0, cargo-near 0.22.0, macOS arm64): 730,648 bytes (+6,319; 17.4% of the
4 MiB limit, 46.8% of what one `execute_upgrade` transaction carries), sha256
`d6f57194c62c6be08f38b130adac97c11d85247b1f1cee794bb9a74474c5438b`, code hash
`FU7KVxU2WYjL3SwvMCtweNjsPtArcnfNMp5hvzSEJEgA`. With the ABI: 745,514 bytes. Gas, the same calls on two sandbox
deployments that differ only in this (`contracts/integration-tests/tests/allocator.rs`, held to at most 5% over the
old build in every call; Tgas burnt in all, wee_alloc → standard):

| call | before | after | change |
| --- | --- | --- | --- |
| `create_session_and_derive`, Google, first / later login | 22.719 / 22.700 | 22.694 / 22.653 | −0.1% / −0.2% |
| `create_session_and_derive`, email, first / later login | 22.841 / 22.735 | 22.789 / 22.681 | −0.2% / −0.2% |
| `create_session_and_derive`, passkey ES256, sign-up / sign-in | 11.085 / 7.612 | 10.894 / 7.561 | −1.7% / −0.7% |
| `create_session_and_derive`, passkey RS256, sign-up / sign-in | 23.698 / 23.048 | 23.636 / 22.979 | −0.3% / −0.3% |
| `create_session` (Google) | 20.441 | 20.406 | −0.2% |
| `derive_key`, a Google / a passkey session | 5.289 / 5.275 | 5.266 / 5.258 | −0.4% / −0.3% |
| `revoke_session` | 2.824 | 2.815 | −0.3% |
| `propose_change` (a NEAR owner) / `execute_change` | 3.733 / 3.040 | 3.707 / 3.027 | −0.7% / −0.4% |
| `set_passkey_origins` / `execute_issuer_key_change` (email) | 2.499 / 2.643 | 2.494 / 2.636 | −0.2% / −0.2% |
| `execute_upgrade` (to its own code again, deploy + migrate) | 118.408 | 119.376 | +0.8% |

Gas figures are from one run (repeat runs differ in the third digit, all within ±2%).

Every call but the upgrade burns slightly less; the upgrade burns slightly more because it deploys 6,319 more bytes.
The whole sandbox suite on each build agrees (its 57 gas figures: none rose by more than 1%; `register_scope` with 10
proofs, the heaviest owner call, 174 → 173 Tgas). The sandbox test
`the_allocator_upgrade_keeps_every_byte_session_and_path_and_rolls_back` upgrades the wee_alloc build (`V7_COMMIT`,
which builds sandbox-dev's live hash `HFWuVq9J…` here) to this one through the timelock and back: every storage
byte and view is the same, the sessions the old build opened (Google, email, passkey) derive the same keys, and fresh
logins open the same wallets.

## Changed in the passkey upgrade (v6, D998)

Layout v6, migrated **in place** by `migrate` (`execute_upgrade`); built 2026-12-09 on branch
`feat/passkey-contract-p3` (piece 3 of `passkey-spec.md`). **No env runs v6** (sandbox-dev went v5 → v7 on
2026-12-14, which includes this change); the upgrade and its order are in `operations.md` "Upgrading the signer
to v6 (passkeys)".

- **New:** a passkey proof as the `jwt` of the two session methods; `set_passkey_origins`; views
  `get_passkey_config`, `get_passkey`, `get_rsa_passkeys`; events `passkey_origins_set`, `passkey_recorded`
  (version `1.5.0`); the passkey client, exit client and reserved provider name ([Passkeys (v6)](#passkeys-v6)).
- **Changed for everyone:** the longest session is **7 days**, not 24 hours (D999), and the refusal reads `Session
  expiry must be within 7 days`. `create_session` and `create_session_and_derive` are payable (a token login is
  charged nothing and any deposit comes back). A text that starts `passkey:` where a token is expected panics `A
  passkey proof is not accepted here` (before v6 it failed as a malformed JWT). `set_issuer("passkey", …)`,
  and `passkey` as a shared client or console audience, are refused.
- **Unchanged:** every existing method's arguments, results and byte layouts; every token check; every path. A
  session opened before the upgrade derives after it with the same counter and gets the same key.
- **State:** appended to the root struct, in this order: `passkey_origins: Vec<(String, String)>`,
  `pending_passkey_origins: Vec<{rp_id, origin, effective_at_ms}>`, and three maps under new storage keys 14, 15,
  16: `passkeys: (cred, key_id) → {alg: u8, key: Vec<u8>}`, `rsa_passkey_counts: cred → u32`, `rsa_passkey_list:
  (cred, index) → key_id`. No existing entry is read, moved or rewritten.
- **`migrate`:** reads the state as v6 (kept as it is), else v5, else v4, else v3, each whole and by its own
  struct, and emits `state_migrated {from_version, to_version: 6}`. From v5 it keeps every field and adds the two
  lists empty and the three maps; the root struct grows by exactly 23 bytes and one byte of what was there changes
  (the version). It **refuses** (`The provider name passkey is taken`) when the state already uses the name: an
  issuer `passkey`, a self-issued issuer, a console audience or shared client (in force or waiting), or, coming
  from an older layout, an exit client. The refusal reverts the deploy in the same receipt: the old code and its
  state stay in use, byte for byte, except that the upgrade proposal is used up (the owner proposes again). The
  v5 code has no method that removes an issuer, so such a state can't take this upgrade at all: check before
  proposing (`operations.md`). Run on a v6 state it changes nothing. Anything else: `Unexpected state version`.
- **No way back to the v5 code:** its `migrate` cannot read the v6 state (`Unexpected state version`, the deploy
  reverts). A fix is a newer build.
- **Not in this layout** (D1001; `passkey-spec.md` "What piece 3 left for the Tech Lead"): the link methods with a
  passkey party, `signup_link`, `retire_root` and `cancel_retire_root`. If they need state, it is a later layout.

Sandbox (`contracts/integration-tests/tests/passkeys.rs`): the v5 → v6 upgrade of a deployment in use, built from
the v5 commit `e8e075f7` (its wasm here has the code hash sandbox-dev ran until 2026-12-14, `7VG1jN2v…`), with a session used once, a
23-hour one, an unused one and a revoked one, and a shared client still waiting: every storage entry but the root
struct identical, every view equal but `state_version`, each session derives the key it did before, `migrate` is
private and idempotent, the v5 code can't return, and the refusal when the name is taken.

## Changed in the wallet fingerprint upgrade (v5, D982)

Layout v5, migrated **in place** by `migrate` (`execute_upgrade`); built 2026-12-08 on branch
`feat/instant-signin-contract`, a governed upgrade of its own (decision 10 of `instant-signin-spec.md`;
`operations.md` "Upgrading the signer to v5"). **Deployed to sandbox-dev on 2026-12-09** by the Tech Lead: the
council's proposal #20 (made by member `a`, approved by `a` and `b`), `execute_upgrade` transaction
`AN2B8efYHz5YU6b588enrQWWFRmPujTPmk79XgDmtSqt`, code hash `7VG1jN2vFCGijaaZVqEfRihXRRikDSRQW9aGTqWEjnSU` (626,599
bytes, `cargo near build non-reproducible-wasm --no-abi`, the hash below), `state_migrated {4, 5}`. Read from public
testnet RPC views that day: the code hash and size, `state_version` 5, `pending_upgrade` null. The session pool's
three relayer keys were re-added the same day to include `record_wallet_fingerprints` (transaction
`4NjQbmpL2zhX5Gxobg6gWAK2v517EswzdY2HLfGTAWx7`). Not on mainnet. **No existing byte layout, nonce, signed
message, CKD request or path changed**, and no method's arguments or answer: a sign-in transaction is byte for byte
v4's. In detail:

- **State** (`migrate.rs`, a field-for-field copy of v4 as `HanaSignerV4`): `wallet_fingerprints`, a `LookupMap` keyed
  `(identity key, key_index, generation, derivation_version)` with value `Vec<(chain, [u8; 32])>`, appended last, under
  the new storage prefix `StorageKey::WalletFingerprints` (Borsh tag 13, after every v4 key, fixed for good: the
  passkey change's keys come after it). The root struct grows by exactly 5 bytes (the prefix: `[1, 0, 0, 0, 13]`); no
  other storage entry is rewritten (unit test `migrate_v4_to_v5_keeps_every_storage_byte_view_session_and_path` and the
  sandbox test below compare every key and value).
- **New** `record_wallet_fingerprints`, `get_wallet_fingerprints`, `get_session_opened` ([Wallet
  fingerprints](#wallet-fingerprints-v5-d982)), events `wallet_fingerprint_recorded` and `wallet_fingerprint_refused`
  (events version 1.4.0).
- **Unchanged**: `create_session`, `create_session_and_derive`, `derive_key`, `revoke_session`, every link and registry
  method, `get_session`'s answer. Unit test `a_write_changes_nothing_about_the_next_derive_its_request_or_the_session`
  checks a write changes neither the session nor the next MPC request; `after_the_v4_to_v5_migration_sessions_derive_the_same_paths_revoke_and_write`
  checks migrated sessions derive their v4 paths.

**v4 → v5 through the council** (sandbox, `contracts/integration-tests/tests/fingerprints.rs`
`the_v4_to_v5_upgrade_through_the_council_keeps_every_byte_and_path_then_an_old_session_writes`): the v4 code at
`V4_COMMIT` (`11f0c820`, built here to sandbox-dev's live code hash `2Vv9ihza…`), with scopes, wallets, used, unused
and revoked sessions, an updater key's pending key proposal and a pending shared client, owned by a 2-of-3 Sputnik
DAO; `propose_upgrade` through the DAO, `execute_upgrade` by anyone once due, `state_migrated {4, 5}`. Every storage
entry but the root struct is byte-identical, every view equal but `state_version`; the session opened before the
upgrade derives its v4 key again and then writes its fingerprints; a fresh login gets the same path; the v4 code can't
come back (`Unexpected state version`).

Gas and size (sandbox, 2026-12-08, with D987): `execute_upgrade` v4 → v5 burns 102.9 Tgas in all (29.8 in the execute receipt;
attach 300). The wasm built as `deploy-contract` builds it (`--no-abi`) is 626,599 bytes, code hash
`7VG1jN2vFCGijaaZVqEfRihXRRikDSRQW9aGTqWEjnSU` on the machine that built it, against v4's 588,600 (+38.0 KB, the
spec's estimate was a few KB): the method and view with their JSON decoding of entries and the map's code ≈ 23
KB, D987's key check 0.7 KB, the rest the v4 layout copy `migrate` reads, the new view and the field. The account's storage grows by the
same bytes plus the root struct's 5 (≈ 0.380 NEAR locked; the runbook checks the signer has it free). The root struct is 844 → 849 bytes. Write gas and storage:
[Wallet fingerprints](#wallet-fingerprints-v5-d982).

## Changed in the exit client batch (v4, H6)

Layout v4, migrated **in place** by `migrate` (`execute_upgrade`); on sandbox-dev since 2026-11-09 (code hash
`3tPsYzYPi9UqZ3QsoxGiaukSSDx8w2Krs1VS5ygAUyhh`; since 2026-12-08 `2Vv9ihzaKq1fWbP3isJgTtZJy8cJjUEg2PkVc7rUCKB3`, the
same layout, "Gas and size after the toolchain step"). **No existing byte layout, nonce, signed
message, CKD request or path changed**: `aud` never enters a path, `ik`, `settle` or `path_identity`. Golden tests in
`src/tests/email.rs` (`golden_paths_are_the_same_through_own_client_shared_client_and_exit`) open the same user through a
scope's own client, a shared client and the exit client, for Google, email and a linked member, and get identical strings;
the v3 fixture's sessions keep their stored paths. In detail:

- **State** (`migrate.rs`, a field-for-field copy of v3): `exit_clients`, `pending_exit_clients`, `exit_window` appended; a
  v3 state migrates in place and starts with no exit client, an empty window. v2 state is no longer migrated (the design's
  condition: every env is v3, D494).
- **New** `set_exit_clients`, `get_config().exit_clients`, `.pending_exit_clients`, `.exit_window`, events `exit_clients_set`,
  `exit_session_opened`. `create_session` and `create_session_and_derive` accept an exit client for any existing scope with
  the D486 limits.
- **Refused**: a client that is, or was, an exit client, in every list; a self-issued client that isn't `{provider}:{scope_id}`.
- **Unchanged**: `disable_shared_login` and `remove_client` (D480), and everything else.

## Changed in the email login batch (v3)

Layout v3, migrated **in place** by `migrate` (`execute_upgrade`); sandbox-dev ran it from 2026-11-03 until v4. **No existing byte layout,
nonce, signed message, CKD request or path changed**: an identity in no account opens exactly the v2 path
`{scope_id}#{provider}#{sub}#{key_index}` (golden tests in `src/tests/email.rs`: the fixture's Google user opens
`s1#google#1098765432#0`, `s2#…#0`, `s1#…#1`, `s3#…#0` through a shared client, and the MPC receives exactly that path;
sessions opened by v2 code keep their stored paths after `migrate`). In detail:

- **State**: `self_issued`, `links`, `accounts`, `opened` appended to the root struct (storage prefixes 8, 9, 10,
  after the v1/v2 ones). Pending key changes stored by v2 code (`KeyOp::Add`, variant 0) read as before; v3 adds the
  variant `AddForSigner {n, e, signer}` (2).
- **Issuers**: `mark_self_issued`, `get_self_issued`; `set_issuer_key` takes an optional `signer` (required for, and
  only for, a self-issued issuer); self-issued keys are owner-only (also their removal proposals), wait at least
  `governance_delay_ms`, are never confirmed early, are unique by modulus, ≤ 8; `get_key_changes` shows `signer` on
  such additions only (absent otherwise, so Google's view is byte-identical).
- **Tokens**: self-issued issuers take the JWS General JSON Serialization (≤ 3 signatures, signer policy); every other
  issuer only the compact form, as before (`Wrong token format for this issuer`).
- **Sessions**: the path identity (account root for a member); `Sign-in method link is pending`;
  `create_session_and_derive` gains `link_jwt` and `link_immediate` (optional; with a link the counter-1 signature is
  over the linked CKD payload); `derive_key` records `opened` and refuses a linked identity's own path.
- **Accounts and links**: `link_identity`, `cancel_link`, `unlink_identity` (payable), `get_identity`,
  `get_account`, `identity_key`, `accept_unrecorded_wallets`; the identity key, the four link nonces and the linked
  CKD payload. `get_config` gains `unrecorded_wallets`.
- **Security review fixes (2026-10-30, D133–D136)** before anything shipped: the link bound by the session signature
  and the join in the `auto_link` nonce, email-only self-issuing, the pre-v3 wallet guard, no derivation for a linked
  identity's own path, checked policy keys and the overlap choice. Second review (D137, D138): `create_session`
  gains a required proof of possession (`signature`; the one change to an existing method's interface: v2 callers of
  the split path must add it), and a replacing signer policy needs new signer ids and cancels dropped signers' pending
  keys.
- **Events** 1.2.0 (additive).
- `migrate` v2 → v3 (and v3 → v3), sandbox-tested through the DAO from the v2 code (build-plan batch 2);
  `migrate_v1`, the v1 layout copy and its fixture are removed (no deployment is on v1).
- **Wasm**: 621.8 KB since batch 2 (628.5 KB with `migrate_v1`; v2: 520.5 KB), `cargo near build non-reproducible-wasm`, toolchain 1.85.1. Today's v4 with near-sdk 5.30.2 and Rust 1.95.0: 600.0 KB
  (588.2 KB `--no-abi`), see [Gas and size after the toolchain step](#gas-and-size-after-the-toolchain-step-sandbox-2026-12-04).

## Changed in the governance batch

Layout v2, migrated **in place** (`migrate_v1`); no path format, nonce, signed message or CKD request changed, so no
address changes. The one stored-record change is additive: sessions opened by v2 code carry `created_at_ms` after
the v1 fields (v1 records are still read as they are). In detail:

- `set_issuer_key` queues a pending `Add` (returns its id) instead of installing the key; new
  `propose_issuer_key_removal`, `execute_issuer_key_change`, `confirm_issuer_key_change`,
  `cancel_issuer_key_change`, `get_key_changes`. `set_issuer_key` no longer overwrites an active kid (`Kid is already
  active`). `remove_issuer_key` is owner-only (the contract account may no longer call it).
- `set_owner` is removed; `propose_owner` / `cancel_owner_proposal` / `accept_owner` replace it.
- New: `set_issuer_key_delay_ms`, `set_governance_delay_ms`, watchdogs, `pause` / `unpause`, updater keys
  (`add_updater_key`, `delete_updater_key`, callback `on_updater_key_added`), `propose_upgrade` / `cancel_upgrade` /
  `execute_upgrade` / `migrate`, `migrate_v1`, the surplus withdrawal, `get_governance`, and the view
  `get_issuer_keys` (added with `apps/watchdog`: active keys with their material, so the watchdog can compare keys
  that went live while it was down or arrived by an upgrade; read-only, no state change).
- `new` takes `issuer_key_delay_ms`, `governance_delay_ms`, `watchdogs` and `updater_keys`.
- `set_console_audiences` additions wait `change_delay_ms` (`pending_console_audiences`); duplicates are refused.
- `get_config` gains `pending_console_audiences`, `issuer_key_delay_ms`, `pending_issuer_key_delay`,
  `governance_delay_ms`, `pending_governance_delay`, `paused`, `unpaused_at_ms`, `changes_unlock_floor_ms`,
  `sessions_valid_from_ms`; `console_audiences` lists those in force.
- An unpause re-arms the scope-change timelock (`changes_unlock_floor_ms`, enforced by `execute_change` and shown by
  `get_scope`); `set_sessions_valid_from_ms` retires every session opened before a floor (both for the
  `forged_active_key` incident, `docs/operations.md`).
- Pause checks in `verify_token`, `create_session`, `derive_key`, `register_scope`, `execute_change`,
  `execute_issuer_key_change`, `execute_withdrawal`.
- Events version `1.1.0` (above).
- The updater key's methods change (`set_issuer_key`, `propose_issuer_key_removal`, `execute_issuer_key_change`):
  access-key permissions can't be edited, so the old key (with `remove_issuer_key`) is deleted and a new one added
  with `add_updater_key`.
- Deviations from `docs/governance-spec.md` (DRAFT), raised for review: `new` also takes `updater_keys` and adds them
  itself (the spec's creation batch with its own `AddKey` would leave the key untracked in `updater_keys`, which
  `deploy-plan` treats as a blocker); `add_updater_key` keeps a requested key in `pending_updater_keys` until its
  callback confirms the `AddKey` succeeded (only then is it in `updater_keys`; the spec accepted untracked drift);
  `delete_updater_key` by a watchdog is limited to confirmed keys; "no watchdog" in the key-change delay counts only
  watchdogs that may confirm (review follow-up); `propose_owner` emits `owner_proposal_cancelled` for a replaced
  transfer; extra events
  `owner_proposal_cancelled`, `updater_key_add_failed`, `state_migrated`; extra panics `Already an updater key`,
  `Not an updater key`, `No pending owner change`, `Withdrawal amount must be positive`, `Duplicate console
  audience`; `register_scope` is refused while paused even without proofs (D86 "scope registration");
  `get_governance` also returns `updater_methods` and `pending_updater_keys`. The state layout gains
  `pending_updater_keys` at the end (layout v2, before any v2 deployment: `migrate_v1` starts it empty).

## Changed in batch B

New method `create_session_and_derive` (a literal composition of `create_session` and `derive_key` with counter 1).
`create_session` (and so the combined call) refuses `key_index ≥ 2^31` (`key_index must be below 2^31`); nobody uses
those indices, so no address changes. The off-chain vault message prefix `hana-id-vault-v1:` is recorded above. No
byte layout, path format or state field changed, so this is a code upgrade (`deploy-contract --upgrade`). The relayer's
session-pool keys gain `create_session_and_derive` (allowlist state 1 in `docs/batch-b-spec.md` "Relayer allowlists"):
access-key permissions can't be edited, so every session-pool key is deleted and re-added. If the ship gate fails,
the method is removed again before the audit.

## Changed in batch A.2

`create_session` gained `scope_id` (2nd argument); `admin_register_scope` and `register_scope` gained `allow_shared`;
every nonce layout gained `borsh(signer account id)`; the session nonce commits to `scope_id` and `max_uses`; the
register proof commits to the clients and `allow_shared`; client-proof and owner-action nonces length-prefix
`scope_id` and the method name; session messages use `hana-id-session-v1:`. `execute_change` now increments
`action_nonce`; `set_shared_clients` rejects clients with a pending `AddClient`; a quarantine re-add reserves the
client; sponsored proposals on scopes without clients are capped at 2 and a non-sponsor shared-only registration
prepays them. New view `session_key_in_use` (also covers revoked, unexpired sessions). The contract state layout changed too
(new config fields, `Scope.allow_shared`): deploy fresh, don't upgrade a batch A deployment in place.

## Removed in batch A

`sign`, `on_verified`, `sign_with_session`, `sign_target`, envelopes, `config()`, `migrate`, `set_google_key`,
`remove_google_key`, `has_google_key`, `set_google_client_ids`, `google_client_ids`, the `scope` and
`max_signatures` arguments of `create_session` (now `key_index`, `max_uses`), the `SCOPES` list.

## Security notes (for reviewers)

- **Session-key signatures and small-order keys (D987, v5).** Every session-key signature is checked with NEAR's
  `env::ed25519_verify`, which refuses S + L but accepts the identity point `01 00…00` as a public key with the trivial
  signature (R = identity, S = 0) for any message, and two non-canonical encodings of it too (sign bit set; y = p + 1)
  (sandbox nearcore 2.13.4; test `small_order_and_non_canonical_session_keys_are_refused_and_were_accepted_by_v4`,
  which shows v4 opening and deriving such a session). v5 refuses those keys itself before any signature is checked:
  `SMALL_ORDER_ED25519_KEYS` (the eight small-order points, and the identity and order-2 point with the sign bit set)
  and any y ≥ p, as a session key where a session is opened and wherever its signature is checked, and as an Ed25519
  updater key. No path or address uses a session key; ordinary keys pass (`src/tests/weak_keys.rs`). Gas: +0.06 Tgas on
  a first login (v4 against v5 side by side, all of v5 included).
- **Wallet fingerprints (v5)** are never an input to a path, a key or the MPC request; a write is a session-key
  signature at counter 0 with its own prefix over a payload the contract builds from its own account, the session's
  path and its own generation, and each chain's entry is written once ([Wallet fingerprints](#wallet-fingerprints-v5-d982)).

- **Hana's trust surface.** Whoever can install a Google key can mint any token, and whoever can replace the code
  can do anything; both are total control. Since the governance batch neither is faster than a public, cancellable
  delay: a posted key waits `issuer_key_delay_ms` while the watchdogs check it against Google's JWKS (cancel, or
  confirm early), removing the watchdogs slows every key change to `governance_delay_ms`, and upgrades, owner
  transfers and withdrawals wait `governance_delay_ms` with public events (`docs/governance-spec.md` "What each
  party can do after this batch"). Pause stops every token path at once and only the owner (a 2-of-3 DAO) lifts it.
  Beyond that, Hana cannot change a scope's clients or owners, and cannot block derivation for a scope that has its
  own client (it can for a shared-only scope: see Shared login).
- **Self-issued (email) keys are a trust root equal to Google's** (`docs/email-login-spec.md` "Trust statement").
  While the policy is 1-of-1, whoever can make the `hana` key sign can mint an email token for any `sub`, and so
  reach every email wallet and every account an email identity is linked to. The contract bounds key **swaps** only:
  owner-posted, `governance_delay_ms`, no early confirm, one modulus never counted as two signers, the policy changed
  only by a governed upgrade. Use of the real key is detected off chain (watchdog, issuer logs, KMS reconciliation).
- **Linking extends reach, by design.** A member's tokens open the root's wallet. Case B (an email identity joining a
  Google wallet) is the direction that lets the email issuer reach a Google wallet, so the contract makes it pending
  for `change_delay_ms` unless the issuer's `auto_link` nonce says `link_immediate` (the issuer's Google-hosted rule,
  which the contract can't check: it trusts the issuer's mode, D119). Case A (Google joining an email wallet) must be
  immediate and adds no power the email issuer didn't have. Binding both ways (D133): an `auto_link` token is bound
  to one login and one join (session nonce preimage hash, session identity, join, joiner, target root, target epoch,
  mode), and the session key's counter-1 signature covers the link token and its mode. So whoever submits a published
  login (a front-runner, or a stolen email key replaying a failed Google login) can neither add a link, swap it,
  change its mode nor strip it; a token minted for one case can't execute as the other. A front-run of the combined
  call without the session key reverts the link with it.
- **`opened` is recorded at derivation, not at `create_session`** (D130): a published Google token copied into a bare
  `create_session` opens a session nobody can use and gives the identity no wallet, so it can't turn a later
  automatic link into "both have a wallet" (a second wallet for one person, which D122 forbids). Once an identity is a
  member, no session on its own path derives any more (D136). Wallets opened before v3 aren't in `opened`: after a
  migration every link waits for the owner's `accept_unrecorded_wallets` (D135; sandbox-dev's are test data; mainnet is
  created with `new` on v3).
- **Only `email` can be self-issued** (D134), and a governed upgrade's signer policy takes keys only as checked by
  `set_issuer_key` (no zero-padded duplicate counts as a second signer); a "replace the signer" upgrade can choose no
  overlap, removing the old signer's keys at once (D136).
- **Unlink stops future sessions only.** A member's sessions already open on the root's path derive until they end;
  the API revokes the account's vault shares after relaying an unlink (build-plan batch 6). Links are public (both
  tokens with both `sub`s are in the transaction); events and state carry identity keys, not `sub`s.
- **Shared login.** A scope with `allow_shared` accepts tokens of Hana's shared clients, with the scope taken from
  the session nonce. Whoever can get a shared-client token with a nonce of their choosing for a user can open a
  session for that user in any `allow_shared` scope: Hana's vault and login page (since batch B the vault computes
  the nonce, for a parent page the app's allowed origins permit, and the login page only relays it after checking
  it), and the user themself (who only gets their own key, which they are entitled to). So enabling shared login on a
  scope trusts Hana's vault and login pages (and whoever can change the bundles they serve) with that scope's keys; that is why enabling it on an existing scope is timelocked (`SetAllowShared`, co-owners can cancel) while
  disabling is immediate. Hana can also stop logins to a shared-only scope by removing its shared clients
  (removal is immediate). A client can't be shared and a scope client at once, and Hana can't list a client that a
  scope has registered, has a pending `AddClient` for, or has quarantined after a removal, so Hana can't turn a
  partner's **registered or proposed** client into a shared one, and a scope's own client always resolves to that
  scope only (`Token is for another app`). A partner client that no scope has registered or proposed yet is not
  protected: Hana could list it first (it is then never registrable while listed).
- **Shared-only scopes trust every shared client Hana adds.** Adding a shared client is delayed by `change_delay_ms`,
  which lets owners of a scope **with its own client** call `disable_shared_login` before it takes effect. A
  shared-only scope can't: disabling needs a client of its own, and the `AddClient` for one is timelocked by the same
  delay and proposed only after the addition was announced, so it lands after the new shared client is in force.
  Such a scope accepts every shared client (and the login page behind it) Hana adds.
- **Removed exit clients are retired.** A client dropped from `set_exit_clients` (in force or still pending) gets a
  permanent `removed_clients` record (`scope_id: "#exit"`, `free_at_ms: u64::MAX`): it can never return or be claimed, so a
  retired Home client can't be taken over by a scope (D483, D494).
- **Removed shared clients are retired.** A client dropped from `set_shared_clients` (in force or still pending) gets a
  permanent `removed_clients` record with scope id `#shared`, so no scope can ever claim it
  (`Client was a shared client and is retired`): anyone able to load Hana's login page could otherwise mint tokens
  for it with a nonce of their choosing. Hana may put it back on the shared list (timelocked like any addition).
- **Client proofs prove less than they seem.** Any user who can sign in to a client app can usually obtain a token
  for that `aud` with a nonce of their choosing (e.g. from the browser console on the app's origin), so a client
  proof shows "can sign in to this app", not "controls this OAuth client". Uniqueness, the timelock and owner
  cancellation limit the damage for registered clients. **Unregistered clients can be squatted as soon as any scope
  exists**, not only once `public_registration` is on: `propose_change(AddClient)` is open to every scope owner
  whatever the registration state, so while registration is closed any owner of an admin-registered scope can claim
  a client nobody has registered yet (another partner's client before Hana onboards it, or a Hana console audience
  not yet in its sink scope), and Hana can't undo it after `execute_change`. Mitigation: register Hana's console
  audiences (in the console sink scope, an `sN` with no other client, owned by Hana, no shared login: never in
  `global`, where a console token could open a session; `deploy-contract`, D238) and known partner clients early; watch `change_proposed` events (the timelock leaves time to register the client
  first with `admin_register_scope`, which wins: the pending add then fails at execute). Revisit before enabling
  public registration.
- **Removing a client.** `remove_client` is immediate, but the client id is quarantined for `change_delay_ms` so
  one owner can't remove it and claim it in a scope they control (via `register_scope`, or an `AddClient` in another
  scope whose timelock the original owners can't cancel), or have Hana list it as shared, before co-owners react.
  Co-owners can re-add it at once (timelocked as usual); a re-add proposed during the quarantine keeps the client
  reserved until it executes, so the quarantine can't run out before it does. A malicious co-owner can still deny
  service on their own scope (remove clients, cancel every re-add, which also releases the reservation); the
  multi-owner model trusts each owner that far.
- **Proofs are bound to a deployment.** Since A.2 every nonce starts with borsh(contract account id), so a token
  used on one deployment (public on-chain) can't be replayed on another, even though scope ids and `action_nonce`
  values repeat across deployments.
- **OIDC owners trust the console code.** An `Oidc` owner's token is obtained on Hana's console; console code that
  asks for a nonce of a different action could act as that owner. The timelock (adds, owner changes) plus events
  give other owners time to cancel; NEAR-account owners avoid this.
- **Front-running.** Tokens and proofs are visible in the mempool. Replaying the same args has the same effect
  (harmless). Since A.2 the session nonce commits to `scope_id` and `max_uses`, and a register proof to the owners,
  the full client list and `allow_shared`, so a front-runner can't change any of them. A replay of
  `create_session_and_derive` is not quite harmless: it spends counter 1 for the session key holder (the MPC answer
  is still encrypted to their BLS key), so a `max_uses = 1` session needs a new login. The attacker pays the gas and
  learns nothing. Since v3 a bare `create_session` needs the session key's proof of possession (D137), so a published
  token can't be used to occupy a session key with another session (which, for a linked login, a careless recovery
  could have turned into an unlinked derivation; callers follow the recovery rule under `create_session_and_derive`).
- **The app key is never the identity (D969).** The MPC encrypts its answer to the caller's app key `(pk1, pk2) =
  (a·G1, a·G2)`: `big_c = msk·H + y·a·G1`. NEAR's MPC contract deliberately accepts the identity point (`a = 0`) "to
  support use cases where the derived key is intentionally public" (near/mpc `crates/contract/src/api/ckd.rs`); then
  `big_c` is the wallet's secret itself, in a public receipt. `derive_key` and `create_session_and_derive` refuse an
  app key whose pk1 or pk2 is the identity (`BLS key is the identity point`), in `derive_with`, the one place the
  contract calls the MPC, beside the length check, before the use is counted and before any MPC request. The MPC
  accepts exactly one text for each identity: its key types take exactly 48 / 96 bytes in base58 (one text per byte
  string), and the host's decompression (blst) needs the compression flag and, with the infinity flag, every other
  bit zero (`0xc0` then zeros); uncompressed forms and other lengths don't parse. So the check is two exact string
  comparisons (gas: [Gas and size after the toolchain step](#gas-and-size-after-the-toolchain-step-sandbox-2026-12-04)).
  **What it doesn't do.** Whoever holds a session key chooses the app key at every derive (a session isn't bound to one
  app key), so they can already get the secret privately with a key of their own, and a key whose `a` is publicly
  known (`a = 1`, the generators, or any small `a`) makes the answer as readable as the identity does; nothing on
  chain can tell such a key from a random one. The refusal stops an accidental public answer (a client bug, a direct
  caller unaware of the MPC's rule) and keeps the contract in step with the API (`apps/api/src/bls.ts`
  `appKeyProblem`, which refuses every encoding with the infinity flag); it isn't a defence against a session key
  holder. Other degenerate keys are refused by the MPC itself, after this contract has counted the use: an off-curve
  or badly encoded point (`malformed BLS12-381 G1 point` / `G2 point`), a point outside the prime-order subgroup (every
  small-order point is one) or a pk1 and pk2 with different scalars (`app public key check failed`).
- **No PII check on chain.** The contract ignores claims it doesn't use (see Token verification), so it never
  refuses a token for carrying `email`, `name` or `hd`. The API and the vault refuse such tokens on the paths they
  control; a direct caller isn't bound by that.
- **Storage.** Scopes and pending changes are paid by the caller (sponsors exempt); counts per scope are capped.
  A sponsor (the relayer) gives free storage to whoever it relays for, so the API must not relay `register_scope`
  without its own authentication and rate limit. Since a shared-only scope needs no proof, scopes are no longer
  bounded by OAuth clients; to keep sponsored proposals from multiplying contract-paid storage, a sponsor may queue
  at most 2 changes on a scope without clients, and a non-sponsor registering such a scope prepays that storage
  (3002 bytes). Residual: a scope that queued sponsored changes while it had a client keeps them after removing its
  last client (allowed with `allow_shared`), and the client can join another scope after its quarantine; each cycle
  costs a client proof and `change_delay_ms`, and the API's owner-action rate limit still bounds the total. Keep the contract account funded: it pays for sponsored
  registrations, sessions and the 1 yoctoNEAR per CKD request. `execute_change(AddClient)` is free to call; its
  client index record is charged to the proposer at `propose_change`. `remove_client` is free and leaves a
  quarantine record about the size of the index record it frees (deleted when the client is claimed again).
  Sessions are paid by the contract, bounded by token issuance and pruned after ≤ 7 days (+ ≤ 7 days FIFO lag; 24 h each until layout v6, D999).
