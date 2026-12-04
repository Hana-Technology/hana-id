# Passkey sign-in spec (draft)

**Status: DRAFT for the Tech Lead's review, 2026-12-04. Nothing is built.** Designs `docs/decisions.md` D964 (passkey
sign-in, shown to users as part of "Journear Passport"). Read against `origin/next` @ `437a6ecf`; D964 and the
roadmap's passkey row are on branch `docs/catchup-1204`, not merged when this was written. An earlier feasibility
study (2026-12-03, kept outside the repository) compared the options; this spec designs the one D964 chose.

This file becomes the source of truth for the build once approved. If code and this spec disagree, fix the code or
raise the problem. Reference docs (`architecture.md`, `security.md`, `contract-interface.md`, `api.md`,
`integration.md`, `operations.md`, `playbooks.md`) are updated in the same branches as the code, not now.

## Contents

- [Summary](#summary)
- [How to read the claims](#how-to-read-the-claims)
- [What D964 decided, and what the design found](#what-d964-decided-and-what-the-design-found)
- [Goals and non-goals](#goals-and-non-goals)
- [Address impact (read first)](#address-impact-read-first)
- [Current state and baseline](#current-state-and-baseline)
- [The identity rule](#the-identity-rule)
- [What the passkey signs](#what-the-passkey-signs)
- [How the contract gets the public key](#how-the-contract-gets-the-public-key)
- [Flows](#flows)
- [What the contract verifies](#what-the-contract-verifies)
- [Contract changes](#contract-changes-contractshana-signer)
- [Gas, storage and size](#gas-storage-and-size)
- [Domains and pages](#domains-and-pages)
- [Linking and recovery](#linking-and-recovery)
- [Threat model](#threat-model)
- [What changes where](#what-changes-where)
- [Tests](#tests)
- [Audit scope](#audit-scope)
- [Build plan and timeline](#build-plan-and-timeline)
- [What the Tech Lead and their colleague do](#what-the-tech-lead-and-their-colleague-do)
- [Open decisions for the Tech Lead](#open-decisions-for-the-tech-lead)
- [To confirm](#to-confirm)
- [Docs to update when built](#docs-to-update-when-built)
- [Sources](#sources)
- [Appendix A: DNS hand-over note](#appendix-a-dns-hand-over-note)

## Summary

A user opens their wallet with Face ID, a fingerprint or their device PIN. The `hana-signer` contract checks the
passkey's signature itself, so nobody at Journear can sign in as a passkey user: there is no Journear key that can
stand in for the passkey, as there is for email.

The design in six lines:

1. **Identity.** A passkey user's `sub` is the SHA-256 of the passkey's public key, written as 64 hex characters. The
   wallet path is `{scope}#passkey#{sub}#{key_index}`. The contract computes the `sub` from the key it verified; no
   caller can choose it.
2. **What is signed.** The passkey signs a challenge that carries the same three things a Google token carries: who
   the proof is for (`aud`), until when it is good (`exp`), and the existing session nonce. So every guarantee of
   today's nonce (this deployment, this app, this session key, single use) holds unchanged.
3. **The public key.** A sign-in doesn't contain the public key, so the caller hands it in, and the contract records
   it on chain, under a hash of the passkey's id, the first time it is used. A new device with a synced passkey looks
   it up there. A wrong answer can only make a sign-in fail.
4. **The check.** The contract checks the browser's statement (the right kind, the right challenge, an allowed web
   address), the authenticator's statement (the right passkey domain, "user present", "user verified") and the
   signature: P-256 with NEAR's built-in `p256_verify`, RSA with the code that already checks Google tokens.
5. **Where it runs.** The passkey prompt appears only in Journear's own sign-in window, on the passkey domain. Partner
   pages and the vault frame never touch the passkey.
6. **Backup.** Email or Google is added through the existing linking, which is extended to accept a passkey's proof.
   The backup waits 24 hours in production before it works, as every explicit link does today.

Addresses: no existing address moves. The identity rule and the name `passkey` fix every passkey user's addresses
from the first real passkey wallet on.

## How to read the claims

- **[code]**: read in the code on `origin/next` @ `437a6ecf` (file given).
- **[measured]**: read from the public NEAR RPC (`EXPERIMENTAL_protocol_config`, testnet and mainnet) on 2026-12-04,
  or from a test the repo already runs (the doc that records it is named).
- **[documented]**: read in an outside primary source on 2026-12-04 (listed under [Sources](#sources)).
- **[estimate]**: this spec's estimate or design proposal.
- **[to confirm]**: not verified; collected under [To confirm](#to-confirm).

## What D964 decided, and what the design found

Decided by the Tech Lead on 2026-12-04 (D964), and kept:

| D964 | In this design |
|---|---|
| The name `passkey`, beside `google` and `email` | Provider `passkey`; the name is reserved so no token issuer can ever use it |
| Identity = a fingerprint of the passkey's public key, the same whoever checks it | [The identity rule](#the-identity-rule) |
| The contract checks the passkey, on testnet and mainnet alike; no server-checked version | [What the contract verifies](#what-the-contract-verifies); the API and the vault check too, but only to fail early |
| A passkey may be the only sign-in; a skippable "add a backup" prompt after sign-up | [Flows](#flows), [Linking and recovery](#linking-and-recovery) |
| Face ID, fingerprint or PIN on every use; ES256 and RS256 | The contract refuses a signature without the "user verified" flag; both algorithms |
| One passkey per account for now; more later must move no address | The existing one-per-kind rule already gives this; [a second passkey later](#a-second-passkey-later) |
| Staging's passkey domain `passport-staging.hanawallet.io`; production's undecided; never shared | The domain is contract configuration, set by the owner, not code |
| Part of the mainnet launch and inside the audit | See below: this depends on when the audit starts |

What the design found. None of these is designed around silently; each is a point for the Tech Lead.

1. **Linking does not work today when a passkey is the wallet's first sign-in** (D964 item 8's condition). The
   contract's data model needs no change: a passkey can be an account's root with email or Google as members, and the
   reverse. But the three link methods accept only tokens, so they can't take a passkey's proof. This spec adds that.
   Three limits come with the existing linking and are not new: a backup added later **waits 24 hours** in production;
   a backup is **per app** (an account lives in one scope); and the wallet's first sign-in **can never be removed**,
   so a stolen passkey can't be evicted by the backup (the remedy is to move the money).
2. **Passkey identities are free to make.** With no attestation, anyone can make key pairs in software and sign in as
   new "users" without owning a device. Google and email cost an attacker an account or a mailbox each; a passkey
   costs nothing. No wallet is at risk, but fake sign-ups can run up a partner's usage and the relayer's gas, and each
   one leaves permanent records the contract pays storage for. See [Threat model](#threat-model) row 12.
3. **Sign-up asks for the passkey twice**: once to create it, once to sign in with it (creating a passkey produces no
   signature the contract could check). Adding a backup right away is a third prompt.
4. **The audit's timing.** D964 intends passkeys to be inside the first audit. On 2026-12-04 the Tech Lead said the
   audit's dates are not firm and it may come within 3 to 4 weeks. Contract-checked passkeys can't be built, tested
   and reviewed in that time. [Build plan and timeline](#build-plan-and-timeline) gives both variants and a
   recommendation that departs from D964's intention if the audit starts early.
5. **Whoever controls the passkey domain's DNS is a trust root** for every passkey wallet on it: they can serve a
   page on that address and ask users' passkeys to sign. For staging that is the colleague who holds the
   `hanawallet.io` DNS (testnet money only). For production it decides how the domain must be held.
6. **No "staging" environment exists.** Only `sandbox-dev` does, on `workers.dev` addresses [code:
   `envs/sandbox-dev.json`; `mainnet-readiness.md` row 4.14]. The spec proposes which environment sits on the staging
   passkey domain ([Domains and pages](#domains-and-pages)).
7. **The contract's SDK is too old to call `p256_verify`.** It is on near-sdk 5.24.0 with Rust 1.85.1 [code:
   `Cargo.lock`, `rust-toolchain.toml`]; the function arrived in near-sdk 5.29.0, which needs Rust 1.93, and the
   newest release (5.31.0) needs Rust 1.95 [documented]. The build starts with a toolchain step.
8. **"User verified" is the authenticator's own word.** Without attestation the contract can't tell a phone's secure
   chip from software that sets the flag. This protects against a page or a server skipping the check; it doesn't
   stop a user who chooses a weak authenticator from hurting themselves. Standard for consumer passkeys.

## Goals and non-goals

Goals:

- "Sign in with a passkey" next to Google and email, with no Google account or mailbox needed.
- Only the passkey's holder can open a passkey wallet: not Journear's servers, relayer or staff.
- What is tested on testnet is what ships on mainnet (D964 item 11).
- No existing address moves; nothing in today's Google and email paths changes behaviour.

Non-goals (not in this build):

- More than one passkey per account ([later](#a-second-passkey-later), without moving an address).
- A passkey as a second factor on a Google or email wallet, or as a confirmation before exports and large approvals
  ([open decision 7](#open-decisions-for-the-tech-lead)).
- Passkeys for partner-console members (D34, D242, D698: a different feature).
- EdDSA passkeys; attestation; the PRF extension; related origins; native apps (the design leaves room for each).
- Passkey identities as scope owners (`Owner::Oidc`) or in client proofs.

## Address impact (read first)

- **No existing address moves.** The path format `scope#provider#sub#key_index` is unchanged. Google and email
  identities keep their `sub`s; the token paths in the contract are untouched for them.
- **New addresses only:** `{scope}#passkey#{sub}#{key_index}`, for a provider name that has no wallet today.
- **Fixed for good from the first real passkey wallet:** the name `passkey`, the [identity rule](#the-identity-rule)
  byte for byte, and (in practice) the passkey domain, because a passkey's key pair exists only for its domain.
  Before that day each can still change; after it, never. On testnet (throwaway wallets) they may change until the
  address freeze, and any such change must be called out (CLAUDE.md).
- **Linking moves nothing:** a backup opens the passkey wallet's existing path, and a passkey added to a Google or
  email wallet opens that wallet's existing path [code: `links.rs` `path_identity`].
- **Staging and production never share a wallet:** each deployment is its own signer account, which is part of every
  key (`architecture.md` "Key derivation"), and each has its own passkey domain.

## Current state and baseline

Verified against the code [code], `origin/next` @ `437a6ecf`:

- **One funnel for sign-in proofs.** Every method that takes a proof calls `verify_token` and gets a
  `VerifiedToken {provider, aud, sub, nonce}` (`issuers.rs`). Compact RS256 JWTs for Google; JWS JSON with a signer
  policy for email (`self_issued.rs`). `check_rs256` (`oidc.rs`) is the one place a token algorithm is checked.
- **The nonce binds the session.** `open_session` (`sessions.rs`) requires
  `token.nonce == b64url(sha256(session_nonce_preimage))`, and the preimage is `"hana-id/session/v1"` ‖ the signer
  account ‖ the scope ‖ the session's Ed25519 public key ‖ expiry ‖ `key_index` ‖ `max_uses` ‖ salt. A session key
  can't be reused while its session lives (`Session key already in use`), and using the session needs that key's
  signature (counter 1 in the combined login; a proof of possession in a bare `create_session`, D137).
- **Which app.** The token's `(provider, aud)` picks the scope through the registry (`registry.rs` `session_scope`);
  an exit client (Passport Home's) reaches any scope with short limits (`exit.rs`, `sessions.rs` `exit_scope`).
- **Freshness.** A token's `exp` is checked against the block time; the session's expiry must be within 24 hours.
- **Accounts.** Per scope: a root and at most 3 members, one sign-in per kind, the root's included (`links.rs`
  `assert_room`). A member opens the root's path. `link_identity(scope_id, account_jwt, new_jwt, epoch, salt)` needs
  a proof of an active identity of the account and a proof of the new one; the new one must have no wallet
  (`Sign-in method already has a wallet`) and waits `change_delay_ms`. The root can't be unlinked.
- **Governance.** State layout version 4; upgrades through `propose_upgrade` / `execute_upgrade` after
  `governance_delay_ms` with a `migrate` (`governance.rs`, `migrate.rs`); the owner is a council DAO.
- **Toolchain.** near-sdk 5.24.0, near-sys 0.2.6, Rust 1.85.1 (`Cargo.lock`, `rust-toolchain.toml`).
- **Pages.** The vault is a hidden frame on `vaultOrigin`; sign-in, approval, export and Passport Home are top-level
  windows on `authOrigin` (`packages/web/src/auth`). The sign-in window's chooser says "no passkey method exists"
  (`login-page.ts`). Neither the SDK nor the pages set a `publickey-credentials-*` permission anywhere.

## The identity rule

**This rule fixes every passkey user's addresses for good. Review it as if it could never be changed, because after
the first real passkey wallet it can't.**

```
sub = lowercase_hex( SHA-256( "hana-id/passkey-sub/v1" ‖ alg ‖ key ) )
```

| Part | Bytes |
|---|---|
| `"hana-id/passkey-sub/v1"` | The 22 ASCII bytes of that text. No length prefix, no terminator (as the contract's other domain strings) |
| `alg` | One byte: `0x01` for ES256 (ECDSA on P-256 with SHA-256, COSE algorithm −7); `0x02` for RS256 (RSASSA-PKCS1-v1_5 with SHA-256, COSE −257) |
| `key`, ES256 | 33 bytes: the public point in compressed SEC1 form, `0x02` or `0x03` (the parity of Y) followed by X as 32 big-endian bytes. Any other length or first byte is refused |
| `key`, RS256 | `u32le(len(n)) ‖ n ‖ u32le(len(e)) ‖ e`: the modulus and the public exponent as big-endian bytes with no leading zero byte, each after its length as 4 little-endian bytes (the borsh form of two byte strings) |
| `sub` | The 32-byte digest as 64 lowercase hexadecimal characters. Nothing before or after it |

The wallet path is then `{scope_id}#passkey#{sub}#{key_index}`, e.g. `s5#passkey#9f2c…e1#0`.

Why each choice [estimate]:

- **From the key alone**, so it is the same whoever checks it (D964 item 8) and nobody else can claim it.
- **Not the credential id** (up to 1023 bytes, longer than `sub`'s 255 [code: `lib.rs` `valid_sub`]) and **not the
  user handle** (the browser returns it unsigned).
- **Compressed point for ES256:** one byte form per key, and the form NEAR's `p256_verify` takes [documented], so
  the contract hashes exactly the bytes it verifies with.
- **Leading zeros stripped for RSA:** one byte form per key, the rule `checked_rsa_key` already applies to issuer
  keys [code: `issuers.rs`]. The exponent is in the hash although only 65537 is accepted now, so a later widening
  moves nothing.
- **`alg` in the hash:** the same bytes can never be read as two kinds of key; a later kind (EdDSA would be `0x03`)
  gets a new byte and touches no existing identity.
- **Hex, not base64url:** case never matters, so a store or log that folds case can't merge or split two users; it
  passes `valid_sub` (no `#`, 64 ≤ 255); it is the alphabet identity keys already use in events.
- **The passkey domain is not in the hash.** A passkey's key pair exists only for its domain, and each deployment's
  keys already differ by signer account. Adding the domain would add nothing and make the rule depend on a setting.
- **Not per app.** One passkey has the same `sub` in every app, as a Google account does today; the path's scope
  keeps the wallets apart. The public key is in every sign-in transaction anyway, so a per-app `sub` would hide
  nothing ([Threat model](#threat-model) row 14).

The contract never accepts a `sub` for `passkey` from a caller: it computes it from the key the signature verified
under. The rule lives once in the contract (Rust) and once in `packages/core` (TypeScript), held equal by shared
test vectors (`packages/core/test/vectors/passkey-v1.json`) whose SHA-256 is pinned in a test that fails with
"address-changing edit", as derivation v1's is.

## What the passkey signs

A WebAuthn sign-in signs a **challenge** chosen by the page. Today's proofs are tokens with three claims the contract
relies on besides the user: `aud` (which client), `exp` (until when) and `nonce` (what it is for). The passkey
challenge carries the same three, so the rest of the contract treats a passkey proof exactly like a token:

```
nonce     = SHA-256( the purpose's existing preimage )            32 bytes
challenge = SHA-256( "hana-id/passkey/v1" ‖ borsh(aud) ‖ expires_at_ms u64le ‖ nonce )
```

- `nonce` is byte for byte what a token's `nonce` claim would be before base64url. For a sign-in it is the hash of
  `session_nonce_preimage` [code: `sessions.rs`]; for links, of `link_new_preimage`, `link_account_preimage` or
  `link_change_preimage` [code: `links.rs`]. No existing preimage changes.
- `aud` is `passkey:<scope_id>` for an app's sign-in and links, or `hana-home` for Passport Home's sign-in.
- `expires_at_ms` is set by the page to about 10 minutes ahead (the server-corrected clock the vault already uses).
- `"hana-id/passkey/v1"` is 18 ASCII bytes; `borsh(aud)` is the length as 4 little-endian bytes, then the text.

The caller sends `aud`, `expires_at_ms` and `nonce` beside the signature. The contract recomputes the challenge from
them, requires the browser's signed statement to contain exactly that challenge, and from then on treats the three
as verified, as it treats a token's claims once its signature passes.

What this gives, against what a Google token's nonce gives today:

| Guarantee | Today (token) | Passkey |
|---|---|---|
| Bound to this deployment | every preimage starts with the signer account | the same preimage, inside the challenge |
| Bound to the app | the preimage's scope, and `aud` through the registry | the same preimage; `aud` is signed and goes through the same registry check |
| Bound to the session key | the preimage's session public key; using the session needs that key's signature | the same |
| No replay | a session key can't be reused while its session lives; link nonces commit to the account's epoch | the same |
| Fresh, with no server trusted | the token's `exp` against the block time; the session's expiry ≤ 24 h | `expires_at_ms` against the block time, at most 1 hour ahead; the session's expiry ≤ 24 h |
| Which user | the issuer's signature over `sub` | the passkey's own signature; `sub` computed from its key |
| Which site asked | the issuer only redirects to registered addresses | the browser signs the page's address and the passkey domain; the contract checks both |

Two rules for every page that can use the passkey domain:

- **A page never asks a passkey to sign bytes it didn't build itself.** Every challenge is the hash of a preimage
  that starts with a Journear domain string. A value handed over by a server or another window is never passed to
  WebAuthn as the challenge. Otherwise a "confirm it's you" prompt could be made to sign a sign-in for someone else's
  session.
- **Each purpose has its own domain string.** A later use of the same passkey (a confirmation step, the console) gets
  a new string, never `"hana-id/passkey/v1"`.

Why `expires_at_ms` is there: a link proof is not tied to a session key. Without an end time, a passkey's proof for
"add this backup" would stay usable until the account's epoch next changes, which may be never. A token can't
outlive its `exp`; neither can a passkey proof.

## How the contract gets the public key

A WebAuthn sign-in returns the passkey's id, the two signed statements and the signature. **It does not contain the
public key**; that is returned once, when the passkey is created [documented: WebAuthn "Verifying an Authentication
Assertion"].

**Design: the caller supplies the key; the contract checks it and records it.**

1. Every passkey proof carries the public key. The contract verifies the signature under that key and computes the
   `sub` from it. A wrong key gives a failed signature, never someone else's identity: the supplied key needs no
   trust.
2. Every proof also carries `sha256(credential id)`. In a call that changes state, the contract looks that up in a
   new map `passkeys`: absent, it stores `{alg, key}`; present, it must equal the proof's key
   (`Passkey id is recorded with another key`).
3. A device that has the passkey but not the key (a synced passkey on a new phone, a cleared browser) signs first,
   then reads `get_passkey(sha256(credential id))` from the chain, on both RPC providers. It checks the signature it
   just got against that key itself, before anything is sent. A lying answer can only make the sign-in fail.

So one invariant holds: **every passkey that ever opened a wallet or joined an account has its public key on chain,
written in the same receipt.** There is no state where a wallet exists and the key can't be found.

What the browser keeps: the sign-in window may cache `sha256(credential id) → key` in the auth origin's
`localStorage`, as a shortcut only. Losing it changes nothing.

The mapping from a passkey's id to its key can't be proven by anyone (the id is not inside what the passkey signs),
so the map is first-writer-wins. Someone who sees a user's first transaction before it executes (the relayer, an RPC
node) could record another key under that id first. The user's first sign-in then fails; the passkey has no wallet
yet, so the page makes a new passkey and tries again. That is a denial of service by a party that can already refuse
to relay, never a wrong wallet.

Rejected:

- **The user handle carries the key.** Not possible: the page fixes the handle before the authenticator makes the key.
- **Recovering the key from the signature.** An ECDSA signature gives two candidate keys (rarely up to four), and
  **every candidate verifies** [documented: SEC 1 §4.1.6]. Picking the wrong one would open an empty wallet at an
  address nobody can ever reach again. RSA signatures give no candidates at all.
- **A directory on Journear's server.** It would make a new device's sign-in depend on Journear's database surviving.
  It may be added as a cache; it is never the source.
- **Only the browser's storage.** Cleared storage would lock the user out.

## Flows

Browser → sign-in window on the passkey domain → vault → API (relayer) → contract → MPC. The vault and the API verify
everything the contract verifies before a transaction is paid for, as they do for tokens today; only the contract's
check counts.

### Sign up with a new passkey

1. The partner page calls `hana.login()` in a click. The SDK opens the sign-in window; the vault makes the session key
   and the session nonce and sends them to the window as today (`hana:auth-params`). Unchanged, including the click
   rule (D959).
2. The window shows the chooser. The passkey choices are two buttons, because a passkey-only user has no name to look
   up: **Sign in with a passkey** and **Create a passkey** (the wording, as everything shown to users, is the Tech
   Lead's to approve; "Create" says it makes a new, empty wallet).
3. **Create a passkey** (in that click): `navigator.credentials.create()` with the passkey domain as `rp.id`, a random
   32-byte user handle, algorithms ES256 then RS256, `residentKey: "required"`, `userVerification: "required"`,
   `attestation: "none"`. First prompt. The window reads the credential id and the public key
   (`getPublicKey()`, which browsers must answer for both algorithms [documented], and `getPublicKeyAlgorithm()`),
   converts the key from its DER form to the identity rule's form and caches it.
4. Straight after, `navigator.credentials.get()` with the challenge built from the vault's parameters,
   `aud = passkey:<scope>`, `allowCredentials` = the new id, `userVerification: "required"`. Second prompt. Current
   browsers don't require a fresh click for it in a top-level window (WebKit dropped its rule in 2023
   [documented]); if the device round finds one that does, a **Continue** button goes between the two prompts.
5. The window converts an ES256 signature from DER to 64 raw bytes, verifies the result itself (WebCrypto), builds the
   proof and relays it to the vault through the login relay, encrypted under the relay key, exactly as the Google
   token travels today.
6. The vault verifies the proof again, computes the `sub`, reads `get_identity` for the path (own, or an account
   root's when the passkey is a member, with the member's notice: D961, D962), signs the CKD request with the session
   key and sends `POST /v1/login`.
7. The API runs its gate, verifies the proof, recomputes the challenge and relays `create_session_and_derive`.
8. The contract verifies ([below](#what-the-contract-verifies)), records the passkey's key, opens the session and asks
   the MPC for the path's key, encrypted to the browser. The vault decrypts and derives the addresses, as today.
9. If this passkey had no wallet in this app before, the window shows **Add a backup sign-in** (skippable):
   [Linking and recovery](#linking-and-recovery).

### Sign in (a device that has the passkey)

One click, one prompt: **Sign in with a passkey** → `get()` with an empty `allowCredentials` (the device offers the
passkeys it holds for the domain) → the window finds the key (its cache, else the chain record) → steps 5 to 8.
The same passkey in another app is a sign-in there too: one passkey, one wallet per app.

### A new device with a synced passkey

The same single prompt. The passkey arrives through the user's passkey provider (iCloud Keychain, Google Password
Manager, a password manager); the key comes from the chain record. A phone's passkey can also be used from a laptop
through the browser's QR code flow; nothing in this design depends on which.

If no record exists for the passkey's id, the passkey was created but its first sign-in never completed. The window
says so and offers to create a passkey (no wallet can exist for the old one). Where the browser supports it
(`signalUnknownCredential`: Chrome 132, Safari 26, not Firefox [documented]) the window also tells the passkey
provider that the unfinished passkey is unknown, so it stops being offered.

If the user has no passkey for the domain, the browser shows its own "no passkey" sheet and the window can't tell
that apart from a cancel. It then offers **Create a passkey** and the other sign-in methods.

### Passport Home

Home's sign-in gains the passkey choice. The challenge's `aud` is `hana-home`; the contract treats
`("passkey", "hana-home")` as an exit client, so a passkey user keeps a way to every wallet whatever a partner
switches off, with the exit session's limits (30 minutes, 3 uses, no link) [code: `exit.rs`].

### What is signed, in one place

| Step | Signed by | Over |
|---|---|---|
| Create | nothing the contract uses | (attestation `none`) |
| Sign in | the passkey | the authenticator's statement ‖ SHA-256(the browser's statement), whose challenge commits to `aud`, `expires_at_ms` and the session nonce |
| Use the session | the session key (Ed25519, in the vault) | `session_message(1, CKD payload)`: unchanged |
| Add, cancel, remove a link | the passkey | the same, with the link nonce in place of the session nonce |

## What the contract verifies

A passkey proof arrives where a token does today (the `jwt` argument), in a third form the funnel tells apart by its
first bytes: a compact JWT starts with a base64url character, the email token with `{`, a passkey proof with the text
`passkey:` followed by one JSON object. Field names are settled at build; the content is:

| Field | Content |
|---|---|
| `alg` | `"ES256"` or `"RS256"` |
| `key` (ES256) or `n`, `e` (RS256) | The public key, in the identity rule's form (base64url) |
| `cred` | SHA-256 of the credential id (32 bytes, base64url) |
| `aud`, `expires_at_ms`, `nonce` | The three claims the challenge commits to |
| `auth_data` | The authenticator's statement (`authenticatorData`), raw bytes as returned (base64url) |
| `client_data` | The browser's statement (`clientDataJSON`), raw bytes as returned (base64url) |
| `sig` | ES256: `r ‖ s`, 64 bytes (the caller converts from DER). RS256: as returned |

The checks, in order. Any failure panics and reverts the whole call.

1. **Not paused** (as `verify_token` today). The proof is at most 4096 bytes; strict JSON: an unknown or repeated
   field is refused.
2. **Key shape.** ES256: 33 bytes starting `0x02` or `0x03`, and a 64-byte signature, both checked before the host
   call (the host function aborts on a wrong length, and returns false for a point not on the curve [documented]).
   RS256: a modulus of 2048 to 4096 bits with no leading zero byte, and exponent exactly 65537 (so a caller can't
   pick an exponent that burns the relayer's gas).
3. **Claims.** `aud` is a valid audience; `nonce` is 32 bytes; `now < expires_at_ms ≤ now + 1 hour` (block time).
4. **The expected challenge** is computed as [above](#what-the-passkey-signs) and written as base64url without
   padding, the form browsers write.
5. **The browser's statement** (`clientDataJSON`), at most 1024 bytes, parsed as JSON:
   - `type` is exactly `"webauthn.get"` (never `"webauthn.create"`);
   - `challenge` is exactly the expected text;
   - `origin` is one of the web addresses allowed for a passkey domain in force (step 6 uses that domain);
   - `crossOrigin` is absent or `false`, and `topOrigin` is absent: the prompt came from a top-level window, never a
     frame;
   - other fields, and any order, are accepted: the standard says a parser must tolerate unknown keys and
     reordering [documented]; a repeated known field is refused.
6. **The authenticator's statement** (`authenticatorData`), 37 to 1024 bytes:
   - bytes 0–31 (`rpIdHash`) equal SHA-256 of a passkey domain that is on the list in force **paired with step 5's
     address**;
   - byte 32 (flags): **UP** (`0x01`, user present) and **UV** (`0x04`, user verified) are both set; if **BS**
     (`0x10`, backed up) is set then **BE** (`0x08`, can be backed up) is set;
   - bytes 33–36 (the sign counter) are **not used** (below); anything after byte 37 is covered by the signature and
     not parsed.
7. **The signature**, over `auth_data ‖ SHA-256(client_data)`:
   - ES256: NEAR's host function `p256_verify(signature: 64 bytes r‖s, prehash: 32 bytes, public_key: 33 bytes)`
     [documented]. The host function does not hash: the contract passes SHA-256 of those bytes;
   - RS256: the existing `verify_rs256` (`oidc.rs`) with the proof's `n` and `e`.
8. **The identity**: `sub` by the identity rule from the verified key. The result is
   `VerifiedToken {provider: "passkey", aud, sub, nonce: b64url(nonce)}`, so every later check (the nonce against the
   session or link preimage, the registry, `settle`, `path_identity`, the exit limits) runs unchanged.
9. **The record**, in the calling method (it writes): the `passkeys` entry for `cred` is created or must match.

**The sign counter is not used.** Synced passkeys report 0 and the standard allows that, so a counter can't tell a
copy from the original [documented: WebAuthn "Signature Counter Considerations"]. Using it would also mean a write
per passkey on every sign-in and would lock out users whose provider restores an older counter. Replay is already
impossible: each challenge commits to a session key that can't be reused, or to an account epoch that moves on.

**High-S signatures are accepted**, as the host function accepts them on purpose (Apple's Secure Enclave emits
them) [documented]. A third party who flips a signature gains nothing: nothing is keyed by the signature's bytes,
and the proof still only serves its own session key or link.

**Compared with NEAR Intents**, an open-source WebAuthn check that runs on NEAR today: its verifier checks the type, the
challenge, user presence and the backup flags, makes user verification optional, and does not check the web address
or the passkey domain [documented]. There the key alone is the identity that signs intents. Here the passkey must
be usable only from Journear's sign-in window, so this contract checks all of them.

**Where passkey proofs are accepted:** `create_session`, `create_session_and_derive` (as the session's proof),
`link_identity` (either side), `cancel_link`, `unlink_identity`. **Refused everywhere else**
(`A passkey proof is not accepted here`): scope registration and client proofs, owner actions (`OwnerAuth`), and as
a login's `link_jwt` (which stays email-only). A login whose session proof is a passkey may not carry a `link_jwt`
at all in this version (`A passkey session can't carry a link`): passkeys are never linked automatically.

### Allowed passkey domains and web addresses

New owner-set configuration: a short list of pairs `(rp_id, origin)`, at most 4.

| Environment | `rp_id` | `origin` |
|---|---|---|
| local tests | `localhost` | `http://localhost:<port>` |
| sandbox-dev while it is on `workers.dev` | the auth Worker's full host name | `https://` + that host |
| staging (testnet) | `passport-staging.hanawallet.io` | `https://passport-staging.hanawallet.io` |
| production | undecided (D964 item 7) | the production auth origin |

- **Who changes it:** the owner (the council) only, `set_passkey_origins(pairs)`. No upgrade is needed, which is what
  lets production's domain stay undecided while the code is audited.
- **An addition waits `governance_delay_ms`** (72 hours planned on mainnet), public, with an event, as an exit client
  does (D482). A new address for an existing domain widens who can ask existing passkeys to sign, which is close to
  an upgrade's power over passkey wallets. A new domain alone can't reach existing wallets (their keys don't exist
  under it), but it waits the same.
- **A removal is immediate.** It stops those passkey users signing in until it is added back: an emergency stop for
  passkeys alone, short of `pause`. It can't steal anything.
- **Shape rules in the contract:** `https` only, except `http://localhost`; no path; the address's host is the
  `rp_id` itself or a name under it. So a "related origin" on another domain can't be listed without an upgrade.
- **Pause** stops passkey proofs like every token path. The watchdog alerts on every change and compares the list
  with pins in the manifest; it never confirms one.
- A network that must never list `localhost` is checked by the deploy script and the watchdog's pins, since the
  contract doesn't know which network it is on.

### Which apps accept passkeys

By the registry that exists: a scope accepts passkeys when its clients include `("passkey", "passkey:<scope_id>")`,
the shape email already uses (`email:<scope_id>`). The contract forces that shape for `passkey`
(`assert_client_shape`), so the client can belong only to its own scope.

- A scope owner adds it with `propose_change(AddClient)`, timelocked by `change_delay_ms` like any client, **with no
  client proof**: there is no outside client to prove, and the shape rule already ties it to the scope.
- `remove_client` switches passkeys off for the app at once. Passkey users then reach their wallets through Passport
  Home (the exit client) and through a linked backup.
- `("passkey", …)` can never be a shared client or a console audience.

## Contract changes (`contracts/hana-signer`)

| Area | Change |
|---|---|
| `webauthn.rs` (new) | The proof's parsing, the challenge, checks 2 to 8 above, the identity rule |
| `issuers.rs` | `verify_token` dispatches the third form to `webauthn.rs` where the caller allows it. `set_issuer("passkey", …)` is refused, and the token branches assert the provider isn't `passkey`: **no token of any issuer can ever claim a passkey identity** |
| `sessions.rs` | `open_session` accepts a passkey proof, refuses a `link_jwt` with it, records the passkey; the two session methods become payable so a passkey proof's caller covers the storage it adds (sponsors pay nothing, as the link methods already work; a token sign-in is charged nothing, as today, and any deposit comes back) |
| `links.rs` | The three link methods accept a passkey proof for either party and record the passkey. No rule changes: one sign-in per kind, the 24-hour wait, who may cancel or unlink |
| `registry.rs` | `assert_client_shape` covers `passkey`; `AddClient` for `passkey` takes no proof; the "known provider" checks accept `passkey` once a passkey domain is in force |
| `exit.rs`, `lib.rs` | `("passkey", "hana-home")` may be an exit client; never a shared client or a console audience |
| New state (v5) | `passkey_origins` and `pending_passkey_origins` (the pairs), `passkeys: LookupMap<[u8; 32], PasskeyRecord>` under a new storage key appended to `StorageKey` |
| New methods | `set_passkey_origins` (owner), `get_passkey_config` (view), `get_passkey(cred)` (view) |
| Events | `passkey_origins_set`; `passkey_recorded {cred, alg}` at a passkey's first use (no `sub`, as `links.rs` requires) |
| `migrate.rs` | v4 → v5: every v4 field kept, the new ones empty; refuses to run if an issuer named `passkey` exists. No session, account or path is touched |
| Toolchain | near-sdk raised from 5.24.0 to at least 5.29.0 (the first with `env::p256_verify`; Rust 1.93) or to the current 5.31.0 (Rust 1.95) [documented], and `rust-toolchain.toml` with it; or the host function declared by hand ([open decision 6](#open-decisions-for-the-tech-lead)) |

No new crate is needed in the wasm: JSON and base64 are already linked, and neither signature check adds code beyond
a host call and the existing RSA function.

## Gas, storage and size

| Item | Figure | Status |
|---|---|---|
| `p256_verify` | 1.3 TGas base + 13 Mgas per message byte, on testnet (protocol 89) and mainnet (protocol 88). Switched on at protocol 85 (testnet with nearcore 2.13.0-rc.1, mainnet with 2.13.0); NEP-635 itself is still marked Draft | the cost measured (RPC, 2026-12-04); the history documented |
| A call's gas limit | 1,000 TGas (`max_gas_burnt`), both networks | measured |
| SHA-256 | 4.5 Ggas base + 24 Mgas per byte | measured |
| One RS256 check in the contract | ≈ 17–18 TGas at 2048 bits, ≈ 67 TGas at 4096 | measured in the sandbox (`contract-interface.md` "Gas of the email login calls") |
| A Google login today (`create_session_and_derive`) | ≈ 20.5 TGas in the signer's receipt, 22–23 in all, plus 20 forwarded to the MPC | measured in the sandbox (same doc) |
| An ES256 passkey login | ≈ 5–9 TGas in the signer's receipt (today's receipt without its 17–18 TGas RSA check, plus the host call, three hashes, a 300-byte JSON parse and the record read), plus 20 forwarded to the MPC | estimate; to confirm in the sandbox |
| An RS256 passkey login | about a Google login at 2048 bits; ≈ 70 TGas in the signer's receipt at 4096 | estimate; to confirm |
| Gas the API attaches | 150 TGas, unchanged (250 for the link methods) | code: `apps/api/src/gas.ts` |
| P-256 in wasm, if there were no host function | ≈ 46 TGas per check; roughly 100–200 KB of wasm | the gas documented (NEP-635's own benchmark, not ours); the size an estimate. Not needed |
| The passkey record | ES256 ≈ 110 bytes ≈ 0.0011 NEAR; RS256-2048 ≈ 340 bytes ≈ 0.0034 NEAR; once per passkey, never deleted | estimate, at the measured 10^19 yocto per byte |
| Contract size | 624 KB at v4 (`contract-interface.md`); +10–25 KB for the new module | the first measured, the second an estimate |
| Contract size limit | 4 MiB (`max_contract_size`), both networks | measured |

**Who pays.** Gas: the relayer, as for every sign-in today, billed to the partner through the usage ledger as today.
Someone calling the contract directly pays their own. Storage of the passkey record and of `opened`: the contract for
a sponsored caller (the relayer); a direct caller attaches the deposit. That keeps direct callers from growing the
contract's storage for free, which matters more here than for tokens because passkey identities cost nothing to make
([Threat model](#threat-model) row 12). `mainnet-readiness.md` row 4.25 (the signer's minimum balance) must count the
passkey record.

## Domains and pages

**Where the passkey prompt runs.** Only in Journear's sign-in window and Passport Home: top-level windows on
`authOrigin` [code: `packages/web/src/auth`]. In a top-level window the passkey domain is simply the page's own host;
no frame permission and no related-origins file is involved.

**The passkey domain is the auth origin's exact host.** `rp_id = host(authOrigin)`, in every environment. That host
serves only the auth pages (one thin Worker per origin, D66), and nothing is ever hosted on a name under it.

- **Why the exact host and not `hanawallet.io`** (D964 item 6): a page may use its own host or any parent of it as a
  passkey domain, down to the registrable domain [documented]. A passkey made for `hanawallet.io` could be asked for
  by every site under it. A passkey made for `passport-staging.hanawallet.io` can be asked for only by that host and
  names under it; a sibling such as `app.hanawallet.io` cannot. Names under it stay a risk if anyone can create
  them, which is why the contract also checks the exact address (step 5): a page at
  `x.passport-staging.hanawallet.io` gets a signature the contract refuses.
- **The vault can't use the passkey.** Outside dev environments the vault is on another registrable domain (D38,
  enforced by the manifest schema), so the browser refuses it the passkey domain; the contract's address check
  refuses it again; and the vault frame is given no WebAuthn permission.
- **sandbox-dev today** is on `workers.dev`, where its auth and vault Workers are siblings under one account's
  subdomain (`workers.dev` is on the Public Suffix List, so that subdomain is the registrable domain [documented]).
  Its passkey domain must be the auth Worker's full host name, never the account's subdomain, for the same reason as
  above.

**Which environment sits on `passport-staging.hanawallet.io`** ([open decision 2](#open-decisions-for-the-tech-lead)).
No staging environment exists. Recommended: the build and its automated tests run on sandbox-dev with a throwaway
passkey domain (its auth Worker's host), which needs no DNS; and when testnet moves to company accounts on Custom
Domains (decided, not done: D404, readiness row 4.21), **the testnet environment's `authOrigin` becomes
`https://passport-staging.hanawallet.io`**. Partners then test on the staging domain, and the shape matches
production: the address users see in the sign-in window is the passkey domain. Moving an `authOrigin` means adding
the new address to every Google client's allowed redirects (`architecture.md` "Key derivation": "`authOrigin` still
breaks own-client redirect registrations if changed") and makes sandbox-dev's throwaway passkeys useless, which is
expected.

**What must be served from the passkey domain:**

- the auth pages, over HTTPS, with their current CSP (WebAuthn isn't governed by CSP);
- **nothing at `/.well-known/webauthn`** (a 404): that file would let other domains use the passkeys. It is added
  only by a decision to use related origins;
- later, for native apps (`native-apps-spec.md`): `/.well-known/apple-app-site-association` and
  `/.well-known/assetlinks.json`, which tie the apps to the passkey domain.

**Related origins** (a file on the passkey domain listing other sites that may use its passkeys; 5 labels in
practice; Chrome and Edge 128, Safari 18, Firefox 152 and later [documented]) are **not used**. They would matter if
Passport Home moved to another domain or the auth domain ever changed. Both would also need the contract's address
list changed, and the shape rule above makes that an upgrade on purpose.

**Partner pages never see the passkey.** A partner page gets what it gets today: addresses and signatures the user
approved. It can open the sign-in window (in a click), and that is all. Five related-origin labels could never cover
partner sites anyway.

**Frames.** WebAuthn in a cross-origin frame needs the embedding page to grant `publickey-credentials-get` (and
`-create`); the default is the page itself only [documented]. Nothing grants it: the SDK sets no `allow` on the vault
frame [code]. The build adds explicit headers: `Permissions-Policy: publickey-credentials-get=(self),
publickey-credentials-create=(self)` on the auth pages and both set to `()` on the vault page. The contract's
`crossOrigin` check refuses a signature made in any frame, whatever a browser allows.

**Popups and clicks.** The sign-in window still opens only in the user's click (D959, SDK 0.5.2); a call outside a
click gets the launcher, unchanged. Inside the window, a passkey prompt starts from a click on a button in that
window; sign-up's second prompt follows the first without another click where the browser allows it
([Flows](#flows) step 4). The window's "lost its link to the app" page (D959) is unchanged.

**What the user sees.** The system's passkey sheet names the passkey domain ("Sign in to
passport-staging.hanawallet.io"). Production's domain is therefore a brand choice as well as a security one.

**Key export.** The export window does its own fresh sign-in today; for a passkey user that sign-in is the passkey.

## Linking and recovery

### What works and what is added

| Case | Today | With this spec |
|---|---|---|
| Passkey is the wallet's first sign-in; email or Google added as backup | Not possible: `link_identity` takes tokens only | `link_identity` with the passkey's proof as the account side (link nonce `link_account`) and the backup's token as the new side. The backup must have no wallet in this app. Pending `change_delay_ms` (24 h in production), then active |
| Email or Google is the wallet's first sign-in; a passkey added | Not possible | `link_identity` with the token as the account side and the passkey's proof as the new side (`link_new`). The passkey must have no wallet in this app. Same wait |
| Cancel a waiting link; remove an active one | Tokens only | Either party may be a passkey (`link_change`) |
| Automatic linking | Email and Google, by matching addresses | Never for a passkey: it has no address to match |
| Two passkeys in one account | Not possible | Refused by the existing one-per-kind rule: this **is** "one passkey per account" |

The account model itself needs no change [code: `links.rs`]: an account stores its root's `(provider, sub)` and each
member's kind; nothing assumes a token.

### The backup prompt

After a sign-up that made a new wallet (this passkey had none in this app), the sign-in window shows a prompt the
user can skip (D964 item 9). In plain words, to be approved by the Tech Lead: if you lose this passkey, nobody can get
this wallet back, not even us; add your email or Google as a second way in. Then:

1. the user signs in with the backup (an email code or Google) for the `link_new` nonce;
2. the passkey signs the `link_account` nonce (one more prompt);
3. the API relays `link_identity`; the window says the date and time the backup starts working.

Limits to state honestly in the window:

- **It starts working after 24 hours** in production (`change_delay_ms`; sandbox-dev's is one minute). Until then a
  lost passkey still means a lost wallet. The wait is the existing protection against someone with brief access
  adding their own sign-in ([open decision 4](#open-decisions-for-the-tech-lead)).
- **It is per app.** An account lives in one scope. A user with passkey wallets in three apps adds a backup in each.
- **An email or Google account that already has a wallet in this app can't be the backup**
  (`Sign-in method already has a wallet`). The window says to pick another, or to keep using that one.
- A skipped prompt comes back at later sign-ins until a backup exists or the user says not to ask again in this
  browser; Passport Home's "Ways to sign in" shows a wallet with no backup.

### The takeover notice (D961, D962)

The member's notice protects whoever holds a **member** sign-in from landing in a wallet someone else controls. It
applies to passkey links without a new rule:

- **A passkey that is a member** (added to a Google or email wallet): at its sign-in the vault reads the member view
  on both RPC providers and the window asks before the wallet opens, with "this passkey" in the member's place.
- **An email or Google member of a passkey wallet:** the same notice, naming the other sign-in by its kind only:
  "a passkey".
- The link's id (`linkId`), the "That was me" memory, the refusal when the views disagree (D962) and "no time limit"
  (D961) are unchanged: they depend on identity keys and `effective_at_ms`, not on the kind of sign-in.
- The automatic-link variant of the notice never applies to a passkey.
- The wallet's own sign-in keeps its banners (D259, D875): a passkey root sees "a sign-in method was added" with
  Cancel or Remove.

The realistic misuse the notice covers: someone makes a wallet with their own passkey, links a victim's email to it
after reading that mailbox once, and waits for the victim to sign in with email and deposit. The victim gets the
notice before the wallet opens.

### A lost passkey

| Situation | What happens |
|---|---|
| A synced passkey, the device is lost | The passkey is still in the user's passkey provider. A new device signs in as usual |
| The passkey is gone, a backup is active | The backup opens the same wallet. The lost passkey stays the wallet's first sign-in and can't be removed |
| The passkey is gone, a backup is still waiting | The backup starts working when its wait ends; nothing else is needed |
| The passkey is gone, no backup | **The wallet can't be opened again by anyone**: not Journear, not the partner, not the MPC network. Only a key the user exported earlier still works |
| The passkey was stolen (a thief can pass its Face ID or PIN) | The thief can open the wallet, and the backup can't evict the wallet's first sign-in. The user moves the money to another wallet. The same is true of a Google root today |

**Device-bound and synced passkeys.** The authenticator's flags say whether a passkey can be synced (BE) and is
(BS). A device-bound one (a security key; Windows Hello, which keeps its passkeys on the device [documented]) is
lost with its device. The window reads
the flags at sign-up and words the backup prompt more strongly for a device-bound passkey; it stays skippable (D964).
The contract stores neither flag.

### A second passkey later

"One passkey per account" means: a wallet in an app has at most one passkey among its sign-ins. A second passkey used
in the same app is a different identity and opens a different, empty wallet. The window can't prevent that (it can't
know who the person is before they sign in), so **Create a passkey** says clearly that it makes a new wallet.

Allowing more later moves no address: the contract's one-per-kind rule (`assert_room`) is relaxed for `passkey`, and
a second passkey joins as a member, opening the wallet's existing path. Its own `sub` follows the same identity rule.
Nothing needs to be reserved now. It is a contract upgrade, to be audited as one.

## Threat model

| # | Threat | Outcome |
|---|---|---|
| 1 | **Phishing**: a look-alike site asks for the passkey | The browser gives a passkey only to its own domain. A signature made anywhere else carries another domain and address; the contract refuses both. Unlike an emailed code, there is nothing the user can be talked into typing |
| 2 | **A malicious partner page** (or a script on it) | It can open the sign-in window, which names the app and the page that asked, as today. It never receives the passkey's signature, can't choose the challenge, and a session it triggers is for its own app's scope. It can make prompts appear; a user who approves one signs in to that app, nothing more |
| 3 | **A malicious or compromised Journear API or relayer** | Can refuse or delay; can see proofs it relays. Can't use one: the proof is bound to a session key only the vault holds. Can't make one: there is no Journear signing key for passkeys. Can record a wrong key under a new passkey's id before its first sign-in (a failed sign-up, retried with a new passkey) |
| 4 | **A malicious sign-in page** (Journear's own pages replaced: the page-serving trust root, as today) | Can ask a user who is signing in to sign a challenge for the attacker's session, and so open that user's wallet. It needs the user's live prompt each time: it can't open wallets of users who don't come, which a forged email-issuer key can. Still a trust root; the page rules in [What the passkey signs](#what-the-passkey-signs) and the small auth bundle are the mitigations |
| 5 | **Whoever controls the passkey domain's DNS** (or can get a certificate for it) | Can serve row 4's page on the exact address. For staging: the colleague's DNS account (testnet money). For production: the domain's registrar and DNS accounts become trust roots, to be held like the contract's owner keys (registrar lock, two people, CAA records, alerts on changes) |
| 6 | **A name under the passkey domain is taken over** | The browser would let that page use the passkeys. The contract refuses its signatures (the address isn't on the list). Nothing should ever be hosted under the passkey domain all the same |
| 7 | **A sibling name** (`other.hanawallet.io`) | Can't use the passkey domain at all: it isn't that host or under it |
| 8 | **A lying RPC** | A wrong key for a passkey's id: the window's own signature check fails, no transaction is sent. A wrong path: the existing rules (a member's path confirmed on both providers, D263; a view that disagrees refuses the sign-in, D962). A wrong registry answer: a refused sign-in. Never another user's wallet |
| 9 | **Replay** in another app, deployment or environment | The challenge commits to the signer account, the scope and `aud`; staging and production have different passkey domains and contracts. A replay in the same place meets a session key already in use, or an epoch that has moved, or the proof's end time |
| 10 | **A watcher of the chain** | Sees proofs and public keys. Can't use a proof (no session key). Can link one passkey's wallets across apps (row 14) |
| 11 | **The contract's owner** (the council) | As today: an upgrade is total control, after 72 hours in public on mainnet. New: a passkey address is added after the same wait; a removal is immediate and only locks passkeys out. A token issuer named `passkey` can't be created at all |
| 12 | **Fake sign-ups at no cost** | With no attestation, a script can mint passkey identities without limit. No wallet is at risk. Costs fall on the relayer's gas, a partner's usage count, the MPC's work and the contract's storage. Brakes: the API's existing per-IP and per-app limits plus a new limit on first-time passkey identities per app and per IP, with an alarm; direct callers pay their own gas and storage; a partner can switch passkeys off at once (`remove_client`). To be accepted as a known property, or countered further ([open decision 8](#open-decisions-for-the-tech-lead)) |
| 13 | **"User verified" turned off** | A page or server can't skip it: the contract requires the flag inside the signed statement. An authenticator that lies about it holds the key anyway; only its own user is exposed. **Attestation: none** (recommended). It would only name the authenticator's make; synced passkeys give none; requiring it would lock most users out and put certificate chains in the contract |
| 14 | **Privacy** | A passkey's `sub` and public key are the same in every app and are public in transactions, so one person's wallets in different apps can be tied together by anyone reading the chain. The same is true of a Google `sub` today. No name, email or device detail is ever on chain or known to Journear; a passkey-only user has no email for a partner to ask for |
| 15 | **Parser differences** | The vault, the API and the contract each parse the two statements. They must refuse the same inputs; shared test vectors hold them together. Where they differ, the contract decides and the others only fail early. Password-manager extensions build the browser's statement themselves and may order it differently, which is why the contract parses JSON rather than matching a fixed prefix [to confirm with real devices] |
| 16 | **A passkey prompt reused for another purpose** | Each purpose's challenge starts with its own domain string, and no page signs bytes it didn't build. A future "confirm" prompt can't be turned into a sign-in |
| 17 | **Signature tricks**: high-S, a huge RSA exponent, a weak RSA key | High-S: accepted, harmless (nothing is keyed by signature bytes). Exponent fixed at 65537; modulus 2048–4096 bits. A user who registers a weak key exposes only themselves |
| 18 | **A second wallet by mistake** | A user who presses "Create a passkey" on a device where their passkey isn't present gets a new, empty wallet. Wording is the only defence; the old wallet is untouched |

## What changes where

| Where | What |
|---|---|
| Contract | [Contract changes](#contract-changes-contractshana-signer): `webauthn.rs`, the funnel, sessions, links, registry, exit, state v5, `migrate` |
| `packages/core` | The challenge and identity-rule builders (`layouts.ts`), the proof type, a verifier used by the vault, the API and tests (P-256 and RSA through WebCrypto), DER → raw signature, SPKI → identity-rule key, the shared vectors; the provider type gains `passkey` |
| Auth pages (`packages/web/src/auth`) | The chooser's passkey buttons, the create and sign-in steps, the key lookup (cache, then `get_passkey` on both RPCs), the backup prompt, the notice's and banners' "passkey" wording, Home's sign-in and "Ways to sign in"; `Permissions-Policy` headers (`apps/api/src/pages`) |
| Vault (`packages/web/src/vault`) | The proof's own verification, `loginPath` / `isOwnLoginPath` for `passkey`, the registry check for the passkey client, link tasks with a passkey as either party; no WebAuthn call ever |
| SDK | `hana.login({method: 'passkey'})`, `hana.linkAccount({method: 'passkey'})`, `passkey` in `loginMethods`; a minor version with release notes |
| API (`apps/api`) | `/v1/login`, `/v1/link*`, Home's identity gate and Home's login accept and verify a passkey proof before relaying; `login_methods` gains `passkey` (a migration); the first-time-identity limit; gas table; usage events unchanged in shape; the wallet directory and the identity token's account kinds carry `passkey` |
| Email issuer | Nothing. It never sees a passkey |
| Console and admin | An app's "Passkeys" switch (the `AddClient` owner action without a proof, the timelock shown; off is immediate); the Users screens show the kind `passkey` |
| Watchdog | Pins for the passkey domains and addresses; alerts on `passkey_origins_set` and on a list that differs from the pins |
| Manifest and scripts | `passkey: {rpId, origins}` in `envs/<env>.json` with schema rules (the host equals `authOrigin`'s outside dev envs; no `localhost` outside `local*`); `deploy-contract` sets the list; the admin CLI |
| Docs | [Docs to update when built](#docs-to-update-when-built) |

**Address freeze:** nothing here touches an existing address or the freeze's inputs. The identity rule joins the list
of things frozen at the address freeze, or from the first real passkey wallet if that comes first
(`architecture.md` "Key derivation").

## Tests

- **Shared vectors** (`passkey-v1.json`): identity rule and challenge for ES256 and RS256, generated independently in
  Rust and TypeScript, pinned by hash. Real signatures captured once from each authenticator family (Apple, Google,
  Windows Hello, a security key, two password managers) as fixed fixtures.
- **Contract unit (`tests.rs`)**: every check above, each with a failing case (wrong type, challenge, address,
  domain hash, missing UP, missing UV, BS without BE, `crossOrigin: true`, an expired or far-future proof, a 32- or
  34-byte key, a DER signature, an RSA exponent other than 65537, a short modulus, an oversized proof, a repeated
  field); a token claiming provider `passkey` is refused; `set_issuer("passkey")` is refused; the record's
  first-writer rule; the client shape; `AddClient` without a proof only for `passkey`; exit; pause; every place that
  must refuse a passkey proof.
- **Links**: a passkey root with an email and a Google member; the reverse; cancel and unlink by each party; two
  passkeys refused; a backup that has a wallet refused; a passkey session carrying a `link_jwt` refused.
- **Sandbox (`contracts/integration-tests`)**: the real `p256_verify` host call (whether the unit-test VM has it
  is to confirm); gas of each call with a test that fails above a budget; storage per record; the v4 → v5 upgrade with
  live sessions and accounts; a full login against the mock MPC.
- **API and web unit (vitest)**: verify-before-relay for each refusal; the page and vault logic with a software
  authenticator.
- **Playwright**: Chromium with the DevTools virtual authenticator (user verification on and off, resident keys;
  Chromium only [documented]): sign-up, sign-in, a second browser profile standing in for a new device, the backup
  prompt, both directions of linking, the notice, Home. For WebKit and Firefox: Playwright's own fake authenticator
  (`context.credentials`, P-256 keys) if it works there [to confirm], else an injected software authenticator;
  either tests our code but not the browser's. RS256 in a browser test is to confirm; the contract, core and API
  tests cover it with fixed vectors regardless.
- **By hand, on the staging domain, before any freeze**: iPhone and Mac (iCloud Keychain), Android (Google Password
  Manager), Windows Hello, a security key with a PIN, 1Password, Bitwarden, and the QR flow from a phone to a
  laptop. This is the one part no automation covers, and it needs people and devices.

## Audit scope

Rough added source lines, tests not counted [estimate], against D960's tiers (core 16,748, should 26,836):

| Tier | Added | What |
|---|---|---|
| Core (must) | ≈ 0.9–1.4k | Contract ≈ 0.6–0.9k (new module ≈ 300; changes across the funnel, sessions, links, registry, exit, config and `migrate` ≈ 300–600) and `packages/core`'s builders and verifier ≈ 0.3–0.5k |
| Should | ≈ 0.8–1.3k | The vault's and auth pages' passkey paths, the API's verification and limits |
| Optional | ≈ 0.5–1k | Console, admin, watchdog, scripts |

The contract today is about 4.5k source lines without tests [code], so passkeys add roughly 15–20% to it and touch
its most sensitive function (`verify_token`) and the link methods. A reviewer of the change must re-read those, not
only the new file.

## Build plan and timeline

### Pieces

Each is a reviewable PR (or a few), in dependency order. Days are working days of build and review at this repo's
recent pace [estimate].

| # | Piece | Needs | Days |
|---|---|---|---|
| 0 | This spec approved; open decisions 1 to 6 answered; DNS hand-over started | nothing | calendar, the Tech Lead |
| 1 | Toolchain: near-sdk and Rust raised (or the host import), every contract test and gas figure re-run, a sandbox test that calls `p256_verify` | 0 | 2–3 |
| 2 | Contract: `webauthn.rs`, the identity rule, vectors | 1 | 4–6 |
| 3 | Contract: the funnel, sessions, registry, exit, links, the record, the address list and its governance, `migrate` v5, events, gas tests | 2 | 6–8 |
| 4 | `packages/core`: builders, verifier, shared vectors | 0 (beside 2 and 3) | 3–4 |
| 5 | API: verification, routes, the migration, limits | 3, 4 | 4–6 |
| 6 | Web: sign-in window, vault, SDK, Home, notices | 4 (beside 5) | 8–10 |
| 7 | Console, admin, watchdog, manifest, scripts | 3 (beside 5 and 6) | 4–5 |
| 8 | End-to-end tests, the device round by hand, two internal security reviews with fixes, reference docs | 5, 6, 7 | 8–10 |
| 9 | Testnet: the governed upgrade, the staging domain live, partners trying it, fixes | 8, DNS | 5–10 elapsed |

The longest chain is 1 → 2 → 3 → 6 → 8 → 9: **33 to 47 working days, about 7 to 10 weeks.** Two things in it can't
be hurried by more hands: the device round (people and hardware) and the testnet period (real use finding what tests
didn't). For comparison, email login reached sandbox-dev five days after its spec was confirmed, and its linking was
still being corrected five weeks later (D961, D962, 2026-12-03). A sign-in method is quick to stand up and slow to
get right.

Started on 2026-12-08 and allowing for the year-end break, **a commit worth freezing for an audit exists between
about 2027-02-01 and 2027-02-19**, later if the decisions or the DNS wait.

### Two variants for the audit

The audit's dates aren't firm; the Tech Lead said on 2026-12-04 that it may come within 3 to 4 weeks (whether that is
the audit starting or the firm being chosen was still being asked).

**Variant 1: passkeys inside the first audit** (D964's intention).

- What must be true: the code freeze is no earlier than about **2027-02-15**; decisions 1 to 6 answered by
  mid-December; the staging DNS live by early January; the toolchain step done first, because it changes the build
  of the whole contract.
- Cost: if the firm could start in late December or January, the audit waits 6 to 9 weeks for passkeys. Freezing
  earlier would mean auditing code that hasn't had its device round or its testnet period, which this spec advises
  against for the function every sign-in passes through.
- Gain: one engagement, one report, and the audited contract is the one that goes to mainnet.

**Variant 2: the first audit covers today's system; passkeys get a follow-up review of the change before mainnet.**

- The first audit freezes the system as it is (contract v4) as soon as the firm is ready. Passkeys are built beside
  it on their own branch and deployed to testnet. Before mainnet, the firm reviews the change from the audited commit
  to the passkey one: the contract's v4 → v5 difference and the key-handling code above ([Audit scope](#audit-scope)).
- Cost: a second, smaller engagement and its fee (unknown; to be asked for as a separate line in the quote now);
  the first audit's fixes will land in code passkeys also touch, so the passkey branch is rebased onto them; the
  change is not small for a reviewer, since it touches `verify_token` and the link methods; mainnet waits for both
  reviews.
- Gain: the first audit isn't held up; passkeys are reviewed on top of an audited, fixed base, by a reviewer who
  already knows the contract; the firm can read this spec during the first audit and object to the design before
  it is built in full.

**Recommendation.** Decide by the audit's real start date:

- **If the firm starts before mid-February 2027: Variant 2.** This departs from D964's intention ("part of the
  mainnet launch and inside the audit") in one respect only: passkeys are still part of the mainnet launch and still
  audited before it, but in a second review. D964 item 11's point, that what is tested on testnet is what ships,
  holds in both variants.
- **If the firm can't start before mid-February anyway: Variant 1**, at no cost.
- Either way: tell the firm now that a passkey change is coming, send them this spec, and ask for both prices.

## What the Tech Lead and their colleague do

The Tech Lead:

1. Answers the [open decisions](#open-decisions-for-the-tech-lead), 1 to 6 before the build starts.
2. Approves the identity rule as final (decision 3): it can't be changed after the first real passkey wallet.
3. Sends [Appendix A](#appendix-a-dns-hand-over-note) to the colleague who holds `hanawallet.io`'s DNS, and tells the
   build which variant applies.
4. Approves every user-facing sentence from screenshots, as for the link notice (D961).
5. Provides or borrows the devices for the round by hand (an iPhone, an Android phone, a Windows PC with Hello, a
   security key) and runs it with the build.
6. Asks the audit firm for the two prices and the start date.
7. Before mainnet: chooses production's passkey domain (decision 9) and how its registrar and DNS are held.

The colleague: the DNS change in Appendix A, once; after that, tells the Tech Lead before any change to that name,
to the zone's name servers or to its CAA records, and keeps two-step sign-in on the DNS account.

## Open decisions for the Tech Lead

1. **Passkeys inside the first audit, or a follow-up review of the change?** Recommended: by the start date, as
   above; a follow-up review if the audit starts before mid-February 2027. Cost to change later: scheduling and a
   second fee, no code.
2. **Which environment sits on `passport-staging.hanawallet.io`?** Recommended: build on sandbox-dev with a throwaway
   passkey domain; make the staging domain the testnet environment's `authOrigin` when testnet moves to Custom
   Domains. Alternative: a new staging environment. Not recommended: only the passkey step on that domain, with the
   rest of the sign-in window elsewhere (two addresses in one sign-in, and unlike production). Cost to change later:
   testnet users make new passkeys; Google redirect addresses are re-registered.
3. **The identity rule as written, final?** Recommended: yes, with hex text and no prefix. Cost to change later:
   free until the first real passkey wallet; impossible after (every passkey address would move).
4. **Does a backup added at sign-up wait 24 hours like every other link, or work at once?** Recommended: wait, in
   this version: no new contract rule, and the wait is the existing protection. The cost is that a passkey lost in
   the first day loses the wallet. Working at once would be a new rule ("a link made in the transaction that first
   opens the wallet is active now"), reasonable but new audit surface. Cost to change later: an address-neutral
   contract upgrade.
5. **The passkey's public key recorded on chain?** Recommended: yes (about 0.001 NEAR per passkey, paid by the
   contract for relayed sign-ins). The alternative, a directory on Journear's server, makes a new device's sign-in
   depend on that server. Cost to change later: adding the record later would need a backfill of every passkey from
   transaction history.
6. **Raise the contract's SDK and Rust toolchain, or declare the host function by hand?** Recommended: raise them, as
   the first piece, on its own, with every test and gas figure re-run; fall back to the hand-written declaration
   (about 20 lines of `unsafe`, and unit tests that can't call the real function) if the upgrade proves troublesome.
   Cost to change later: small before the audit's freeze; a re-review after it.
7. **A passkey confirmation before key exports and large approvals** (D964's open point)? Recommended: not in this
   build. An export already does a fresh sign-in, which for a passkey user is the passkey. A confirmation checked
   only by Journear's pages is not a security boundary (the contract is public; the pages can be bypassed), so it
   must be worded as a confirmation, never as protection. If wanted later for Google and email users, it needs a
   linked passkey and its own challenge domain. Cost to change later: none; pages only.
8. **Fake sign-ups** (threat 12): accept as a known property with rate limits and an alarm, or add a stronger
   brake? Recommended: accept with limits for testnet and review real numbers before mainnet. Cost to change later:
   API only.
9. **Production's passkey domain** (left open on purpose, D964 item 7). Recommended: the production auth origin's
   exact host; a name used for nothing else, with nothing ever under it; chosen together with D38's auth domain;
   registrar lock and two people on the DNS. Needed before the mainnet contract is configured, not before the audit.
   Cost to change later: it can't be changed once a real passkey exists.

## To confirm

Each is checked before or during the piece named; none changes the design's shape.

| # | What | When |
|---|---|---|
| 1 | `p256_verify` behaves in a sandbox as documented: 64-byte `r‖s`, a 32-byte prehash it doesn't hash, a 33-byte compressed key, false for a bad point, an abort on a wrong length, high-S accepted | Piece 1 |
| 2 | Whether the unit-test VM of the chosen near-sdk implements `p256_verify`, and what the SDK and Rust upgrade changes in the wasm's size and every measured gas figure | Piece 1 |
| 3 | Gas of each passkey call, storage per record, wasm size | Piece 3, sandbox |
| 4 | The browser's statement as real browsers and password-manager extensions write it (field order, `crossOrigin` present) | Pieces 2 and 8, real devices |
| 5 | Sign-up's second prompt follows the first with no extra click on every target browser | Piece 8 |
| 6 | Cross-origin frame support per browser (it only matters as a thing to keep switched off) | Piece 6 |
| 7 | Windows Hello's RSA key size and exponent (expected 2048 bits, 65537); Apple's and Google's providers being ES256 only | Piece 8 |
| 8 | Playwright: `context.credentials` on WebKit and Firefox; RS256 credentials in the Chromium virtual authenticator | Piece 8 |
| 9 | The auth page Worker has no binding to another Worker (it matters only for Appendix A's option 1a) | Before the DNS note is acted on |
| 10 | Cloudflare roles available to an invited member on a free plan; that Custom Domains carry no charge | The same |
| 11 | The audit firm's start date and its price for a follow-up review of the change | Now |

## Docs to update when built

`architecture.md` (components, the login flow, "Key derivation"'s table, data stores), `security.md` (trust roots,
parties, "What a compromise gives", the on-chain invariants, the browser section), `contract-interface.md` (the
proof, the challenge, the new methods, events, gas), `api.md`, `integration.md` and `partner-start-here.md` (the
method, what a passkey-only user lacks: an email), `platform-guide.md`, `operations.md` (the passkey domain, the
owner calls, the deploy order), `playbooks.md` (a passkey domain incident), `governance-spec.md`'s summary tables,
`mainnet-readiness.md` (the production passkey domain, row 4.25's storage, the audit rows), `roadmap.md`,
`envs/README.md`, `docs/README.md`, and `decisions.md` for each decision above as it is made.

## Sources

Code, all on `origin/next` @ `437a6ecf`: `contracts/hana-signer/src/{lib.rs, issuers.rs, oidc.rs, sessions.rs,
links.rs, registry.rs, exit.rs, migrate.rs}`, `Cargo.toml`, `Cargo.lock`, `rust-toolchain.toml`;
`packages/web/src/auth/login-page.ts`, `packages/web/src/vault/login.ts`; `envs/sandbox-dev.json`. Docs:
`architecture.md` ("Components", "Login, one transaction", "Explicit links", "Key derivation", "Environments and
manifests"), `security.md` ("Trust roots", "Parties", "What a compromise gives"), `contract-interface.md` (gas),
`email-login-spec.md` ("The four cases", "Explicit linking"), `mainnet-readiness.md` (rows 4.14, 4.21, 4.25),
`decisions.md` (D38, D66, D119, D124, D137, D259, D263, D404, D468, D482, D875, D959 to D962; D964 on
`docs/catchup-1204`).

Outside:

- W3C Web Authentication Level 3: https://www.w3.org/TR/webauthn-3/
- NEAR protocol configuration, read from the public RPC of each network (`EXPERIMENTAL_protocol_config`, final
  block) on 2026-12-04: `p256_verify_base` 1.3 TGas, `p256_verify_byte` 13 Mgas, `sha256_base` 4.54 Ggas,
  `max_gas_burnt` 1,000 TGas, `max_contract_size` 4,194,304 bytes, `storage_amount_per_byte` 10^19 yocto; testnet
  protocol version 89, mainnet 88.
- NEP-635 (the P-256 host function; status Draft; the ≈ 46 TGas wasm benchmark):
  https://github.com/near/NEPs/blob/master/neps/nep-0635.md ; near-sdk `env::p256_verify`:
  https://docs.rs/near-sdk/latest/near_sdk/env/fn.p256_verify.html ; the raw import:
  https://github.com/near/near-sdk-rs/blob/master/near-sys/src/lib.rs ; the node's behaviour on bad input and high-S:
  https://github.com/near/nearcore/blob/master/runtime/near-vm-runner/src/logic/host.rs ; versions:
  https://github.com/near/near-sdk-rs/blob/master/CHANGELOG.md ; protocol 85:
  https://github.com/near/nearcore/commit/beebacaba7 , https://github.com/near/nearcore/releases/tag/2.13.0
- NEAR Intents' WebAuthn check: https://github.com/near/intents/tree/main/crates/signatures/webauthn
- WebAuthn sections used: `#clientdatajson-serialization`, `#sctn-verifying-assertion`, `#sctn-authenticator-data`,
  `#sctn-public-key-easy`, `#sctn-signature-attestation-types`, `#sctn-related-origins`, `#sctn-permissions-policy`,
  `#sctn-signal-methods`
- Key recovery: SEC 1 v2 §4.1.6, https://www.secg.org/sec1-v2.pdf
- The Public Suffix List (`workers.dev`): https://publicsuffix.org/list/public_suffix_list.dat
- WebKit's removal of its user-gesture rule: https://bugs.webkit.org/show_bug.cgi?id=264444
- Browser and provider support: https://passkeys.dev/device-support/ ; Windows passkeys:
  https://learn.microsoft.com/en-us/windows/security/identity-protection/passkeys/
- Playwright and the DevTools virtual authenticator: https://playwright.dev/docs/api/class-browsercontext ,
  https://github.com/ChromeDevTools/devtools-protocol/blob/master/pdl/domains/WebAuthn.pdl
- Cloudflare (read 2026-12-04): Workers Custom Domains
  https://developers.cloudflare.com/workers/configuration/routing/custom-domains/ ; subdomain setup
  https://developers.cloudflare.com/dns/zone-setups/subdomain-setup/ ; partial setup
  https://developers.cloudflare.com/dns/zone-setups/partial-setup/ ; Cloudflare for SaaS plans
  https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/plans/ , enabling it
  https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/start/enable/ , a Worker as the
  fallback origin
  https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/start/advanced-settings/worker-as-origin/ ,
  when the customer's zone is also on Cloudflare
  https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/saas-customers/how-it-works/ ;
  certificate authorities https://developers.cloudflare.com/ssl/reference/certificate-authorities/ ; Workers limits
  https://developers.cloudflare.com/workers/platform/limits/ ; members
  https://developers.cloudflare.com/fundamentals/manage-members/
- The feasibility study of 2026-12-03 (kept outside the repository) for the platform survey and the comparison of
  options.

## Appendix A: DNS hand-over note

To send as written, after filling the values in angle brackets. One of the two variants applies, depending on where
`hanawallet.io`'s DNS is hosted.

---

**Subject: one DNS name for Journear Passport's test environment: `passport-staging.hanawallet.io`**

We are adding passkey sign-in (Face ID, fingerprint or device PIN) to Journear Passport. A passkey is tied for good
to the web address it was made on. For our **test environment** (NEAR testnet, test money only) that address is
`passport-staging.hanawallet.io`. You hold the DNS for `hanawallet.io`, so we need one change from you.

What the name is for: it serves our sign-in pages, from a Cloudflare Worker. Nothing else. It is not used for
production; production will get a different name later.

Three things to know before the steps:

- **Whoever can change this name can take over the test wallets made with passkeys on it**, by pointing it at their
  own page. It is test money, but please treat the name with care: two-step sign-in on the DNS account, and tell
  <the Tech Lead> before changing this name, the zone's name servers or its CAA records.
- **Please never create a name under it** (for example `x.passport-staging.hanawallet.io`) and never point it
  anywhere else once it is live. Removing it stops passkey sign-in on the test environment.
- Please reply with which DNS provider hosts `hanawallet.io`, so we know which variant below applies.

**Variant 1: `hanawallet.io` is on Cloudflare** (in an account other than the one our Workers run in).

Cloudflare attaches a Worker to a name only when the name's zone is in the Worker's own account. Handing the one
name over to our account as its own zone needs Cloudflare's Enterprise plan, so that is not an option on the free
plan. There are two ways that cost nothing; please tell us which you prefer.

- *Option 1a: the Worker runs in your account (no DNS record for you to make).*
  1. In the Cloudflare account that holds `hanawallet.io`: **Manage Account → Members → Invite**, email
     <the Tech Lead's Cloudflare login>, role **Workers Platform Admin**. This role covers every Worker in that
     account, not only ours; if you'd rather not give it, choose option 1b.
  2. Check that no DNS record named `passport-staging` exists in the zone. If one does, delete it.
  3. We deploy the sign-in page Worker there and attach it to the name as a Custom Domain. Cloudflare then creates
     the DNS record and the certificate by itself.
  4. Please don't add Workers routes, redirect rules or firewall rules that match `passport-staging.hanawallet.io`.
  Cost: none. The Workers free plan allows 100,000 requests a day for the whole account, shared with any Workers you
  already run there.

- *Option 1b: the Worker stays in our account; you add one record.*
  1. Add this record in the `hanawallet.io` zone:
     `passport-staging` **CNAME** `<target we send you>`, proxy status **DNS only** (grey cloud).
  2. If the zone has any **CAA** records, make sure they allow `letsencrypt.org`, `pki.goog` and `ssl.com`, or the
     certificate can't be issued. If it has none, do nothing.
  3. Delete any old TXT record named `_acme-challenge.passport-staging`, if one exists.
  4. Tell us when it is done; the certificate is issued a few minutes after.
  Cost: none to you. On our side this uses Cloudflare for SaaS, whose first 100 names are included on the free plan;
  it needs a domain of our own on Cloudflare and a payment card on file (no charge is expected).

**Variant 2: `hanawallet.io`'s DNS is hosted somewhere else** (a registrar, Route 53, and so on).

Delegating the one name to Cloudflare with NS records needs Cloudflare's Enterprise plan, so we use a CNAME instead.

1. Add two records:
   - `passport-staging` **CNAME** `<target we send you>`
   - `_cf-custom-hostname.passport-staging` **TXT** `<value we send you>` (it lets the name go live with no gap)
2. If the zone has any **CAA** records, add `letsencrypt.org`, `pki.goog` and `ssl.com` to them. If it has none, do
   nothing.
3. If your provider proxies or rewrites web traffic for the zone, leave this name out of it: it must resolve
   straight to the CNAME.
4. Tell us when it is done.

Cost: none to you. On our side, as option 1b.

How we'll know it worked: `https://passport-staging.hanawallet.io/.well-known/hana-build` answers with our build id,
with a valid certificate. We'll confirm to you the same day.

---

Notes for the build, not part of the note:

- Facts behind the note [documented, Cloudflare docs read 2026-12-04]: a Custom Domain can't be made "on a zone you
  do not own"; subdomain setup is Enterprise only; partial (CNAME) setup is Business or Enterprise; Cloudflare for
  SaaS includes 100 custom hostnames on the Free plan, asks for payment information to enable, supports a Worker as
  the fallback origin (a `*/*` route on our zone), and does not support pre-validation when the customer's zone is
  already on Cloudflare (hence no TXT in option 1b). **Where the free tier can't do it:** handing the single name to
  our account as its own zone, in either variant.
- Option 1b and Variant 2 need a zone of our own on Cloudflare. The account sandbox-dev runs on has none; the
  company account testnet is moving to (readiness row 4.21) needs one anyway. A payment card on file is a change to
  D417's "free tiers only" rule in form, though not in cost: the Tech Lead's call.
- If the company account testnet moves to turns out to be the account that already holds `hanawallet.io`, no note is
  needed at all: the auth Worker gets `passport-staging.hanawallet.io` as an ordinary Custom Domain in the move.
- Option 1a puts one Worker of the environment in another Cloudflare account. The deploy tooling pins one account
  per environment today (`cloudflare.accountId`), so it would need a per-Worker account; and the auth page Worker
  must have no binding to a Worker in our account [to confirm].
- With a Worker as the fallback origin, our Worker must not answer `/.well-known/acme-challenge/*` or
  `/.well-known/pki-validation/*` itself, or the certificate checks fail.
- After the name is live: the owner sets the pair (`passport-staging.hanawallet.io`,
  `https://passport-staging.hanawallet.io`) with `set_passkey_origins`, and the manifest and watchdog pins follow.
