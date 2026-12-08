# Instant sign-in spec (draft, parked)

**Status: DRAFT, PARKED: direction to be decided. Nothing is built, and nothing is to be built from this file until
the Tech Lead chooses a direction (D967, 2026-12-04).** Reviewed once independently (PR 198) and revised the same day;
the corrections are listed under [What the review changed](#what-the-review-changed). The code was read on
`origin/next` @ `39678870`; the branch is merged with `next` @ `31fcf377`, which changed tests and one roadmap row
only.

**Why it is parked, in plain words.** The design below is safe, but on a fresh sign-in it delivers little: a "your
wallet is loading" message. The partner's own screens still take about 7 seconds, and today the sign-in window is on
screen for that whole wait anyway. The change that removes the wait for a returning user is the longer stay-unlocked
window, which is being built now. The fingerprint would ship inside the passkey contract change, whose contract work
is weeks away, so nothing is lost by waiting.

**What is to be decided later, before the passkey contract work reaches that part** (piece 3 of
`passkey-spec.md`'s build plan):

- **A.** Build it as designed here, with the early wallet shown in the sign-in window. **Closed by the Tech Lead on
  2026-12-08** (below).
- **B.** A, and also give the partner's page the addresses marked "not yet confirmed", for reading only (balances, a
  greeting), through a separate opt-in event; copying, deposits and signing still wait for the key. This would
  reverse D967 item 5's display-only rule. Sketched under [Option B](#option-b-not-designed); not designed.
- **C.** Stay as today: not built.

**Chosen for now: C.** Inputs suggested for choosing again (the review's): the timings measured again on
sandbox-dev, Safari included; NEAR's answers to the three questions in
[Appendix A](#appendix-a-three-questions-for-nears-mpc-team); and how much the stay-unlocked change solved in
practice.

**2026-12-08: A is closed** (the Tech Lead, "let's close A"; D967's dated line). A brings no speed: it turns a
roughly 7-second blank wait into a 7-second wait with "Loading your wallet" and the addresses on screen, while adding
contract code, a database carrier and a new way to fail. **What is left is B or nothing (C).** It is still decided
before the passkey contract work reaches its piece 3, with the same three inputs. B builds everything A would, so the
design below still applies if B is chosen. The [Words only](#words-only-with-no-fingerprint) note was not part of
this decision.

**2026-12-08, later: the timings measured again (D977).** Five fresh Google sign-ins by the Tech Lead on the deployed
demo took a median **14.3 s** from the token to the addresses, not the 7 s this spec assumed: `verify` 2.2 s, then
`chain` 12.3 s, of which 7.5 s is `POST /v1/login` and about 4.7 s comes before it. For a sign-in that opens a linked
wallet (a member), that 4.7 s is mostly one read of both NEAR providers side by side (`confirmPath`), which waited for
sandbox-dev's slow second provider, `rpc.testnet.near.org` (3.2 to 3.7 s a read). The second provider is being
swapped to dRPC (about 0.25 s). So **B's early result is not "about 1 second" after the token**: with a fast second
provider it would come roughly 6.6 s after the token on today's flow, and an estimated 3 to 4 s once the slow read is
gone, against about 14 s for today's whole sign-in (the main session's estimates from those stages, not measured).
B or nothing stays undecided.

If it is taken up, this file becomes the source of truth for the build once approved. Reference docs
(`architecture.md`, `security.md`, `contract-interface.md`, `api.md`, `integration.md`, `operations.md`,
`playbooks.md`) are updated in the same branches as the code, not now.

## Decisions for the Tech Lead

What D967 already decided is in [What D967 decided](#what-d967-decided-and-what-the-design-found) and is not asked
again. Row 0 is the one that matters now. Rows 1 to 9 are **for when this is taken up again**; each gives the
author's and the independent reviewer's recommendation, and says where they differ. The reasons are under the same
number in [The decisions and their reasons](#the-decisions-and-their-reasons).

| # | The question | The author recommends | The reviewer recommends | State |
|---|---|---|---|---|
| 0 | **A, B or C** (above) | C until the three inputs are in; then A, unless the measurements show the message is not worth a contract change | A as corrected, or C; B only as a reversal of D967 item 5, the Tech Lead's to make | **Chosen: C for now (parked), the Tech Lead 2026-12-04. A closed, the Tech Lead 2026-12-08: B or nothing (C) is left.** Decided again before passkey piece 3 |
| 1 | One fingerprint per chain (Stellar, EVM, NEAR), each written once and never changed; or one for the whole list, which a later sign-in may replace? | One per chain, written once. It refines D967 item 1 | The same, with two limits said plainly: the protection holds per chain only, and the contract accepts only a fixed list of chain names | For when this is taken up again |
| 2 | Under A, where does the early wallet show, and does it show any address characters? | First draft: Journear's small panel in the partner's page. **That was wrong about what is on screen.** Now: the sign-in window, which is still open. **And, after the Tech Lead's decision for Passport Home (no short forms there; the reason given with the recommendation: 6 and 4 characters protect nothing): words only, no address characters, which needs no fingerprint at all** ([Words only](#words-only-with-no-fingerprint)) | The sign-in window, through the existing encrypted follow-up channel, with short forms. The panel in the partner's page only where the window has already closed, with fixed words and no address. (The review came before the Home decision) | For when this is taken up again. The two agree on where; whether short forms show is open |
| 3 | After a mismatch on a chain (the key says another address than the one shown), how does that wallet get its fast display back? | First draft: staff restore it after looking. Now: no staff restore | No staff restore command: staff can't tell which address is true. Only the chain that disagreed is withdrawn; a raised generation (a contract upgrade) is the reset | For when this is taken up again. The two now agree |
| 4 | Should a mismatch refuse the sign-in at all? The derived key is right either way | Keep D967 item 5 (the sign-in ends and staff are alerted), because a wrong address was on screen. The other choice finishes the sign-in, replaces what was shown and alerts | Raised it as a question, with no recommendation | For when this is taken up again. Changing it changes D967 item 5 |
| 5 | If the database loses a wallet's record (an accident, a restore, or the directory's own deletion rules), that wallet has today's wait until a contract upgrade. Accept, or make the salt rebuildable? | First draft: accept. Now: make the salt a value the API works out from a secret it holds and the wallet's path, so the row is rebuilt at the next full sign-in; accept the loss only if one more long-lived secret is not wanted | Raised the rebuildable salt as a third option, at the cost of one more secret | For when this is taken up again |
| 6 | A partner that runs its own Google client can ask the lookup for its own users' salts. A salt with an address is a proof, for good, that anyone can check against the public chain. May the lookup hand salts to such partners? | Yes, if the partner's identity token already ties the user to the address; to confirm before building. Otherwise such scopes get no fast display | Named it an open point, with no recommendation | For when this is taken up again |
| 7 | Bring the passkey contract (v5) to sandbox-dev as soon as the contract is ready, not when all of passkeys is? | Yes | Agrees. (That it ships with v5 is D967 item 2 and is not asked again) | For when this is taken up again |
| 8 | **A condition, not a choice:** the check rests on two NEAR RPC providers run by different operators. sandbox-dev's two are, by the repo's own notes, one operator today | Build only for an environment that can name two separately run providers; confirm sandbox-dev's first, in piece 0 | The same: a named condition for building at all | For when this is taken up again |
| 9 | Send the three questions in Appendix A to NEAR's MPC team? | Yes, now: the answers are one of the suggested inputs | No objection | The Tech Lead's to send |

Settled since the first draft, and no longer asked: Passport Home shows no recorded address at all until the wallet
is opened there (first draft's rows 3 and 4; built now on `fix/home-address-copy`, PR 201, D967); the stay-unlocked
limits (D967 item 3, built on `feat/longer-stay-unlocked`).

## Contents

- [Decisions for the Tech Lead](#decisions-for-the-tech-lead)
- [Summary](#summary)
- [What the review changed](#what-the-review-changed)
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
- [Option B, not designed](#option-b-not-designed)
- [Words only, with no fingerprint](#words-only-with-no-fingerprint)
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
change, so they can be recorded once and shown at the next sign-in, provided the browser can prove the record is one
that a session on that wallet wrote.

The design (option A), in seven lines:

1. **The fingerprint.** For each chain, a SHA-256 over a fixed text, a 32-byte salt, the signer account, the wallet
   path, the derivation version, the chain's name and the address. 32 bytes. It says nothing about the address to
   anyone who doesn't hold the salt.
2. **On chain, once per chain.** After a full sign-in has derived the key, the vault asks the `hana-signer` contract
   to record the fingerprints under the wallet's path. The contract accepts the write only with a signature by the
   key of a live session on that path that has already been used. An entry is written once and never changes.
3. **The database carries the rest.** The API keeps the address and the salt beside the wallet directory, and hands
   them only to a caller that presents the fresh sign-in token **and** a signature by the session key that token is
   bound to. A token copied from the chain is not enough.
4. **The check, in the browser.** At a later sign-in the vault reads the wallet's path and its fingerprints from two
   NEAR RPC providers separately, recomputes each fingerprint from what the API sent, and counts an address as
   checked only if both providers and the recomputed value agree.
5. **Shown only once the real sign-in has chosen its wallet.** The check runs beside the sign-in, but nothing is
   shown until the sign-in itself has decided which wallet it opens, with no link being made, and that wallet is the
   one the check looked at. Anything missing, late or different: today's wait, nothing shown.
6. **Display only, in the sign-in window.** The early wallet appears in the sign-in window, which is still on screen,
   in short form, with nothing to copy. The partner's page receives no address, and no part of one, until the key
   has been derived and has confirmed it, exactly as today.
7. **Confirmed by the key.** When the key arrives, the vault compares. Equal: the sign-in completes as today.
   Different: the sign-in is refused, the session ended, that chain's record withdrawn and staff alerted.

Addresses: none moves. Nothing here is an input to a path, a key or an address.

**What it changes for the user, and what it does not.** During a sign-in today the sign-in window stays open and
says "Finishing sign-in…" until the key is ready. With option A, about a second in, it would say "Loading your
wallet" with the wallet's short addresses (or "Creating your wallet" the first time). The wait is the same length.
The partner's own screens (balances, a deposit address) still appear when the key is ready. **That limit is why the
Tech Lead parked this**: it makes the wait a known wallet loading, not a shorter wait. The longer stay-unlocked
window ([below](#the-stay-unlocked-limits)) is what removes the wait for a user who returns to the same site within
about a day.

**One thing the Tech Lead's later decision for Passport Home changes.** On the same day they decided that Home shows
no short form of an address it can't yet prove. The reason given with the recommendation they agreed to: 6 and 4
characters protect nothing. Applied to the sign-in
window, option A would show words only, and words need no fingerprint: the contract already knows whether a wallet
exists. That smaller variant is under [Words only, with no fingerprint](#words-only-with-no-fingerprint). It is the
author's note, not a decision.

## What the review changed

An independent review of the first draft (PR 198, 2026-12-04) found the design safe and found these to correct. Each
was checked against the code before it was written in. "M" are the review's main points, "S" its smaller ones.

| # | What was wrong or missing | Where it is now |
|---|---|---|
| M1 | The draft said the sign-in window closes and the user waits on the partner's page. In an environment with an email issuer the window stays open on "Finishing sign-in…" until the vault's last word, which is sent after the key is derived | [Current state](#current-state-and-baseline), [What each surface shows](#what-each-surface-shows-and-when), decision 2 |
| M2 | The draft could show a wallet before the sign-in had decided which wallet it opens | [One rule for showing anything](#one-rule-for-showing-anything) |
| M3 | The panel's words reach the partner's page, so a short address in them would too | [What each surface shows](#what-each-surface-shows-and-when): fixed words, no address characters; the test covers short forms and fragments |
| M4 | Passport Home: the draft disagreed with what is being built now; "for a few seconds" is wrong for Home; Home can't use the vault's report route | [Passport Home](#passport-home), threat row 5 |
| M5 | The mismatch path: the report was not awaited; the check could run again on the same page; the report shared a limit that unauthenticated calls can use up; it withdrew the whole wallet; a staff restore that staff can't judge; alerts with no limit | [A mismatch](#a-mismatch), [the withdrawal](#the-withdrawal) |
| M6 | Three statements claimed too much: "written once limits poisoning", "every such party can already derive the key", and a salt leak being "what a directory leak already gives" | Finding 4, [the attacker with one session](#what-authorises-a-write), threat rows 6 and 9, decision 6 |
| S1 | `passkey-spec.md` did not say the fingerprint map may join v5; a root removed by `retire_root` was not covered | A pointer in `passkey-spec.md`; [the situations](#the-situations) |
| S2 | The signed payload named neither the signer nor the path, and a session key can be registered again after it expires | [What authorises a write](#what-authorises-a-write) |
| S3 | Any chain name was accepted; the derivation version was not in the map's key | [Contract changes](#contract-changes-contractshana-signer) |
| S4 | The API would relay for any `key_index`; the storage charge needs the map flushed first | [The write path](#the-write-path), [Contract changes](#contract-changes-contractshana-signer) |
| S5 | "One relay per session key" contradicted "can simply be sent again" | [The write path](#the-write-path) step 5 |
| S6 | "Are the two RPC providers separate operators" was left for before mainnet | Decision 8, [piece 0](#build-plan), [Current state](#current-state-and-baseline) |
| S7 | The lookup counted the app's quota before the caller had proved anything | [The read](#the-read-post-v1walletslookup) |
| S8 | The vault's sign-in path was placed in the review's "should" tier and behind a runtime switch | [Audit scope and timing](#audit-scope-and-timing) |
| S9 | Decision 7 asked D967 item 2 again | Decision 7 |
| Notes | A restore bringing back a withdrawn row; the wallet record after an unlock; Home's list and the directory; the directory's deletion rules; a rebuildable salt; whether a mismatch should refuse; an early "who is this" hint | Threat row 7, [the write path](#the-write-path), [Passport Home](#passport-home), decisions 4 and 5, [To confirm](#to-confirm) |

## How to read the claims

- **[code]**: read in the code on `origin/next` @ `39678870` (file given).
- **[measured]**: read from the public NEAR testnet RPC (`EXPERIMENTAL_protocol_config`, final block) on 2026-12-04,
  or from a measurement the repo already records (the doc is named).
- **[documented]**: read in a doc of this repo or an outside primary source (named).
- **[estimate]**: this spec's estimate or design proposal.
- **[to confirm]**: not verified; collected under [To confirm](#to-confirm).

## What D967 decided, and what the design found

Decided by the Tech Lead on 2026-12-04 (D967):

| D967 | In this file |
|---|---|
| The direction: **C for now, parked**; A, B or C to be decided before passkey piece 3 (A closed on 2026-12-08: B or C is left) | The status block, decision 0 |
| 1. If built: an on-chain fingerprint with the database as the carrier; written once, authorised by the live session; a salted hash; the browser recomputes it and reads the chain through two independent RPC providers; anything missing or different falls back to today's wait | [The fingerprint](#the-fingerprint), [What authorises a write](#what-authorises-a-write), [Flows](#flows). One refinement is proposed: one fingerprint per chain (decision 1) |
| 2. If built: in `hana-signer`, in the same upgrade and migration as the passkey contract change (v5) | [Contract changes](#contract-changes-contractshana-signer), [Audit scope and timing](#audit-scope-and-timing) |
| 3. The stay-unlocked window is lengthened, inside the on-chain session: 23 h 50 min absolute and idle (from 12 h and 2 h), for existing apps too; with it a fixed 2-hour limit on the key in memory (the build's own addition, told to the Tech Lead), and a stored last-use time per signed-in browser (D610 reopened) | [The stay-unlocked limits](#the-stay-unlocked-limits). Described only; built on its own branches |
| 4. Addresses from the database with no proof: rejected | No flow here shows a database address without the check |
| 5. Early addresses are display only; a mismatch signs the user out and alerts; nothing before the linked-wallet notice; a request before the key is ready waits behind "Loading wallet"; a first-ever sign-in says "creating your wallet"; no address or derivation change. (Option B would reverse the display-only rule) | [Flows](#flows), [What each surface shows, and when](#what-each-surface-shows-and-when) |
| 6. Passport Home's Addresses tab: fixed now, on its own branch (`fix/home-address-copy`, PR 201): a recorded address is not shown at all until the wallet is opened in Home (only the chain's name, "hidden until you open your wallet"); an "addresses only" way to open it; then addresses worked out in the browser; a mismatch there warns the user, shows the derived addresses and alerts staff | [Passport Home](#passport-home) |
| 7. Not built: the sign-in window remembering addresses across partners; a passkey-signed record (the 32 reserved bytes stay); handing the key across partners. An MPC-signed proof is a later option, pending three answers from NEAR | [Goals and non-goals](#goals-and-non-goals), [A later option](#a-later-option-a-proof-signed-by-the-mpc), [Appendix A](#appendix-a-three-questions-for-nears-mpc-team) |

What the design found. Each is a point for the Tech Lead or a reviewer, not something designed around silently.

1. **The gain is a known wallet, not an earlier app, and the sign-in window is already there to show it.** D967
   item 5 keeps early addresses from the partner's page, so the partner's balances and deposit screens still wait for
   the key. And the user is not looking at the partner's page during the wait: the sign-in window is still open
   (review M1).
2. **A sign-in token alone can't be the key to the record.** Every Google token used in a sign-in is public for good
   in the transaction's arguments [code: `architecture.md` "Data stores"], and stays valid for up to an hour. An
   endpoint that answered to "a fresh token" would hand any reader of the chain the salt and the addresses for that
   user. The read therefore also needs a signature by the session key the token's nonce commits to, which never
   leaves the vault ([The API and the database](#the-api-and-the-database)).
3. **The write can't spend a session use.** In the default mode a session has `max_uses = 1` [code:
   `packages/web/src/vault/login.ts:919`], and the server share is created only for a session that is used up
   (`used === max_uses`) [code: `apps/api/src/vault/endpoints.ts` `spentSession`]. Giving every session a second use
   for the write would also leave every session with a spare use that could derive the key a second time. So the
   write is authorised by a signature of its own that counts no use
   ([What authorises a write](#what-authorises-a-write)).
4. **The contract can't check that a fingerprint is true.** It can't derive an address. Whoever can sign with the
   key of a session on the path can write any 32 bytes. This is the same limit the wallet directory has today ("a
   row only proves that the session's holder also holds that key, not that Hana derived it") [code:
   `apps/api/src/directory/record.ts`, D762]. Such a party has usually been given the wallet's key by the MPC, **but
   not always**: a session's use counts as spent when the contract forwards the request, whether or not the MPC
   answers [code: `contracts/hana-signer/src/sessions.rs:349-358`], so a session with `used = 1` whose MPC call
   failed can write though nobody received a key through it. `used ≥ 1` proves an attempt, not a derivation. Writing
   once limits what such a party can do **per chain**: to chains that have no entry yet (review M6).
5. **A mismatch must not become a lock-out.** If the same wrong record were shown again at the next sign-in, the
   user could never get in. The design withdraws the chain's record at the first mismatch, awaits that report
   before it ends the sign-in, and stops checking on that page ([A mismatch](#a-mismatch)).
6. **Two apps on one scope can know different chains.** A partner on an SDK older than 0.4.0 has no NEAR address; a
   newer one has [code: `packages/core/src/wallet-record.ts`, D755]. One entry per chain removes the question of
   whose list wins. It also means that for such wallets the NEAR entry is still unwritten, and so is every wallet's
   entry for any chain added later: those are open to whoever writes first (finding 4).
7. **An "own" path is read from one RPC provider today.** Only a path that belongs to another identity (a linked
   sign-in) is confirmed on two [code: `packages/web/src/path-check.ts:1-12`, `vault/login.ts` `ownPath`]. The early
   check reads every path on both. The sign-in itself keeps today's rule.
8. **"Two providers" protects only if two operators run them, and sandbox-dev's are one today** by the repo's own
   notes (decision 8, [Current state](#current-state-and-baseline)).

## Goals and non-goals

Goals (of option A):

- In every situation except a first-ever sign-in to a scope and a sign-in that makes a link, show which wallet is
  loading about a second after the vault has verified the sign-in token, while the key is derived in the background.
- A wrong address is never shown on the word of the database, the API, or one RPC provider.
- Nothing a partner page receives changes: addresses, and any part of one, reach it only after the key confirms
  them.
- A wallet without a fingerprint, or a failed check, signs in exactly as today, at today's speed.
- No address, path or derivation changes.

Non-goals (not in this design):

- **The sign-in window remembering addresses across partners** (D967 item 7): the fingerprint covers that case with
  no state in the browser.
- **A passkey-signed record.** The 32 reserved bytes in the passkey design stay all zero (`passkey-spec.md` "What
  the passkey signs"; D966 decision 5).
- **Handing the key from one partner's vault to another's.**
- **Giving partners unconfirmed addresses.** That is option B, which the Tech Lead has not chosen
  ([sketched](#option-b-not-designed), not designed).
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
- **No new value is derived from the wallet's key.** The salt is made by the API, at random or from a secret of the
  API's own (decision 5).
- **Not part of the address freeze.** Nothing here joins the list of things frozen at the freeze
  (`architecture.md` "Key derivation").

## Current state and baseline

Verified against the code [code], `origin/next` @ `39678870`:

- **A session** is stored under its 32-byte Ed25519 public key with its path, scope, expiry, `max_uses`, `used`,
  a revoked mark and when it was opened; it lasts at most 24 hours and is deleted after it expires; `get_session`
  returns it while it is in force (`contracts/hana-signer/src/sessions.rs:43`, `:65-79`, `:325-327`, `:388`,
  `:484-504`). **A session key can be registered again once its earlier session has expired**
  (`sessions.rs:391-393`), so one key can belong to sessions on different paths at different times.
- **Using a session** needs the session key's signature over `"hana-id-session-v1:" ‖ counter u64le ‖
  sha256(payload)`, with `counter = used + 1`. Counter 0 is used only for the proof of possession of a bare
  `create_session`, whose payload starts `"hana-id-create-v1:"`; `derive_key` and `revoke_session` never accept it
  (`sessions.rs:32-41`, `:217-223`, `:470-480`). A use is counted, and the identity marked `opened`, before the
  request is forwarded to the MPC (`sessions.rs:349-358`).
- **`max_uses`** is 1 in `'session'` mode and 2 in `'none'` mode (`packages/web/src/vault/login.ts:5`, `:919`).
- **"Has a wallet"** is a durable mark per identity and scope: `opened`, set when a session on the identity's own
  path first asks to derive, never cleared (`lib.rs:251-252`, `links.rs:672-681`), and returned by `get_identity`
  (`links.rs:102-104`, `:394`). On sandbox-dev, wallets opened before contract v3 are not in it (`lib.rs:253-255`).
- **Two-provider reads exist.** `confirmPath` reads `get_identity` on the manifest's `rpc` and `rpcFallback`
  separately, waits for every answer, and refuses unless both agree (`packages/web/src/path-check.ts:73-101`;
  `packages/web/src/near-call.ts:68-70` `independentEndpoints`, `:85-89` `nearCallAt`).
- **The two providers on sandbox-dev are `https://test.rpc.fastnear.com` and `https://rpc.testnet.near.org`**
  (`envs/sandbox-dev.json:30-31`). *(2026-12-08, D977: the second becomes dRPC's `https://near-testnet.drpc.org`,
  about 0.25 s a read against 3.2 to 3.7 s; dRPC routes each request to one of several node providers, and whether
  any of them is FastNear's is not verified. The rest of this bullet describes the code as read.)* The repo's own notes say one operator runs both: the manifest schema's comment says
  "a different domain is no proof (rpc.testnet.near.org is run by FastNear)" (`packages/env/src/schema.ts:352-362`),
  and D900 records "sandbox-dev's are one operator today". The Tech Lead accepted one operator on testnet for the
  existing two-provider checks (D903); off testnet the schema requires two different named operators
  (`nearOperatorProblems`). This spec did not check who runs `rpc.testnet.near.org` against a primary source [to
  confirm, piece 0].
- **How the sign-in decides its wallet** (`packages/web/src/vault/login.ts`): after the token is verified, a Google
  sign-in of an app with email login may be matched to an email wallet and get a link attached (`matchGoogle`,
  `:1003-1008`); with a link the path comes from the link judgement (`:1021-1025`); otherwise from `ownPath`
  (`:1027-1030`), then the linked-wallet notice for an active member (`memberNotice`, `:1033`, which returns without
  asking when there is no follow-up channel (`:1557`) or the link was made silently for the same person's hosted
  address (`:1564`); a device that remembered the answer is still asked, and the window answers at once), then the
  pinned root check (`checkPin`, `:1037`). Only then does the vault report `chain` (`:1040`) and send the transaction.
  After the MPC answers, a path that moved meanwhile may be re-read once and only a move back to the identity's own
  path is taken (`:1075-1092`).
- **The sign-in window stays open during the wait.** In an environment with an email issuer every sign-in gets a
  follow-up key: an app with email login because it offers email, and every other Google sign-in because the email
  scope is asked for in the sign-in's own request (`login.ts:884-890`, `:916`; `GOOGLE_EMAIL_FLOW` is
  `'token_first'`, `packages/web/src/auth/google.ts:51`). With a follow-up key the window does not close after
  Google's answer: it goes to the follow-up page (`packages/web/src/auth/callback-page.ts:548-580`: "Every login
  with the follow-up key reads the vault's last word"), which shows "Finishing sign-in…"
  (`packages/web/src/auth/email-page.ts:1188`, `:1222`) until the vault's last word. The vault sends that only
  after the key is derived and checked (`login.ts:1106`, `afterword`). The channel is end-to-end encrypted between
  the vault and the window, notice by notice (`login.ts:476-480` `notice`). sandbox-dev has an email issuer
  (`envs/sandbox-dev.json:34-36`). Where an environment has none, the window closes once the token is relayed.
  (A comment at `packages/core/src/protocol.ts:1017-1019` still says the window "closes once the ID token is
  relayed" for a record-only sign-in; the code no longer does that. A doc nit to fix when this is built.)
- **The vault's panel in the partner's page** (the launcher, 320×72 px) can show as a button or as a notice that
  needs nothing from the user. **Its words are sent to the partner's page**: the vault emits `ui` with the label
  (`packages/web/src/vault/vault.ts:752`) and the SDK passes it on as the `launcher` event's `label`
  (`packages/web/src/client/client.ts:859`, documented at `:101-107`).
- **The wallet record.** After a sign-in the vault sends the API the wallet's addresses, each signed by its own key,
  and the whole request signed by the session key; the API checks that the session is live on chain and on exactly
  that path, then keeps only the addresses (`packages/core/src/wallet-record.ts`,
  `apps/api/src/directory/record.ts:98-195`, migration `0011_wallet_directory.sql`). It is sent in the background
  and never awaited by the sign-in (`packages/web/src/vault/vault.ts` `recordWallets`). It is also sent once after
  an unlock, for a session whose record was missed (`vault.ts:2750-2751`, D756).
- **The vault's limits come before any proof.** `vaultLimits` counts the per-IP limit and then the app's shared
  vault quota before a vault endpoint has authenticated anything (`apps/api/src/vault/endpoints.ts:134-145`).
  `/v1/login` counts the app's quota only after every check has passed (`apps/api/src/login.ts:238-239`; the same
  order in `apps/api/src/handlers.ts:571-572`).
- **The API accepts any `key_index`** from 0 to 2^31 − 1 for a session (`apps/api/src/validate.ts:81`); the vault
  only ever uses 0.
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
- **Contract state** is layout version 4; a layout change ships a `migrate` that reads a copy of the previous struct
  and appends the new fields (`lib.rs:155-158`, `migrate.rs`). Storage a call adds is charged to the caller unless
  it is a sponsor (the relayer), and the charge is measured from the storage used, so the maps a call touched must
  be flushed before it (`lib.rs:501-518` `charge_storage`: "call after flushing the touched maps").

Timings. From Malaysia in late October 2026, the on-chain part of a sign-in had a median of 7.4 s and a reload
unlock took 0.87 s warm [measured: `context.md` "Login timings with stage breakdown"]. The split used in D967 (our
checks about 1.4 s, NEAR about 1.3 s, the MPC about 4.5 s) is the Tech Lead's study of 2026-12-04; this spec did not
re-measure it. Measuring again on sandbox-dev, Safari included, is one of the suggested inputs before
choosing a direction ([piece 0](#build-plan)).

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
| `salt` | 32 bytes, one per entry, made by the API. Without it anyone could test "is this address the wallet of that Google account" against every address on a chain, because the path is public. With it the entry says nothing to a reader of the chain |
| `signer` | The deployment. An entry can't be carried to another deployment, as no nonce can |
| `path` | The wallet. For a linked sign-in it is the account root's path, the one the session stores |
| `generation` | A reset lever. If entries ever have to be written again (a flaw in this layout's use, lost salts, a spate of wrong entries), an upgrade raises it and every wallet records again at its next full sign-in. The old entries stay and are ignored |
| `derivation_version` | 1 today (`DERIVATION_V1.version`). A later opt-in derivation scheme would have other addresses for the same path, and must never match a v1 entry. It is also part of the on-chain map's key, so a v2 entry is a second record beside the v1 one, never a replacement |
| `chain` | The names the wallet record already uses [code: `wallet-record.ts`]. The contract accepts only the names in its own fixed list; a new chain is a new name added by a contract upgrade |
| `address` | Stellar: the `G…` StrKey. EVM: EIP-55. NEAR: the implicit account id, 64 lowercase hex characters. The same canonical forms as the wallet record (`canonicalWalletAddress`) |

Every variable-length part carries its length and every other part has a fixed size, so no two different inputs
give the same bytes.

**Who makes the salt: the API.** The salt hides the address from readers of the chain. The API and its database
hold the address anyway, so they are not who it hides from. Letting the API make it means the database decides
which salt is the wallet's before anything is signed, so two devices recording the same wallet at once agree by
construction ([the write path](#the-write-path)). Whether it is random and stored, or worked out from a secret the
API holds, is decision 5.

**What a salt is once it leaves the database.** A salt together with its address is a proof, for good, that this
Google account's wallet has this address: anyone can recompute the entry and find it on the public chain. That is
stronger than a leaked directory row, which is only a claim. Salts therefore deserve the care of a secret that can't
be rotated (review M6; threat row 9; decision 6).

**Chains added later.** A new chain is a new name in the contract's list, by upgrade, and a new entry under the same
path, written at the first full sign-in by a vault that derives that chain. Nothing existing is touched. A vault
shows early only the chains whose entries check; the others appear with the key.

**Versioning, in one place.** Three numbers, each with one job: the text's `v1` (the layout), `generation` (a
reset), `derivation_version` (which addresses). The contract accepts writes only for its current `generation` and
for a derivation version it knows (1).

**Test vectors** (`packages/core/test/vectors/wallet-fingerprint-v1.json`, to be written; its SHA-256 pinned in a
test): the entry for each chain with fixed inputs; the signed payload and message of
[the write](#what-authorises-a-write); and the inputs that must give different entries (one byte of the salt, the
signer, the path, each number, the chain, the address; an EVM address in lowercase, which is not canonical and must
be refused, not hashed). Generated independently in Rust and TypeScript.

## What authorises a write

```
payload = "hana-id-wallet-fp-v1:" ‖ borsh(signer) ‖ borsh(path)
        ‖ generation u32le ‖ derivation_version u32le
        ‖ count u32le ‖ count × ( borsh(chain) ‖ entry )
message = "hana-id-session-v1:" ‖ 0 as u64le ‖ SHA-256(payload)          the contract's session message, counter 0
signature = Ed25519 by the session key over message
```

`signer` is the contract's own account id and `path` is the session's stored path. The contract builds both into
the payload itself; the caller names neither.

The contract accepts `record_wallet_fingerprints(session_public_key, signature, derivation_version, entries)` when:

1. the contract is not paused;
2. a session exists under that key, is not revoked, was not opened before `sessions_valid_from_ms`, and has not
   expired;
3. **the session has been used at least once** (`used ≥ 1`);
4. `derivation_version` is one the contract knows (1); there are 1 to 3 entries; each chain name is in the
   contract's fixed list (`stellar`, `evm`, `near`); no chain twice;
5. the signature verifies under the session key, over the payload built with this contract's account and this
   session's path.

Then, for each entry, under `(the path's identity key, key_index, generation, derivation_version)`:

- no entry for that chain: **written**;
- an entry with the same 32 bytes: nothing changes;
- an entry with other bytes: **nothing changes**, and the contract emits `wallet_fingerprint_refused`.

The call returns what happened to each entry, so the API can record it. It never panics for an entry that exists.

Why each choice [estimate; for the reviewer to attack]:

- **A signature of its own, counting no use** (finding 3). Counter 0 is never accepted by `derive_key` or
  `revoke_session`, and this payload's first bytes differ from the create proof's (`"hana-id-create-v1:"`) and from
  the passkey spec's (`"hana-id-create-passkey-v1:"`), so a signature made for one can't be read as another. `used`
  doesn't move, so the share's "used up" check and the session's limits are exactly as today.
- **The signer and the path are signed** (review S2). A session key can be registered again after its session
  expires (`sessions.rs:391-393`), on another path or in another deployment. Without the path in the payload, an
  old write signature could be sent again under the key's new session and record one wallet's entries under
  another wallet's path, spoiling it. With the path and the signer signed, a signature is good for one wallet in
  one deployment only.
- **`used ≥ 1`.** A vault writes only after it has derived. A session that exists but never asked for the key has
  no business recording addresses. It costs one comparison. It is not proof that a key was delivered (finding 4).
- **No replay protection is needed, because a replay changes nothing.** The signature has no nonce. Sent again, it
  finds its entries already there. It is bound to one session key, one path and the exact entries.
- **Any session on the path may write: the wallet's first sign-in, a linked sign-in, a Home (exit) session.** There
  is no narrower set the contract could name. (Home's pages don't ask for a write in this design; the contract
  doesn't tell the sessions apart.)
- **A fixed list of chain names** (review S3). The contract has no way to know what a made-up name means, and a
  free-form name was a place to store junk under someone's wallet.
- **Written once per chain, never changed, never deleted.** This is the answer to "may a later session overwrite?":
  **no**.

**The attacker who can sign with one session's key** (script in the vault's origin, in practice) could, with this
design:

- for a chain where the wallet has **no entry yet**: write a wrong one. The wallet's next full sign-in elsewhere
  shows the wrong short address in the sign-in window for a few seconds, the key disagrees, the sign-in is refused,
  that chain's record is withdrawn and staff are alerted ([A mismatch](#a-mismatch)). After that the wallet signs in
  as today, with that chain left out of the fast display, until the generation is raised. Nothing is copied,
  nothing reaches the partner;
- for a chain where the wallet **has its entry**: nothing.

**Which chains are open, plainly** (review M6). Written-once protects a chain only from the moment its entry
exists. Open to whoever writes first are: every chain of a wallet that has not had a full sign-in since the
upgrade; the NEAR entry of a wallet whose sign-ins so far came through an SDK older than 0.4.0; and, for every
wallet, any chain added later. One wrong chain costs that chain's fast display, not the wallet's: each chain is
checked, shown and withdrawn on its own.

Where the session still has a use left, the same attacker can derive the wallet's key, today and after this change.
The fingerprint adds no way to take funds. It adds a way to spoil the fast display for a chain that has no entry
yet. (Getting a row into the database first is not enough: a row is fixed only once it is on chain,
[the write path](#the-write-path) step 2.)

**Overwriting was considered** (one hash for the whole list, replaceable by a live session, so a chain can be
added and a wrong record repaired by the wallet itself). It is the alternative in decision 1. It makes a stolen
session at any time able to change what the next sign-in shows, and it makes "rollback to an older record" a real
question; written-once entries make both impossible by construction.

**Checks the contract does not make, and why.** It does not verify the address's own key signed anything (the API
does, as it does for the wallet record): a key the caller holds proves nothing about what the MPC derived. It does
not look inside an entry: it can't.

## Contract changes (`contracts/hana-signer`)

If built, these ride in the passkey change's state v5 and its one `migrate` (D967 item 2; `passkey-spec.md`
"Contract changes", which now points here). Whether they do is decided before that work reaches its piece 3.

| Area | Change |
|---|---|
| `fingerprints.rs` (new) | The payload, the checks above, the map's rules, the view |
| New state (v5) | `wallet_fingerprints: LookupMap<(IdentityKey, u32, u32, u32), Vec<(String, [u8; 32])>>`: the path's identity key, `key_index`, `generation` and `derivation_version` to at most one `(chain, entry)` pair per accepted chain (3 today). A new storage key appended to `StorageKey`. No existing entry of any map is rewritten |
| New method | `record_wallet_fingerprints(session_public_key, signature, derivation_version, entries) -> Vec<String>` (`"recorded"`, `"same"`, `"different"` per entry). Payable: the caller pays the storage it adds; a sponsor (the relayer) pays nothing and gets any deposit back, as the link methods work. **The method flushes the map before it calls `charge_storage`**, which measures the storage used [code: `lib.rs:501-518`] |
| New view | `get_wallet_fingerprints(path, derivation_version) -> {generation, entries: [{chain, entry}]}` for the current generation, entries as hex, an empty list when there is none. Takes the path text; needs no session |
| Constants | `FINGERPRINT_GENERATION = 1`; the accepted chain names (`stellar`, `evm`, `near`); the accepted derivation versions (1). Changed only by an upgrade. No owner method: a reset or a new chain is rare, and an upgrade already covers it without a new owner power |
| Events | `wallet_fingerprint_recorded {identity_key, key_index, generation, derivation_version, chain}` and `wallet_fingerprint_refused {…}` (an entry existed with other bytes). The identity key in hex, never a `sub`, as `links.rs` requires |
| `migrate.rs` | v4 → v5: the map empty. No session, account, path or `opened` mark is touched |
| Pause | Refuses the write, as it refuses `derive_key`. The view always answers |

Not changed: `create_session`, `create_session_and_derive`, `derive_key`, the session nonce, `max_uses`, every
link method, the registry. A sign-in transaction is byte for byte today's.

**Wallets that exist before the upgrade** have no entries. Each gets them at its next full sign-in after the
upgrade through any app in its scope, and has the fast display from the sign-in after that.

**Sessions opened before the upgrade** can write (the check reads fields v4 sessions already have). Nothing asks
them to: only a vault built with this change signs the payload.

**With passkeys' `retire_root`** (`passkey-spec.md` "Removing a lost or copied passkey from its wallet"): a removed
passkey root stays the wallet's path, so the entries stay where they are and the wallet's members still read them.
The early check has to treat a root marked as removed as still naming the wallet for its members, and must show
nothing for the removed passkey itself, whose sign-in the contract refuses. The exact rule depends on how v5's
`get_identity` shows a removal, and is written when both designs are built together [to confirm].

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
| Storage per wallet path, three chains | ≈ 211 bytes: a 45-byte key (1 prefix + 32 + 4 + 4 + 4), a value of 4 + (11 + 32) + (7 + 32) + (8 + 32) = 126 bytes, plus the protocol's 40 bytes per record. ≈ 0.002 NEAR, once, never deleted | the per-byte price (10^19 yocto) and the 40 bytes measured; the total an estimate, to confirm in the sandbox |
| 100,000 wallets | ≈ 211 NEAR locked in the signer account for good | estimate |
| Contract size | a few KB on 624 KB at v4 | estimate |

**Who pays.** Gas: the relayer, once per wallet path and chain list (not per sign-in). Storage: the contract, for
a relayed write; a direct caller attaches the deposit. Not billed to a partner and not a usage event of its own
[estimate; `mainnet-readiness.md` row 4.25, the signer's minimum balance, must count it].

**What a caller can make the relayer spend.** At most three relayed writes per session key, only for `key_index` 0,
only for entries the API has itself recomputed, and none when the chain already holds them
([the write path](#the-write-path) step 5).

## The API and the database

### Where the record lives

D1 `DB`, beside the wallet directory, in a new migration (the next free number at build):

```
wallet_fingerprints
  user_id             TEXT     the directory's internal id (the scope and the account root; end_users.user_id)
  key_index           INTEGER  0 (the only one the API relays for)
  generation          INTEGER
  derivation_version  INTEGER
  chain               TEXT     'stellar' | 'evm' | 'near'
  address             TEXT     canonical
  salt                BLOB     32 bytes
  state               TEXT     'pending' | 'on_chain' | 'refused' | 'withdrawn'
  created_at, on_chain_at, withdrawn_at   INTEGER (unix ms)
  PRIMARY KEY (user_id, key_index, generation, derivation_version, chain)
```

One row per wallet, chain, generation and derivation version, the first one written wins: the same rule as the
chain's. Not in `end_user_wallets`: that table can list more than one address per chain for a user (an exported or
reused key, D179's residual) [code: `0011_wallet_directory.sql`], and the fingerprint needs exactly one.

Personal data: the same class the directory already holds (which Google account has which public addresses), plus
the salt, which is worth more than the row ([above](#the-fingerprint)). Never logged. Not in Neon: it is read on the
sign-in path, where D1 is already read.

**Deletion.** If these rows follow the directory's deletion rules (D363: the directory of a scope left without
apps), a deleted row's salt is gone while its entry stays on chain for good, and that wallet has no fast display
until the generation is raised. With a random stored salt that is the price of any deletion or loss; with a salt
the API can work out again, the row is rebuilt at the next full sign-in (decision 5).

### The write path

After a full sign-in, in the background, never awaited by the sign-in (as the wallet record is today):

1. The vault sends `POST /v1/wallets/record` as today. All its checks are unchanged: the vault gate and limits,
   each address proven by its own key, the whole request signed by the session key, the session live on chain and
   on exactly this path [code: `directory/record.ts`].
2. New: where the environment's contract has the fingerprint **and the session's `key_index` is 0** (the API
   accepts any `key_index` for a session today, `validate.ts:81`; it relays fingerprints only for the one the vault
   uses), the API then inserts a `pending` row with a salt for each chain that has none (insert-or-ignore, so two
   devices recording the same wallet at once get one salt). A `pending` row whose address differs from the one this
   request proved is replaced, with a new salt: a row is fixed only once it is on chain, so nobody can block a
   wallet by getting a row into the database first. A row in any other state is never changed here. The API
   answers with the rows as they now are: `fingerprints: [{chain, address, salt, state}]`.
3. For each `pending` row, the vault compares the row's address with **its own derived address**. Only if they are
   equal does it compute the entry. A row in another state with another address means other addresses were
   recorded for this wallet before: the vault signs nothing for it and reports that chain
   ([the withdrawal](#the-withdrawal)).
4. The vault signs the [payload](#what-authorises-a-write) and sends `POST /v1/wallets/fingerprints` with the
   session public key, the entries and the signature.
5. The API: the vault gate and limits; the signature, over the contract's exact message; **each entry recomputed
   from its own row** (salt, address, the session's path read from the chain, the signer) and refused if it
   differs. Then it **reads `get_wallet_fingerprints` first**: entries already on chain with the same bytes are
   marked `on_chain` with no relay; other bytes on chain mark the row `refused` (an alert, `fingerprint_conflict`).
   Only for what is left does it call `record_wallet_fingerprints` through the relayer, and it marks each row from
   the call's answer. A session key gets **at most three relays**. So a write whose outcome was unknown can be sent
   again: the second attempt is settled by the view, or by one of the two relays left (review S5).

Order matters: **the database row exists before anything is written on chain**, so an entry on chain can't be left
without its salt by a crash between the two.

The API never relays an entry it has not recomputed, so the relayer's gas and the contract's storage can't be
spent on junk through the API. A direct caller pays its own.

**After an unlock too, possibly.** The wallet record is also sent once after an unlock for a session whose record
was missed (`vault.ts:2750-2751`). A wallet from before the upgrade that is inside its stay-unlocked window could
get its entries then, without waiting for its next full sign-in: an unlocked session is live on chain and has been
used. Whether to do that is settled at build; the checks are the same [to confirm].

### The withdrawal

`POST /v1/wallets/fingerprints/withdraw`, sent by a vault whose derived address for a chain disagrees with a row or
with what the check showed. Body: the session public key, **one chain**, and a signature by the session key over a
text of its own that names the chain.

- **Its own limits** (review M5). The vault gate and the per-IP limit, but **not the app's shared vault quota**:
  that quota is counted before a caller has proved anything (`apps/api/src/vault/endpoints.ts:134-145`), so anyone
  could use it up and stop reports arriving. The withdrawal's limit is its own, counted after the signature: a few
  per session key.
- **What it proves:** the session-key signature, and the session live on chain, as the wallet record checks.
- **What it changes:** the row for **that chain only**, under **the session's own path** as read from the chain
  (never a path or a user named in the body), for `key_index` 0 and the current generation: `on_chain` or `pending`
  becomes `withdrawn`. Other chains of the wallet are untouched.
- **The alert** (`fingerprint_mismatch`: the app, the chain, the request id; no address and no `sub`) is raised
  **once per wallet and chain**, when the row changes state, and a second alert fires on the **rate** of
  withdrawals in an environment, so one broken build can't page staff once per user.
- **There is no way back but the generation.** No staff command restores a withdrawn row in the first build: staff
  can't tell which address is true (the record's, or the one a reporting vault says it derived), so a restore
  would be a guess. A withdrawn chain has today's wait until an upgrade raises the generation. That also means
  **anyone who can sign with a session on the path can switch off that wallet's fast display, chain by chain, for
  as long as the generation lasts** (threat row 16). They can do nothing else with it.

Home reports through a route of its own ([Passport Home](#passport-home)): this one is behind the vault gate, and
Home has no vault.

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

1. The vault gate: the app's key, the app active, `Origin` the vault's, the parent page allowed for the app; and
   the per-IP limit. **Not the app's quota yet.**
2. The body's shape; `key_index` 0; `issuedAtMs` within 5 minutes of the API's clock.
3. The token: signature, issuer, audience (a client of this app's scope), expiry, the claim allow-list
   (`verifyLoginToken`, as `/v1/login`).
4. **The token's nonce equals the session nonce for these parameters**, so the token is bound to this session key
   (as `/v1/login` recomputes it).
5. **The session key's signature.** Only the vault that made the session key for this sign-in can produce it.
6. **Only now the limits that are shared**: the lookup's own per-app limit, and the app's quota, counted after the
   caller has proved itself, as `/v1/login` counts it (`apps/api/src/login.ts:238-239`) (review S7). And at most 3
   lookups per session key (the limiter's single-use marks).
7. The path: `get_identity` for the token's identity in the app's scope, read from the chain (the identity's own
   path, or its account root's when it is an active member; a pending member gets no record). **Never from the
   directory's identity rows.**
8. The rows for that path's user, `key_index` 0, the current generation and derivation version 1 whose state is
   `on_chain`.

Answer: `{known: true, path, generation, entries: [{chain, address, salt}]}` or `{known: false}`. After step 5
every "no" is the same `{known: false}`, with no reason.

What a caller can learn:

| Caller | Learns |
|---|---|
| Knows only a `sub` (or an email, or an address) | Nothing. No token, no answer; the lookup runs only after steps 1 to 5 |
| Copied a token from a sign-in transaction (public) | Nothing. It can't sign as the session key (step 5) |
| The user's own vault, during a sign-in | Its own wallet's addresses and salts |
| **A partner that holds its own Google client** (it can obtain tokens for its users with a nonce of its choosing, and a server can send any `Origin`) | Its own users' addresses in its own scope, which its app receives at every sign-in anyway, **and their salts, which it does not have today.** A salt with an address is a proof anyone can check against the chain, for good. Whether that is acceptable is decision 6 |
| The API and D1 | As the directory today, plus the salts |

The answer goes only to the vault's origin. It is never sent to a partner page and never logged.

**Passkeys later.** The same endpoint takes a passkey proof in place of the token, verified as `/v1/login` will
verify it, with the same session-key signature. Nothing else differs.

**Home** reads the record through its existing authenticated list (`GET /v1/home/apps`, the Home identity: a token
and a signature by a key only the Home page holds [code: `apps/api/src/home/identity.ts`]), which would gain
`{address, salt}` per chain for `on_chain` rows only. That list finds the user through the directory's rows, which
the lookup above refuses to do. It is safe for Home because Home takes nothing from the list on trust: it reads the
path from the chain itself, on both providers, and the recomputed entry includes that path, so a row of another
user's can't pass.

## Flows

Partner page → vault (hidden frame) → sign-in window → vault → API and NEAR. The sign-in itself is today's, step
for step (`architecture.md` "Login, one transaction"). What is new runs **beside** it, from the moment the vault
has verified the token (step 5 there), and never delays the request that starts the derivation.

### The early check

Started when the token is verified. Skipped for the rest of the page's life once a mismatch has happened on it, and
for a wallet this browser has marked ([A mismatch](#a-mismatch)). In parallel:

- **A.** On each of the two providers separately: `get_identity` for the signed-in identity, and
  `get_wallet_fingerprints` for that identity's **own** path (a guess that is right for most users).
- **B.** `POST /v1/wallets/lookup`.

Then:

1. The two `get_identity` answers must be equal and be the identity asked about (`confirmPath`'s rules, applied to
   an "own" view too). If the identity is an active member, the root's `get_identity` and the root path's
   `get_wallet_fingerprints` are read on both providers as well, and the root must be an account root on both. A
   provider that doesn't answer, or any disagreement: **stop, the check has no result.**
2. **First-ever.** The identity opens its own path and both providers say `opened` is false: the check's result is
   "new", for that path. No address exists.
3. Otherwise the lookup's `path` must equal the path from step 1, and its `generation` the chain's. If not: no
   result.
4. For each chain in the lookup: recompute the [entry](#the-fingerprint) from the lookup's address and salt, the
   pinned signer and the path from step 1; require the same 32 bytes from **both** providers. A chain that passes
   is in the result; one that doesn't is left out.
5. The result is "found", for that path, with the chains that passed; or nothing, if none did.

The check has a time limit (2.5 seconds, to tune after [piece 0](#build-plan)); past it, this sign-in shows nothing
early. A late answer is dropped.

The path used here comes only from the chain, read twice. The lookup's path is compared with it, never trusted in
its place.

**The check's result is not shown by the check.** It is held until the rule below lets it through.

### One rule for showing anything

The early check guesses which wallet this sign-in opens. The sign-in itself decides, a little later, and can decide
otherwise. So there is one rule (review M2):

> **Show the wallet, and send `wallet_found` or `wallet_new`, only when the real sign-in has reached its `chain`
> step with no link attached, and the path it chose equals the path of the check's result.** Otherwise show
> nothing, and say nothing.

The `chain` step is reached only after the email match (`matchGoogle`), the path (`ownPath`), the linked-wallet
notice (`memberNotice`) and the pinned-root check (`checkPin`) have all passed (`login.ts:1003-1040`). The rule
therefore covers, with no case of its own:

- **A linked sign-in.** Nothing shows before the linked-wallet notice has been answered "That was me" (a device
  that remembered the answer is still asked, and the window answers at once), or passed without asking because the
  sign-in has no follow-up channel (`login.ts:1557`) or the link was made silently for the same person's hosted
  address (`:1564`). "I didn't do this" ends the sign-in before `chain`, and nothing is ever shown.
- **A sign-in that makes a link** (automatic linking, or a link the user asked for). A link is attached: nothing is
  shown.
- **A Google sign-in that turns out to open an email wallet.** The check sees a Google identity that has never
  opened a wallet (`opened` false) and would say "new"; the email match then attaches a link to an existing email
  wallet. A link is attached: nothing is shown, and "Creating your wallet" is never said about a wallet that
  exists.
- **A pinned root that changed.** `checkPin` refuses or re-confirms before `chain`.

**When the key arrives**, the same rule once more:

> **Compare addresses only if the path the sign-in ended on equals the path that was shown.** If the path moved
> (`login.ts:1075-1092`), hide what was shown, silently, and finish the sign-in as today: no comparison, no
> mismatch, no alert.

### When the key arrives

The vault decrypts the MPC's answer with the pairing check against the pinned network key and derives the
addresses, as today. Then, if the final path is the one that was shown, for every chain it showed:

- **equal:** the sign-in completes as today: `login()` resolves, `accountsChanged`, the sign-in window gets the
  vault's last word and closes;
- **not equal:** [a mismatch](#a-mismatch).

Then, in the background, [the write path](#the-write-path) runs if any derived chain has no `on_chain` row.

### A mismatch

The derived address for a chain differs from the one that passed the check and was shown, on the same path. Then,
in this order:

1. The key material is zeroed. No session is adopted. Nothing is sent to the partner but a failed sign-in.
2. The vault stops checking: no early check runs again on this page, whatever signs in next, until it is reloaded.
3. This browser remembers, for this wallet and chain, not to show anything early (a mark in the vault's storage).
4. The vault sends [the withdrawal](#the-withdrawal) for **the chain that disagreed**, and **waits for its answer,
   up to a time limit** (3 seconds, to tune), before going on. The session must still be live for the report to be
   accepted, so this comes before the next step.
5. The on-chain session is revoked.
6. `login()` rejects with a new code, `wallet_check_failed`, and the sign-in window, if it is open, shows a plain
   message that asks the user to sign in again and says nothing was moved. (Wording, as everything shown to users,
   is the Tech Lead's to approve.)

The next sign-in finds no record for that chain and is today's for it. The wallet has lost that chain's fast
display, not its sign-in, and gets it back only with a raised generation ([the withdrawal](#the-withdrawal)).

If the report did not arrive in time, steps 2 and 3 keep this browser out of a loop; another browser would hit the
mismatch once more and report again.

What a mismatch means, so staff know how to read the alert: someone who could sign with a session on this path
recorded another address before the wallet's own vault did; or two RPC providers and the database lied together;
or the vault's own code derived something else (a bug, a tampered build, another derivation version). Each
deserves a person, and none tells staff which address is the true one.

**Whether the sign-in should be refused at all** is decision 4. The key the vault derived passed the pairing check
and is right whatever the record said; the user did nothing wrong. Refusing follows D967 item 5 and treats a wrong
address on screen as serious. Finishing the sign-in, replacing what was shown with the derived addresses, and
alerting, costs the user nothing. It is the Tech Lead's call, because it changes a decided rule.

### The situations

| Situation | What happens | Early display |
|---|---|---|
| **The same site, within the stay-unlocked window** | Unchanged: the vault opens its saved record with the server's share, about 0.9 s. The addresses are this vault's own, already confirmed by the key when it saved them, and go to the partner as today. No fingerprint is involved | Not needed |
| **The same site, after the window** | A full sign-in. The early check runs | Yes |
| **The same browser, another partner in the same scope** | The browser keeps each site's storage apart, so this vault has no record. One wallet per scope, so the fingerprint is the same one | Yes |
| **Another scope** | A different wallet. If the user has never signed in there: first-ever | "Creating your wallet" the first time; yes from the second sign-in |
| **A new device** | Nothing is needed in the browser | Yes |
| **A linked sign-in** (it opens another identity's wallet) | The path is the account root's. [The rule](#one-rule-for-showing-anything): nothing before the notice is answered or passed | Yes, after the notice |
| **A link made in this sign-in**, or a Google sign-in matched to an email wallet | A link is attached | No |
| **A waiting link** (pending) | The sign-in is refused, as today | No |
| **The path moved while the MPC worked** | What was shown is hidden, silently; no comparison | Shown, then hidden |
| **A wallet from before the upgrade** | No entries. The first full sign-in after the upgrade writes them | From the sign-in after |
| **A chain with no entry** (an older SDK's wallet without NEAR; a chain added later) | The chains that have entries show; the other appears with the key, and gets its entry then | Partly |
| **A passkey user (later)** | The same, from the moment the vault has verified the passkey's proof. The path is `scope#passkey#sub#0`. The reserved bytes stay zero. A removed passkey root: see [Contract changes](#contract-changes-contractshana-signer) | Yes |
| **An environment with no email issuer, or a sign-in with no follow-up channel** | The sign-in window has closed. The panel in the partner's page shows fixed words only | Words only, no address |
| **The export window** | Its own fresh sign-in, unchanged | No |

### Passport Home

Home has no vault. **What Home does is being changed now, apart from this design** (D967, branch
`fix/home-address-copy`, PR 201; the Tech Lead's decisions of 2026-12-04):

- **Before the wallet is opened in Home, an address the page has only from the API's list is not shown at all**, not
  even its start and end: only the chain's name, with "hidden until you open your wallet". The reason given with the
  recommendation the Tech Lead agreed to: a short form of 6 and 4 characters protects nothing (a look-alike address
  matching both ends takes seconds to make for EVM and hours for Stellar and NEAR), and it can seem to confirm a wrong
  address from a phishing message.
- **An "addresses only" way to open the wallet.** The user signs in again, the page works out the addresses, wipes the
  key at once (never stored, no 5-minute key timer) and returns to the Addresses tab, with no private-key wording and
  no key buttons. It reuses the existing derive code. The reason given with the recommendation: sending someone who
  only wants an address through the key-export screen makes that screen routine and gives scammers a script.
- **A mismatch found in Home** (the list's address differs from the derived one) **warns the user and alerts
  Journear's staff. Home keeps going** and shows the derived addresses, on the user's own path, as today. This is
  Home's rule, and it differs on purpose from the vault's sign-out rule (D967 item 5).
- Also in the fix, not a Tech Lead decision: an app name supplied by the API that contains an address-shaped run of
  characters is shown as "Unnamed app" in Home.

So the first draft's two Home decisions are settled, and **the fix leaves little for the fingerprint to add to
Home**:

1. After the fix nothing in Home rests on the database's word: before opening, no address is shown; after, only
   derived ones. The accepted risk the first draft set out to close is closed without the fingerprint.
2. The fingerprint could let Home show a **checked** address before the wallet is opened: Home would read, on both
   providers separately, `get_identity` for the user in that scope (and the root's, for a linked sign-in) and
   `get_wallet_fingerprints` for the path, as it already resolves the root before an export (`hana-home-spec.md`
   "Wallets and export"), and recompute each entry from the list's `{address, salt}`. Whether a checked address
   may be shown there, and in what form, is the Tech Lead's to decide if this is taken up: the reason given for
   hiding short forms applies to a checked one too, only with more parties needed to make it wrong. This design
   does not assume it. **Unlike in a sign-in, anything shown in Home is not on screen for a few seconds**: it stays
   for as long as the page is open, until the wallet is opened there (review M4).
3. **The report.** Home's mismatch alert exists with the fix. If the fingerprint is built, the same report also
   withdraws that chain's fingerprint row, with the effect of [the withdrawal](#the-withdrawal): that chain only,
   the path read from the chain, one alert. It goes through **a route of Home's own**, authenticated as Home's
   other calls are (the Home identity), because the vault's route is behind the vault gate and Home has no vault.
4. **Home does not write entries.** The wallet record is a vault-only call today [code:
   `apps/api/src/directory/record.ts`, the vault gate]. A wallet's entries are written by a sign-in through one of
   its apps.

**What Home's decision means for the sign-in window.** Option A as designed here shows short forms (6 and 4
characters) in the sign-in window. They are checked, not taken on the database's word, and they are compared with the
key within seconds. But the reason given, with the recommendation the Tech Lead agreed to, for hiding short forms in
Home is about short forms as such, and it reaches this design too: whoever can make the check pass for a wrong address
(both providers and the database; or a first write by someone who can sign with a session,
[above](#what-authorises-a-write)) can choose a look-alike. That is taken up in decision 2, and it leads to a smaller
variant: see [Words only, with no fingerprint](#words-only-with-no-fingerprint).

## What each surface shows, and when

Times are from the moment the vault has verified the token ("the sign-in is recognised"). Today that moment is
followed by about 1.4 s of checks, then about 5.8 s of NEAR and the MPC. [Measured again 2026-12-08 (D977), five
sign-ins of one account on sandbox-dev's demo: about 4.7 s of reads before `POST /v1/login` (for a linked wallet,
mostly waiting for the slow second NEAR provider, now being replaced), then 7.5 s for the call itself, of which the
server waited 5.9 s for NEAR and the MPC.]

In an environment with an email issuer (sandbox-dev, and any environment that offers email sign-in), which is the
normal case:

| When | The sign-in window (Journear's own page) | The partner's page (SDK) |
|---|---|---|
| 0 s | "Finishing sign-in…", as today | `loginProgress: token`, as today |
| The real sign-in reaches `chain`, and the check has a result for the same path (≈ 0.5–1.5 s) [estimate; to measure. 2026-12-08 (D977): the stages measured that day put this roughly 6.6 s after the token with a fast second provider, an estimated 3 to 4 s once the slow read is gone] | **A returning wallet:** "Loading your wallet" and the short addresses. **A first sign-in:** "Creating your wallet". No result, or another path: "Finishing sign-in…" stays | `loginProgress: chain`, as today. SDK 0.6.0 and later: then `wallet_found` or `wallet_new`. **No address, and no part of one.** Older SDKs: nothing new |
| until the key arrives (≈ 7 s) | the same | status `logging_in`; no address anywhere |
| the key confirms | the vault's last word; the window closes, as today | `loginProgress: done`, `accountsChanged`, `login()` resolves with the addresses: today's |
| the key disagrees | the failure message | `login()` rejects, `wallet_check_failed` |

**How the window learns it.** Through the follow-up channel that already carries the vault's notices to the window
during a sign-in (the linked-wallet notice, link banners, the last word), end-to-end encrypted between the two
(`login.ts:476-480`). One new notice, sent best effort and needing no answer: "found" with the short forms of the
chains that passed, or "new". The vault sends **the short forms only**, not the addresses, so the window never
holds more than it shows. How a notice that needs no answer sits among the numbered slots is to confirm at build
[to confirm].

**What the window shows, as designed.** Short forms only (the first 6 and last 4 characters), not selectable, no copy,
no link; the full form in no text, attribute, accessible name or title. The first draft called that "enough to
recognise a wallet, not enough to send to". The reasoning given with the recommendation the Tech Lead agreed to for
Home says otherwise: a look-alike matching both ends is cheap to make, so a short form can seem to confirm an address
that is not the user's. Here the short form is checked and is compared with the key within seconds, which Home's was
not; whether that is enough to show it is decision 2. If it is not, the window shows the two sentences only.

**Where the window has closed** (an environment with no email issuer, or a sign-in that has no follow-up channel):
the vault's existing element in the partner's page shows, as a notice that needs nothing from the user, **fixed
words only: "Loading your wallet" or "Creating your wallet". No address, no short form, no fragment.** The words of
that element are sent to the partner's page as the `launcher` event's label (`vault.ts:752`, `client.ts:859`), so
anything in them is something the partner's page has (review M3). Existing SDKs already place this element and
report it as a non-clickable `launcher`, so it works with every SDK version.

**The SDK contract, precisely.**

- **Unchanged, in every SDK version:** `hana.login()` resolves with addresses only after the key has confirmed
  them. `accountsChanged`, `hana.addresses`, `eth_accounts`, `eth_requestAccounts`, the Stellar signer's and the
  Stellar Wallets Kit module's `getAddress()`, `hana.near.accountId`, the identity token, **the `launcher` event's
  label**: none carries an address, a short form or a fragment of one before that. `statusChanged` stays
  `logging_in` until then.
- **New in SDK 0.6.0** (a minor version, with release notes): two `loginProgress` stages, `wallet_found` (a
  returning wallet was recognised) and `wallet_new` (a first sign-in to this scope). They carry nothing else. They
  are sent only under [the rule](#one-rule-for-showing-anything), after `chain`, and only to an SDK of 0.6.0 or
  later (the hello's version, as every newer field is gated today); an older SDK would drop a stage it doesn't
  know, and is not sent one.
- **What a partner may do with them:** word its own waiting state ("Welcome back" / "Setting up your wallet").
  **What it must not do:** treat `wallet_found` as signed in. There is no address to use and the sign-in can still
  fail.
- **Requests before the key is ready.** A signing or sending request that reaches the vault while a sign-in is
  between `wallet_found` and its end is held, and goes on (to its approval) when the sign-in completes, or fails
  with the sign-in's error. A partner page has no address at that point, so in practice this is for wallet kits
  that queue a request behind `eth_requestAccounts`. What each signing method does today during a pending sign-in
  is to confirm in the code at build.
- **The wallet-kit adapters** (`hana.ethereum`, the Stellar Wallets Kit module, `@hana-id/sodax`): no change. They
  resolve addresses when `login()` does.
- **The React bindings** re-render on status and account changes and expose no sign-in stage today [code:
  `packages/react/src/hooks.ts`]. `useHana()` gains `loginStage`, the latest `loginProgress` stage, in 0.6.0. It
  never carries an address.
- **The sample repository** (the Sodax wallet-kit demo, on SDK 0.5.2): works unchanged. Using the new stages is
  optional and comes with its move to 0.6.0. Partner notes: a section in `integration.md` and the release notes,
  saying what the stages mean and that no address arrives early.

**An idea noted, not tested: a "who is this" hint with no address.** A partner that keeps its own records of its
users could use an early, stable identifier of the user (not an address) to load its own data during the wait. It
would need an identifier the partner already knows, a decision on what proof stands behind it that early, and a
look at what it tells a hostile page. Nothing here designs it [to confirm, only if the Tech Lead wants it looked
at].

## Option B, not designed

Described so the choice is clear. Nothing below is designed, and choosing it reverses D967 item 5's display-only
rule and the non-goal "giving partners unconfirmed addresses".

- **What it would be.** Option A, plus: a partner that opts in receives, through a **separate event** made for it,
  the checked addresses marked "not yet confirmed", for reading only: showing balances, a greeting. Never through
  `login()`, `accountsChanged`, `hana.addresses`, `eth_accounts` or a wallet-kit adapter, so no existing code
  mistakes them for the wallet. Copying, a deposit address and signing still wait for the key.
- **What it would gain.** The partner's read-only screens about 6 seconds sooner on a fresh sign-in. That is the
  gain option A can't give.
- **What it would cost.** Once an address is in the partner's page, Journear can't enforce what the page does with
  it. "Read only, not for deposits" becomes a rule in the partner's contract and docs, not a property of the
  system. If the check were fooled (both RPC providers and the database wrong together, or one operator behind
  both providers, decision 8), a partner that ignored the rule could show a wrong deposit address. A mismatch would
  have to be told to the partner too, so it can throw away what it showed.
- **What it would need designed.** The event and its opt-in; what "not yet confirmed" obliges a partner to do; the
  mismatch message to the page; whether the linked-wallet notice still comes first (it must); the tests that no
  ordinary address surface carries an unconfirmed one; partner docs and terms.

## Words only, with no fingerprint

The author's note, written after the Tech Lead's decision for Passport Home. Not asked for, not decided, and not
designed in detail. It is here because it changes what A, B and C are a choice between.

If the sign-in window shows no address characters before the key has confirmed them (Home's reasoning, applied
here), then all option A has left to show is two sentences: "Loading your wallet" and "Creating your wallet".
**Those need no fingerprint.** Which one applies is the `opened` mark of the identity whose path the sign-in opens:
the signed-in identity's own (the view `ownPath` already reads), or, for a linked sign-in, the account root's (the
root's `get_identity`, which `confirmPath` already reads on both providers). A member's own mark says nothing
about the root's wallet; where the root's mark isn't to hand, the window keeps "Finishing sign-in…". The
independent review found the variant sound (2026-12-04); for an own path the mark comes from one provider, so a
lying provider could make the sentence wrong and nothing else. [code: `links.rs:102-104`, `:394`]

- **What it would not need:** a contract change, a database table, salts, the lookup, the withdrawal, the mismatch
  path (there is no address to disagree with), a second secret, decision 8's condition, or the passkey upgrade.
- **What it would still need:** [the rule for showing](#one-rule-for-showing-anything) (only at `chain`, no link
  attached, the sign-in's own path); the one notice to the sign-in window; the element's fixed words where the
  window has closed; the two SDK stages, if wanted. Reading an own path's `opened` on a second provider as well
  would be a courtesy, not a defence: a provider that lied could only make the sentence wrong. If it is read on
  both and they disagree, the window keeps "Finishing sign-in…".
- **What it would give:** the same friendlier wait as option A, without the wallet's short addresses. About a week
  of work [estimate], in the pages and the vault only, and it could be built without waiting for anything.
- **What it would leave the fingerprint for:** option B (addresses a partner can read early), and a checked address
  in Home before the wallet is opened. If neither is wanted, the fingerprint has no job.

So when this is taken up, the choice is between four things, not three: nothing (C); words only (small, soon, no
new trust); A with short forms (the fingerprint, for ten characters on screen); and B (the fingerprint, for
something a partner can use, at the price of D967 item 5). (Since 2026-12-08 A is closed, so the options put to the
Tech Lead are B or nothing; words only was not part of that decision.)

## The stay-unlocked limits

Decided on 2026-12-04 (D967 item 3) and **built as its own changes, on their own branches, each with its own
independent review. This spec only describes them.**

- **What changes** (branch `feat/longer-stay-unlocked`): an app's default stay-unlocked limits go from 12 hours
  absolute and 2 hours idle to **23 hours 50 minutes for both**, for existing apps too (all are test apps). A user
  who returns to the same site within about a day opens their wallet in about a second with no sign-in.
- **With it, a fixed 2-hour limit on the key in memory** (the build's own addition, told to the Tech Lead). The vault
  zeroes the key in a tab that has been idle for 2 hours; the next action opens it again quietly from the server's
  share. So the longer window does not mean a key sitting in an idle tab's memory for a day.
- **A stored last-use time per signed-in browser** (D610 reopened; the Tech Lead said yes on 2026-12-04). With the
  idle limit as long as the session, the old way of working out "last used" (`idle_until − idle_ttl_ms`, D610)
  gives nothing, so Passport Home would lose "Last opened or approved here" and a session that only auto-approves
  would lose its 2-hour check that a person is there (D539). A column on `vault_shares`, written by the same
  update that an unlock and a touch already run, restores both. Built as a follow-up right after the stay-unlocked
  change merges, with its own review, so both can go out in one deploy with one combined database step.
  **Built 2026-12-04** on branch `feat/share-last-use` (D971, migration 0038; not merged, not deployed), as two
  stored times and not one: `security.md` "Auto-approve needs a person every 2 hours" has what was built and
  D971 the choices made in building it.
  **Decided 2026-12-07** by the Tech Lead (D971, same branch): when the 2 hours have run out the next auto-approved
  request is shown in the approval window, and nobody is signed out; and a sign-in that isn't saved gets the same
  rule from its tab's own memory.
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
- **How it meets this spec:** inside the window, the same site needs no fingerprint. How much of the wait it
  removes in practice is one of the three inputs for choosing B or C (A was closed on 2026-12-08).

## Threat model

"Shows" means in the sign-in window, display only, in short form (and in Home's page only if a later decision lets
a checked address show there). No row lets an address, or a part
of one, reach a partner page or a Copy button before the key has confirmed it.

| # | Threat | Outcome |
|---|---|---|
| 1 | **Someone can write to the database** | A changed address or salt no longer hashes to the chain's entry: nothing is shown. A deleted or withdrawn row: nothing is shown. They can't make a wrong address appear. They can take the fast display away (row 8) |
| 2 | **The API Worker is controlled** | The same as row 1 for the read: whatever it sends is checked against the chain. For the write: it can hand the vault any salt, but the vault hashes **its own** derived address and signs the result, so the API can't change what is recorded; it can decline to relay (no record, today's wait). It can't write on chain itself: the contract needs a session key's signature. It learns salts and addresses, as it already holds the directory; with a salt worked out from a secret (decision 5) it holds that secret |
| 3 | **The served vault or sign-in code is controlled** (the page-serving trust root, as today) | Total, as today: it holds keys and draws the screen. New, and outlasting the compromise: for chains that have no entry yet, in wallets that sign in meanwhile, it can record wrong entries. Those chains later hit [a mismatch](#a-mismatch) once and then have today's wait until the generation is raised. Entries already recorded can't be changed |
| 4 | **One RPC provider lies** | The two answers differ: nothing is shown, today's wait. It can deny the fast display to anyone it serves. It can't cause a wrong address to be shown. A lie about `opened` gives a plain wait instead of "Creating your wallet". **All of this assumes the other provider is someone else's** (row 5, decision 8) |
| 5 | **Both RPC providers lie together** (or one operator runs both), **and the database or API is controlled too** | In a sign-in: a wrong short address shows in the sign-in window for the few seconds until the key arrives; then the key disagrees: [a mismatch](#a-mismatch). **In Passport Home** nothing is shown before the wallet is opened (the fix being built now); if a later decision let a checked address show there, a wrong one would **stay on screen for as long as the page is open**, not for seconds. In neither can it be copied or followed, and the partner never has it. Left over: a person who compares a short form by eye with an address seen elsewhere, for example in a phishing message; a look-alike matching 6 and 4 characters is cheap to make, which is why short forms were removed from Home. For a linked sign-in, two lying providers can already point the vault at another wallet today (D263's residual); not new and not made worse. On sandbox-dev today the two providers are, by the repo's notes, one operator: there this row needs one party fewer |
| 6 | **Someone can sign with one live session's key** | If the session has a use left it can already derive the key: total, today. New: for a chain with no entry it can record a wrong one, with the outcome of row 3, and it can do so even when its one use was spent and gave no key (finding 4). For a chain that has its entry: nothing. It can also withdraw (row 16). See [The attacker who can sign with one session's key](#what-authorises-a-write) |
| 7 | **Rollback to an older valid record** | On chain there is no older record: an entry is written once, never changed, never deleted. An RPC provider serving old state shows fewer entries, never different ones: less is shown. A path's addresses never change, so an old true entry is still true. **A database restored from a backup can bring back a row that had been withdrawn** (it was `on_chain` when the backup was taken): that chain's wrong record is served again, the next sign-in hits the mismatch once more and withdraws it again. A restore must replay the withdrawals made since the backup (from the alerts), or be followed by a raised generation; a step for the restore playbook |
| 8 | **Deletion** (the database rows, by an attacker, an accident, or the directory's own deletion rules) | Denial only: those wallets sign in as today. With a random stored salt it lasts: the salt is gone, the chain's entry can't be replaced, so those wallets have no fast display until the generation is raised by an upgrade. Backups limit this to the rows written since the last one. With a salt the API can work out again, the row comes back at the next full sign-in (decision 5) |
| 9 | **Privacy on a public chain** | An entry is a hash under a 256-bit salt: it shows nothing about an address. What is public and new: that a wallet path has entries, for which chains, and when the first was written; and the session key that wrote them, which ties the write to a sign-in transaction that is already public. The path's identity key is a hash of the scope and the `sub`, which anyone who knows the `sub` can compute, and the `sub` is public in sign-in transactions today. No address is ever on NEAR. One more party sees more than today: the second RPC provider gets a `get_identity` read (with the `sub`, from the user's IP address) at every sign-in, where today it gets one only for a linked sign-in. **If a salt leaks with its address, it is worse than a leak of the directory:** the directory is a claim, a salt and an address are a proof that anyone can check against the chain, for good, and it can't be rotated short of a new generation. Who gets salts: the user's own vault, Home, the API and D1, and a partner with its own Google client (decision 6) |
| 10 | **A copied sign-in token** (they are public in transactions) | No answer from the lookup: it needs the session key's signature. Nothing learned |
| 11 | **A malicious partner page** | Receives no address and no part of one early: the element's words are fixed. Can't read the sign-in window. Can cover the element or draw a fake one, as it can already draw anything on its own page. It can't make the vault or the window show an address the check didn't pass |
| 12 | **The relayer** | Can decline. Can send a signed write again: nothing changes |
| 13 | **Whoever races the wallet's own first write** | Two honest devices: the database gave both the same salt; both sign the same entry; the second finds it there. A dishonest one needs a session on the path: row 6 |
| 14 | **An old write signature sent again after the session key is registered anew** (a key may be reused once its session has expired) | Refused: the signature covers the signer account and the session's path. Under the same path it finds its own entries there and changes nothing. Under another path or deployment it doesn't verify |
| 15 | **The contract's owner** (the council) | As today: an upgrade is total control, after the governance delay. No new owner method, no new setting |
| 16 | **False withdrawal reports** | Need a signature by a live session's key on the path. That wallet loses the fast display for the chain named, until the generation is raised: nobody can restore it by hand. Denial of a convenience, by someone who holds a session on the wallet. A linked sign-in's holder, or a former one whose session is still live, is such a party |
| 17 | **Someone uses up the app's shared limits to block lookups or reports** | The lookup counts the app's quota only after the session-key signature; the withdrawal has its own limit. Before those, only the per-IP limit applies |

**Residual risks, plainly.**

- The early display is as trustworthy as "two RPC providers, run by different operators, did not both lie in the
  same way, or the database and API were honest". Where one operator runs both providers, it is as trustworthy as
  "that operator, or the database and API". It is shown as a wallet loading, never as an address to use, because of
  that.
- A chain whose entry is wrong, lost or withdrawn has no fast display until the generation is raised by a contract
  upgrade. The wallet can always sign in.
- Whoever briefly controls the pages, or can sign with a session, can spoil the fast display chain by chain: by
  writing first where there is no entry, or by withdrawing where there is. They can take nothing with it.
- A salt is a secret that can't be rotated, and more parties hold salts than hold keys.
- The user still waits about 7 seconds for the partner's own screens.

## What changes where

| Where | What |
|---|---|
| Contract | [Contract changes](#contract-changes-contractshana-signer): `fingerprints.rs`, one map in state v5, one method, one view, two events |
| `packages/core` | The entry and payload builders (`layouts.ts`), the lookup and withdrawal messages, the shared vectors, the new `loginProgress` stages and their SDK minimum, the follow-up channel's new notice, the `wallet_check_failed` code, the API types; the stale comment at `protocol.ts:1017-1019` |
| API (`apps/api`) | Migration `wallet_fingerprints`; `/v1/wallets/record`'s answer gains the rows; `POST /v1/wallets/fingerprints` (recompute, read the view, relay); `POST /v1/wallets/fingerprints/withdraw` and Home's own report route; `POST /v1/wallets/lookup`; Home's list gains salts; the limits; the alerts `fingerprint_mismatch` (once per wallet and chain, and on a rate) and `fingerprint_conflict`; the gas table. No staff restore command |
| Vault (`packages/web/src/vault`) | The early check (two-provider reads, the lookup, the recompute), the rule for showing, the notice to the sign-in window, the element's two fixed notices, the comparison when the key arrives, the mismatch path, the write after a sign-in, the hold on requests during a sign-in |
| Sign-in window (`packages/web/src/auth`) | The follow-up page shows the new notice: the short forms or "Creating your wallet", and the mismatch message |
| SDK and bindings | 0.6.0: the two stages, `loginStage` in the React bindings, release notes. No adapter change |
| Home (`packages/web/src/auth/home-page.ts`) | On top of the fix being built now: its mismatch report also withdraws the chain's fingerprint row, through Home's own route. A checked address before opening only if the Tech Lead decides so |
| Watchdog | Alerts on `wallet_fingerprint_refused`; a count of entries recorded per hour, for a spike |
| Docs | [Docs to update when built](#docs-to-update-when-built) |

Not changed: the email issuer, the console, the manifest (both RPC providers are already in it), the sign-in
transaction, derivation.

## Tests

- **Shared vectors** (`wallet-fingerprint-v1.json`): the entry for each chain, the payload, the signed message, and
  the inputs that must differ, generated independently in Rust and TypeScript and pinned by hash. The lookup and
  withdrawal messages' bytes.
- **Contract unit (`tests.rs`)**, each check with its failing case: paused; no session; a revoked, expired or
  pre-floor session; a session that has not been used; a bad signature; a signature made for a CKD request, for a
  create proof and for a revoke, each refused as a fingerprint signature, and a fingerprint signature refused by
  `derive_key` and `revoke_session`; **a signature made under a session key's earlier session on another path,
  refused under its new session**; a wrong generation; an unknown derivation version; 0 and 4 entries; a repeated
  chain; a chain name outside the list. The rules: written once; the same bytes again change nothing; other bytes
  change nothing and emit the event; a used-up `max_uses = 1` session can write and its `used` doesn't move; a
  session with `used = 1` whose MPC call failed can write (finding 4, pinned so it is known); a linked sign-in's
  session and an exit session write under the root's path; a v1 and a later derivation version are two records; a
  replay changes nothing; **storage is charged to a direct caller for exactly the bytes added (the map flushed
  first)** and not to a sponsor; the view for a path with none; `migrate` v4 → v5 leaves the map empty and every
  session usable.
- **Sandbox (`contracts/integration-tests`)**: gas of the write with a test that fails above a budget; bytes per
  record; a full sign-in, write and view against the mock MPC; the v4 → v5 upgrade rehearsed with live sessions (the
  passkey spec's rehearsal), then a write from a session opened before the upgrade.
- **API (vitest)**: the lookup's refusals in order: no token; a valid token with no session signature (the copied
  token); a signature by another key; a token for another app; an expired token; a nonce for other session
  parameters; a `key_index` other than 0; the fourth lookup for one session key; a pending member; `pending`,
  `refused` and `withdrawn` rows not served; every "no" after authentication byte-identical; nothing in the logs;
  **a flood of unauthenticated lookups leaves the app's quota untouched**. The write: an entry that doesn't
  recompute is not relayed; a session on `key_index` 1 is not relayed; two first writers get one salt; entries
  already on chain are marked from the view with no relay; the chain's answer sets each row's state; the fourth
  relay for one session key is refused. The withdrawal: needs a live session on the path; changes only the chain
  named, only under the session's path; a path or user in the body is ignored; **it still works when the app's
  vault quota is used up**; one alert per wallet and chain, and the rate alert. Home's report route: the same, under
  the Home identity.
- **Web unit (vitest)**: the early check never delays `/v1/login` (an ordering test with a slow lookup and slow
  providers); the decision table: providers disagree, one unreachable, no record, a path that differs, one chain
  failing and two passing, the time limit, a late answer dropped. **The rule for showing:** nothing before `chain`;
  nothing when a link is attached; nothing when the sign-in's path differs from the check's; a Google identity with
  `opened` false that is matched to an email wallet never shows "Creating your wallet"; a linked sign-in shows
  nothing before the notice's answer and nothing at all after "I didn't do this", and shows when the notice passes
  without asking; a moved path hides what was shown with no comparison and no report. The mismatch path in order
  (zeroed, checks off for the page, remembered, reported **and awaited up to the limit**, revoked, rejected), and
  that a second sign-in on the same page runs no early check. The write is signed only for rows that equal the
  derived address. An SDK older than 0.6.0 is sent no new stage. **No port message before `done`, the `launcher`
  label included, contains an address, its short form, or its first 6 or last 4 characters** (asserted over every
  message of a sign-in, with fixture addresses chosen so nothing matches by chance). The notice to the sign-in
  window carries short forms only.
- **Playwright, in Chromium, Firefox and WebKit**: a returning wallet (the sign-in window's "Loading your wallet",
  then the confirmed sign-in); another partner's site in the same scope in the same browser; a first-ever sign-in
  ("Creating your wallet"); the fallback with one provider's answer changed by a route; a mismatch (a seeded wrong
  record) ending in a refused sign-in and a normal one after, with the other chains still shown; a linked
  sign-in's order; an environment with no email issuer (the element's fixed words, no address); Home's report
  after a mismatch (the user warned, the derived addresses shown, the row withdrawn); the window's short forms not
  selectable. Each run records the time
  from the token to the display.
- **By hand:** Safari on an iPhone and a Mac against sandbox-dev (timings; the sign-in window during the wait); the
  sample repository's Sodax demo on 0.5.2 and on 0.6.0.

## Audit scope and timing

**What follows from what is decided.** The first audit covers today's system, contract v4 (D960, D965). Passkeys
are reviewed on their own after it, as contract v5 (D966). If the fingerprint is built it ships in v5 (D967 item
2). So **the fingerprint would be reviewed in the passkey follow-up review, not in the first audit**, and would be
on mainnet only after that review, before the address freeze like everything else (D965).

What that implies:

- **On testnet** it could run as soon as the v5 contract is on sandbox-dev, which needs the passkey contract pieces
  (pieces 1 to 3 of `passkey-spec.md`, about 19 to 25 working days) but not the passkey pages. Whether to ask for
  the v5 upgrade on sandbox-dev when the contract is ready, not when all of passkeys is, is decision 7.
- **The first audit's frozen commit must not carry half of this, and not behind a runtime switch** (review S8). A
  switch that is off is still code in the audited bundle, on the sign-in path. The vault, sign-in window and API
  parts are merged **after the first audit's freeze**, or, if they must merge sooner, are **left out of the audited
  bundle at build time** (not compiled in), so that the code the firm reads is the code that runs.
- **The follow-up review grows, in its "must" tier.** The contract part is small (about 150 to 250 source lines,
  estimate) and touches no existing method. **The vault's sign-in path is not "should": it is the code that
  handles the key between the MPC's answer and the session**, and this design adds a comparison, a refusal and a
  revocation there. It belongs with the passkey change's must-read code, as do the builders in `packages/core`. The
  new endpoints and the sign-in window's notice are "should". Tell the firm with the passkey note, if this is built.
- **D966's exception still applies:** if the firm can't start until passkeys have finished on testnet, everything
  goes into the one audit, this included.

## Build plan

**Nothing here starts while the direction is parked.** Piece 0 is the exception: its measurements are among the
suggested inputs for choosing, and it builds nothing. If B is chosen (A was closed on 2026-12-08), each later
piece is a reviewable PR (or a few), in dependency order. Days are working days of build and review [estimate].

| # | Piece | Needs | Days |
|---|---|---|---|
| 0 | **Measure and check first, building nothing.** (a) Today's stages again on sandbox-dev (our checks, NEAR, the MPC), and what the early check would cost: `get_identity` on both providers side by side, and one API round trip of the lookup's shape; in Chrome, Firefox, **Safari on a Mac and on an iPhone**; from Malaysia. (b) **Who runs each of the two RPC providers**, from a primary source, for sandbox-dev (`test.rpc.fastnear.com` and `rpc.testnet.near.org`) and for whatever production would use. **A named condition for building at all** (decision 8): if an environment can't name two separately run providers, the check there is worth one operator's word, and this is not built for it. (c) After the stay-unlocked change has been live for a while: how many sign-ins are still full sign-ins | nothing | 1–2, plus the wait for (c) |
| 1 | `packages/core`: the builders, the vectors, the types, the new notice | B chosen (and designed); this spec approved | 1–2 |
| 2 | Contract: `fingerprints.rs`, the map in v5, tests, gas and storage measured | 1; the passkey v5 state struct | 3–4 |
| 3 | API: the migration, the write path, the lookup, the two report routes, Home's list, limits, alerts | 1 | 4–5 |
| 4 | Vault, sign-in window and SDK: the early check, the rule for showing, the window's notice, the element's fixed words, the comparison, the mismatch path, the write, the hold; SDK 0.6.0 and the React bindings | 1 (beside 3) | 6–8 |
| 5 | Home: the report route's withdrawal, on top of the fix | 3, 4 | 1–2 |
| 6 | Watchdog alerts, the playbooks (a mismatch; a database restore), operations notes | 2 | 1–2 |
| 7 | End-to-end tests in three browsers, an internal security review with fixes, reference docs, partner notes | 3, 4, 5 | 5–7 |
| 8 | sandbox-dev: with the v5 governed upgrade; measure again; the sample repository | 7; the v5 upgrade | 2–3, plus the upgrade's wait |

Pieces 1 to 7 are about 21 to 30 working days, **4 to 6 weeks**, most of it beside the passkey build. Piece 8
waits for the v5 contract. The user-facing sentences (the window's two notices, the mismatch message) are approved
by the Tech Lead from screenshots, as for the link notice (D961).

## What the Tech Lead does

1. Nothing is needed for the build: it is parked.
2. Before choosing again, gets the three suggested inputs: the measurements (piece 0), NEAR's answers (sending
   [Appendix A](#appendix-a-three-questions-for-nears-mpc-team) is theirs to do), and how the stay-unlocked change
   did.
3. Chooses B or C (A was closed on 2026-12-08) before the passkey contract work reaches its piece 3, and, if B,
   answers decisions 1 to 8.
4. If B: tells the audit firm, with the passkey note, that the passkey change also carries this; approves the
   wording from screenshots; runs the Safari checks on their own devices with the build.

## The decisions and their reasons

0. **A, B or C.** Chosen on 2026-12-04: **C for now**, for the reasons in the status block. The author's view when
   it comes back: the three inputs decide it. If the stay-unlocked change turns most sign-ins into one-second
   unlocks, what is left for A is the first sign-in of the day and a new site or device, and A gives those a
   friendlier wait, not a shorter one, for a contract change, three endpoints and a new secret-like value (the
   salts). That is a thin case unless the measurements say users give up during the wait. B is the only option that
   shortens anything a partner shows, and it is the only one that gives up a safety rule; it should be chosen, if at
   all, with partners' real needs in hand and decision 8 settled. The reviewer's view: A as corrected is sound; C
   loses nothing while the passkey contract work is weeks away. Since the Tech Lead's decision for Passport Home
   there is a fourth, smaller thing to weigh: the two sentences with no address, which need no fingerprint
   ([Words only](#words-only-with-no-fingerprint), decision 2).
   **2026-12-08: the Tech Lead closed A** ("let's close A"): it brings no speed, only a 7-second wait with words and
   addresses on screen in place of a blank one, for contract code, a database carrier and a new way to fail. B or
   nothing (C) is left, decided at the same point with the same three inputs.
1. **One fingerprint per chain, written once; or one for the whole list, replaceable.** D967 item 1 says "a salted
   hash of (domain tag, salt, path, derivation version, chain list, addresses)", one hash. Recommended by both:
   the same contents, as one hash per chain. Reasons: an entry then never has to change, so a session stolen later
   can change nothing for that chain and there is no older record to roll back to; two apps on one scope that know
   different chains (finding 6) don't write different hashes for one wallet; a new chain adds an entry. The
   reviewer's limits, now in the design: the protection is per chain, so a chain with no entry is open to whoever
   writes first; one bad chain must cost only that chain; and the contract accepts a fixed list of names. The other
   choice is simpler to describe and lets a wallet repair its own record, at the price of letting any later session
   replace it. Cost to change later: a raised generation and a contract upgrade; no address moves.
2. **Where the early wallet shows.** The first draft recommended Journear's panel inside the partner's page, with
   short addresses, on the belief that the sign-in window closes when Google answers. It doesn't, wherever an email
   issuer is configured: the window is on screen for the whole wait (review M1). And the panel's words are sent to
   the partner's page (review M3). So, by both: the sign-in window shows the wallet, through the channel it already
   has with the vault; the panel shows fixed words only, and only where the window has closed. **What is open is
   whether the window shows short forms.** The reviewer's design shows them. The same day, for Passport Home, the
   Tech Lead decided that a short form of an unproved address is not shown. The reason given with the recommendation
   they agreed to: a look-alike matching 6 and 4 characters is cheap, and a short form can seem to confirm a
   phishing message's address. For showing them here:
   they are checked against the chain, not taken from the database, and compared with the key seconds later. For
   words only: whoever can defeat the check, or writes a chain's first entry with a stolen session, chooses the
   look-alike, and a rule that differs between Home and the sign-in window is harder to hold. The author
   recommends words only, and then no fingerprint ([Words only](#words-only-with-no-fingerprint)). Cost to change
   later: pages only.
3. **After a mismatch, the way back.** The first draft had staff restore a withdrawn record after looking. The
   reviewer's point: looking tells staff nothing, because the two addresses come from the two parties whose
   disagreement is the problem. By both now: no restore command; only the chain that disagreed is withdrawn; a
   raised generation resets everything when enough has gone wrong to justify an upgrade. The cost, stated in the
   threat model: a withdrawal by anyone who holds a session on the wallet lasts until then. Cost to change later:
   API only.
4. **Whether a mismatch refuses the sign-in.** The reviewer asked. For refusing (D967 item 5, the author's
   recommendation unless the Tech Lead prefers otherwise): a wrong address reached a screen, which means a provider
   pair, the database or the vault's code is wrong, and stopping is the cautious answer; the user loses one
   sign-in. For finishing: the derived key passed the pairing check and is right; the user did nothing wrong and
   the wrong address was never usable; refusing turns someone else's poisoning into the user's failed sign-in, and
   can be triggered on purpose (threat row 6). Either way the record is withdrawn and staff are alerted. Cost to
   change later: pages and the vault only.
5. **A lost, restored or deleted database row.** Three options. (a) Accept: the salt is random and kept only in the
   database; a lost row means today's wait for that wallet until an upgrade raises the generation. Simple; denial
   only; but the directory's own deletion rules and any restore then cost wallets their fast display for good.
   (b) Derive the salt from the wallet's key: self-healing, but a new value derived from the key and sent to the
   server, where today only addresses and signatures leave the vault [code: `derivation.ts:21-23`]; D967 item 5
   says no derivation changes. Not recommended by either. (c) The reviewer's: the API works the salt out as a keyed
   hash, under a secret it holds, of the path, the generation, the derivation version and the chain. The database
   then needs only the address, and a lost row is rebuilt at the next full sign-in. The cost is one more secret
   that can't be rotated without raising the generation, and whose leak gives every salt at once (still needing the
   addresses to make proofs of them). The author now recommends (c) if the Tech Lead accepts one more long-lived
   secret, kept as the directory's own key is; otherwise (a). Cost to change later: a raised generation.
6. **Salts for partners with their own Google client.** Such a partner can get a token for its own user bound to a
   session key it made, and so pass the lookup. It receives its users' addresses anyway. What is new is the salt:
   with it the partner holds a proof, checkable by anyone against the public chain, that a Google account's wallet
   has an address. The author's recommendation: accept it **if** the identity token the partner already gets from
   Journear ties the user to the address in a signed form (then the salt adds little), which must be confirmed
   before building; if not, either such scopes get no fast display, or the Tech Lead accepts it knowingly. The
   reviewer named it open. There is no way to run the check in the browser without the browser having the salt.
7. **Timing.** That the fingerprint ships in the passkey upgrade is D967 item 2 and is not asked again (review S9).
   What is open is only whether to bring the v5 contract to sandbox-dev as early as it is ready. Recommended: yes.
8. **Two separately run RPC providers: a condition.** The whole check is "the chain says so, and two providers
   agree it does". If one operator runs both, it is one party's word. The repo's notes say that is sandbox-dev
   today, accepted on testnet for the existing checks (D903). For those checks the second provider guards a path;
   here it would be most of what stands between a database row and an address on screen. By both: confirm the
   operators in piece 0, and build only for an environment that names two.
9. **The three questions for NEAR.** Their answers are one of the inputs for decision 0, and decide whether
   [the later option](#a-later-option-a-proof-signed-by-the-mpc) exists at all, which would remove decision 8's
   condition. Recommended: send them now.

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

What it would improve: threat rows 4 and 5 and decision 8 (the RPC providers) go away for the display. What it
would not: it still proves only that a session holder recorded those addresses (finding 4), so display-only and the
comparison with the key stay. What it costs: an MPC request per record (seconds, and its fee), a contract change,
and a new use of the MPC that its team has to agree is safe.

## To confirm

| # | What | When |
|---|---|---|
| 1 | The timings: today's stages, and the early check's two-provider reads and API call, per browser, Safari on a Mac and an iPhone included | Piece 0, before choosing |
| 2 | **Who runs each RPC provider of each environment.** The repo's notes say `rpc.testnet.near.org` is run by FastNear, the operator of sandbox-dev's first provider; not checked here against a primary source | Piece 0, before choosing |
| 3 | How much the stay-unlocked change solved: the share of sign-ins that are still full sign-ins | After that change has run |
| 4 | The three answers from NEAR's MPC team | Any time |
| 5 | Whether the identity token already ties a user to their addresses in a signed form a partner keeps (decision 6) | Before building |
| 6 | Gas and storage of the write; the contract's size | Piece 2, sandbox |
| 7 | How a follow-up notice that needs no answer sits among the channel's numbered slots, and what the window shows if it arrives after the last word | Piece 4 |
| 8 | What each signing method does today when it arrives during a pending sign-in, and that holding it changes nothing for existing SDKs | Piece 4 |
| 9 | Whether the write should also run after an unlock, when the wallet record is sent then | Piece 4 |
| 10 | The early check's rule for a passkey root removed by `retire_root`, from v5's `get_identity` | With the passkey contract design |
| 11 | The API's RPC rate limits with two more view calls per sign-in from each browser, and the public testnet RPC's limits | Piece 0 |
| 12 | D1's backup window, how a restore of `wallet_fingerprints` is done, and how withdrawals are replayed after one | Piece 3 |
| 13 | Wallets opened before contract v3 on sandbox-dev (not marked `opened`): they will read as "Creating your wallet" once. Test data only | Piece 4 |
| 14 | Whether automatic linking's sign-in can show the wallet early in a later change | After the build |
| 15 | The migration number, and the order of the new storage key among the passkey change's | Pieces 2 and 3 |
| 16 | The size of the follow-up review with this in it, from the audit firm | With the passkey note |
| 17 | The "who is this" hint with no address: whether it is worth designing | Only if the Tech Lead asks |

## Docs to update when built

`architecture.md` (the sign-in flow, "Wallet directory", "Data stores", Home), `security.md` (the invariants, "What
a compromise gives", Home's known limits), `contract-interface.md` (the method, the view, the events, the payload,
gas), `api.md` (the endpoints, the record's new answer), `integration.md` and `partner-start-here.md` (the two
stages; no address arrives early), `platform-guide.md`, `operations.md` (the alerts, raising the generation, the
salts' handling), `playbooks.md` (a fingerprint mismatch; a database restore), `hana-home-spec.md`'s reference
successor for the Addresses tab, `mainnet-readiness.md` (row 4.25's storage; the two separately run RPC providers),
`passkey-spec.md` while it is a draft (the v5 state and the follow-up review's size), `roadmap.md`,
`docs/README.md`, and `decisions.md` for each decision above as it is made.

## Sources

Code, all on `origin/next` @ `39678870`: `contracts/hana-signer/src/{lib.rs, sessions.rs, links.rs, migrate.rs}`;
`packages/web/src/{path-check.ts, near-call.ts}`, `packages/web/src/vault/{login.ts, vault.ts, record.ts}`,
`packages/web/src/client/{client.ts, vault-connection.ts}`,
`packages/web/src/auth/{home-page.ts, google.ts, callback-page.ts, email-page.ts}`,
`packages/web/src/stellar-wallets-kit.ts`; `packages/core/src/{wallet-record.ts, derivation.ts, ckd.ts,
protocol.ts}`; `packages/react/src/hooks.ts`; `packages/env/src/schema.ts`; `apps/api/src/{login.ts, handlers.ts,
validate.ts, directory/record.ts, home/apps.ts, home/identity.ts, vault/endpoints.ts, identity/token.ts}`;
`apps/api/migrations/{0003_vault.sql, 0011_wallet_directory.sql}`; `envs/sandbox-dev.json`. The Home fix was read
on `origin/fix/home-address-copy` @ `a41d1966` (its `security.md` text), not merged; that commit still showed short
forms, and the Tech Lead's three later decisions for it (nothing shown, "addresses only", the staff alert) are
recorded from D967, not read in code. Docs: `architecture.md`
("Login, one transaction", "Key persistence across reloads", "Data stores"), `security.md` (Home's residual),
`context.md` (the October timings and gas), `hana-home-spec.md` ("Wallets and export"), `passkey-spec.md` ("What
the passkey signs", "Contract changes", "Gas, storage and size", "Removing a lost or copied passkey from its
wallet", "Build plan and timeline"), `decisions.md` (D179, D263, D363, D539, D610, D755, D756, D762, D900, D903,
D960 to D967).

The independent review of this spec's first draft (PR 198, 2026-12-04), whose points are listed under
[What the review changed](#what-the-review-changed).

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
