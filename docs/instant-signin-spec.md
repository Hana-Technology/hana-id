# Instant sign-in spec (draft)

**Status: DRAFT for the Tech Lead's review, 2026-12-04. Not yet reviewed by anyone else. Nothing is built.** Designs
`docs/decisions.md` D967 (instant sign-in: the wallet's addresses shown about a second after a sign-in is recognised,
while the key is still being derived). The code was read on `origin/next` @ `39678870`.

This file becomes the source of truth for the build once approved. If code and this spec disagree, fix the code or
raise the problem. Reference docs (`architecture.md`, `security.md`, `contract-interface.md`, `api.md`,
`integration.md`, `operations.md`, `playbooks.md`) are updated in the same branches as the code, not now.

## Decisions for the Tech Lead (open)

What D967 already decided is in [What D967 decided](#what-d967-decided-and-what-the-design-found) and is not asked
again. These are the points the design left open. One sentence each, with a recommendation; the reasons, and what it
costs to change later, are under the same number in [The decisions and their reasons](#the-decisions-and-their-reasons).

| # | The question | Recommended | When it is needed |
|---|---|---|---|
| 1 | One fingerprint per chain (Stellar, EVM, NEAR), each written once and never changed; or one fingerprint for the whole list, which a later sign-in may replace when a chain is added? | One per chain, written once, never changed. It refines D967 item 1 | Before the build |
| 2 | On a partner's page, where do the early addresses show? | In Journear's own small panel inside the partner's page, in short form (`0x12ab…89ef`), with "Loading your wallet". The sign-in window closes as it does today | Before the build |
| 3 | In Passport Home, copying an address will need the wallet opened first (about 7 seconds, once per visit). Accept that? | Yes. It is what D967's "display only until the key confirms" means for Home. The other choice lets a copied address rest on the check alone | Before the build |
| 4 | Until the fingerprint exists (months), remove Home's **Copy** button from addresses that come only from the database? | Yes, now, as a small change of its own. It closes today's accepted risk early | Now |
| 5 | After a mismatch (the key says other addresses than the ones shown), does that wallet go back to today's wait until staff have looked? | Yes. It always can still sign in; it only loses the fast display | Before the build |
| 6 | If the database ever lost the records, existing wallets would go back to today's wait until a contract upgrade resets the fingerprints. Accept that, or make the record rebuildable from the wallet's key? | Accept it. Rebuilding needs a new value derived from the wallet's key, which D967 rules out | Before the build |
| 7 | Timing: the fingerprint ships in the passkey contract upgrade and is reviewed with it, after the first audit. Keep that, and bring the contract part to sandbox-dev as soon as that contract is ready? | Yes to both. The other choice is a small upgrade of its own before passkeys, which changes D967 item 2 | Now, with the passkey plan |
| 8 | Send the three questions in Appendix A to NEAR's MPC team now? | Yes. It costs nothing and the answers take other people's time | Now |

## Contents

- [Decisions for the Tech Lead (open)](#decisions-for-the-tech-lead-open)
- [Summary](#summary)
- [How to read the claims](#how-to-read-the-claims)
- [What D967 decided, and what the design found](#what-d967-decided-and-what-the-design-found)
- [Goals and non-goals](#goals-and-non-goals)
- [Address impact (read first)](#address-impact-read-first)
- [Current state and baseline](#current-state-and-baseline)
- [The fingerprint](#the-fingerprint)
- [What authorises a write](#what-authorises-a-write)
- [Contract changes](#contract-changes-contractshana-signer)
- [Gas, storage and size](#gas-storage-and-size)
- [The API and the database](#the-api-and-the-database)
- [Flows](#flows)
- [What each surface shows, and when](#what-each-surface-shows-and-when)
- [The stay-unlocked limits](#the-stay-unlocked-limits)
- [Threat model](#threat-model)
- [What changes where](#what-changes-where)
- [Tests](#tests)
- [Audit scope and timing](#audit-scope-and-timing)
- [Build plan](#build-plan)
- [What the Tech Lead does](#what-the-tech-lead-does)
- [The decisions and their reasons](#the-decisions-and-their-reasons)
- [A later option: a proof signed by the MPC](#a-later-option-a-proof-signed-by-the-mpc)
- [To confirm](#to-confirm)
- [Docs to update when built](#docs-to-update-when-built)
- [Sources](#sources)
- [Appendix A: three questions for NEAR's MPC team](#appendix-a-three-questions-for-nears-mpc-team)

## Summary

A full sign-in takes about 7 seconds because the wallet's key is derived through NEAR's MPC every time. The key can't
be made faster. What can be shown sooner is **which wallet this is**: its addresses. A wallet path's addresses never
change, so they can be recorded once and shown at the next sign-in, provided the browser can prove the record is the
one the wallet's own session wrote.

The design in seven lines:

1. **The fingerprint.** For each chain, a SHA-256 over a fixed text, a 32-byte random salt, the signer account, the
   wallet path, the derivation version, the chain's name and the address. 32 bytes. It says nothing about the
   address to anyone who doesn't hold the salt.
2. **On chain, once.** After a full sign-in has derived the key, the vault asks the `hana-signer` contract to record
   the fingerprints under the wallet's path. The contract accepts the write only with a signature by the key of a
   live session on that path that has already been used to derive. An entry is written once and never changes.
3. **The database carries the rest.** The API keeps the address and the salt beside the wallet directory, and hands
   them only to a caller that presents the fresh sign-in token **and** a signature by the session key that token is
   bound to. A token copied from the chain is not enough.
4. **The check, in the browser.** At a later sign-in the vault reads the wallet's path and its fingerprints from two
   NEAR RPC providers separately, recomputes each fingerprint from what the API sent, and shows an address only if
   both providers and the recomputed value agree. Anything missing, late or different: today's wait, nothing shown.
5. **Display only.** The early addresses appear in Journear's own panel, in short form, with no copy. The partner's
   page receives no address until the key has been derived and has confirmed them, exactly as today.
6. **Confirmed by the key.** When the key arrives, the vault compares. Equal: the sign-in completes as today.
   Different: the sign-in is refused, the session ended, the record withdrawn and staff alerted.
7. **Never in the way.** The early check runs beside the sign-in and never delays it. A wallet with no fingerprint,
   or a failed check, signs in exactly as today.

Addresses: none moves. Nothing here is an input to a path, a key or an address.

What it changes for the user, in every situation except the first sign-in to an app: about a second after the
sign-in window has done its part, Journear's panel shows their wallet (short addresses) and "Loading your wallet"
instead of a bare wait. The partner's own screens (balances, a deposit address) still appear when the key is ready,
because D967 keeps unconfirmed addresses away from partner pages. **That limit is the main thing to understand
before approving this**: instant sign-in makes the wait a known wallet loading, not a shorter wait for the
partner's page. The longer stay-unlocked window ([below](#the-stay-unlocked-limits)) is what removes the wait
altogether for a user who returns to the same site within about a day.

## How to read the claims

- **[code]**: read in the code on `origin/next` @ `39678870` (file given).
- **[measured]**: read from the public NEAR testnet RPC (`EXPERIMENTAL_protocol_config`, final block) on 2026-12-04,
  or from a measurement the repo already records (the doc is named).
- **[documented]**: read in a doc of this repo or an outside primary source (named).
- **[estimate]**: this spec's estimate or design proposal.
- **[to confirm]**: not verified; collected under [To confirm](#to-confirm).

## What D967 decided, and what the design found

Decided by the Tech Lead on 2026-12-04 (D967), and kept:

| D967 | In this design |
|---|---|
| 1. An on-chain fingerprint with the database as the carrier; written once at the first session, authorised by the live session; a salted hash; the browser recomputes it and reads the chain through two independent RPC providers; anything missing or different falls back to today's wait | [The fingerprint](#the-fingerprint), [What authorises a write](#what-authorises-a-write), [Flows](#flows). One refinement is proposed: one fingerprint per chain instead of one for the whole list (decision 1) |
| 2. In `hana-signer`, in the same upgrade and migration as the passkey contract change (v5) | [Contract changes](#contract-changes-contractshana-signer), [Audit scope and timing](#audit-scope-and-timing) |
| 3. The stay-unlocked window is lengthened, inside the on-chain session: 23 h 50 min absolute and idle (from 12 h and 2 h), for existing apps too; built as its own change with its own review. A 7-day window was looked at and not chosen | [The stay-unlocked limits](#the-stay-unlocked-limits). Described only; not designed here |
| 4. Addresses from the database with no proof: rejected | No flow shows a database address without the check. Home's existing case is closed by this build, and can be closed sooner (decision 4) |
| 5. Early addresses are display only; a mismatch signs the user out and alerts; nothing before the linked-wallet notice; a request before the key is ready waits behind "Loading wallet"; a first-ever sign-in says "creating your wallet"; no address or derivation change | [Flows](#flows), [What each surface shows, and when](#what-each-surface-shows-and-when) |
| 6. Passport Home's Addresses tab uses the same check | [Passport Home](#passport-home) |
| 7. Not built: the sign-in window remembering addresses across partners; a passkey-signed record (the 32 reserved bytes stay); handing the key across partners. An MPC-signed proof is a later option, pending three answers from NEAR | [Goals and non-goals](#goals-and-non-goals), [A later option](#a-later-option-a-proof-signed-by-the-mpc), [Appendix A](#appendix-a-three-questions-for-nears-mpc-team) |

What the design found. Each is a point for the Tech Lead or the reviewer, not something designed around silently.

1. **On a partner's page the gain is a known wallet, not an earlier app.** D967 item 5 keeps early addresses from
   the partner page, so the partner's balances and deposit screens still wait for the key. The early display is
   Journear's own panel (decision 2). The spec says so plainly rather than promise "instant" for the partner's UI.
2. **A sign-in token alone can't be the key to the record.** Every Google token used in a sign-in is public for good
   in the transaction's arguments [code: `architecture.md` "Data stores"], and stays valid for up to an hour. An
   endpoint that answered to "a fresh token" would hand any reader of the chain the salt and the addresses for that
   user. The read therefore also needs a signature by the session key the token's nonce commits to, which never
   leaves the vault ([The API and the database](#the-api-and-the-database)).
3. **The write can't spend a session use.** In the default mode a session has `max_uses = 1` [code:
   `packages/web/src/vault/login.ts:919`], and the server share is created only for a session that is used up
   (`used === max_uses`) [code: `apps/api/src/vault/endpoints.ts` `spentSession`]. Giving every session a second use
   for the write would also leave every session with a spare use that could derive the key a second time: a stolen
   session that is powerless today would be able to fetch the key. So the write is authorised by a signature of its
   own that counts no use ([What authorises a write](#what-authorises-a-write)).
4. **The contract can't check that a fingerprint is true.** It can't derive an address. Whoever holds a session on
   the path can write any 32 bytes. This is the same limit the wallet directory has today ("a row only proves that
   the session's holder also holds that key, not that Hana derived it") [code: `apps/api/src/directory/record.ts`,
   D762]. Every such party can already derive the wallet's key, so the fingerprint gives them nothing to steal; it
   lets them spoil the fast display for that wallet. Writing once, and never changing, limits that to wallets that
   have no entry yet.
5. **A mismatch must not become a lock-out.** D967 item 5 signs the user out on a mismatch. If the same wrong record
   were shown again at the next sign-in, the user could never get in. The design withdraws the record at the first
   mismatch, so the next sign-in is today's (decision 5).
6. **Two apps on one scope can know different chains.** A partner on an SDK older than 0.4.0 has no NEAR address;
   a newer one has [code: `packages/core/src/wallet-record.ts`, D755]. A single hash over "the chain list" would
   differ by who signed in first. One entry per chain removes the question, and adding a chain later adds an entry
   and replaces nothing (decision 1).
7. **Home's Copy button.** Home shows the directory's addresses with a Copy button and no proof [code:
   `apps/api/src/home/apps.ts:112-127`, `packages/web/src/auth/home-page.ts:2422-2433`; the accepted risk:
   `security.md:1970-1972`]. Under D967 item 5 an address that only passed the check is display only, so Copy in Home
   needs the wallet opened first (decision 3). That is a visible change to Home.
8. **An "own" path is read from one RPC provider today.** Only a path that belongs to another identity (a linked
   sign-in) is confirmed on two [code: `packages/web/src/path-check.ts:1-12`, `vault/login.ts` `ownPath`]. The early
   display reads every path on both. The sign-in itself keeps today's rule.

## Goals and non-goals

Goals:

- In every situation except a first-ever sign-in to a scope, show the wallet's addresses about a second after the
  vault has verified the sign-in token, while the key is derived in the background.
- A wrong address is never shown on the word of the database, the API, or one RPC provider.
- Nothing a partner page receives changes: addresses reach it only after the key confirms them.
- A wallet without a fingerprint, or a failed check, signs in exactly as today, at today's speed.
- No address, path or derivation changes.

Non-goals (not in this build):

- **The sign-in window remembering addresses across partners** (D967 item 7): the fingerprint covers that case with
  no state in the browser.
- **A passkey-signed record.** The 32 reserved bytes in the passkey design stay all zero (`passkey-spec.md` "What
  the passkey signs"; D966 decision 5).
- **Handing the key from one partner's vault to another's.**
- **Giving partners provisional addresses.** Not as a flag, not as a separate event.
- **Reusing this browser's own saved record for an early display** after its stay-unlocked window has ended. One
  mechanism, one set of rules; it can be looked at later.
- **Early display in the export window's own sign-in.** It asks for a fresh sign-in on purpose.
- **Making the derivation itself faster.**
- **An MPC-signed proof** ([a later option](#a-later-option-a-proof-signed-by-the-mpc)).

## Address impact (read first)

- **No address moves, and nothing that decides an address changes.** The path format, `key_index` 0, the CKD
  request, derivation v1 and its labels are untouched [code: `packages/core/src/derivation.ts:13-19`].
- **The fingerprint is not an address input.** It is computed from an address after the key exists. Its layout, its
  text, the on-chain entries and every rule here can change by an upgrade without moving an address.
- **No new value is derived from the wallet's key.** The salt is random and made by the API (decision 6 is the
  alternative, not recommended).
- **Not part of the address freeze.** Nothing here joins the list of things frozen at the freeze
  (`architecture.md` "Key derivation").

## Current state and baseline

Verified against the code [code], `origin/next` @ `39678870`:

- **A session** is stored under its 32-byte Ed25519 public key with its path, scope, expiry, `max_uses`, `used`,
  a revoked mark and when it was opened; it lasts at most 24 hours and is deleted after it expires; `get_session`
  returns it while it is in force (`contracts/hana-signer/src/sessions.rs:43`, `:65-79`, `:325-327`, `:388`,
  `:484-504`).
- **Using a session** needs the session key's signature over `"hana-id-session-v1:" ‖ counter u64le ‖
  sha256(payload)`, with `counter = used + 1`. Counter 0 is used only for the proof of possession of a bare
  `create_session`, whose payload starts `"hana-id-create-v1:"`; `derive_key` and `revoke_session` never accept it
  (`sessions.rs:32-41`, `:217-223`, `:470-480`).
- **`max_uses`** is 1 in `'session'` mode and 2 in `'none'` mode (`packages/web/src/vault/login.ts:5`, `:919`).
- **"Has a wallet"** is a durable mark per identity and scope: `opened`, set when a session on the identity's own
  path first derives, never cleared (`lib.rs:251-252`, `links.rs:672-681`), and returned by `get_identity`
  (`links.rs:102-104`, `:394`). On sandbox-dev, wallets opened before contract v3 are not in it (`lib.rs:253-255`).
- **Two-provider reads exist.** `confirmPath` reads `get_identity` on the manifest's `rpc` and `rpcFallback`
  separately, waits for every answer, and refuses unless both agree (`packages/web/src/path-check.ts:73-101`;
  `packages/web/src/near-call.ts:68-70` `independentEndpoints`, `:85-89` `nearCallAt`). sandbox-dev has both
  (`envs/sandbox-dev.json`).
- **The wallet record.** After each sign-in the vault sends the API the wallet's addresses, each signed by its own
  key, and the whole request signed by the session key; the API checks that the session is live on chain and on
  exactly that path, then keeps only the addresses (`packages/core/src/wallet-record.ts`,
  `apps/api/src/directory/record.ts:98-195`, migration `0011_wallet_directory.sql`). It is sent in the background and
  never awaited by the sign-in (`packages/web/src/vault/vault.ts` `recordWallets`).
- **The directory** is in D1 `DB`: one user per scope and account root, under an id that is an HMAC of the scope and
  the root's identity (`end_users`), with its addresses (`end_user_wallets`) and its sign-in methods
  (`end_user_identities`) (`0011_wallet_directory.sql`). Neon holds only the usage ledger (`architecture.md` "Data
  stores").
- **The path is public.** `scope#provider#sub#key_index` is in every MPC request, and the Google token is in every
  sign-in transaction's arguments (`architecture.md` "Data stores").
- **The vault's saved record** (addresses, and the key encrypted under a key the server holds) lives in IndexedDB,
  which browsers partition by the top-level site (`architecture.md` "Data stores", "Key persistence across
  reloads"). The same browser on another partner's site has none: that is the case the fingerprint is for.
- **What the partner sees during a sign-in:** `loginProgress` with one of `popup_connected`, `google`, `email_code`,
  `token`, `linking`, `chain`, `key_pending`, `done` (`packages/core/src/protocol.ts:853`). Addresses arrive with
  `login()`'s result and `accountsChanged`, after `done` (`vault.ts:2075-2076`). An SDK drops a port event it can't
  validate (`packages/web/src/client/vault-connection.ts:318-320`), and new fields are sent only to SDKs that know
  them, by the `sdk` version in the hello (`protocol.ts:570`, `:577`, `:705`).
- **The vault's panel.** The vault can show a small Journear element inside the partner's page (320×72 px), as a
  button or as a notice that needs nothing from the user; the partner page is told only that it is visible, its
  label and whether it is clickable (`packages/web/src/client/client.ts:101-107`).
- **Contract state** is layout version 4; a layout change ships a `migrate` that reads a copy of the previous struct
  and appends the new fields (`lib.rs:155-158`, `migrate.rs`). Storage a call adds is charged to the caller unless
  it is a sponsor (the relayer) (`lib.rs:501-518` `charge_storage`).

Timings. From Malaysia in late October 2026, the on-chain part of a sign-in had a median of 7.4 s and a reload
unlock took 0.87 s warm [measured: `context.md` "Login timings with stage breakdown"]. The split used in D967 (our
checks about 1.4 s, NEAR about 1.3 s, the MPC about 4.5 s) is the Tech Lead's study of 2026-12-04; this spec did not
re-measure it, and [piece 0](#build-plan) does before anything is built.

## The fingerprint

One entry per chain. All bytes are fixed here so that the contract, the API and the vault can never disagree; the
build pins them in shared test vectors.

```
entry = SHA-256( "hana-id/wallet-fingerprint/v1"            29 ASCII bytes, no length prefix, no terminator
               ‖ salt                                       32 bytes
               ‖ borsh(signer)                              the hana-signer account id
               ‖ borsh(path)                                scope#provider#sub#key_index, as the session stores it
               ‖ generation u32le                           1
               ‖ derivation_version u32le                   1
               ‖ borsh(chain)                               "stellar" | "evm" | "near"
               ‖ borsh(address) )                           the chain's canonical form
```

`borsh(s)` is the byte length as 4 little-endian bytes, then the UTF-8 bytes, as everywhere else in the contract
and in `wallet-record.ts`.

| Part | Why it is there |
|---|---|
| The text | Separates this hash from every other in the system. A changed layout gets `…/v2` |
| `salt` | 32 random bytes, one per entry, made by the API (`crypto.getRandomValues`). Without it anyone could test "is this address the wallet of that Google account" against every address on a chain, because the path is public. With it the entry says nothing to a reader of the chain |
| `signer` | The deployment. An entry can't be carried to another deployment, as no nonce can |
| `path` | The wallet. For a linked sign-in it is the account root's path, the one the session stores |
| `generation` | A reset lever. If entries ever have to be written again (a lost database, decision 6; a flaw in this layout's use), an upgrade raises it and every wallet records again at its next full sign-in. The old entries stay and are ignored |
| `derivation_version` | 1 today (`DERIVATION_V1.version`). A later opt-in derivation scheme would have other addresses for the same path, and must never match a v1 entry |
| `chain` | The names the wallet record already uses [code: `wallet-record.ts`]. A new chain is a new name and a new entry |
| `address` | Stellar: the `G…` StrKey. EVM: EIP-55. NEAR: the implicit account id, 64 lowercase hex characters. The same canonical forms as the wallet record (`canonicalWalletAddress`) |

Every variable-length part carries its length and every other part has a fixed size, so no two different inputs
give the same bytes.

**Who makes the salt: the API.** The salt hides the address from readers of the chain. The API and its database
hold the address anyway, so they are not who it hides from, and a weak salt chosen by a compromised API would cost
privacy the API already has. Letting the API make it means the database decides which salt is the wallet's before
anything is signed, so two devices recording the same wallet at once agree by construction
([the write path](#the-write-path)).

**Chains added later.** A new chain is a new entry under the same path, written at the first full sign-in by a
vault that derives that chain. Nothing existing is touched. A vault shows early only the chains whose entries
check; the others appear with the key.

**Versioning, in one place.** Three numbers, each with one job: the text's `v1` (the layout), `generation` (a
reset), `derivation_version` (which addresses). The contract accepts writes only for its current `generation`.

**Test vectors** (`packages/core/test/vectors/wallet-fingerprint-v1.json`, to be written; its SHA-256 pinned in a
test): the entry for each chain with fixed inputs; the signed payload and message of
[the write](#what-authorises-a-write); and the inputs that must give different entries (one byte of the salt, the
signer, the path, each number, the chain, the address; an EVM address in lowercase, which is not canonical and must
be refused, not hashed). Generated independently in Rust and TypeScript.

## What authorises a write

```
payload = "hana-id-wallet-fp-v1:" ‖ generation u32le ‖ count u32le ‖ count × ( borsh(chain) ‖ entry )
message = "hana-id-session-v1:" ‖ 0 as u64le ‖ SHA-256(payload)          the contract's session message, counter 0
signature = Ed25519 by the session key over message
```

The contract accepts `record_wallet_fingerprints(session_public_key, signature, entries)` when:

1. the contract is not paused;
2. a session exists under that key, is not revoked, was not opened before `sessions_valid_from_ms`, and has not
   expired;
3. **the session has derived at least once** (`used ≥ 1`);
4. there are 1 to 4 entries, each chain name matches `^[a-z0-9]{1,16}$`, no chain twice;
5. the signature verifies under the session key.

The path is the session's own. The caller can't name one.

Then, for each entry, under `(the path's identity key, key_index, generation)`:

- no entry for that chain, and fewer than 8 chains recorded: **written**;
- an entry with the same 32 bytes: nothing changes;
- an entry with other bytes: **nothing changes**, and the contract emits `wallet_fingerprint_refused`;
- 8 chains already recorded: nothing changes.

The call returns what happened to each entry, so the API can record it. It never panics for an entry that exists:
a sign-in whose first attempt had an unknown outcome can simply be sent again.

Why each choice [estimate; for the reviewer to attack]:

- **A signature of its own, counting no use** (finding 3). Counter 0 is never accepted by `derive_key` or
  `revoke_session`, and this payload's first bytes differ from the create proof's (`"hana-id-create-v1:"`) and from
  the passkey spec's (`"hana-id-create-passkey-v1:"`), so a signature made for one can't be read as another. `used`
  doesn't move, so the share's "used up" check and the session's limits are exactly as today.
- **`used ≥ 1`.** A vault writes only after it has derived. A session that exists but never asked for the key has
  no business recording addresses. It costs one comparison. It also means the path's identity is marked `opened`,
  since a derive sets the mark in the same receipt [code: `sessions.rs:349-358`].
- **No replay protection is needed, because a replay changes nothing.** The signature has no nonce. Sent again, it
  finds its entries already there. It is bound to one session key and to the exact entries.
- **Any session on the path may write: the wallet's first sign-in, a linked sign-in, a Home (exit) session.** Each
  one has asked the MPC for this path's key. There is no narrower set the contract could name. (Home's pages don't
  ask for a write in this build; the contract doesn't tell the sessions apart.)
- **Written once, never changed, never deleted.** This is the answer to "may a later session overwrite?": **no**.

**The attacker with one stolen session.** Someone who can sign with a live session's key (script in the vault's
origin, in practice) could, with this design:

- if the wallet has **no entry yet** for a chain: write a wrong one. The wallet's next sign-in elsewhere shows the
  wrong short addresses in Journear's panel for a few seconds, the key disagrees, the sign-in is refused, the record
  is withdrawn and staff are alerted ([A mismatch](#a-mismatch)). After that the wallet signs in as today, without
  the fast display, until the generation is raised. Nothing is copied, nothing reaches the partner;
- if the wallet **has its entries**: nothing. This is the reason for write-once. If a later session could
  overwrite, a session stolen at any time in the wallet's life could do the above; written once, only a session
  that gets there before the wallet's own first write can, and the vault writes within seconds of the first
  derivation.

The same attacker, where the session still has a use left, can derive the wallet's key, today and after this
change. The fingerprint adds no way to take funds. It adds a way to spoil the fast display for a wallet that has no
entry yet. (Getting a row into the database first is not enough: a row is fixed only once it is on chain, [the
write path](#the-write-path) step 2.) Wallets that exist before the upgrade have no entry until their next full sign-in; that is the open
window, and only for someone who already holds one of their sessions.

**Overwriting was considered** (one hash for the whole list, replaceable by a live session, so a chain can be
added and a wrong record repaired by the wallet itself). It is the alternative in decision 1. It makes a stolen
session at any time able to change what the next sign-in shows, and it makes "rollback to an older record" a real
question; written-once entries make both impossible by construction.

**Checks the contract does not make, and why.** It does not verify the address's own key signed anything (the API
does, as it does for the wallet record): a key the caller holds proves nothing about what the MPC derived. It does
not look inside an entry: it can't.

## Contract changes (`contracts/hana-signer`)

These ride in the passkey change's state v5 and its one `migrate` (D967 item 2; `passkey-spec.md` "Contract
changes").

| Area | Change |
|---|---|
| `fingerprints.rs` (new) | The payload, the checks above, the map's rules, the view |
| New state (v5) | `wallet_fingerprints: LookupMap<(IdentityKey, u32, u32), Vec<(String, [u8; 32])>>`: the path's identity key, `key_index` and `generation` to at most 8 `(chain, entry)` pairs. A new storage key appended to `StorageKey`. No existing entry of any map is rewritten |
| New method | `record_wallet_fingerprints(session_public_key, signature, entries) -> Vec<String>` (`"recorded"`, `"same"`, `"different"`, `"full"` per entry). Payable: the caller pays the storage it adds; a sponsor (the relayer) pays nothing and gets any deposit back, as the link methods work [code: `lib.rs` `charge_storage`] |
| New view | `get_wallet_fingerprints(path) -> {generation, entries: [{chain, entry}]}` for the current generation, entries as hex, an empty list when there is none. Takes the path text; needs no session |
| A constant | `FINGERPRINT_GENERATION = 1`. Raised only by an upgrade. No owner method: a reset is rare, and an upgrade already covers it without a new owner power |
| Events | `wallet_fingerprint_recorded {identity_key, key_index, generation, chain}` and `wallet_fingerprint_refused {…}` (an entry existed with other bytes). The identity key in hex, never a `sub`, as `links.rs` requires |
| `migrate.rs` | v4 → v5: the map empty. No session, account, path or `opened` mark is touched |
| Pause | Refuses the write, as it refuses `derive_key`. The view always answers |

Not changed: `create_session`, `create_session_and_derive`, `derive_key`, the session nonce, `max_uses`, every
link method, the registry. A sign-in transaction is byte for byte today's.

**Wallets that exist before the upgrade** have no entries. Each gets them at its next full sign-in after the
upgrade through any app in its scope, and has the fast display from the sign-in after that.

**Sessions opened before the upgrade** can write (the check reads fields v4 sessions already have). Nothing asks
them to: only a vault built with this change signs the payload.

## Gas, storage and size

| Item | Figure | Status |
|---|---|---|
| `ed25519_verify` | 0.21 TGas base + 9 Mgas per message byte (the message is 59 bytes) | measured (testnet protocol 89, 2026-12-04) |
| `sha256` | 4.5 Ggas base + 24 Mgas per byte | measured |
| A storage write, a storage read | 0.064 TGas and 0.056 TGas base, plus per byte | measured |
| `revoke_session` (the nearest existing call: one session read, one signature, one write) | 2.68 TGas in all | measured on sandbox-dev (`context.md` "Testnet measurements") |
| `record_wallet_fingerprints`, three entries | ≈ 3–5 TGas in all | estimate; to confirm in the sandbox, with a test that fails above a budget |
| Gas the API attaches | 30 TGas | estimate |
| A sign-in (`create_session_and_derive`) | unchanged: ≈ 22–23 TGas plus 20 forwarded to the MPC | measured (`contract-interface.md`, as cited in `passkey-spec.md` "Gas, storage and size") |
| Storage per wallet path, three chains | ≈ 207 bytes: a 41-byte key (1 prefix + 32 + 4 + 4), a value of 4 + (11 + 32) + (7 + 32) + (8 + 32) = 126 bytes, plus the protocol's 40 bytes per record. ≈ 0.002 NEAR, once, never deleted | the per-byte price (10^19 yocto) and the 40 bytes measured; the total an estimate, to confirm in the sandbox |
| 100,000 wallets | ≈ 207 NEAR locked in the signer account for good | estimate |
| Contract size | a few KB on 624 KB at v4 | estimate |

**Who pays.** Gas: the relayer, once per wallet path and chain list (not per sign-in). Storage: the contract, for
a relayed write; a direct caller attaches the deposit. Not billed to a partner and not a usage event of its own
[estimate; `mainnet-readiness.md` row 4.25, the signer's minimum balance, must count it].

**What a caller can make the relayer spend.** One relayed write per session key at most, and only for entries the
API has itself recomputed ([the write path](#the-write-path)).

## The API and the database

### Where the record lives

D1 `DB`, beside the wallet directory, in a new migration (the next free number at build; 0036 today):

```
wallet_fingerprints
  user_id     TEXT     the directory's internal id (the scope and the account root; end_users.user_id)
  key_index   INTEGER
  generation  INTEGER
  chain       TEXT     'stellar' | 'evm' | 'near'
  address     TEXT     canonical
  salt        BLOB     32 bytes
  state       TEXT     'pending' | 'on_chain' | 'refused' | 'withdrawn'
  created_at, on_chain_at, withdrawn_at   INTEGER (unix ms)
  PRIMARY KEY (user_id, key_index, generation, chain)
```

One row per wallet, chain and generation, the first one written wins: the same rule as the chain's. Not in
`end_user_wallets`: that table can list more than one address per chain for a user (an exported or reused key,
D179's residual) [code: `0011_wallet_directory.sql`], and the fingerprint needs exactly one.

Personal data: the same class the directory already holds (which Google account has which public addresses), plus
the salt. It follows the directory's retention (D363) and its "never logged" rules. Not in Neon: it is read on the
sign-in path, where D1 is already read.

### The write path

After a full sign-in, in the background, never awaited by the sign-in (as the wallet record is today):

1. The vault sends `POST /v1/wallets/record` as today. All its checks are unchanged: the vault gate and limits,
   each address proven by its own key, the whole request signed by the session key, the session live on chain and
   on exactly this path [code: `directory/record.ts`].
2. New: where the environment's contract has the fingerprint, the API then inserts a `pending` row with a fresh
   salt for each chain that has none (insert-or-ignore, so two devices recording the same wallet at once get one
   salt). A `pending` row whose address differs from the one this request proved is replaced, with a new salt: a
   row is fixed only once it is on chain, so nobody can block a wallet by getting a row into the database first.
   A row in any other state is never changed here. The API answers with the rows as they now are:
   `fingerprints: [{chain, address, salt, state}]`.
3. For each `pending` row, the vault compares the row's address with **its own derived address**. Only if they are
   equal does it compute the entry. A row in another state with another address means other addresses were
   recorded for this wallet before: the vault signs nothing for it and reports it (step 6).
4. The vault signs the [payload](#what-authorises-a-write) and sends `POST /v1/wallets/fingerprints` with the
   session public key, the entries and the signature.
5. The API: the vault gate and limits; the signature, over the contract's exact message; **each entry recomputed
   from its own row** (salt, address, the session's path read from the chain, the signer) and refused if it
   differs; one relay per session key; then `record_wallet_fingerprints` through the relayer. From the call's
   answer it marks each row `on_chain`, or `refused` when the chain already held other bytes (an alert:
   `fingerprint_conflict`).
6. A vault that finds a row, or a chain entry, that disagrees with its derived address reports it
   (`POST /v1/wallets/fingerprints/withdraw`, signed by the session key, the session checked on chain as in step 1).
   The API marks the wallet's rows `withdrawn` and alerts.

Order matters: **the database row exists before anything is written on chain**, so an entry on chain can't be left
without its salt by a crash between the two.

The API never relays an entry it has not recomputed, so the relayer's gas and the contract's storage can't be
spent on junk through the API. A direct caller pays its own.

### The read: `POST /v1/wallets/lookup`

Called by the vault once per sign-in, the moment it has verified the token, beside the sign-in itself.

Request: the token; the session's parameters (public key, expiry, salt, `key_index`, `max_uses`), as `/v1/login`
takes them; `issuedAtMs`; and a signature by the session key over

```
"hana-id/wallet-lookup/v1" ‖ 0x00 ‖ borsh(env) ‖ borsh(signer) ‖ borsh(app_id) ‖ borsh(scope_id)
  ‖ session_pk(32) ‖ u64le(issued_at_ms) ‖ SHA-256(token)
```

(an off-chain session-key message in the form of the wallet record's, with its own text).

The API, in order, cheapest first:

1. The vault gate: the app's key, the app active, `Origin` the vault's, the parent page allowed for the app; the
   per-IP limit and the app's quota (as `/v1/wallets/record`).
2. The body's shape; `issuedAtMs` within 5 minutes of the API's clock.
3. The token: signature, issuer, audience (a client of this app's scope), expiry, the claim allow-list
   (`verifyLoginToken`, as `/v1/login`).
4. **The token's nonce equals the session nonce for these parameters**, so the token is bound to this session key
   (as `/v1/login` recomputes it).
5. **The session key's signature.** Only the vault that made the session key for this sign-in can produce it.
6. At most 3 lookups per session key (the limiter's single-use marks).
7. The path: `get_identity` for the token's identity in the app's scope, read from the chain (the identity's own
   path, or its account root's when it is an active member; a pending member gets no record). **Never from the
   directory's identity rows.**
8. The rows for that path's user, `key_index` and the current generation whose state is `on_chain`.

Answer: `{known: true, path, generation, entries: [{chain, address, salt}]}` or `{known: false}`. After step 5
every "no" is the same `{known: false}`, with no reason.

What a caller can learn:

| Caller | Learns |
|---|---|
| Knows only a `sub` (or an email, or an address) | Nothing. No token, no answer; the lookup runs only after steps 1 to 5 |
| Copied a token from a sign-in transaction (public) | Nothing. It can't sign as the session key (step 5) |
| The user's own vault, during a sign-in | Its own wallet's addresses and salts |
| A partner that holds its own Google client (it can obtain tokens for its users with a nonce of its choosing) | Its own users' addresses in its own scope, which its app receives at every sign-in anyway |
| The API and D1 | As the directory today, plus the salts |

The answer goes only to the vault's origin. It is never sent to a partner page and never logged.

**Passkeys later.** The same endpoint takes a passkey proof in place of the token, verified as `/v1/login` will
verify it, with the same session-key signature. Nothing else differs.

**Home** reads the record through its existing authenticated list (`GET /v1/home/apps`, the Home identity: a token
and a signature by a key only the Home page holds [code: `apps/api/src/home/identity.ts`]), which gains
`{address, salt}` per chain for `on_chain` rows only.

## Flows

Partner page → vault (hidden frame) → sign-in window → vault → API and NEAR. The sign-in itself is today's, step
for step (`architecture.md` "Login, one transaction"). What is new runs **beside** it, from the moment the vault
has verified the token (step 5 there), and never delays the request that starts the derivation.

### The early check

Started when the token is verified. In parallel:

- **A.** On each of the two providers separately: `get_identity` for the signed-in identity, and
  `get_wallet_fingerprints` for that identity's **own** path (a guess that is right for most users).
- **B.** `POST /v1/wallets/lookup`.

Then:

1. The two `get_identity` answers must be equal and be the identity asked about (`confirmPath`'s rules, applied to
   an "own" view too). If the identity is an active member, the root's `get_identity` and the root path's
   `get_wallet_fingerprints` are read on both providers as well, and the root must be an account root on both. A
   provider that doesn't answer, or any disagreement: **stop, nothing is shown.**
2. **First-ever.** The identity opens its own path and both providers say `opened` is false: this is a first
   sign-in to this scope. Show "Creating your wallet". No address exists to show.
3. The lookup's `path` must equal the path from step 1, and its `generation` the chain's. If not: stop.
4. For each chain in the lookup: recompute the [entry](#the-fingerprint) from the lookup's address and salt, the
   pinned signer and the path from step 1; require the same 32 bytes from **both** providers. A chain that passes
   is shown; one that doesn't is left out.
5. If at least one chain passed: show the wallet ([what is shown](#what-each-surface-shows-and-when)). If none:
   nothing is shown, as today.

The check has a time limit (2.5 seconds, to tune after [piece 0](#build-plan)); past it, this sign-in shows nothing
early. A late answer is dropped, never shown after the key has arrived.

The path used here comes only from the chain, read twice. The lookup's path is compared with it, never trusted in
its place.

### When the key arrives

The vault decrypts the MPC's answer with the pairing check against the pinned network key and derives the
addresses, as today. Then, for every chain it showed early:

- **equal:** the sign-in completes as today: `login()` resolves, `accountsChanged`, the panel goes away;
- **not equal:** [a mismatch](#a-mismatch).

Then, in the background, [the write path](#the-write-path) runs if any derived chain has no `on_chain` row.

### A mismatch

The derived address for a chain differs from the one that passed the check. Then, in this order:

1. The key material is zeroed. No session is adopted. Nothing is sent to the partner but a failed sign-in.
2. The vault reports it ([the write path](#the-write-path) step 6): the wallet's rows become `withdrawn`, so no
   later lookup returns them, and staff are alerted (`fingerprint_mismatch`, with the app and the request id; no
   address and no `sub` in the log).
3. This browser remembers, for this wallet, not to show anything early (a mark in the vault's storage), in case
   the report did not arrive.
4. The on-chain session is revoked.
5. `login()` rejects with a new code, `wallet_check_failed`, whose plain message asks the user to sign in again and
   says nothing was moved. (Wording, as everything shown to users, is the Tech Lead's to approve.)

The next sign-in finds no record and is today's. The wallet has lost the fast display, not its sign-in. Getting it
back is a staff action after someone has looked (decision 5), or a raised generation.

What a mismatch means, so staff know how to read the alert: someone holding a session on this path recorded other
addresses before the wallet's own vault did; or two RPC providers and the database lied together; or the vault's
own code derived something else (a bug, a tampered build, another derivation version). Each deserves a person.

### The situations

| Situation | What happens | Early display |
|---|---|---|
| **The same site, within the stay-unlocked window** | Unchanged: the vault opens its saved record with the server's share, about 0.9 s. The addresses are this vault's own, already confirmed by the key when it saved them, and go to the partner as today. No fingerprint is involved | Not needed |
| **The same site, after the window** | A full sign-in. The early check runs | Yes |
| **The same browser, another partner in the same scope** | The browser keeps each site's storage apart, so this vault has no record. One wallet per scope, so the fingerprint is the same one | Yes |
| **Another scope** | A different wallet. If the user has never signed in there: first-ever | "Creating your wallet" the first time; yes from the second sign-in |
| **A new device** | Nothing is needed in the browser | Yes |
| **A linked sign-in** (it opens another identity's wallet) | The path is the account root's, confirmed on both providers as today. **Nothing is shown before the linked-wallet notice (D961, D962) has been shown and answered "That was me"**; a device that remembered that answer for this link shows at once. "I didn't do this" ends the sign-in and nothing is ever shown | Yes, after the notice |
| **A link made in this sign-in** (automatic linking) | The path is decided by the link judgement, not by a plain view. Nothing is shown early in this build | No |
| **A waiting link** (pending) | The sign-in is refused, as today | No |
| **A wallet from before the upgrade** | No entries. The first full sign-in after the upgrade writes them | From the sign-in after |
| **A passkey user (later)** | The same, from the moment the vault has verified the passkey's proof. The path is `scope#passkey#sub#0`. The reserved bytes stay zero | Yes |
| **The export window** | Its own fresh sign-in, unchanged | No |

### Passport Home

Home has no vault. Its Addresses tab shows the directory's addresses today, with Copy and with no check (finding 7).
With this build, on an app's page:

1. Home reads, on both providers separately, `get_identity` for the user in that scope (and the root's, for a
   linked sign-in) and `get_wallet_fingerprints` for the path. It already resolves the root this way before an
   export (`hana-home-spec.md` "Wallets and export").
2. It recomputes each entry from the list's `{address, salt}` and shows an address only if both providers agree
   with it. **An address that doesn't pass is not shown at all**: the page says the addresses appear when the
   wallet is opened.
3. A shown address is **display only**: no Copy, no "deposit" wording (decision 3). The explorer link stays.
4. **Open this wallet** (Home's existing fresh sign-in and derive) shows the derived addresses, with Copy. Home
   compares them with what it showed; a difference is [a mismatch](#a-mismatch), reported the same way, with Home's
   own warning.
5. **Home does not write entries in this build.** The wallet record is a vault-only call today [code:
   `apps/api/src/directory/record.ts`, the vault gate], and Home has no vault. A wallet's entries are written by a
   sign-in through one of its apps. A wallet that is only ever opened through Home shows its addresses after it is
   opened, as it must today when the directory has none.

The accepted risk in `security.md` ("a compromised API or D1 can show a wrong address … in this view-only list")
is then closed: a wrong address needs both RPC providers to lie as well, and still can't be copied.

## What each surface shows, and when

Times are from the moment the vault has verified the token ("the sign-in is recognised"). Today that moment is
followed by about 1.4 s of checks, then about 5.8 s of NEAR and the MPC.

| When | Journear's panel in the partner's page | The partner's page (SDK) |
|---|---|---|
| 0 s | nothing | `loginProgress: token`, then `chain`, as today |
| ≈ 0.5–1.2 s (the early check: two RPC reads and one API call, in parallel) [estimate; to measure] | **A returning wallet:** "Loading your wallet" and the short addresses. **A first sign-in:** "Creating your wallet" | SDK 0.6.0 and later: `loginProgress: wallet_found` or `wallet_new`. No address. Older SDKs: nothing new |
| until the key arrives (≈ 7 s) | the same | status `logging_in`; no address anywhere |
| the key confirms | the panel goes away | `loginProgress: done`, `accountsChanged`, `login()` resolves with the addresses: today's |
| the key disagrees | the panel goes away | `login()` rejects, `wallet_check_failed` |

The early check runs during today's 1.4 s of checks, not after them, so it adds nothing to the sign-in and its
result appears at about the time the transaction is sent.

**The panel.** The vault's existing element inside the partner's page (320×72 px), in its "notice" form, which
needs nothing from the user. It is drawn by the vault's frame: the partner's script can't read it. Short addresses
only (the first 6 and last 4 characters): enough to recognise a wallet, not enough to send to. Not selectable, no
copy, no link. Existing SDKs already place this element and report it as a non-clickable `launcher`, so **the
display works with every SDK version**; the partner must not cover it, as today.

**The SDK contract, precisely.**

- **Unchanged, in every SDK version:** `hana.login()` resolves with addresses only after the key has confirmed
  them. `accountsChanged`, `hana.addresses`, `eth_accounts`, `eth_requestAccounts`, the Stellar signer's and the
  Stellar Wallets Kit module's `getAddress()`, `hana.near.accountId`, the identity token: none carries an address
  before that. `statusChanged` stays `logging_in` until then.
- **New in SDK 0.6.0** (a minor version, with release notes): two `loginProgress` stages, `wallet_found` (a
  returning wallet was recognised and Journear's panel is showing it) and `wallet_new` (a first sign-in to this
  scope). They carry nothing else. The vault sends them only to an SDK of 0.6.0 or later (the hello's version, as
  every newer field is gated today); an older SDK would drop a stage it doesn't know, and is not sent one.
- **What a partner may do with them:** word its own waiting state ("Welcome back" / "Setting up your wallet").
  **What it must not do:** treat `wallet_found` as signed in. There is no address to use and the sign-in can still
  fail.
- **Requests before the key is ready.** A signing or sending request that reaches the vault while a sign-in is
  between `wallet_found` and its end is held, the panel says "Loading your wallet", and the request goes on (to its
  approval) when the sign-in completes, or fails with the sign-in's error. A partner page has no address at that
  point, so in practice this is for wallet kits that queue a request behind `eth_requestAccounts`, and for Home.
  What each signing method does today during a pending sign-in is to confirm in the code at build.
- **The wallet-kit adapters** (`hana.ethereum`, the Stellar Wallets Kit module, `@hana-id/sodax`): no change. They
  resolve addresses when `login()` does.
- **The React bindings** re-render on status and account changes and expose no sign-in stage today [code:
  `packages/react/src/hooks.ts`]. `useHana()` gains `loginStage`, the latest `loginProgress` stage, in 0.6.0. It
  never carries an address.
- **The sample repository** (the Sodax wallet-kit demo, on SDK 0.5.2): works unchanged and shows the panel. Using
  the new stages is optional and comes with its move to 0.6.0. Partner notes: a section in `integration.md` and the
  release notes, saying what the stages mean and that no address arrives early.

## The stay-unlocked limits

Decided on 2026-12-04 (D967 item 3) and **built as its own change, on its own branch (`feat/longer-stay-unlocked`),
with its own independent review. This spec only describes it.**

- **What changes:** an app's default stay-unlocked limits go from 12 hours absolute and 2 hours idle to **23 hours
  50 minutes for both**, for existing apps too (all are test apps). A user who returns to the same site within
  about a day opens their wallet in about a second with no sign-in.
- **Why not 7 days**, as first agreed: the app setting `session_ttl_ms` is at once the on-chain session's length,
  which the contract caps at 24 hours [code: `sessions.rs:43`, `:388`]; the server share's life, which ends with
  the session [code: `apps/api/src/vault/endpoints.ts:306`]; and the limit of auto-approve consents. The database
  caps it at 23 h 50 min [code: `apps/api/migrations/0003_vault.sql:7-9`]. A share that outlived its chain session
  would break everything that requires a live chain session (identity tokens, email-sharing decisions, the wallet
  record, sponsorship) [code: `apps/api/src/identity/token.ts:174` `checkChainSession`], and would weaken the
  owner's lever that ends every session at once, because an unlock doesn't read the chain [documented:
  `architecture.md` "Key persistence across reloads": "No chain RPC"]. That option was looked at and not chosen.
- **The trade-off:** a device left signed in can open the wallet for up to about a day without the user signing in
  again, where today two idle hours end it. Signing out, "sign out this device" in Home, revoking other devices and
  the app's own setting still end it at once, and every request still goes through its approval. For a shared or
  lost device the window is longer; that is what was chosen, for "sign in about once a day".
- **How it meets this spec:** inside the window, the same site needs no fingerprint. Instant sign-in covers what
  the window can't: after it ends, another partner's site, another device.

## Threat model

"Shows" means in Journear's panel or Home's page, display only. No row lets an address reach a partner page or a
Copy button before the key has confirmed it.

| # | Threat | Outcome |
|---|---|---|
| 1 | **Someone can write to the database** | A changed address or salt no longer hashes to the chain's entry: nothing is shown. A deleted or withdrawn row: nothing is shown. They can't make a wrong address appear. They can take the fast display away (row 8) |
| 2 | **The API Worker is controlled** | The same as row 1 for the read: whatever it sends is checked against the chain. For the write: it can hand the vault any salt, but the vault hashes **its own** derived address and signs the result, so the API can't change what is recorded; it can decline to relay (no record, today's wait). It can't write on chain itself: the contract needs a session key's signature. It learns salts and addresses, as it already holds the directory |
| 3 | **The served vault or sign-in code is controlled** (the page-serving trust root, as today) | Total, as today: it holds keys and draws the screen. New, and outlasting the compromise: for wallets that sign in meanwhile and have no entry yet, it can record wrong entries. Those wallets later hit [a mismatch](#a-mismatch) once and then sign in as today until the generation is raised. Entries already recorded can't be changed |
| 4 | **One RPC provider lies** | The two answers differ: nothing is shown, today's wait. It can deny the fast display to anyone it serves. It can't cause a wrong address to be shown. A lie about `opened` gives a plain wait instead of "Creating your wallet" |
| 5 | **Both RPC providers lie together, and the database or API is controlled too** | They can make a wrong short address appear for the few seconds until the key arrives. Then the key disagrees: [a mismatch](#a-mismatch). The user can't copy it and the partner never has it. Left over: a user who reads a short form off the panel and trusts it elsewhere; it is 10 characters of an address. For a linked sign-in, two lying providers can already point the vault at another wallet today (D263's residual); that is not new and not made worse. The two providers must be run by different operators for this row to mean anything ([To confirm](#to-confirm) 5) |
| 6 | **One stolen live session** | It can already derive the key if it has a use left: total, today. New: if the wallet has no entry for a chain it can record a wrong one, with the outcome of row 3. If the wallet has its entries: nothing. See [The attacker with one stolen session](#what-authorises-a-write) |
| 7 | **Rollback to an older valid record** | On chain there is no older record: an entry is written once, never changed, never deleted. An RPC provider serving old state shows fewer entries, never different ones: less is shown. A database restored from a backup has fewer rows, or rows in an earlier state: less is shown. After a raised generation the old generation's entries are not read. A path's addresses never change, so an old true entry is still true |
| 8 | **Deletion** (the database rows, by an attacker or an accident) | Denial only: those wallets sign in as today. But it lasts: the salt is gone, the chain's entry can't be replaced, so those wallets have no fast display until the generation is raised by an upgrade (decision 6). Backups limit this to the rows written since the last one |
| 9 | **Privacy on a public chain** | An entry is a hash under a 256-bit random salt: it shows nothing about an address. What is public and new: that a wallet path has entries, for which chains, and when the first was written; and the session key that wrote them, which ties the write to a sign-in transaction that is already public. The path's identity key is a hash of the scope and the `sub`, which anyone who knows the `sub` can compute, and the `sub` is public in sign-in transactions today. No address is ever on NEAR. One more party sees more than today: the second RPC provider gets a `get_identity` read (with the `sub`, from the user's IP address) at every sign-in, where today it gets one only for a linked sign-in. If the salts leak, a reader can confirm which addresses belong to which Google account: what a leak of the directory already gives |
| 10 | **A copied sign-in token** (they are public in transactions) | No answer from the lookup: it needs the session key's signature. Nothing learned |
| 11 | **A malicious partner page** | Receives no address early. Can't read the panel (another origin's frame). Can cover it or draw a fake one, as it can already draw anything on its own page. It can't make the vault show an address the check didn't pass |
| 12 | **The relayer** | Can decline. Can send a signed write again: nothing changes |
| 13 | **Whoever races the wallet's own first write** | Two honest devices: the database gave both the same salt; both sign the same entry; the second finds it there. A dishonest one needs a session on the path: row 6 |
| 14 | **Someone fills the 8 places with made-up chain names** | Needs a session on the path, and a direct call that pays for itself (the API relays only chains it knows). The wallet's existing entries are untouched; a chain added in future would get no fast display on that wallet until the generation is raised |
| 15 | **The contract's owner** (the council) | As today: an upgrade is total control, after the governance delay. No new owner method, no new setting |
| 16 | **A linked sign-in's holder, or a former one** | May write, like any session on the path. They hold the wallet's key already: a link shares the wallet |
| 17 | **False withdrawal reports** | Need a live session on the path. Denial of the fast display for that wallet, until staff look |

**Residual risks, plainly.**

- The early display is as trustworthy as "two RPC providers did not both lie in the same way, or the database and
  API were honest". It is shown as a wallet loading, never as an address to use, because of that.
- A wallet whose entries are wrong, lost or withdrawn has no fast display until a person acts or the generation is
  raised. It can always sign in.
- Whoever briefly controls the pages or a session can spoil the fast display for wallets that have no entry yet.
  They could already do far worse.
- On a partner's page the user still waits about 7 seconds for the partner's own screens.

## What changes where

| Where | What |
|---|---|
| Contract | [Contract changes](#contract-changes-contractshana-signer): `fingerprints.rs`, one map in state v5, one method, one view, two events |
| `packages/core` | The entry and payload builders (`layouts.ts`), the lookup message, the shared vectors, the new `loginProgress` stages and their SDK minimum, the `wallet_check_failed` code, the API types |
| API (`apps/api`) | Migration `wallet_fingerprints`; `/v1/wallets/record`'s answer gains the rows; `POST /v1/wallets/fingerprints` (recompute, relay); `POST /v1/wallets/fingerprints/withdraw`; `POST /v1/wallets/lookup`; Home's list gains salts; limits; the alerts `fingerprint_mismatch` and `fingerprint_conflict`; the gas table; an admin command to restore a withdrawn record after a person has looked |
| Vault (`packages/web/src/vault`) | The early check (two-provider reads, the lookup, the recompute), the panel's two notices, the comparison when the key arrives, the mismatch path, the write after a sign-in, the hold on requests during a sign-in |
| SDK and bindings | 0.6.0: the two stages, `loginStage` in the React bindings, release notes. No adapter change |
| Home (`packages/web/src/auth/home-page.ts`) | The Addresses tab's check, display-only addresses, Copy only after the wallet is opened |
| Watchdog | Alerts on `wallet_fingerprint_refused`; a count of entries recorded per hour, for a spike |
| Docs | [Docs to update when built](#docs-to-update-when-built) |

Not changed: the sign-in window's pages, the email issuer, the console, the manifest (both RPC providers are
already in it), the sign-in transaction, derivation.

## Tests

- **Shared vectors** (`wallet-fingerprint-v1.json`): the entry for each chain, the payload, the signed message, and
  the inputs that must differ, generated independently in Rust and TypeScript and pinned by hash. The lookup
  message's bytes.
- **Contract unit (`tests.rs`)**, each check with its failing case: paused; no session; a revoked, expired or
  pre-floor session; a session that has not derived; a bad signature; a signature made for a CKD request, for a
  create proof and for a revoke, each refused as a fingerprint signature, and a fingerprint signature refused by
  `derive_key` and `revoke_session`; a wrong generation; 0 and 5 entries; a repeated chain; a bad chain name. The
  rules: written once; the same bytes again change nothing; other bytes change nothing and emit the event; a used-up
  `max_uses = 1` session can write and its `used` doesn't move; a linked sign-in's session and an exit session write
  under the root's path; the ninth chain is refused; a replay changes nothing; storage is charged to a direct caller
  and not to a sponsor; the view for a path with none; `migrate` v4 → v5 leaves the map empty and every session
  usable.
- **Sandbox (`contracts/integration-tests`)**: gas of the write with a test that fails above a budget; bytes per
  record; a full sign-in, write and view against the mock MPC; the v4 → v5 upgrade rehearsed with live sessions (the
  passkey spec's rehearsal), then a write from a session opened before the upgrade.
- **API (vitest)**: the lookup's refusals in order: no token; a valid token with no session signature (the copied
  token); a signature by another key; a token for another app; an expired token; a nonce for other session
  parameters; the fourth lookup for one session key; a pending member; `pending`, `refused` and `withdrawn` rows not
  served; every "no" after authentication byte-identical; nothing in the logs. The write: an entry that doesn't
  recompute is not relayed; two first writers get one salt; the chain's answer sets each row's state; a second
  relay for one session key is refused. The withdrawal: needs a live session on the path; rows stop being served.
- **Web unit (vitest)**: the early check never delays `/v1/login` (an ordering test with a slow lookup and slow
  providers); the decision table: providers disagree, one unreachable, no record, a path that differs, one chain
  failing and two passing, the time limit, a late answer dropped; a linked sign-in shows nothing before the notice's
  answer and nothing at all after "I didn't do this"; the mismatch path in order (zeroed, reported, remembered,
  revoked, rejected); the write is signed only for rows that equal the derived address; an SDK older than 0.6.0 is
  sent no new stage; **no port message before `done` contains an address** (asserted over every message of a
  sign-in).
- **Playwright, in Chromium, Firefox and WebKit**: a returning wallet (the panel, then the confirmed sign-in);
  another partner's site in the same scope in the same browser; a first-ever sign-in ("Creating your wallet"); the
  fallback with one provider's answer changed by a route; a mismatch (a seeded wrong record) ending in a refused
  sign-in and a normal one after; a linked sign-in's order; Home's Addresses tab before and after the wallet is
  opened; the panel's text not selectable. Each run records the time from the token to the panel.
- **By hand:** Safari on an iPhone and a Mac against sandbox-dev (timings, and that the panel shows inside a
  partner's page with Safari's storage rules); the sample repository's Sodax demo on 0.5.2 and on 0.6.0.

## Audit scope and timing

**What follows from what is decided.** The first audit covers today's system, contract v4 (D960, D965). Passkeys
are reviewed on their own after it, as contract v5 (D966). The fingerprint ships in v5 (D967 item 2). So **the
fingerprint is reviewed in the passkey follow-up review, not in the first audit**, and is on mainnet only after
that review, before the address freeze like everything else (D965).

What that implies:

- **On testnet** it can run as soon as the v5 contract is on sandbox-dev, which needs the passkey contract pieces
  (pieces 1 to 3 of `passkey-spec.md`, about 19 to 25 working days) but not the passkey pages. Ask for the v5
  upgrade to go to sandbox-dev when the contract is ready, not when all of passkeys is (decision 7).
- **The first audit's frozen commit** should not carry half of this. The vault and API parts are either merged
  with the feature off and named in the scope as out of scope, or merged after the freeze. Recommended: after the
  freeze if the audit starts within weeks; the build takes about as long as that anyway.
- **The follow-up review grows a little.** The contract part is small (about 150 to 250 source lines, estimate)
  and touches no existing method. The vault's sign-in path and the new endpoints are key-handling code and belong
  in the "should" tier. Tell the firm with the passkey note.
- **D966's exception still applies:** if the firm can't start until passkeys have finished on testnet, everything
  goes into the one audit, this included.

**The choice, if the Tech Lead wants instant sign-in sooner than passkeys** (decision 7): build the fingerprint
as a v5 of its own now, and passkeys as v6. It could then be inside the first audit if it is built, tested and on
testnet before the freeze (about 5 to 6 weeks; not possible if the audit starts in 3 to 4). The cost: it changes
D967 item 2; two governed upgrades and two migrations instead of one; the passkey change is rebased onto it. Not
recommended: the gain is a few weeks on testnet, and the stay-unlocked change already gives returning users most
of the benefit now.

## Build plan

Each piece is a reviewable PR (or a few), in dependency order. Days are working days of build and review
[estimate].

| # | Piece | Needs | Days |
|---|---|---|---|
| 0 | **Measure first, on sandbox-dev, before anything is built:** today's stages again (our checks, NEAR, the MPC), and what the early check would cost: `get_identity` on both providers side by side, and one API round trip of the lookup's shape; in Chrome, Firefox, **Safari on a Mac and on an iPhone**; from Malaysia. If the two reads and the API call don't fit in about 1.5 s at the median, the design's promise is restated before the build starts | nothing | 1–2 |
| 1 | The interim Home change: no Copy on addresses that come only from the database (decision 4) | decision 4 | 0.5–1 |
| 2 | `packages/core`: the builders, the vectors, the types | this spec approved | 1–2 |
| 3 | Contract: `fingerprints.rs`, the map in v5, tests, gas and storage measured | 2; the passkey v5 state struct (or its own, decision 7) | 3–4 |
| 4 | API: the migration, the write path, the lookup, the withdrawal, Home's list, limits, alerts, the admin command | 2 | 4–5 |
| 5 | Vault and SDK: the early check, the panel, the comparison, the mismatch path, the write, the hold; SDK 0.6.0 and the React bindings | 2 (beside 4) | 5–7 |
| 6 | Home's Addresses tab | 4, 5 | 2–3 |
| 7 | Watchdog alerts, the playbook, operations notes | 3 | 1–2 |
| 8 | End-to-end tests in three browsers, an internal security review with fixes, reference docs, partner notes | 4, 5, 6 | 5–7 |
| 9 | sandbox-dev: with the v5 governed upgrade; measure again; the sample repository | 8; the v5 upgrade | 2–3, plus the upgrade's wait |

Pieces 2 to 8 are about 21 to 30 working days, **4 to 6 weeks**, most of it beside the passkey build. Piece 9
waits for the v5 contract. The user-facing sentences (the panel's two notices, the mismatch message, Home's
wording) are approved by the Tech Lead from screenshots, as for the link notice (D961).

## What the Tech Lead does

1. Answers the [8 decisions](#decisions-for-the-tech-lead-open).
2. Sends [Appendix A](#appendix-a-three-questions-for-nears-mpc-team) to NEAR's MPC team (decision 8).
3. Tells the audit firm, with the passkey note, that the passkey change also carries this
   ([Audit scope and timing](#audit-scope-and-timing)).
4. Approves the wording from screenshots.
5. Runs the Safari checks on their own devices with the build (piece 0 and piece 8).
6. Before mainnet: confirms the two RPC providers are run by different operators ([To confirm](#to-confirm) 5).

## The decisions and their reasons

1. **One fingerprint per chain, written once; or one for the whole list, replaceable.** D967 item 1 says "a salted
   hash of (domain tag, salt, path, derivation version, chain list, addresses)", one hash. Recommended: the same
   contents, as one hash per chain. Reasons: an entry then never has to change, so a session stolen later can
   change nothing and there is no older record to roll back to; two apps on one scope that know different chains
   (finding 6) don't write different hashes for one wallet; a new chain adds an entry. The other choice is simpler
   to describe (one value per wallet) and lets a wallet repair its own record, at the price of letting any later
   session replace it. Cost to change later: a raised generation and a contract upgrade; no address moves.
2. **Where the early addresses show on a partner's page.** Recommended: Journear's own panel inside the partner's
   page, short addresses, while the sign-in window closes as today. The other choice keeps the sign-in window open
   on a "Loading your wallet" page until the key arrives: more room, full addresses possible, but the user stays in
   a second window for 7 seconds instead of returning to the app, and a full address on screen is easier to misuse
   if the check was fooled. Cost to change later: pages only.
3. **Copy in Passport Home needs the wallet opened first.** Recommended, because it is what D967 item 5 says:
   an address is display only until the key has confirmed it. The cost is real: today Home copies an address with
   no wait; after this it takes Home's fresh sign-in, about 7 seconds, once per visit to that wallet. The other
   choice lets Copy rest on the check alone: then a wrong address could be copied if both RPC providers and the
   database were wrong together, which is far better than today (the database alone) but is the one place a
   display-only rule would be relaxed. Cost to change later: pages only.
4. **Remove Home's Copy on database-only addresses now.** Recommended: yes, as a small change of its own, before
   any of this is built. Today a changed database row is one tap from a deposit to the wrong address (the accepted
   risk at `security.md:1970-1972`); D967 item 4 rejects exactly that for the new feature. Until the fingerprint
   exists the addresses stay visible and Copy appears after the wallet is opened. Not doing it leaves the risk as
   accepted for some months. Cost to change later: none.
5. **After a mismatch.** Recommended: that wallet's record is withdrawn and it signs in as today until a staff
   member has looked and restored it, or the generation is raised. The other choices: let the wallet's own vault
   write a corrected record (needs replaceable entries, decision 1's other answer), or keep showing the record
   (the user would be signed out at every sign-in). Cost to change later: API and pages only.
6. **A lost database.** The salt is random and kept only in the database. If rows are lost, the chain's entries
   can't be matched or replaced, and those wallets have today's wait until an upgrade raises the generation.
   Recommended: accept that; it is denial only, backups bound it, and a reset exists. The other choice derives the
   salt from the wallet's key, so that any full sign-in can rebuild the row: it heals itself, and two devices can
   never disagree, but it is a new value derived from the key and sent to the server, where today only addresses
   and signatures leave the vault [code: `derivation.ts:21-23`], and a mistake in that code is a mistake next to
   private keys. D967 item 5 says no derivation changes. Cost to change later: a raised generation.
7. **Timing.** See [Audit scope and timing](#audit-scope-and-timing). Recommended: keep D967 item 2 (one upgrade,
   with passkeys, reviewed with them) and ask for the v5 contract on sandbox-dev as early as it is ready.
8. **The three questions for NEAR.** Recommended: send them now. They decide whether
   [the later option](#a-later-option-a-proof-signed-by-the-mpc) exists at all, and nothing here waits for them.

## A later option: a proof signed by the MPC

Described as an option only. Not designed, not planned, and dependent on three answers only NEAR's MPC team can
give ([Appendix A](#appendix-a-three-questions-for-nears-mpc-team)).

The idea: a CKD answer is, in effect, a signature by the MPC network's key over the account that asked and the
path it asked for [code: `packages/core/src/ckd.ts:8-13`: the secret is `msk·H(network key ‖ app_id)`, with
`app_id` a hash of the calling account and the path, checked by a pairing against the pinned network key]. If the
contract, on a live session's word, asked the MPC for the answer on a path that **encodes a record's hash**, and
that answer were published, anyone holding the pinned network key could check offline that `hana-signer` vouched
for that record. The browser would then need no RPC provider to agree with another: it would check one value
against a key it already pins.

What it would improve: threat rows 4 and 5 (the RPC providers) go away for the display. What it would not: it
still proves only that a session holder recorded those addresses (finding 4), so display-only and the comparison
with the key stay. What it costs: an MPC request per record (seconds, and its fee), a contract change, and a new
use of the MPC that its team has to agree is safe.

## To confirm

| # | What | When |
|---|---|---|
| 1 | The timings: today's stages, and the early check's two-provider reads and API call, per browser, Safari on a Mac and an iPhone included | Piece 0, before the build |
| 2 | Gas and storage of the write; the contract's size | Piece 3, sandbox |
| 3 | What each signing method does today when it arrives during a pending sign-in, and that holding it changes nothing for existing SDKs | Piece 5 |
| 4 | That the panel (the vault's element) is shown reliably during a sign-in in every SDK version in use, and how it looks at 320×72 with two or three short addresses | Piece 5, with screenshots |
| 5 | That an environment's two RPC providers are run by different operators; on mainnet this becomes a readiness row | Before mainnet |
| 6 | The API's RPC rate limits with two more view calls per sign-in from each browser, and the public testnet RPC's limits | Piece 0 |
| 7 | D1's backup window and how a restore of `wallet_fingerprints` is done | Piece 4 |
| 8 | Wallets opened before contract v3 on sandbox-dev (not marked `opened`): they will read as "Creating your wallet" once. Test data only | Piece 5 |
| 9 | Whether automatic linking's sign-in can show the wallet early in a later change | After the build |
| 10 | The three answers from NEAR's MPC team | Any time |
| 11 | The migration number, and the order of the new storage key among the passkey change's | Pieces 3 and 4 |
| 12 | The size of the follow-up review with this in it, from the audit firm | With the passkey note |

## Docs to update when built

`architecture.md` (the sign-in flow, "Wallet directory", "Data stores", Home), `security.md` (the invariants, "What
a compromise gives", Home's residual at lines 1970-1972, which this closes), `contract-interface.md` (the method,
the view, the events, the payload, gas), `api.md` (the three endpoints, the record's new answer), `integration.md`
and `partner-start-here.md` (the two stages; no address arrives early), `platform-guide.md`, `operations.md` (the
alerts, restoring a withdrawn record, raising the generation), `playbooks.md` (a fingerprint mismatch),
`hana-home-spec.md`'s reference successor for the Addresses tab, `mainnet-readiness.md` (row 4.25's storage; a row
for two independently run RPC providers), `passkey-spec.md` while it is a draft (the v5 state and the follow-up
review's size), `roadmap.md`, `docs/README.md`, and `decisions.md` for each decision above as it is made.

## Sources

Code, all on `origin/next` @ `39678870`: `contracts/hana-signer/src/{lib.rs, sessions.rs, links.rs, migrate.rs}`;
`packages/web/src/{path-check.ts, near-call.ts}`, `packages/web/src/vault/{login.ts, vault.ts, record.ts}`,
`packages/web/src/client/{client.ts, vault-connection.ts}`, `packages/web/src/auth/home-page.ts`,
`packages/web/src/stellar-wallets-kit.ts`; `packages/core/src/{wallet-record.ts, derivation.ts, ckd.ts,
protocol.ts}`; `packages/react/src/hooks.ts`; `apps/api/src/{login.ts, directory/record.ts, home/apps.ts,
home/identity.ts, vault/endpoints.ts, identity/token.ts}`; `apps/api/migrations/{0003_vault.sql,
0011_wallet_directory.sql}`; `envs/sandbox-dev.json`. Docs: `architecture.md` ("Login, one transaction", "Key
persistence across reloads", "Data stores"), `security.md` (Home's residual), `context.md` (the October timings and
gas), `hana-home-spec.md` ("Wallets and export"), `passkey-spec.md` ("What the passkey signs", "Contract changes",
"Gas, storage and size", "Build plan and timeline"), `decisions.md` (D179, D263, D755, D762, D960 to D967).

Outside: the NEAR protocol configuration, read from the public testnet RPC (`EXPERIMENTAL_protocol_config`, final
block) on 2026-12-04: protocol version 89; `ed25519_verify_base` 210 Ggas, `ed25519_verify_byte` 9 Mgas;
`sha256_base` 4.54 Ggas, `sha256_byte` 24 Mgas; `storage_write_base` 64 Ggas, `storage_read_base` 56 Ggas;
`storage_amount_per_byte` 10^19 yocto; `num_extra_bytes_record` 40. The Tech Lead's instant sign-in study of
2026-12-04 (kept outside the repository) for the timing split and the options compared.

## Appendix A: three questions for NEAR's MPC team

To send as written. They concern an idea we are not building yet; we would like to know whether it is possible
before we design it.

---

**Subject: three questions about Confidential Key Derivation (CKD), for a possible later feature**

We use CKD on testnet from a contract of ours (`request_app_private_key`, with the publicly verifiable app key).
We are considering, for later, using a CKD answer as a public proof: our contract would request the answer for a
dedicated derivation path that encodes a 32-byte hash, the answer would be decrypted and **published**, and anyone
could check it against the network's public key (`e(H, pk) = e(sig, G2)`, with `H` computed from the network key
and the `app_id` of our contract and that path). It would show, offline, that our contract asked for that exact
path. The paths used this way would never be used for a wallet key.

1. **Path strings.** Does the MPC contract accept any UTF-8 string as `derivation_path`, and is there a length
   limit? We would need about 100 to 150 bytes (a fixed prefix, an identifier and 64 hexadecimal characters). Is
   the way `app_id` is computed from the calling account and the path (as in `near-mpc-crypto-types`' `kdf.rs`)
   stable, or may it change in a later version?

2. **Publishing an answer.** Is it safe to make public the decrypted CKD secret for a path, when that path is used
   for nothing else? In particular: does knowing `msk·H(pk ‖ app_id)` for paths we choose tell anyone anything
   about the secret for any **other** path of the same or another account, beyond what a BLS signature on a chosen
   message would? Is there anything in the protocol (the encryption to the app key, the proofs, rate limits or
   fees) that assumes an answer stays secret?

3. **The network key over time.** Is the CKD domain's public key the same before and after a resharing or a change
   of the node set, so that an answer published today still verifies against the same key next year? If the key
   can ever change, how is that announced, and would the secrets for existing paths change with it?

Thank you. A short answer to each is enough for us to decide whether to take the idea further.

---

Notes for us, not part of the message: question 3's second half matters far beyond this idea, since every
wallet's key is a CKD secret under that network key; if the answer is anything but "it never changes", it goes to
the Tech Lead at once and into `mainnet-readiness.md`.
