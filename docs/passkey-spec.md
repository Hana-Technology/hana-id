# Passkey sign-in spec (draft)

**Status: DRAFT for the Tech Lead's review, 2026-12-04, revised twice the same day after an independent review of the
first draft and a re-check of the revision (PR 195), and corrected again the same day after an independent security
review of the first piece built (PR 202). Two pieces are built: piece 4, the TypeScript core module
(`packages/core/src/passkey/`), and the first part of piece 5, the API's check of a passkey proof at `POST /v1/login`
with its limits and alarm, a stop that for now only a person can set, and the first signature check made at Worker
startup (`apps/api/src/passkey/`, D972, with the Tech Lead's decisions of 2026-12-07), behind a switch that is off in every env. No sign-in
flow uses either yet: the contract pieces (2 and 3) and the pages (6) are not built.**
*(2026-12-09: **piece 2 is built**, the contract's verifier `contracts/hana-signer/src/webauthn.rs`, on branch
`feat/passkey-contract-p2`, not merged, not deployed. It is a pure module that no method of the contract calls, so
the deployed contract does the same with or without it; piece 3 wires it in. What was found while building is under
[Notes from the build of piece 2](#notes-from-the-build-of-piece-2). The same day the Tech Lead decided two things
recorded below: the passkey change's layout is **v6** (D998) and the contract's longest session becomes **7 days**
in the same upgrade (D999).)*
*(2026-12-09, later: **piece 3 is built in part**, on branch `feat/passkey-contract-p3`, not merged, not deployed:
the contract accepts a passkey proof where a session is opened, records the passkey, holds the address list, and
moves to layout v6 with the 7-day cap. **Not built, and waiting for the Tech Lead:** links with a passkey party, the
sign-up backup and removing a passkey ([Notes from the build of piece 3](#notes-from-the-build-of-piece-3)).)*
*(2026-12-11: **piece 6, the pages, is designed**, not built: [Piece 6: signing in with a passkey: the
design](#piece-6-signing-in-with-a-passkey-the-design), its questions answered and its wording chosen by the Tech Lead on 2026-12-11, D1028 and D1027.)*
*(2026-12-11: **the sign-up backup's contract part is built** (`signup_link`, PR L's first part, D1030), on branch
`feat/passkey-signup-link`, not merged, not deployed: no new method and no layout change, so it reaches an env with
the next governed upgrade. Its nonce's bytes are defined ([To confirm](#to-confirm) 22). The API's `linkJwt` on a
passkey login, the email issuer's code purpose and the window's step are not built.)*
*(2026-12-11, later: **the API's and the email issuer's parts are built** (`linkJwt` on a passkey sign-up, behind
`PASSKEYS`; the `signup_backup` code purpose and its two mails, in the Tech Lead's words; D1034), on branch
`feat/passkey-signup-link-api`, not merged ([6.11](#611-the-pr-split-in-dependency-order), row L "as built").)*

Last verified: one note per branch in `docs/verified/`; `pnpm docs:verified <file>` prints the newest.

Designs `docs/decisions.md` D964 (passkey sign-in, shown to users as part of "Journear Passport"). The code was read on
`origin/next` @ `437a6ecf`; the branch is merged with `next` @ `28c47789`, which changed no contract, API or page
source. An earlier feasibility study (2026-12-03, kept outside the repository) compared the options; this spec designs
the one D964 chose.

**Its 14 decisions are answered.** On 2026-12-04 the Tech Lead accepted the recommendation on every one ("agree to
all", D966). The spec as a whole is still a draft: it is not approved, and its "To confirm" items are still open.

**One thing may join state v5 that is not designed here** (added 2026-12-04, D967): the wallet-fingerprint map of
`instant-signin-spec.md`. That design is parked, and whether it is built is decided before this spec's build reaches
piece 3. The places it would touch are marked below.
*(2026-12-08: the Tech Lead chose direction B for instant sign-in (D982); its design awaits their approval. Where this
file says the fingerprint is "parked, decided before piece 3", read: the fingerprint will be built if the design is
approved, and whether it joins this change's v5 (route i) or goes first in a governed upgrade of its own (route ii,
recommended there), which would make this change's layout v6, is `instant-signin-spec.md` decision 10.)*
*(2026-12-09, D998: route ii happened. The fingerprint is layout v5 and runs on sandbox-dev; **this change is layout
v6**, by the Tech Lead's word the same day ("also ok on ver 6 going to passkeys."). Wherever this file says "state
v5", "New state (v5)", "`migrate` v5" or "v4 → v5", read **v6**: a `migrate` from v5 that keeps the whole v5 state,
the fingerprint map included, and appends the passkey fields. The parked second-signer change takes v7. The decided
sections below are left as they were written.)*
*(2026-12-09, D999: **the contract's longest session becomes 7 days** (24 hours today), in this same contract
upgrade ("yes to 7 days, going into  same contract upgrade as passkeys."). It is not designed in this file; it is
on piece 3's list in the [build plan](#build-plan-and-timeline), and D999 lists what must follow it in the API.)*

This file becomes the source of truth for the build once approved. If code and this spec disagree, fix the code or
raise the problem. Reference docs (`architecture.md`, `security.md`, `contract-interface.md`, `api.md`,
`integration.md`, `operations.md`, `playbooks.md`) are updated in the same branches as the code, not now.

## Decisions (answered 2026-12-04, D966)

One sentence each, with the answer. The Tech Lead accepted the recommendation on all 14 on 2026-12-04 ("agree to
all", D966). The reasons, the view that was not taken where there was one, and the cost of changing later are under
the same number in [The decisions and their reasons](#the-decisions-and-their-reasons).

| # | The question | Decided (D966) | When it applies |
|---|---|---|---|
| 1 | Raise the contract's SDK and compiler now, as a change of its own? | Yes, start now; it has to be done before any audit freeze, whatever is decided about passkeys | Now |
| 2 | Are passkeys inside the first audit, or reviewed on their own after it? | Reviewed on their own after it; the audit never waits for passkeys | Now, with the audit firm |
| 3 | Is the identity rule (a hash of the passkey's public key, written as hex) approved in principle? | Yes; it becomes final when its test vectors are written and reviewed | Before the build |
| 4 | Is each passkey's public key recorded on chain, under its id and its own fingerprint, written only by a proof that signs both? | Yes | Before the build |
| 5 | Reserve 32 unused bytes in what a passkey signs, so a passkey can later vouch for a record of the wallet's addresses on a new device? | Yes; it costs nothing now and would be awkward to add later | Before the build |
| 6 | Does a backup chosen during sign-up work at once, or after 24 hours like every later link? | At once, in the sign-up transaction only | Before the build |
| 7 | Is removing and replacing a lost passkey built now, and only for wallets whose first sign-in is a passkey? | Yes to both | Before the build |
| 8 | How long does removing a passkey wait before it takes force? | 7 days (not 14) | Before the build |
| 9 | RSA passkeys: 2048 bits only? | Yes | Before the build |
| 10 | Which environment sits on `passport-staging.hanawallet.io`? | Build on sandbox-dev; the testnet sign-in address moves there when testnet moves to company accounts; send Appendix A now | Before the build |
| 11 | Sign-ups that cost nothing: limits, who is billed, a bot check? | Limits in the build; first-time passkey sign-ups not billed to partners; a bot check before mainnet | Before partners test |
| 12 | Passkey sign-in inside a native Android app? | Not now; the planned native apps sign in through the system browser and need nothing | Any time |
| 13 | A passkey confirmation before key exports and large approvals? | Not in this build | Any time |
| 14 | Production's passkey domain? | A registrable domain of its own, on a long-established top-level domain, held like the contract's owner keys; the name itself is still to choose | Before the mainnet contract is configured |

## Contents

- [Decisions (answered 2026-12-04, D966)](#decisions-answered-2026-12-04-d966)
- [Summary](#summary)
- [What the review changed](#what-the-review-changed)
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
- [Abuse: identities that cost nothing](#abuse-identities-that-cost-nothing)
- [Threat model](#threat-model)
- [What changes where](#what-changes-where)
- [Tests](#tests)
- [Audit scope](#audit-scope)
- [Build plan and timeline](#build-plan-and-timeline)
- [Piece 6: signing in with a passkey: the design](#piece-6-signing-in-with-a-passkey-the-design)
- [What the Tech Lead and their colleague do](#what-the-tech-lead-and-their-colleague-do)
- [The decisions and their reasons](#the-decisions-and-their-reasons)
- [To confirm](#to-confirm)
- [Docs to update when built](#docs-to-update-when-built)
- [Sources](#sources)
- [Appendix A: DNS hand-over note](#appendix-a-dns-hand-over-note)

## Summary

A user opens their wallet with Face ID, a fingerprint or their device PIN. The `hana-signer` contract checks the
passkey's signature itself, so nobody at Journear can sign in as a passkey user: there is no Journear key that can
stand in for the passkey, as there is for email.

The design in seven lines:

1. **Identity.** A passkey user's `sub` is the SHA-256 of the passkey's public key, written as 64 hex characters. The
   wallet path is `{scope}#passkey#{sub}#{key_index}`. The contract computes the `sub` from the key it verified; no
   caller can choose it.
2. **What is signed.** The passkey signs a challenge that carries the same three things a Google token carries: who
   the proof is for (`aud`), until when it is good (`exp`), and the existing session nonce. A passkey's first proof
   also signs the passkey's own key and id, and the session key signs the proof's exact bytes, so a proof names one
   identity and can't be resubmitted changed.
3. **The public key.** A sign-in doesn't contain the public key. The contract records it on chain, under the
   passkey's id and the key's own fingerprint, from the passkey's first proof only. Every later proof carries no
   key: the contract uses the one it recorded. A new device with a synced passkey finds the record from its own
   signature.
4. **The check.** The contract checks the browser's statement (the right kind, the right challenge, an allowed web
   address), the authenticator's statement (the right passkey domain, "user present", "user verified") and the
   signature: P-256 with NEAR's built-in `p256_verify`, RSA (2048 bits) with the code that already checks Google
   tokens.
5. **Where it runs.** The passkey prompt appears only in Journear's own sign-in window, on the passkey domain. Partner
   pages and the vault frame never touch the passkey.
6. **Backup.** Email or Google is added through linking, extended to accept a passkey's proof. A backup chosen during
   sign-up travels in the sign-up transaction and works at once (decision 6, D966). One added later waits
   24 hours in production, as every explicit link does today.
7. **A lost or copied passkey.** With an active backup, the passkey can be removed from its wallet after a wait
   of its own (7 days, decision 8, D966), and a new passkey added. The wallet and its addresses stay the same.

Addresses: no existing address moves. The identity rule and the name `passkey` fix every passkey user's addresses
from the first real passkey wallet on.

## What the review changed

These two tables record the revisions made before the decisions were answered. Where they say "recommended" or
leave a point for the Tech Lead, the recommendation was accepted on 2026-12-04 (D966).

An independent review of the first draft (PR 195 @ `a62dc1f5`) found it "sound with changes". Each point, and what
this revision did with it:

| Review point | Outcome | Where |
|---|---|---|
| **H1.** The proof didn't name one identity: the challenge signed neither the key nor the passkey's id, so a watcher could resubmit a sign-in under the signature's other valid key, or under another id | **Accepted.** Two proof forms: a passkey's first proof signs its own key and id and is the only thing that writes the record; every other proof carries no key and is checked against the record. The session key also signs the proof's bytes. The claims "a wrong key can only make a sign-in fail" and "first writer wins is only a denial of service" were wrong as written and are gone | [What the passkey signs](#what-the-passkey-signs), [How the contract gets the public key](#how-the-contract-gets-the-public-key), threats 3, 10, 19, 20 |
| **H2.** `signalUnknownCredential` driven by an RPC answer could delete a good passkey | **Accepted.** The Signal API is not used anywhere; the rule is stated | [A new device](#a-new-device-with-a-synced-passkey), threat 21 |
| **M1.** A lost or copied passkey could never be replaced | **Accepted and designed:** removing a passkey from its wallet. Recommended in this build, for passkey roots only | [Removing a lost or copied passkey](#removing-a-lost-or-copied-passkey-from-its-wallet), decision 7 |
| **M2.** Proof bytes were malleable, so the API's caches and limits could be dodged | **Accepted.** The proof is one borsh structure with one byte form, not JSON; low-S signatures only; the limit counts attempts; differential fuzzing in the test plan | [What the contract verifies](#what-the-contract-verifies), [Abuse](#abuse-identities-that-cost-nothing), [Tests](#tests) |
| **M3.** A caller-chosen RSA modulus | **Accepted.** 2048 bits only, exact byte rules, a worst-case gas test | Check 2, decision 9 |
| **M4.** The audited and the shipped contract on different toolchains | **Accepted.** The toolchain step comes before the first audit's freeze in both variants, and starts now | [Build plan](#build-plan-and-timeline), decision 1 |
| **M5.** Free identities writing "has a wallet" entries in every scope through Home, and inflating partners' bills | **Accepted.** A passkey reaches a scope through Home only where it already has a wallet; first-time passkey identities are marked in the usage ledger and recommended unbilled | [Abuse](#abuse-identities-that-cost-nothing), decision 11 |
| Low: a test vector for a non-canonical X | Accepted; the contract also checks it itself | [The identity rule](#the-identity-rule) |
| Low: near-sdk 5.29.1; exactly 32 bytes; "protocol 85" unconfirmed | Accepted; reworded | Finding 7, check 7, [Gas](#gas-storage-and-size) |
| Low: size limits inconsistent | Fixed, with the arithmetic | [What the contract verifies](#what-the-contract-verifies) |
| Low: export and sign-in sign the same challenge | **Not adopted, with reasons.** The sentence it contradicted was wrong and is corrected | [What the passkey signs](#what-the-passkey-signs), "Key export is a sign-in" |
| Low: "per app" should read "per scope" | Fixed | [Linking and recovery](#linking-and-recovery) |
| Low: `https`-only blocks native Android origins | Stated; refused on purpose for now | [Allowed passkey domains](#allowed-passkey-domains-and-web-addresses), decision 12 |
| Low: Safari's click rule is unsettled | A **Continue** button is the default | [Flows](#flows) |
| Low: production's domain under a shared zone, or on `.io` | A registrable domain of its own is recommended | [Domains and pages](#domains-and-pages), decision 14 |
| Low: Cloudflare's payment-card claim | Marked "to confirm" | Appendix A |
| Low: missing tests | Added: key and id swap, Wycheproof, in-app browsers, a sandbox upgrade, a recovery drill | [Tests](#tests) |
| The estimate, and the audit variant | 10 to 14 weeks adopted. A follow-up review is now the recommendation; one difference of view is kept for the Tech Lead | [Build plan](#build-plan-and-timeline), decision 2 |
| A backup made at sign-up should work at once | Assessed against the takeover model (D864, D961, D962) and adopted as the recommendation, for the sign-up transaction only; both views given | [A backup chosen at sign-up](#a-backup-chosen-at-sign-up), decision 6 |

**The re-check** of that revision (PR 195 @ `d5af9b9f`) found it ready to merge as a draft with no high point left,
withdrew the export point and judged the backup at sign-up safe. Its remaining points, and one addition from the
Tech Lead's other work that day:

| Point | Outcome | Where |
|---|---|---|
| Removing a passkey waited only 24 hours: a backup taken over once could lock the passkey's holder out for good, and a passkey has no address to warn | **Accepted.** A wait of its own, 7 days recommended; notices at the passkey's sign-ins, in Passport Home and in the backup's mailbox | [Removing a lost or copied passkey](#removing-a-lost-or-copied-passkey-from-its-wallet), decision 8 |
| A wallet left with no sign-in | **Stated as rules:** a removal takes force only if an active backup still exists, and voids itself if the last one goes during the wait | The same section |
| A passkey's id could be taken before its first proof landed, cheaply and again and again; and once by anyone after a public failure, which the revision didn't say | **Accepted; the proposed fix adopted:** the record is filed under the id and the key's fingerprint | [How the contract gets the public key](#how-the-contract-gets-the-public-key), threat 20 |
| Reserve 32 bytes in what a passkey signs (the Tech Lead's instant sign-in study) | **Added**, all zero for now | [What the passkey signs](#what-the-passkey-signs), decision 5 |
| The open decisions at the top, in the order to answer them | Done; the decisions are renumbered throughout | [Decisions](#decisions-answered-2026-12-04-d966) |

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
| One passkey per account for now; more later must move no address | The existing one-per-kind rule already gives this; [a second passkey later](#a-second-passkey-later). A lost passkey can be [removed and replaced](#removing-a-lost-or-copied-passkey-from-its-wallet), which is not a second one |
| Staging's passkey domain `passport-staging.hanawallet.io`; production's undecided; never shared | The domain is contract configuration, set by the owner, not code. Production's: a domain of its own, its name chosen before the mainnet contract is configured (decision 14, D966) |
| Part of the mainnet launch and inside the audit | Part of the launch: yes. Inside the first audit: no; a follow-up review of the passkey change after it, before the address freeze (decision 2, D966; [Build plan](#build-plan-and-timeline)) |

What the design found. None of these is designed around silently; each was a point for the Tech Lead; see the
decisions.

1. **Linking does not work today when a passkey is the wallet's first sign-in** (D964 item 8's condition). The
   contract's data model needs no change: a passkey can be an account's root with email or Google as members, and the
   reverse. But the three link methods accept only tokens, so they can't take a passkey's proof. This spec adds that.
   Two limits come with the existing linking and are not new: a backup added later **waits 24 hours** in production,
   and a backup is **per scope** (an account lives in one scope; apps that share a scope share it). A third, that the
   wallet's first sign-in **can never be removed**, is lifted for passkeys by this spec
   ([Removing a lost or copied passkey](#removing-a-lost-or-copied-passkey-from-its-wallet)): without that, a wallet
   whose passkey was lost could never have a passkey again.
2. **Passkey identities are free to make.** With no attestation, anyone can make key pairs in software and sign in as
   new "users" without owning a device. Google and email cost an attacker an account or a mailbox each; a passkey
   costs nothing. No wallet is at risk, but fake sign-ups can run up a partner's usage and the relayer's gas, and each
   one leaves permanent records the contract pays storage for. See
   [Abuse](#abuse-identities-that-cost-nothing).
3. **Sign-up asks for the passkey twice**: once to create it, once to sign in with it (creating a passkey produces no
   signature the contract could check), with a **Continue** button between the two. A backup chosen during sign-up
   needs no third prompt; one added later does.
4. **The audit's timing.** D964 intends passkeys to be inside the first audit. On 2026-12-04 the Tech Lead said the
   audit's dates are not firm and it may come within 3 to 4 weeks. Contract-checked passkeys take about 10 to 14
   weeks to build, test and review. [Build plan and timeline](#build-plan-and-timeline) gives both variants. The
   Tech Lead chose the one that departs from D964's intention: a follow-up review of the passkey change after the
   first audit (decision 2, D966).
5. **Whoever controls the passkey domain's DNS is a trust root** for every passkey wallet on it: they can serve a
   page on that address and ask users' passkeys to sign. For staging that is the colleague who holds the
   `hanawallet.io` DNS (testnet money only). For production it decides how the domain must be held.
6. **No "staging" environment exists.** Only `sandbox-dev` does, on `workers.dev` addresses [code:
   `envs/sandbox-dev.json`; `mainnet-readiness.md` row 4.14]. Which environment sits on the staging passkey domain
   was decided with the spec's other decisions (decision 10, D966; [Domains and pages](#domains-and-pages)).
7. **The contract's SDK is too old to call `p256_verify`.** It is on near-sdk 5.24.0 with Rust 1.85.1 [code:
   `Cargo.lock`, `rust-toolchain.toml`]. The function arrived in near-sdk 5.29.0 (Rust 1.93) and was changed in
   5.29.1 to what NEP-635 recommends, so 5.29.1 is the oldest version to use; the newest release (5.31.0) needs Rust
   1.95 [documented]. The build starts with a toolchain step, and that step comes before any audit freeze.
8. **"User verified" is the authenticator's own word.** Without attestation the contract can't tell a phone's secure
   chip from software that sets the flag. This protects against a page or a server skipping the check; it doesn't
   stop a user who chooses a weak authenticator from hurting themselves. Standard for consumer passkeys.
9. **A WebAuthn signature does not name its key or its passkey.** Every ES256 signature also verifies under a second
   public key, and a passkey's id is not among the bytes it signs. The first draft let the caller supply both; the
   independent review showed how a watcher could then resubmit a sign-in under the other key or another id. The
   design now makes the passkey sign its own key and id once, and has the contract supply the key after that
   ([What the passkey signs](#what-the-passkey-signs)).

## Goals and non-goals

Goals:

- "Sign in with a passkey" next to Google and email, with no Google account or mailbox needed.
- Only the passkey's holder can open a passkey wallet: not Journear's servers, relayer or staff.
- What is tested on testnet is what ships on mainnet (D964 item 11).
- No existing address moves; nothing in today's Google and email paths changes behaviour.
- A lost passkey doesn't have to mean a lost wallet: a backup, and a way to replace the passkey.

Non-goals (not in this build):

- More than one passkey per account ([later](#a-second-passkey-later), without moving an address).
- A passkey as a second factor on a Google or email wallet, or as a confirmation before exports and large approvals
  ([decision 13](#the-decisions-and-their-reasons)).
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
- **Removing a passkey from its wallet moves nothing:** the wallet's path keeps the removed passkey's `sub` for
  good; only who may open it changes.
- **Not address inputs:** the challenge forms, the proof's byte form, the on-chain record and every link rule. They
  can change by upgrade without moving an address.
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
  (`Sign-in method already has a wallet`) and waits `change_delay_ms`. The root can't be unlinked; an active member
  can be removed only by the root or by itself; a waiting one can be cancelled by itself or by any active identity
  of the account.
- **A link inside a login already exists.** A login can carry a second token (`link_jwt`) for an automatic link,
  which the email issuer may mark active at once (`link_immediate`); the session key's signature then covers the
  hash of that token (`linked_ckd_request_bytes`, `sessions.rs`; `auto_link`, `links.rs`).
- **The API remembers refusals.** A request the contract has just refused for a link state is answered from memory
  for a minute, keyed by the request's exact bytes (`apps/api/src/panic-cache.ts`).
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
| `key`, ES256 | 33 bytes: the public point in compressed SEC1 form, `0x02` or `0x03` (the parity of Y) followed by X as 32 big-endian bytes, **with X below the curve's field prime**. Any other length, any other first byte, or an X at or above the prime is refused by the contract itself, before the host call |
| `key`, RS256 | `u32le(len(n)) ‖ n ‖ u32le(len(e)) ‖ e`: the modulus and the public exponent as big-endian bytes with no leading zero byte, each after its length as 4 little-endian bytes (the borsh form of two byte strings). In this version `n` is exactly 256 bytes and `e` exactly `01 00 01` ([check 2](#what-the-contract-verifies)), so `key` is 267 bytes |
| `sub` | The 32-byte digest as 64 lowercase hexadecimal characters. Nothing before or after it |

The wallet path is then `{scope_id}#passkey#{sub}#{key_index}`, e.g. `s5#passkey#9f2c…e1#0`.

Why each choice [estimate]:

- **From the key alone**, so it is the same whoever checks it (D964 item 8) and nobody else can claim it.
- **Not the credential id** (up to 1023 bytes, longer than `sub`'s 255 [code: `lib.rs` `valid_sub`]) and **not the
  user handle** (the browser returns it unsigned).
- **Compressed point for ES256:** the form NEAR's `p256_verify` takes [documented], so the contract hashes exactly
  the bytes it verifies with.
- **One byte form per key, checked and not assumed.** Two byte forms of one key would be two `sub`s, so two wallets
  for one passkey. For ES256 the only second form is an X written as X plus the field prime, which some code accepts
  and reduces; the contract compares X with the prime itself and does not rely on the host function for it. For RSA,
  a modulus or exponent with a leading zero byte is refused, never stripped. `checked_rsa_key` (`issuers.rs`) strips
  leading zeros for issuer keys and must not be reused for passkeys. For ES256, X must also be the X of a curve point
  (x³ − 3x + b is a square mod p); the contract checks this itself before the host call, with refusal
  `key_not_on_curve`. X = 0 is on the curve and accepted. (Review of piece 4.)
- **The RSA exponent and both lengths are in the hash**, so the bytes hashed are exactly the bytes a proof carries
  and none of them is implied. Only 2048 bits and the exponent 65537 are accepted. A larger modulus later would move
  no existing address ([decision 9](#the-decisions-and-their-reasons)). **The exponent is different: it stays 65537
  and is never widened.** An earlier revision said a later widening "moves nothing"; that is true of addresses and
  wrong about safety, see [Why two forms](#why-two-forms). (Review of piece 4.)
- **`alg` in the hash:** the same bytes can never be read as two kinds of key; a later kind (EdDSA would be `0x03`)
  gets a new byte and touches no existing identity.
- **Hex, not base64url:** case never matters, so a store or log that folds case can't merge or split two users; it
  passes `valid_sub` (no `#`, 64 ≤ 255); it is the alphabet identity keys already use in events.
- **The passkey domain is not in the hash.** A passkey's key pair exists only for its domain, and each deployment's
  keys already differ by signer account. Adding the domain would add nothing and make the rule depend on a setting.
  (The review agreed.)
- **Not per app.** One passkey has the same `sub` in every app, as a Google account does today; the path's scope
  keeps the wallets apart. The public key is in every sign-in transaction anyway, so a per-app `sub` would hide
  nothing ([Threat model](#threat-model) row 14).

The contract never accepts a `sub` for `passkey` from a caller: it computes it from the key the signature verified
under. The rule lives once in the contract (Rust) and once in `packages/core` (TypeScript), held equal by shared
test vectors (`packages/core/test/vectors/passkey-v1.json`) whose SHA-256 is pinned in a test that fails with
"address-changing edit", as derivation v1's is.

**The vectors are part of the rule.** They hold, for each algorithm: keys and their `sub`s; both challenge forms
([below](#what-the-passkey-signs)) byte for byte; and the forms that must be refused: an X at or above the field
prime, an X that is not on the curve, the point at infinity, an uncompressed (`0x04`) and a hybrid (`0x06`, `0x07`)
key, an RSA modulus with a leading zero byte, an even modulus, a 2047- and a 2049-bit modulus, an exponent written
`00 01 00 01`. The rule is final only once these are written, pinned and reviewed
([decision 3](#the-decisions-and-their-reasons)).

## What the passkey signs

A WebAuthn sign-in signs a **challenge** chosen by the page. Today's proofs are tokens with three claims the contract
relies on besides the user: `aud` (which client), `exp` (until when) and `nonce` (what it is for). The passkey
challenge carries the same three, so the rest of the contract treats a passkey proof exactly like a token. A
passkey's first proof signs two things more: the passkey's own id and key.

```
nonce = SHA-256( the purpose's preimage )                                                          32 bytes

Ordinary proof (the contract already holds this passkey's record):
challenge = SHA-256( "hana-id/passkey/v1" ‖ borsh(aud) ‖ expires_at_ms u64le ‖ nonce ‖ reserved )

Registering proof (the passkey's first; the only kind that writes a record):
challenge = SHA-256( "hana-id/passkey-register/v1" ‖ borsh(aud) ‖ expires_at_ms u64le ‖ nonce ‖ reserved
                     ‖ cred ‖ alg ‖ key )
```

- `nonce` is byte for byte what a token's `nonce` claim would be before base64url. For a sign-in it is the hash of
  `session_nonce_preimage` [code: `sessions.rs`]; for links, of `link_new_preimage`, `link_account_preimage` or
  `link_change_preimage` [code: `links.rs`]. No existing preimage changes. Two purposes are new: [the sign-up
  backup](#a-backup-chosen-at-sign-up) and [removing a passkey](#removing-a-lost-or-copied-passkey-from-its-wallet).
- `aud` is `passkey:<scope_id>` for an app's sign-in and links, or `hana-home` for Passport Home's sign-in.
- `expires_at_ms` is set by the page to about 10 minutes ahead (the server-corrected clock the vault already uses).
- `reserved` is 32 bytes, all zero in this version (below).
- `cred` is the SHA-256 of the passkey's credential id (32 bytes); `alg` and `key` are the identity rule's.
- The two strings are 18 and 27 ASCII bytes; `borsh(aud)` is the length as 4 little-endian bytes, then the text.

The caller sends `aud`, `expires_at_ms` and `nonce` beside the signature (and, in a registering proof, `cred`, `alg`
and `key`). The contract recomputes the challenge from them, requires the browser's signed statement to contain
exactly that challenge, and from then on treats them as verified, as it treats a token's claims once its signature
passes.

**The reserved field.** Both forms carry 32 bytes that mean nothing yet. They must be all zero, and the contract
refuses anything else. They are kept for one later use, from the Tech Lead's instant sign-in study (2026-12-04): a
passkey vouching for a record of the wallet's addresses (the hash of that record would go here), so that a new
device can show the addresses without an extra prompt. Reserving them now means that use needs no new proof or
challenge version: the layout, the vectors and every parser stay as they are, and only the zero check gives way to
the new rule, in a contract change that moves no address. The field is always present and always zero, not
optional, so a proof still has exactly one byte form
([decision 5](#the-decisions-and-their-reasons)).

**Instant sign-in for a passkey (D1088, 2026-12-16).** A passkey sign-in now gets instant sign-in by the record a token
sign-in uses (option A of the Tech Lead's passkey study, D1087), not by this field: the vault starts the same early
part once the passkey's answer passed its check and any notice it led to was answered (never while a removal of the
passkey waits, even after Continue: then nothing early and no record write), the API's
`POST /v1/wallets/lookup` takes the passkey proof in the token's place, and the record is written after the key, under
the passkey's own path. The reserved bytes stay zero (the Tech Lead's Q3). No contract change, no address change.
Since D1152 (2026-12-17) the lookup alone is sent beside the vault's check and held until it passes; nothing reaches
the page and nothing is written before the check. Where it runs: `architecture.md` (the passkey sign-in and "Instant sign-in: the vault's early check"), `api.md`
(the lookup), `security.md`.

### Why two forms

**A WebAuthn signature does not say which key made it or which passkey it belongs to.** For any ES256 signature a
second public key also verifies it (rarely a third and fourth) [documented: SEC 1 §4.1.6], and a passkey's id is not
among the bytes a passkey signs. The first draft let the caller supply both next to the signature. The review showed
what that allows: someone who sees a sign-in before it executes, or one that failed in public, resubmits it with the
other key and a made-up id, and the victim's session key opens an identity nobody can ever reach; or resubmits it
with the id changed, so the real id is left without a record for the attacker to claim later. Only the vault's own
checks stood in the way, not the contract.

- **A registering proof signs its own key and id.** The page knows both before the prompt (it created the passkey a
  moment ago, or it still holds the key it saved then). The contract recomputes the challenge from the proof's key
  and id, so a signature moved to another key or another id no longer matches its challenge. Finding a second key
  that verifies the signature **and** is the key named inside the signed challenge would mean finding a key that
  depends on a hash of itself: the standard argument for signatures that include their own public key [estimate; for
  the auditors to confirm].
- **An ordinary proof carries no key at all.** At a sign-in the page can't know which passkey the user will pick,
  and a new device doesn't have the key, so the challenge can't name them. Instead the proof names a
  record, by the passkey's id and the key's fingerprint, and the contract takes the key from it. Only a registering
  proof can have written that record, so a changed id or fingerprint points to another passkey's key, under which
  the signature fails, or to nothing.

**What follows from that (review of piece 4).** An ordinary proof names its key only through the record. So every
purpose an ordinary proof can serve must either be session-bound (the session key signs the proof's hash) or have a
nonce that commits to the identity key. The RSA exponent stays 65537: with a free exponent, an attacker could build
an RSA key under which another person's signature verifies, and record it under the same id.

### The session key signs the proof too

Today the session key signs the CKD request (counter 1, in the combined login) or a proof that it holds the key
(counter 0, in a bare `create_session`, D137). For a passkey session both also cover the SHA-256 of the proof exactly
as sent:

```
combined login:  "hana-id-ckd-passkey-v1:" ‖ sha256(proof) ‖ link u8 ‖ [ sha256(link_jwt) ] ‖ pk1 ‖ ":" ‖ pk2
bare session:    "hana-id-create-passkey-v1:" ‖ sha256(session nonce preimage) ‖ sha256(proof)
```

(`link` is 1 when the login carries a sign-up backup, whose token's hash follows; else 0 and nothing follows.)
`sha256(proof)` is SHA-256 of the `jwt` argument exactly as sent: the ASCII text, `passkey:` included. The
pattern exists: a login that carries an automatic link already signs the hash of the link token
(`linked_ckd_request_bytes`) [code: `sessions.rs`]. So a session key opens a session only with the exact proof its
vault chose. Token sessions keep today's two payloads unchanged.

### What this gives

Against what a Google token gives today:

| Guarantee | Today (token) | Passkey |
|---|---|---|
| Bound to this deployment | every preimage starts with the signer account | the same preimage, inside the challenge |
| Bound to the app | the preimage's scope, and `aud` through the registry | the same preimage; `aud` is signed and goes through the same registry check |
| Bound to the session key | the preimage's session public key; using the session needs that key's signature | the same, and that signature covers the proof's bytes |
| Names one identity | the issuer's signature over `sub` | a registering proof signs its own key and id; an ordinary proof is checked against the recorded key; `sub` is computed from that key |
| No replay | a session key can't be reused while its session lives; link nonces commit to the account's epoch | the same |
| Fresh, with no server trusted | the token's `exp` against the block time; the session's expiry ≤ 24 h | `expires_at_ms` against the block time, at most 1 hour ahead; the session's expiry ≤ 24 h |
| Which site asked | the issuer only redirects to registered addresses | the browser signs the page's address and the passkey domain; the contract checks both |

### Rules for every page that can use the passkey domain

- **A page never asks a passkey to sign bytes it didn't build itself.** Every challenge is the hash of a preimage
  that starts with a Journear domain string. A value handed over by a server or another window is never passed to
  WebAuthn as the challenge. Otherwise a "confirm it's you" prompt could be made to sign a sign-in for someone else's
  session.
- **Each thing the contract can tell apart has its own string.** The nonce's preimage starts with its purpose's
  string (a session, the three link purposes, the sign-up backup, removing a passkey), wrapped in one of the two
  passkey strings above. A later use of the same passkey (a confirmation step, the console) gets a new string.

**Key export is a sign-in, and the first draft was wrong to suggest otherwise.** It said each purpose has its own
string; the review pointed out that an export and a sign-in sign the same challenge, and asked for a separate one.
That is not adopted, for this reason: to the contract an export **is** a sign-in. The export window opens a fresh
session with `max_uses = 1` through `/v1/login` and derives the wallet's key once [code: `architecture.md` "Key
export"]; the contract returns the same key to a sign-in's session and to an export's, and nothing on chain differs
between them. A separate export string would be checked by nothing, and would promise a separation that doesn't
exist: a page that can obtain a sign-in signature can show the key. What separates an export today is the page (its
own window and steps) and the API's export limit, and that is the same for Google and email. Making exports differ
on chain would be a change to sessions for every sign-in kind, outside this spec.

Why `expires_at_ms` is there: a link proof is not tied to a session key. Without an end time, a passkey's proof for
"add this backup" would stay usable until the account's epoch next changes, which may be never. A token can't
outlive its `exp`; neither can a passkey proof.

## How the contract gets the public key

A WebAuthn sign-in returns the passkey's id, the two signed statements and the signature. **It does not contain the
public key**; that is returned once, when the passkey is created [documented: WebAuthn "Verifying an Authentication
Assertion"].

**Design: the record is written once, by a proof that signs the key, and is filed under the passkey's id and the
key's own fingerprint. After that the contract supplies the key itself.** The fingerprint (`key_id`) is the 32-byte
digest of the identity rule, the bytes whose hex is the `sub`. The record lives in a new map `passkeys`, under
`(cred, key_id)`.

1. **A registering proof** carries the key and `cred`, and its signature covers both. The contract verifies the
   signature under that key, computes `key_id` and stores `{alg, key}` under `(cred, key_id)` if nothing is there.
   If something is there it is this same key (the place is worked out from the key), so a sign-up whose first
   transaction's outcome was unknown can simply be sent again. For an RSA key the contract also adds `key_id` to a
   list of RSA passkeys under `cred`.
2. **An ordinary proof** carries `cred` and `key_id`. The contract loads the record (`No such passkey` if there is
   none) and verifies the signature under the recorded key.
3. Either way the `sub` is computed from the key the signature verified under.
4. **A device that has the passkey but not the key** (a synced passkey on a new phone, a cleared browser) signs an
   ordinary challenge and then works out which key signed:
   - **ES256:** it computes the two keys (rarely four) under which its own signature verifies [documented: SEC 1
     §4.1.6], and their fingerprints, and asks the chain on both RPC providers for a record under `(cred, each)`.
     At most one can exist, because a record needs a registering proof made by that very key. The curve library is
     already in the bundle [code: `@noble/curves` in `packages/core`].
   - **RS256:** an RSA signature gives no candidates. The device reads the list of RSA passkeys under `cred`
     (`get_rsa_passkeys(cred, from, limit)`, oldest first) and tests its signature against each until one verifies.
     RSA passkeys are mostly Windows Hello's, which stay on their device [documented], so this path is for a cleared
     browser rather than a new device.
   - It checks the signature against the record's key itself before anything is sent. If the two providers differ,
     or nothing is found, it stops.

Three things then always hold:

- **No wallet without its record.** A passkey that opened a wallet or joined an account has its key on chain, written
  in the same receipt as its first use or earlier. An ordinary proof can't run without it.
- **Every record was signed for by its own private key, together with its id.** Nobody can record a key they don't
  hold, so the "other key" of someone's signature can never be on record.
- **A record never changes and is never deleted, and no record can stand in another's way.**

**Nobody can take a passkey's id.** In the previous revision the record was filed under the id alone, and the first
key recorded there kept it. The re-check pointed out what that left open: a party that sees a sign-up before it
executes (the relayer, an RPC provider, a block producer) could record its own key under the same id first, for
about 0.003 NEAR a time and as often as it liked; and anyone watching the chain could do it once after a registering
transaction failed in public, a case that revision did not mention. Each time, the user's sign-up failed before a
wallet existed. Filing the record under the id **and** the fingerprint removes the race: someone else's key lands in
a different place and blocks nothing. This is the fix the re-check proposed, adopted as proposed. What is left:

- For RSA only, anyone can add their own RSA key to the list under any id, each for the price of a transaction and
  its storage. That lengthens a list that the passkey's own device reads only when its saved key is gone, and reads
  oldest first. Entries added after the real one come after it. An entry can come before it only if someone saw the
  id in flight and got in during the seconds before the sign-up landed. The device reads up to a set number of
  entries (to be fixed at build [to confirm]) and says so if it reaches the end; it never deletes anything.
- The relayer can still refuse to relay, as today.

What it costs: 32 bytes more in an ordinary proof, key recovery in the page (a few lines on a library already
shipped), and the RSA list in the contract.

What the browser keeps: the sign-in window saves `cred → {alg, key}` in the auth origin's `localStorage` when it
creates a passkey. It is used only for the window's own checks, to send a registering proof again, and to skip the
search above. Losing it changes nothing once the record exists.

Rejected:

- **The caller supplies the key with every proof** (the first draft). See [Why two forms](#why-two-forms).
- **The record filed under the id alone** (the previous revision). See above.
- **Two prompts on a new device, so that every proof signs its key** (one prompt to learn which passkey, a second
  with a challenge that names it). The strongest form, but it doubles the prompts wherever the browser has forgotten
  the key, and Safari clears a site's storage after a week without a visit [to confirm].
- **The user handle carries the key.** Not possible: the page fixes the handle before the authenticator makes the key.
- **Trusting a key recovered from the signature, with no record.** Every candidate verifies, so the wrong one would
  open an empty wallet nobody can reach. Recovery is used here only to find which record to read; the record decides.
- **A directory on Journear's server.** It would make a new device's sign-in depend on Journear's database surviving.
  It may be added as a cache; it is never the source.
- **Only the browser's storage.** Cleared storage would lock the user out.

## Flows

Browser → sign-in window on the passkey domain → vault → API (relayer) → contract → MPC. The vault and the API verify
everything the contract verifies before a transaction is paid for, as they do for tokens today; only the contract's
check counts.

### Sign up with a new passkey

Two clicks and two passkey prompts.

1. The partner page calls `hana.login()` in a click. The SDK opens the sign-in window; the vault makes the session key
   and the session nonce and sends them to the window as today (`hana:auth-params`). Unchanged, including the click
   rule (D959).
2. The window shows the chooser. The passkey choices are two buttons, because a passkey-only user has no name to look
   up: **Sign in with a passkey** and **Create a passkey** (the wording, as everything shown to users, is the Tech
   Lead's to approve; "Create" says it makes a new, empty wallet).
3. **Create a passkey** (the first click): `navigator.credentials.create()` with the passkey domain as `rp.id`, a
   random 32-byte user handle, a name that carries the date and time (so two passkeys can be told apart in the
   device's list), algorithms ES256 then RS256, `residentKey: "required"`, `userVerification: "required"`,
   `attestation: "none"`. First prompt. The window reads the credential id and the public key (`getPublicKey()`,
   which browsers must answer for both algorithms [documented], and `getPublicKeyAlgorithm()`), converts the key
   from its DER form to the identity rule's form and saves it.
4. The window says the passkey was created, offers the [backup](#a-backup-chosen-at-sign-up) (skippable) and shows a
   **Continue** button. The button is always there. Whether a browser lets a second passkey prompt follow the first
   without a new click is not settled across Safari versions [to confirm], and a button the user presses is right in
   every browser.
5. **Continue** (the second click): `navigator.credentials.get()` with the **registering** challenge built from the
   vault's parameters, `aud = passkey:<scope>`, `allowCredentials` = the new id, `userVerification: "required"`.
   Second prompt.
6. The window converts an ES256 signature from DER to 64 raw bytes with `s` in the lower half
   ([low-S](#what-the-contract-verifies)), verifies the result itself (with the core module's verifier, which uses no WebCrypto: [check 7](#what-the-contract-verifies)), builds the proof and relays it to
   the vault through the login relay, encrypted under the relay key, exactly as the Google token travels today.
7. The vault verifies the proof again, computes the `sub`, reads `get_identity` for the path, signs the passkey CKD
   request (which covers the proof's hash, and the backup token's if there is one) with the session key and sends
   `POST /v1/login`.
8. The API runs its gate and its [limits](#abuse-identities-that-cost-nothing), verifies the proof, recomputes the
   challenge and relays `create_session_and_derive`.
9. The contract verifies ([below](#what-the-contract-verifies)), records the passkey's key, links the backup if one
   was chosen, opens the session and asks the MPC for the path's key, encrypted to the browser. The vault decrypts
   and derives the addresses, as today.
10. If no backup was chosen, the prompt comes back at later sign-ins ([Linking and recovery](#linking-and-recovery)).

If the outcome of step 9 is unknown (a timeout), the vault re-syncs from the chain as it does today [code:
`packages/web/src/vault/login.ts` `recoverExisting`]. A session found under its session key can only have been
opened with the vault's own proof, because that key signed the proof's hash; the vault still requires the session's
path to equal the one it expects before it derives anything.

### Sign in (a device that has the passkey)

One click, one prompt: **Sign in with a passkey** → `get()` with an empty `allowCredentials` (the device offers the
passkeys it holds for the domain) and an **ordinary** challenge → the window works out which key signed
([How the contract gets the public key](#how-the-contract-gets-the-public-key)), reads that record from both RPC
providers and verifies the signature under the recorded key → steps 6 to 9 with an ordinary proof. The same
passkey in another app is a sign-in there too: one passkey, one wallet per scope.

### A new device with a synced passkey

The same single prompt. The passkey arrives through the user's passkey provider (iCloud Keychain, Google Password
Manager, a password manager); the key is on chain. A phone's passkey can also be used from a laptop through the
browser's QR code flow; nothing in this design depends on which.

**When the chain shows no record** for the passkey the user picked, the window can't tell three causes apart: the
passkey's sign-up never finished; the RPC providers are a few seconds behind a sign-up that is finishing right now
(on another device, say); or an RPC provider is lying. So:

- **The window never tells the device or the passkey provider to forget a passkey.** WebAuthn's Signal API
  (`signalUnknownCredential` and its siblings) is **not used anywhere** in this design. For a passkey-only user the
  passkey is the wallet's only key, so no answer from a network may ever be able to delete one. The rule for the
  build and for review: there is no code path from an RPC or API answer to a deletion signal. (The first draft
  called `signalUnknownCredential` here; the review was right that a late or false "no record" would then destroy a
  wallet.)
- If this browser still holds the key (it created the passkey), the window offers **Continue** again: a new prompt
  with a registering challenge finishes the sign-up.
- Otherwise the window says the passkey isn't set up yet, asks the user to try again in a minute (and to finish on
  the device where they created it, if they just did), and offers the other sign-in methods. **Create a passkey**
  stays where it is on the chooser, with its warning that it makes a new wallet.
- If the two providers disagree about the record, the sign-in is refused, as a link view that disagrees is (D962).

If the user has no passkey for the domain, the browser shows its own "no passkey" sheet and the window can't tell
that apart from a cancel. It then offers **Create a passkey** and the other sign-in methods.

### Passport Home

Home's sign-in gains the passkey choice. The challenge's `aud` is `hana-home`; the contract treats
`("passkey", "hana-home")` as an exit client, so a passkey user keeps a way to every wallet they have, whatever a
partner switches off, with the exit session's limits (30 minutes, 3 uses, no link) [code: `exit.rs`]. One rule more
than for other exit clients: **a passkey reaches a scope through Home only where it already has a wallet there or is
an active member of one** (`Nothing to open here`). Exit is for reaching wallets that exist. Without the rule,
passkey identities that cost nothing to make could write a "has a wallet" entry in every scope
([Abuse](#abuse-identities-that-cost-nothing)).

### What is signed, in one place

| Step | Signed by | Over |
|---|---|---|
| Create | nothing the contract uses | (attestation `none`) |
| First sign-in | the passkey | the authenticator's statement ‖ SHA-256(the browser's statement), whose challenge commits to `aud`, `expires_at_ms`, the session nonce **and the passkey's id and key** |
| Later sign-ins | the passkey | the same without the id and key; the contract uses the recorded key |
| Use the session | the session key (Ed25519, in the vault) | the passkey CKD request: the proof's hash, the backup token's hash if any, and the two CKD keys |
| Add, cancel or remove a link; remove a passkey | the passkey | as a sign-in, with that purpose's nonce in place of the session nonce |

## What the contract verifies

A passkey proof arrives where a token does today (the `jwt` argument), in a third form the funnel tells apart by its
first bytes: a compact JWT starts with a base64url character, the email token with `{`, a passkey proof with the
text `passkey:`. After that text comes **one borsh structure, written as base64url without padding. Not JSON:**
borsh has exactly one byte form per value, so two different texts can never carry the same proof. The contract
refuses anything that is not that one form: more than 4,096 bytes, `passkey:` included; a character outside the
base64url alphabet (so anything that is not ASCII); padding; unused bits that aren't zero; bytes left over after the
structure. The exact bytes are under [The proof's byte form](#the-proofs-byte-form), below the table.

| Field | Content |
|---|---|
| `version` | 1 |
| `form` | registering or ordinary |
| `alg`, `key` | Registering only: the public key in the identity rule's form. An ordinary proof has neither |
| `cred` | SHA-256 of the credential id, 32 bytes |
| `key_id` | Ordinary only: the key's fingerprint, 32 bytes (the digest whose hex is the `sub`) |
| `reserved` | 32 bytes, all zero in this version |
| `aud`, `expires_at_ms`, `nonce` | The three claims the challenge commits to. `aud` at most 128 bytes; `nonce` 32 bytes |
| `auth_data` | The authenticator's statement (`authenticatorData`), raw bytes as returned, 37 to 512 bytes |
| `client_data` | The browser's statement (`clientDataJSON`), raw bytes as returned, at most 1024 bytes |
| `sig` | ES256: `r ‖ s`, 64 bytes, `s` in the lower half (the page converts from DER). RS256: 256 bytes, as returned |

The limits fit together: the largest proof they allow is an RS256 registering proof of 3 + 267 + 32 + 132 + 8 + 32 +
32 + 516 + 1028 + 260 = 2,310 bytes, which is 3,080 characters and 3,088 with `passkey:`, under the 4096 limit. (The
first draft's limits did not add up; the review caught it.)

### The proof's byte form

(Added by the review of piece 4. These are the bytes `packages/core/src/passkey/proof.ts` writes and reads and the
shared vectors in `packages/core/test/vectors/passkey-proof-v1.json` hold; the contract must read the same.)

All integers are little-endian. The fields, in this order, with nothing between them:

| # | Field | Bytes |
|---|---|---|
| 1 | `version` | u8, the value 1. Any other value is refused |
| 2 | `form` | u8: 0 registering, 1 ordinary. Any other value is refused |
| 3 | Registering only: `alg` | u8: 1 ES256, 2 RS256. Any other value is refused |
| 4 | Registering only: `key` | ES256: 33 bytes, no length prefix. RS256: u32 = 256 ‖ `n` (256 bytes) ‖ u32 = 3 ‖ `e` (3 bytes). `alg ‖ key` are exactly the bytes the identity rule and the registering challenge hash |
| 5 | `cred` | 32 bytes. (Registering: after `key`. Ordinary: straight after `form`) |
| 6 | Ordinary only: `key_id` | 32 bytes |
| 7 | `reserved` | 32 bytes |
| 8 | `aud` | u32 length (1..=128) ‖ that many bytes of UTF-8. A byte-order mark is an ordinary character and kept |
| 9 | `expires_at_ms` | u64 |
| 10 | `nonce` | 32 bytes |
| 11 | `auth_data` | u32 length (37..=512) ‖ bytes |
| 12 | `client_data` | u32 length (0..=1024) ‖ bytes |
| 13 | `sig` | u32 length (64 or 256) ‖ bytes. Nothing after `sig` |

It is one borsh value. As a type sketch, with the discriminants written out because `Key`'s do not start at 0:

```rust
struct Proof {
    version: u8,              // 1
    form: Form,
    reserved: [u8; 32],
    aud: String,
    expires_at_ms: u64,
    nonce: [u8; 32],
    auth_data: Vec<u8>,
    client_data: Vec<u8>,
    sig: Vec<u8>,
}
enum Form { Registering { key: Key, cred: [u8; 32] } = 0, Ordinary { cred: [u8; 32], key_id: [u8; 32] } = 1 }
enum Key { Es256([u8; 33]) = 1, Rs256 { n: Vec<u8>, e: Vec<u8> } = 2 }
```

The table is the rule and the sketch only shows its shape. Whether the contract reads the proof with a derived
reader or by hand, the shared vectors decide; a derived reader alone can't apply the next rule.

- **Each length is checked against its bound as soon as it is read, before the field's bytes**, and an out-of-bound
  length is that field's refusal, not "truncated": `aud` (`aud_invalid`), `auth_data` (`auth_data_size`),
  `client_data` (`client_data_size`), `sig` (`sig_size`), and the two lengths inside an RS256 key
  (`rsa_modulus_size`, `rsa_exponent`). "Truncated" (`proof_truncated`) is only for bytes that are missing: a field,
  or a length's own 4 bytes, that the proof ends before.
- **A registering proof's key is checked as soon as it is read** (check 2's key rules), before `cred`.
- **The text** is `passkey:` ‖ base64url without padding. The whole argument, prefix included, is at most 4,096
  bytes, all ASCII, and must re-encode to itself (so no padding, no character outside the alphabet, no unused bit
  set, no impossible length). **The limit is counted in bytes of UTF-8 on both sides, and comes before every other
  check** (2026-12-09, [To confirm](#to-confirm) 27): a text over it is `text_too_long` whatever else is wrong with
  it. For a text that can be accepted the count is its number of characters; it differs only for a text that is not
  ASCII (2,049 `é` are 4,098 bytes).
- **Refusal codes are normative for single-fault inputs only.** An input with several faults is refused by both
  sides, but each may name a different one. The TypeScript verifier uses this on purpose: for an ordinary proof it
  runs checks 3 to 6 before it reads the record of check 2, so that a proof that is expired or made for another
  challenge costs no read of the chain. The names of the codes are in `packages/core/src/passkey/errors.ts`.

The checks, in order. Any failure panics and reverts the whole call.

1. **Not paused** (as `verify_token` today). The text is in the one form above; `version` is 1.
2. **The key.**
   - Registering, ES256: 33 bytes starting `0x02` or `0x03`, X below the field prime.
   - Registering, RS256: `n` is exactly 256 bytes, its first byte is `0x80` or more (exactly 2048 bits) and its last
     byte is odd; `e` is exactly the three bytes `01 00 01`. **Only 2048-bit RSA** in this version: it is the first
     time a caller, not the owner, chooses the modulus, and a 4096-bit check costs about four times a 2048-bit one
     (≈ 67 against ≈ 17–18 TGas [measured: `contract-interface.md`]), which free identities could make the relayer
     pay. Windows Hello, the main source of RSA passkeys, uses 2048 bits [to confirm]. A larger size later is an
     upgrade that moves no address ([decision 9](#the-decisions-and-their-reasons)).
   - Ordinary: the record under `(cred, key_id)` exists; the key and algorithm are the record's.
   - The signature: ES256, exactly 64 bytes, `r` and `s` each between 1 and the curve's order minus 1, and `s` at
     most half the order; RS256, exactly 256 bytes. All checked before the host call (the host function aborts the
     whole call on a wrong length, and returns false for a point not on the curve [documented]).
   - The low-S bound, exactly (review of piece 4): `s ≤ (n − 1)/2`, where `n` is the curve's order
     `ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551`. The largest `s` accepted is
     `7fffffff800000007fffffffffffffffde737d56d38bcf4279dce5617e3192a8`.
3. **Claims.** `aud` is a valid audience; `now < expires_at_ms ≤ now + 1 hour` (block time); `reserved` is all
   zero. Exactly (review of piece 4): `aud` is valid when it has 1 to 128 bytes of UTF-8, checked as the proof is
   read; `assert_aud`'s 256-byte limit does not apply. Its meaning (`passkey:<scope_id>` or `hana-home`) is checked
   by the registry. `expires_at_ms` is a u64, refused unless now < it ≤ now + 3,600,000; every value ≥ 2^53 is
   therefore refused as `expires_too_far`.
4. **The expected challenge** is computed by the proof's form, as [above](#what-the-passkey-signs), and written as
   base64url without padding, the form browsers write.
5. **The browser's statement** (`clientDataJSON`), valid UTF-8 with no byte-order mark, parsed as one JSON object:
   - `type` is exactly `"webauthn.get"` (never `"webauthn.create"`);
   - `challenge` is exactly the expected text;
   - `origin` is one of the web addresses allowed for a passkey domain in force (step 6 uses that domain);
   - `crossOrigin` is absent or `false`, and `topOrigin` is absent: the prompt came from a top-level window, never a
     frame;
   - other fields, and any order, are accepted: the standard says a parser must tolerate unknown keys and
     reordering [documented]; a repeated known field is refused.

   **The grammar, exactly** (review of piece 4; it is the header of `packages/core/src/passkey/client-data.ts`, and
   the Rust side must match it byte for byte). The grammar that is accepted:

   - The bytes are valid UTF-8 and do not start with a byte-order mark (EF BB BF).
   - They are one RFC 8259 JSON value, an object, with only JSON's own whitespace (space, tab, LF, CR) around tokens
     and nothing after it.
   - Numbers follow the JSON grammar exactly; their size is not limited (none is read).
   - Every string, a key or a value at any depth, has only the JSON escapes and decodes to well-formed Unicode: a
     `\uD800`–`\uDBFF` escape must be followed by a `\uDC00`–`\uDFFF` escape, and the second never stands alone.
   - Arrays and objects nest at most 8 levels (`CLIENT_DATA_MAX_DEPTH`), the outer object counted as the first.
   - Keys are compared after their escapes are decoded. Of the five known keys of the outer object (`type`,
     `challenge`, `origin`, `crossOrigin`, `topOrigin`) each appears at most once. Any other key, in any order and
     any number of times, is accepted and its value only checked against the grammar.

   Then, in this order: `type` is the string "webauthn.get"; `challenge` is the expected string; `origin` is a
   string on the allowed list; `crossOrigin` is absent or the literal `false`; `topOrigin` is absent. Strings are
   compared by value (after escapes), not by their spelling in the JSON.

   And, so that nothing is left to a parser's habits:

   - A known field present with any value of the wrong kind, `null` included, is refused: `crossOrigin` is accepted
     only absent or the literal `false`; `topOrigin` only absent.
   - Unknown values are scanned against the JSON grammar, never converted (numbers of any size).
   - Lone surrogate escapes are refused in every string.
   - Nesting is at most 8 levels, the outer object counted.
   - More than 1,024 bytes is refused for its size before anything is read (`client_data_size`).

   **The Rust parser must match.** A serde-based reader differs from this grammar in four known ways, and each must
   be closed or the reader written by hand:

   - `Option<bool>` and `Option<String>` read `null` as absent. Here `"crossOrigin": null` and `"topOrigin": null`
     are refused, as is `null` for `type`, `challenge` or `origin`.
   - `serde_json` skips over a lone surrogate escape in a string it ignores. Here it is refused in every string,
     read or not.
   - serde's nesting limit is 128. Here it is 8.
   - Big numbers must be scanned, not converted: a number that fits no Rust type is still valid here, and a reader
     that converts it would refuse it or accept another spelling.
6. **The authenticator's statement** (`authenticatorData`):
   - bytes 0–31 (`rpIdHash`) equal SHA-256 of a passkey domain that is on the list in force **paired with step 5's
     address**;
   - byte 32 (flags): **UP** (`0x01`, user present) and **UV** (`0x04`, user verified) are both set; if **BS**
     (`0x10`, backed up) is set then **BE** (`0x08`, can be backed up) is set;
   - bytes 33–36 (the sign counter) are **not used** (below); anything after byte 37 is covered by the signature and
     not parsed.
   - Exactly (review of piece 4). Byte 32: UP and UV must be set, and BS requires BE. Bits 0x02, 0x20, 0x40 (AT) and
     0x80 (ED) are not read. Bytes 33–36 and everything from byte 37 on are not read.
7. **The signature**, over `auth_data ‖ SHA-256(client_data)`:
   - ES256: NEAR's host function `p256_verify(signature: 64 bytes r‖s, prehash, public_key: 33 bytes)`
     [documented]. The host function does not hash: the contract passes the SHA-256 of those bytes, **always exactly
     32 bytes**;
   - RS256: the existing `verify_rs256` (`oidc.rs`) with the key's `n` and `e`. It rebuilds the whole padded block
     and compares it, so an RSA signature has one valid form [code].
   - The TypeScript verifier does both without the runtime's WebCrypto (review of piece 4), so Node, Workers and
     every browser engine give one answer: RS256 by the same steps as `verify_rs256` (the signature below the
     modulus, raised to 65537, compared with the one expected block), ES256 with `@noble/curves`, low-S on and the
     hash made by the caller. WebCrypto is only a second opinion in its tests.
8. **The identity**: `sub` by the identity rule from the verified key. The result is
   `VerifiedToken {provider: "passkey", aud, sub, nonce: b64url(nonce)}`, so every later check (the nonce against the
   session or link preimage, the registry, `settle`, `path_identity`, the exit limits) runs unchanged.
9. **The record**, in the calling method (it writes): for a registering proof, the `passkeys` entry under
   `(cred, key_id)` is created if it isn't there, and an RSA key's `key_id` is added to the list under `cred`. An
   ordinary proof writes nothing.

**The sign counter is not used.** Synced passkeys report 0 and the standard allows that, so a counter can't tell a
copy from the original [documented: WebAuthn "Signature Counter Considerations"]. Using it would also mean a write
per passkey on every sign-in and would lock out users whose provider restores an older counter. Replay is already
impossible: each challenge commits to a session key that can't be reused, or to an account epoch that moves on.

**Low-S only.** Every ECDSA signature has a twin with the other half's `s`, valid under the same key. The host
function accepts both on purpose, because Apple's Secure Enclave emits the upper half [documented]. The contract is
narrower: the page turns an upper-half `s` into its twin, and the contract refuses the upper half. One signature
then has one byte form, and with borsh one proof has one text. That is what lets the API's caches and limits key on
a proof's bytes ([Abuse](#abuse-identities-that-cost-nothing)).

**The two statements are still parsed twice**, by the page's and API's code (TypeScript) and by the contract (Rust).
They are covered by the signature, so nobody but the passkey's holder can vary them; but a holder is all a free
identity needs. The rule is that the API never relays what the contract would refuse, and it is held by tests that
run the same inputs through both ([Tests](#tests)), not by hope. If the device round shows that every browser and
password manager writes the browser's statement in the standard's one fixed form [to confirm], both sides can drop
the JSON parser for a byte-for-byte match, which removes the question.

**Compared with NEAR Intents**, an open-source WebAuthn check that runs on NEAR today: its verifier checks the type,
the challenge, user presence and the backup flags, makes user verification optional, and does not check the web
address or the passkey domain [documented]. There the key alone is the identity that signs intents. Here the passkey
must be usable only from Journear's sign-in window, so this contract checks all of them.

**Where passkey proofs are accepted:** `create_session`, `create_session_and_derive` (as the session's proof),
`link_identity` (either side), `cancel_link`, `unlink_identity`, `retire_root`, `cancel_retire_root`. **Refused
everywhere else** (`A passkey proof is not accepted here`): scope registration and client proofs, owner actions
(`OwnerAuth`), and as a login's `link_jwt`. A login whose session proof is a passkey may carry a `link_jwt` for one
thing only, the [sign-up backup](#a-backup-chosen-at-sign-up); passkeys are never linked automatically, because they
have no address to match.

### Notes from the review of piece 4

Short notes on what the first built piece showed that this spec had left unsaid (2026-12-04).

- **`record_mismatch` is TypeScript-only.** The TypeScript verifier is handed the record by a reader, and refuses a
  record whose key is not the one `key_id` names. The contract reads its own storage and can't meet this case, so it
  has no such refusal.
- **`text_prefix` is TypeScript-only too.** In the contract a text without `passkey:` is not a passkey proof at all:
  the funnel reads it as a token.
- **DER is the page's concern.** The contract never sees a DER signature: the page converts it to `r ‖ s` and takes
  the lower half's twin. The page's conversion is strict DER (two positive integers in their shortest form, nothing
  before or after) and stays strict; any signature a real device returns that it refuses is recorded in the device
  round (piece 8), and the rule is widened only for a form seen there.
- **Where the code lives.** The core module is `packages/core/src/passkey/` (not `layouts.ts`). It is internal: not
  exported from the package's entry and not in the published build. The provider type gains `passkey` in the piece
  that wires it (pieces 5 and 6), not before.
- **Verifier wiring** (pieces 5 and 6). The TypeScript verifier takes three things from its caller, and each has
  one right source: the allowed passkey domains and web addresses from `get_passkey_config`; an ordinary proof's
  record from the chain, with both RPC providers agreeing; the time from the server-corrected clock.
- **The same vectors in the Workers runtime, and a guard on noble's options** (D972). The Wycheproof files and the
  shared proof vectors also run inside workerd, with workerd's WebCrypto as the second opinion
  (`apps/api/test/passkey-workerd.test.ts`). `packages/core/test/passkey-noble-guard.test.ts` pins the three options
  the ES256 check passes to noble (`prehash: false`, `lowS: true`, `format: 'compact'`), what each means, and noble's
  defaults as they are today; the version is pinned exactly.
- **No COSE path.** Keys come only from `getPublicKey()`, as SPKI, converted to the identity rule's form. To confirm
  in the device round (Firefox, and Windows Hello's RSA keys): if a browser can't answer `getPublicKey()` for a key
  it made, a COSE fallback (reading the key from the attestation object) is added then, with its own vectors.
- **Two byte strings are still to be defined, before piece 3:** "the passkey's identity key" in the
  [sign-up backup's nonce](#a-backup-chosen-at-sign-up), and the action string of a removal's `link_change` nonce
  (written `retire-root` under
  [Removing a lost or copied passkey](#removing-a-lost-or-copied-passkey-from-its-wallet)), with the way that nonce
  names a passkey as a party. Each needs its exact bytes and a vector ([To confirm](#to-confirm) 22).

### Notes from the build of piece 2

What building the contract's verifier showed (2026-12-09, branch `feat/passkey-contract-p2`). The module is
`contracts/hana-signer/src/webauthn.rs`; `architecture.md` "Passkey proofs: the contract's verifier" describes it
and `security.md` "Passkey proofs in the contract" says what it checks and what it leaves to piece 3.

- **It matched the shared vectors unchanged.** Every accepted proof of `passkey-proof-v1.json` is accepted with the
  same fields and every refused one is refused with the same code; the identity rule and both challenge forms give
  the bytes of `passkey-v1.json`. No vector was edited.
- **`record_mismatch` and `text_prefix` exist in the contract's module after all**, as refusals its own callers can
  never reach. The module is pure: it is handed the record by a reader, exactly as the TypeScript verifier is. It
  refuses a record that does not hash to the `key_id` the proof named, and one that is not a key of the identity
  rule's byte form (every rule but "on the curve", which a record's signature check covers: the host function
  answers `false` for an X with no point). Piece 3's reader is the contract's own storage, which can give neither.
  The notes above ("`record_mismatch` is TypeScript-only", "`text_prefix` is TypeScript-only") stay true of what a
  caller of the contract can ever see.
- **One refusal text changed on both sides:** `aud_invalid` reads "The passkey proof has an invalid aud" (it was
  "Invalid aud in the passkey proof"). The old text contained `Invalid aud`, a refusal the contract already has
  (`assert_aud`), and the API tells refusals apart by looking for one text inside another
  ([Before the switch goes on](#before-the-switch-goes-on): the contract "must not reuse a refusal text it already
  has"). A contract test now fails if any passkey refusal text is, contains or is contained in any other text in
  the contract's source.
- **The contract's passkey refusal texts are the TypeScript messages, word for word** (`Refusal::message` in
  `webauthn.rs`, `MESSAGES` in `packages/core/src/passkey/errors.ts`; a contract test reads the TypeScript file and
  compares). They are the list [To confirm](#to-confirm) 26 asks for. Nothing panics with them yet: the module
  answers a result, and piece 3's funnel panics with the text.
- **Where the two verifiers name a different fault** (both refuse; items 1 to 3 only for inputs with more than one
  fault, item 4 for one fault the contract's own storage cannot produce):
  1. the contract reads an ordinary proof's record at check 2, the TypeScript verifier after checks 3 to 6 (as the
     section above says);
  2. the TypeScript verifier refuses an `expires_at_ms` above 2^53 − 1 while it reads the proof (JavaScript numbers),
     the contract at check 3, so a second fault read later in the proof is named by the contract and not by
     TypeScript;
  3. *(No longer a difference, 2026-12-09, piece 5's second part; the number is kept so that "the fourth" below
     and in the code still names the same thing.)* It was the text limit: the contract counts 4,096 **bytes**, as
     this spec says, and the TypeScript verifier counted 4,096 UTF-16 units, so a text that is not ASCII and is over
     the limit in bytes only was "too long" to the contract and "not base64url" to TypeScript. The TypeScript
     verifier now counts UTF-8 bytes ([To confirm](#to-confirm) 27) and both say "too long". The corpus holds such
     texts (4 of the 1,200) and its test requires each to be `text_too_long`. The line of the contract's
     differential test that let the old difference pass (`differential.rs`, the `TextTooLong` arm) was deleted with
     piece 3 (2026-12-09).
  4. *(added 2026-12-09, from the security review of PR 287)* an ordinary proof whose **record is an ES256 key with
     every byte of the rule right and an X on no point of the curve**, filed under its own fingerprint. The
     TypeScript verifier checks a record against the whole key rule and answers `record_mismatch`
     (`packages/core/src/passkey/verify.ts`, the record branch). The contract checks the record's bytes
     (`record_key_in_form` in `webauthn.rs`) and leaves "on the curve" to the signature check: the curve check costs
     3.2 TGas, twice an ES256 verification, and would be paid on every sign-in. No signature verifies under such a
     key (the host function answers `false`), so the contract answers `signature_invalid`, or the signature's own
     fault of form if it has one. A record is written only from a registering proof's key, which is checked to be on
     the curve, so only a reader other than the contract's storage can hand one in. The corpus holds one such
     record and proofs under it (6 of the 1,200; 175 of the longer run's 40,000).
  The differential test lists exactly these and fails on any other difference. *(Since 2026-12-09 there are three:
  1, 2 and 4.)*
- **An ordinary proof's signature does not cover `cred`.** `cred` only names the record's place. The module verifies
  under the key the reader returns and reports that key's own `sub`; it cannot tell under which `cred` the key was
  recorded. That a record under `(cred, key_id)` was written by a registering proof that signed that `cred` is
  piece 3's rule (check 9), and the module's tests state it as the caller's duty.
- **The host function, as measured** ([To confirm](#to-confirm) 1): it accepts both twins of a signature (so the
  lower-half rule must be, and is, the contract's own); answers `false` for a wrong digest, `r` or `s` of 0 or the
  order, a key with no point, **and for an X at or above the field prime** (it does not reduce it); and stops the
  call for a signature that is not 64 bytes or a key that is not 33. **A digest of another length does not stop the
  call:** a shorter one answers `false`, and of a longer one only the first 32 bytes are read. The SDK's wrapper
  takes fixed-size arrays, so the contract can pass none of these.
- **How it is tested and measured before piece 3 wires it:** hana-signer has no method that reaches the module, so
  the sandbox tests reach it through a test-only crate, `contracts/webauthn-probe`, which compiles the same source
  file (`#[path]`, not a copy) with hana-signer's toolchain, SDK and release profile. It is never deployed outside
  a sandbox. Piece 3 can delete it once the funnel's own sandbox tests cover the same ground, or keep it for the
  host-function test.
- **The fuzzing harness is the differential form the [Tests](#tests) section names**, not cargo-fuzz (which would
  add a toolchain and dependencies to an audited crate for the same inputs): a seeded generator in
  `packages/core/test/passkey-diff.ts` writes inputs with the TypeScript verifier's verdict, a fixed corpus of 1,200
  is committed (`vectors/passkey-diff-v1.json`, held current by a test) and the contract's tests give each input to
  `webauthn.rs` built natively and compare; a sandbox test gives the same corpus to the wasm. Seeded properties in
  the crate cover every prefix, extension and single-bit change of a proof, and the JSON scanner against a
  generator that knows each document's verdict and against `serde_json`. A longer run is two commands
  (`architecture.md`). *(2026-12-09, after the review of PR 287: `pnpm verify --full` now runs it, 40,000 inputs
  under a fixed seed, about 70 seconds: its step `passkey-diff`.)*

### Notes from the build of piece 3

What building the contract's side of sign-in showed (2026-12-09, branch `feat/passkey-contract-p3`, D1001 to
D1004). The code is `contracts/hana-signer/src/passkeys.rs` (the state around the verifier) and the changes to
`sessions.rs`, `issuers.rs`, `registry.rs`, `exit.rs`, `lib.rs` and `migrate.rs`; `contract-interface.md` "Passkeys
(v6)" is the reference.

**Built:** a passkey proof as the `jwt` of `create_session` and `create_session_and_derive`; the passkey session
payloads; the record and the RSA list; the address list with its shape rules and timelock; the registry and exit
rules; the reserved provider name; who pays; layout v6 and `migrate`; the 7-day session cap (D999); events `1.5.0`;
the views; the gas, storage and size figures.

**The checklist ("What piece 3 must do that the module cannot"), point by point.** Each has unit tests in
`contracts/hana-signer/src/tests/email/passkeys.rs` and, where a real node matters, in
`contracts/integration-tests/tests/passkeys.rs`.

| # | Point | How it is met |
|---|---|---|
| 1 | The time | `verify_passkey` passes `env::block_timestamp_ms()`; no argument of any method reaches it |
| 2 | The pairs | `passkey_origins_at(now)`: `(rp_id, origin)` in that order, the list in force plus the additions whose time has come |
| 3 | The reader | A closure over the `passkeys` map; no method takes a record or a key as an argument |
| 4 | The record's write | `record_passkey`: only when `Verified.registering`, under `(Verified.cred, Verified.key_id)` with `Verified.key`, only if nothing is there. No code path overwrites or removes an entry |
| 5 | The nonce | The verified proof becomes a token's four fields (`passkey`, `aud`, `sub`, the nonce), and `open_session` compares the nonce with the session's preimage exactly as for a token (`Token nonce doesn't commit to this session`). The two session methods are the only ones that accept a proof |
| 6 | The app | `session_scope` (the registry: `("passkey", aud)` must be a client of the scope the preimage names) or `exit_scope` |
| 7 | The session key's signature | Counter 1: `"hana-id-ckd-passkey-v1:" ‖ sha256(proof text) ‖ link byte ‖ pk1 ‖ ":" ‖ pk2`. Counter 0: `"hana-id-create-passkey-v1:" ‖ sha256(nonce preimage) ‖ sha256(proof text)`. Equal to the `payloads` of `passkey-proof-v1.json` byte for byte |
| 8 | Uses that are not session-bound | There are none: every other method that takes a token refuses a passkey proof (`A passkey proof is not accepted here`). See "Not built" below |
| 9 | Replay | The same call again: `Session key already in use`. The same proof for another session key: the nonce does not match. The same proof with a signature over another text: `Invalid session signature` |
| 10 | The provider name | `set_issuer("passkey")` refused; the token check asserts the provider is not `passkey`; `set_self_issued` takes only `email`; `migrate` refuses a state that uses the name (an issuer, a self-issued issuer, a console audience, a shared client, and from an older layout an exit client) |
| 11 | The address list | `origin_shape_problem` (the rules below, plus: `rp_id` a lowercase domain name of two labels or `localhost`, a port in its one written form and never the scheme's own); additions wait `governance_delay_ms`, removals are immediate; at most 4 pairs |
| 12 | Abuse limits | Measured: the most a caller can make one call burn in the signer is 21.7 TGas (the largest RS256 registering proof), about a Google login. A direct caller pays for every record and RSA list entry it writes; a sponsored caller is behind the API's first-time limits |
| 13 | The wiring | `env::panic_str(refusal.message())`, so the receipt's failure is the text and nothing else; `assert_not_paused`; refusals elsewhere; the module's `#[allow(dead_code)]` and the test `nothing_in_the_contract_reaches_the_module_yet` are gone (in its place: one funnel reaches the verifier, and the module holds no state) |

**Decided while building** (each in `decisions.md`, for review in the PR):

- **A passkey login can't carry a link** (`A passkey login can't carry a link`), and **the passkey exit client is
  only `hana-home`** (D1001). Both are the narrowest reading; the first is forced by "Not built" below.
- **Who pays, exactly** (D1002): the caller of a passkey proof is charged the bytes the record added, while the
  path's wallet mark is missing the 73 bytes that mark will take, and *(after the security review of PR 292)* the
  bytes of the session itself, at every session; sponsors pay nothing, and a token session is charged nothing, as
  before.
- **`pending_origins` are additions**, never a replacement list ([To confirm](#to-confirm) 26's open point): the
  API's reading is right.
- **The RSA list** is a count per `cred` and one entry per index (`get_rsa_passkeys(cred, from, limit)`, at most
  100 a call), so no value grows without bound.
- **`migrate` on a v6 state** skips the exit lists in its name check, because v6's own `set_exit_clients` lets
  `("passkey", "hana-home")` in. A unit test found the first version refusing its own state.
- **The API's lists** (D1003): `PASSKEY_VERIFIER_PANICS` is generated from `Refusal::message`, less the two
  refusals about a proof's time (the choice [Before the switch goes on](#before-the-switch-goes-on) 2 left open:
  those texts stay out), and a mismatch is now exactly a listed text. *(After the security review of PR 292: the
  two refusals that depend on the contract's address list, "The client data names a web address that is not
  allowed" and "The authenticator data names another passkey domain", stay out too, since the API's read of that
  list is cached for up to 60 s and an owner's removal of an address must not block or stop anyone. 33 texts. Such
  a refusal still makes the API read the list again. After the re-check of PR 292: that second look decides. The
  pair still in force on two providers, read at or after the refusal's block, is a mismatch and counted; any doubt
  is an uncounted `passkey_verifier_mismatch` event with a reason. D1003 has the rule.)*
- **The address list is changed through a staff command**, `admin <env> passkey:origins` (after the security
  review of PR 292): `set_passkey_origins` replaces the whole list, a pair left out stops at once and adding it
  back waits the governance delay, so the command reads the list on chain and drops nothing that a `--remove` does
  not name. The contract method stays one replacing call (D1001 records separate add and remove methods as the
  alternative considered); after the re-check of PR 292 it also takes `expected`, the list its caller read, and
  refuses if the list on chain is another one when it runs (D1001 item 14).

**Not built, and why: questions for the Tech Lead.** The task for piece 3 said to stop and ask wherever this spec
is silent or contradicts itself on something that affects security or the stored layout. It does here:

1. **Links with a passkey party** (`link_identity`, `cancel_link`, `unlink_identity` taking a proof). The table
   under [Contract changes](#contract-changes-contractshana-signer) says the three link methods accept a proof for
   either party; checklist point 8 requires, for an ordinary proof that is not bound to a session, a nonce that
   commits to the identity key; and [To confirm](#to-confirm) 22 says the exact bytes are still to be defined, with
   a shared vector, "before piece 3". They are not defined. Building them would mean choosing byte layouts that
   decide who can change a wallet's sign-ins. **Today every link method refuses a passkey proof**, so a passkey
   wallet can have no backup and can't be added to an existing wallet. Recommended: define the bytes and vectors in
   this spec first (a small docs change with the TypeScript vectors), then build them as a piece of their own.
2. **The sign-up backup** (`signup_link`): the same gap (the bytes of "the passkey's identity key" in its nonce).
3. **Removing a passkey** (`retire_root`, `cancel_retire_root`, `retired`, `retire_delay_ms`, "a removed root is
   refused"): not built. It needs the link bytes above and adds state.
4. **Whether that state must be in v6.** The table lists `retired` and `retire_delay_ms` under the same layout.
   They are not in the v6 built here. A layout is fixed once deployed, so either v6 waits for them, or they come as
   v7 in an upgrade of their own. Recommended: **do not deploy this v6 anywhere until the Tech Lead has decided**;
   until then adding the fields to v6 costs nothing. *(Decided 2026-12-10, D1005: they stay out of v6 and come in
   a later layout, with the removal piece.)*
5. **The two refusals about a proof's time** are kept out of the API's stop list (above). Confirm, or lengthen the
   proof's margin instead.

So with this piece alone a passkey wallet has **no recovery at all**: one passkey, no backup, no removal. That is
acceptable only while `PASSKEYS` is off everywhere, which it is.

**The six questions, with the security reviewer's view** (the review of PR 292, 2026-12-09; "open" means the
Tech Lead decides):

| # | Question | Builder | Reviewer | State |
|---|---|---|---|---|
| 1 | Links with a passkey party | A piece of its own; the bytes and shared vectors defined in the spec first | The same | Agreed |
| 2 | The sign-up backup (`signup_link`) | The same gap, the same order | The same; **the backup must exist before `PASSKEYS` goes on for anyone but staff** | Agreed |
| 3 | Removing a passkey (`retire_root`) | Not built; needs the link bytes | After links | Agreed |
| 4 | Must `retired` and `retire_delay_ms` be in v6 before any deploy? | Yes: decide first; adding fields to an undeployed v6 costs nothing, afterwards it is a v7 | Not needed: a v7 `migrate` appends them, and adding fields nobody has designed risks freezing a wrong shape. v6 may go to sandbox-dev **on condition that no real user's passkey wallet exists before v7** | **Decided 2026-12-10 (D1005): they stay out of v6.** Removal is built soon as its own piece, in a later layout ([its design](#removing-a-passkey-the-design-of-its-own-piece-2026-12-10-d1005)) |
| 5 | The two refusals about a proof's time stay out of the API's stop list | Yes | Yes; and the two about the contract's address list go out with them (done, D1003: 33 texts) | Agreed |
| 6 | Does the cap on auto-approve consents (`maxConsentMs`) follow the session cap to 7 days? (D999's open point) | Asked, no view | No by default: keep auto-approve consents at 24 hours or less, and decide with the simpler-approvals work | **Decided 2026-12-10 (D1005): no.** Auto-approve consents stay at 24 hours although a session may last 7 days |


### Allowed passkey domains and web addresses

New owner-set configuration: a short list of pairs `(rp_id, origin)`, at most 4.

| Environment | `rp_id` | `origin` |
|---|---|---|
| local tests | `localhost` | `http://localhost:<port>` |
| sandbox-dev while it is on `workers.dev` | the auth Worker's full host name | `https://` + that host |
| staging (testnet) | `passport-staging.hanawallet.io` | `https://passport-staging.hanawallet.io` |
| production | a domain of its own, its name not yet chosen (D964 item 7; decision 14, D966) | the production auth origin |

- **Who changes it:** the owner (the council) only, `set_passkey_origins(pairs, expected)` (`expected`: the list
  as the caller read it; a call that runs after the list changed is refused, D1001 item 14). No upgrade is needed, which is what
  lets production's domain stay undecided while the code is audited.
- **An addition waits `governance_delay_ms`** (72 hours planned on mainnet), public, with an event, as an exit client
  does (D482). A new address for an existing domain widens who can ask existing passkeys to sign, which is close to
  an upgrade's power over passkey wallets. A new domain alone can't reach existing wallets (their keys don't exist
  under it), but it waits the same.
- **A removal is immediate.** It stops those passkey users signing in until it is added back: an emergency stop for
  passkeys alone, short of `pause`. It can't steal anything.
- **Shape rules in the contract:** `https` only, except `http://localhost`; no path; the address's host is the
  `rp_id` itself or a name under it. So a "related origin" on another domain can't be listed without an upgrade.
- **`https` only also means no native Android app.** An Android app that calls the system's passkey API directly
  reports its origin as `android:apk-key-hash:…`, not a web address, and the rule refuses it. That is on purpose for
  now: `native-apps-spec.md` runs sign-in in the system browser on Journear's own address, which reports the ordinary
  `https` origin, so native apps as planned need nothing new. Passkey sign-in inside a native Android app would need
  an upgrade that adds that origin form, reviewed on its own, because an app's signing key would become a trust
  root. iOS apps report the `https` origin of their associated domain
  ([decision 12](#the-decisions-and-their-reasons)).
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
| `webauthn.rs` (new) | The proof's one byte form, the two challenge forms, checks 2 to 8 above, the identity rule |
| `issuers.rs` | `verify_token` dispatches the third form to `webauthn.rs` where the caller allows it. `set_issuer("passkey", …)` is refused, and the token branches assert the provider isn't `passkey`: **no token of any issuer can ever claim a passkey identity** |
| `sessions.rs` | `open_session` accepts a passkey proof and records the passkey; for a passkey session the counter-1 and counter-0 payloads are the passkey ones (they cover the proof's hash); the exit rule for `passkey`; a removed root is refused; the two session methods become payable so a passkey proof's caller covers the storage it adds (sponsors pay nothing, as the link methods already work; a token sign-in is charged nothing, as today, and any deposit comes back) |
| `links.rs` | The three link methods accept a passkey proof for either party. New: `signup_link` (the backup inside the sign-up transaction), `retire_root` and `cancel_retire_root`. `assert_room` doesn't count a removed root's kind; a removal waits `retire_delay_ms`, takes force only with an active backup and voids itself without one; after it the oldest active member holds the root's powers and the account can't lose its last active sign-in. Existing rules for Google and email accounts are unchanged |
| `registry.rs` | `assert_client_shape` covers `passkey`; `AddClient` for `passkey` takes no proof; the "known provider" checks accept `passkey` once a passkey domain is in force |
| `exit.rs`, `lib.rs` | `("passkey", "hana-home")` may be an exit client; never a shared client or a console audience |
| New state (v5) | `passkey_origins` and `pending_passkey_origins` (the pairs); `passkeys`, a map from `(cred, key_id)` to `{alg, key}`; the list of RSA `key_id`s under each `cred`; `retired: LookupMap<IdentityKey, Retirement>`; `retire_delay_ms` in the configuration (owner-set under the governance delay, between the link's wait and 30 days). Each map under a new storage key appended to `StorageKey`. The stored layout of `Account` and `Member` is unchanged, so no existing entry is rewritten. **Possibly also** the wallet-fingerprint map of `instant-signin-spec.md` (one more map under one more storage key, one method, one view); parked under D967, decided before piece 3 |
| New methods | `set_passkey_origins` (owner), `retire_root`, `cancel_retire_root`; views `get_passkey_config`, `get_passkey(cred, key_id)`, `get_rsa_passkeys(cred, from, limit)`; `get_account` and `get_identity` show a removal that is waiting or in force |
| Events | `passkey_origins_set`; `passkey_recorded {cred, alg}` when a record is written; `root_retiring`, `root_retire_cancelled`, `root_retired` (no `sub` in any, as `links.rs` requires) |
| `migrate.rs` | v4 → v5: every v4 field kept, the new ones empty; refuses to run if an issuer named `passkey` exists. No session, account or path is touched. If the fingerprint map joins v5 (D967, parked), it starts empty in this same `migrate`: one migration, not two |
| Toolchain | near-sdk raised from 5.24.0 to **at least 5.29.1**: 5.29.0 added `env::p256_verify` and 5.29.1 changed it to what NEP-635 recommends [documented: the SDK's changelog]. The current release is 5.31.0 (Rust 1.95). `rust-toolchain.toml` moves with it. Done first, on its own ([Build plan](#build-plan-and-timeline)) |

No new crate is needed in the wasm: borsh, JSON and base64 are already linked, and neither signature check adds code
beyond a host call and the existing RSA function.

*(2026-12-09: the first row is built, piece 2. It added no crate: the proof is read by hand (no borsh derive), the
browser's statement by its own scanner (no JSON library), base64 and the big-number arithmetic of the "on the curve"
check are the crates already linked. The other rows are piece 3; "New state (v5)" and "v4 → v5" there mean v6 and
v5 → v6 (D998), and `sessions.rs` also takes the 7-day cap (D999).)*

*(2026-12-09, piece 3: built from this table: `issuers.rs`, `sessions.rs` (all but "a removed root is refused"),
`registry.rs`, `exit.rs`, `lib.rs`, the state (the two lists, the record map and the RSA list as a count and an
indexed map), `set_passkey_origins` and the three views, the events `passkey_origins_set` and `passkey_recorded`,
and `migrate` v5 → v6. **Not built:** the `links.rs` row, `retired`, `retire_delay_ms`, `retire_root`,
`cancel_retire_root`, the removal's events and what `get_account` and `get_identity` show of a removal
([Notes from the build of piece 3](#notes-from-the-build-of-piece-3)). `verify_token` does not dispatch: a second
function, `verify_session_proof`, is called only where a session is opened, and `verify_token` itself refuses a
passkey proof, so no caller can accept one by accident.)*

## Gas, storage and size

| Item | Figure | Status |
|---|---|---|
| `p256_verify` | 1.3 TGas base + 13 Mgas per message byte, on testnet (protocol 89) and mainnet (protocol 88), read from each network's live configuration. Which protocol version switched it on is not confirmed: nearcore 2.13.0's notes say that release took the protocol "from 84 directly to 86", and NEP-635 is still marked Draft | the cost and its presence measured (RPC, 2026-12-04); the history documented, the exact version to confirm |
| A call's gas limit | 1,000 TGas (`max_gas_burnt`), both networks | measured |
| SHA-256 | 4.5 Ggas base + 24 Mgas per byte | measured |
| One RS256 check in the contract | ≈ 17–18 TGas at 2048 bits (≈ 67 at 4096, which passkeys don't accept) | measured in the sandbox (`contract-interface.md` "Gas of the email login calls") |
| A Google login today (`create_session_and_derive`) | ≈ 20.5 TGas in the signer's receipt, 22–23 in all, plus 20 forwarded to the MPC | measured in the sandbox (same doc) |
| An ES256 passkey login | ≈ 5–9 TGas in the signer's receipt (today's receipt without its 17–18 TGas RSA check, plus the host call, three hashes, a JSON parse of at most 1 KB and the record's read or write), plus 20 forwarded to the MPC | estimate; to confirm in the sandbox |
| An RS256 passkey login | about a Google login | estimate; to confirm |
| The most a caller can make one proof cost | An RS256 registering proof with every field at its limit and a sign-up backup: to be measured, with a test that fails above a budget | to confirm |
| Gas the API attaches | 150 TGas, unchanged (250 for the link methods) | code: `apps/api/src/gas.ts` |
| P-256 in wasm, if there were no host function | ≈ 46 TGas per check; roughly 100–200 KB of wasm | the gas documented (NEP-635's own benchmark, not ours); the size an estimate. Not needed |
| The passkey record | ES256 ≈ 150 bytes ≈ 0.0015 NEAR; RS256 ≈ 450 bytes ≈ 0.0045 NEAR with its list entry; once per passkey, never deleted | estimate, at the measured 10^19 yocto per byte |
| Contract size | 624 KB at v4 (`contract-interface.md`); +15–35 KB for the changes | the first measured, the second an estimate |
| Contract size limit | 4 MiB (`max_contract_size`), both networks | measured |

**Measured 2026-12-09 (piece 2, sandbox, near-sandbox 2.13.4, the verifier alone: a call that verifies less the same
call doing nothing with the same arguments).** An ES256 ordinary proof (a later sign-in): **1.62 TGas** (1.71 with
512 bytes of authenticator data), of which the host's `p256_verify` with its hash is 1.36. An ES256 registering
proof (a sign-up): **4.77 TGas**, of which 3.20 is the check that the key is on the curve (big-number arithmetic in
wasm; [To confirm](#to-confirm) 28). RS256, either form: **17.1 TGas** (the RSA check is 16.8). The most a caller
can make one verification cost: **17.5 TGas**, the largest proof there is (RS256 registering, every field at its
limit), accepted or refused at its last check; refused early (expired) it costs 0.40. Each has a budget about a
quarter above it that a sandbox test holds (`contracts/integration-tests/tests/webauthn.rs`). So the table's "≈ 5–9
TGas" for an ES256 login's receipt and "about a Google login" for RS256 look right; the whole call's figures, with
the record's read or write and the sign-up backup, are piece 3's to measure. The wasm is unchanged in size by piece
2 (nothing reaches the module, so the build leaves it out); what it adds once wired is piece 3's to measure.

**Measured 2026-12-09 (piece 3, sandbox, near-sandbox 2.13.4, whole calls with the mock MPC; the signer's own
receipts).** `create_session_and_derive`: ES256 **8.7 TGas** for a sign-up and **5.2** for a later sign-in; RS256
**21.3** and **20.6**; a Google token on the same contract 20.4. The most a caller can make one call cost: **21.7
TGas** (the largest RS256 registering proof; 19.4 refused at the signature). So the table's estimates hold, and the
API's 150 TGas is ample. **Storage:** an ES256 record 143 bytes, an RS256 record 563 with its list entry and count
(the table estimated 150 and 450). **Size:** 689,846 bytes as deployed, +63,247 over v5 (the table estimated +15 to
35 KB: the verifier, which v5's build left out, is most of it), 16.4% of the limit. Each has a budget a sandbox test
holds (`contracts/integration-tests/tests/passkeys.rs`; `contract-interface.md` "Gas, storage and size of the
passkey calls"). The sign-up backup is not built, so its cost is not measured.

**Who pays.** Gas: the relayer, as for every sign-in today. Someone calling the contract directly pays their own.
Storage of the passkey record and of `opened`: the contract for a sponsored caller (the relayer); a direct caller
attaches the deposit. That keeps direct callers from growing the contract's storage for free, which matters more
here than for tokens because passkey identities cost nothing to make. What is billed to a partner is in
[Abuse](#abuse-identities-that-cost-nothing). `mainnet-readiness.md` row 4.25 (the signer's minimum balance) must
count the passkey record.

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

**Which environment sits on `passport-staging.hanawallet.io`** ([decision 10](#the-decisions-and-their-reasons)).
No staging environment exists. Decided (D966): the build and its automated tests run on sandbox-dev with a throwaway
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
click gets the launcher, unchanged. Inside the window, every passkey prompt starts from a click on a button in that
window: sign-up's second prompt starts from **Continue** ([Flows](#flows) step 4). The window's "lost its link to
the app" page (D959) is unchanged.

**What the user sees.** The system's passkey sheet names the passkey domain ("Sign in to
passport-staging.hanawallet.io"). Production's domain is therefore a brand choice as well as a security one.

**Production's passkey domain: one of its own** ([decision 14](#the-decisions-and-their-reasons)). A passkey is
tied to its domain for good, and whoever controls any level of that name controls every passkey wallet on it: the
DNS zone the name sits in, the registrar account, and the registry of its top-level domain. So, as decided (D966;
the name itself is chosen before the mainnet contract is configured):

- **a registrable domain bought for this and used for nothing else**, not a name inside a zone that also holds
  websites, mail and other teams' records. In a shared zone, every person and every integration with access to the
  zone is a trust root for every passkey wallet, for good;
- **on a long-established generic top-level domain** (such as `.com`), not a country code whose rules or future can
  change. `.io` is the country code of the British Indian Ocean Territory, whose future has been in question [to
  confirm]. Staging on `hanawallet.io` is fine: its wallets are throwaway;
- **held like the contract's owner keys**: registry lock, two people, hardware keys on the registrar and DNS
  accounts, CAA records, DNSSEC, alerts on any change;
- the passkey domain is the production auth origin's exact host, with nothing ever under it. Production needs a
  second registrable domain for the vault in any case (D38).

**Key export.** The export window does its own fresh sign-in today; for a passkey user that sign-in is the passkey
(one prompt, an ordinary proof). To the contract an export is a sign-in
([What the passkey signs](#what-the-passkey-signs)).

## Linking and recovery

### What works and what is added

| Case | Today | With this spec |
|---|---|---|
| Passkey is the wallet's first sign-in; a backup chosen during sign-up | Not possible | The backup's token travels in the sign-up transaction and is **active at once** ([below](#a-backup-chosen-at-sign-up); decision 6, D966) |
| Passkey is the wallet's first sign-in; a backup added later | Not possible: `link_identity` takes tokens only | `link_identity` with the passkey's proof as the account side (link nonce `link_account`) and the backup's token as the new side. The backup must have no wallet in this scope. Pending `change_delay_ms` (24 h in production), then active |
| Email or Google is the wallet's first sign-in; a passkey added | Not possible | `link_identity` with the token as the account side and the passkey's proof as the new side (`link_new`; a registering proof if the passkey is new). The passkey must have no wallet in this scope. Same wait |
| Cancel a waiting link; remove an active one | Tokens only | Either party may be a passkey (`link_change`) |
| Automatic linking | Email and Google, by matching addresses | Never for a passkey: it has no address to match |
| Two passkeys in one account | Not possible | Refused by the existing one-per-kind rule: this **is** "one passkey per account". A passkey that was removed from the wallet doesn't count |
| Remove the wallet's first sign-in | Not possible, for any kind | For a passkey: after a wait of its own (7 days, D966), by the passkey itself or an active backup ([below](#removing-a-lost-or-copied-passkey-from-its-wallet)) |

The account model needs no change to its stored shape [code: `links.rs`]: an account stores its root's
`(provider, sub)` and each member's kind; nothing assumes a token.

**A backup belongs to a scope, not to an app.** An account lives in one scope. Apps that share a scope share the
wallet and its backup, so several partners on one scope need one backup between them. A user with passkey wallets in
three different scopes adds a backup in each. (The first draft said "per app"; the review corrected it.)

### A backup chosen at sign-up

Between **Create a passkey** and **Continue** the window offers a backup, which the user can skip (D964 item 9). In
plain words, to be approved by the Tech Lead: if you lose this passkey, nobody can get this wallet back, not even us;
add your email or Google as a second way in. If the user takes it:

1. the user proves the backup (an email code, or Google) for this nonce, which ties it to this one sign-up:

   ```
   backup nonce = SHA-256( "hana-id/signup-backup/v1" ‖ borsh(signer) ‖ borsh(scope_id)
                           ‖ sha256(session nonce preimage) ‖ the passkey's identity key )
   ```

2. the user presses **Continue**; the passkey signs the sign-up as usual;
3. the backup's token travels as the login's `link_jwt`, and the session key's signature covers its hash, so nobody
   can add, swap or strip it [the existing pattern, code: `sessions.rs`].

So a backup at sign-up costs no extra passkey prompt. The contract (`signup_link`, a new function beside `auto_link`,
not a mode of it) requires all of:

- the session's proof is a passkey proof, and that passkey has **no wallet, no link and no account in this scope**:
  the wallet is being created by this transaction;
- the backup's token is for a client of this scope, its kind is not `passkey`, and its identity has no wallet, no
  link (waiting or active) and no account in this scope;
- the token's nonce is the one above;
- then the backup joins the passkey's account, active now, and the session opens the passkey's own path.

*(2026-12-11, built in the contract, D1030: "the passkey's identity key" is `ik(scope_id, "passkey", sub)`; "the
wallet is being created by this transaction" is the passkey having no wallet mark, no link and no account record in
the scope, in the combined login, which derives in the same receipt; a `link_immediate` with it is refused; the
existing refusal texts are reused for the backup (`Link token nonce doesn't match`, `Sign-in method already has a
wallet`, `Sign-in method is already linked`) and one is new for the passkey (`A sign-up backup needs a new wallet`).
`architecture.md` and `security.md` "The backup chosen at sign-up in the contract".)*

**Why "at once" is safe here, and what it gives up.** The 24-hour wait protects two different people:

| Who the wait protects | In a link made later | In the sign-up transaction |
|---|---|---|
| The wallet's holder, from a sign-in added by someone who had the wallet open for a moment | Needed: the wallet may hold money. **Kept** | Nothing to protect: the wallet doesn't exist before this transaction, and the contract enforces that |
| The backup's holder (the owner of the email or Google account), from being attached to a stranger's wallet. During the wait their sign-in is refused and offers **Cancel** (D864), and a notice mail goes to the address | **Kept** | **Given up.** What remains: the notice mail (for an email), sent at once; the member's notice before the wallet opens, at every sign-in with that email until its holder says "That was me", with no time limit (D961); the refusal when the two RPC views disagree (D962); and the member can remove itself |

The misuse to weigh (D961's): someone makes a passkey wallet, attaches a victim's email to it after reading that
mailbox once, and waits for the victim to sign in with email and deposit. With the wait, a victim who signs in
during the first 24 hours is refused and offered Cancel; after 24 hours they get the member's notice. At once, they
get the member's notice from the first minute. Either way the victim is stopped before the wallet opens, and after
24 hours the two are identical: D961 made the notice permanent because the wait alone was never enough. What "at
once" loses is the day in which the link is visibly waiting and can be cancelled from the notice mail before it ever
works. A passkey costs the attacker nothing, but so does the Google account that plays the same part today.

One more case: a sign-in page that has been replaced (a trust root, threat 4) could attach its own backup to wallets
created while it is in place, with no wait. With the wait it could attach a waiting one. In both, the wallet's
holder sees the "a sign-in method was added" banner with **Remove** at their next sign-in (D259, D875).

**Two views, and the answer** ([decision 6](#the-decisions-and-their-reasons)). The first draft kept the
24-hour wait at sign-up too: no new contract rule, and one story for every link. The review argued for "at once": an
empty wallet has nothing for the wait to protect, and carrying the link in the login removes the third prompt.
After the assessment above this spec recommended **at once, in the sign-up transaction only**, because a device-bound
passkey lost on the first day would otherwise take the wallet with it, and the Tech Lead accepted it (D966). The
price is the backup holder's waiting day and one new contract rule for the passkey review to cover.

### A backup added later

From the sign-in window's prompt (it comes back at later sign-ins until a backup exists or the user says not to ask
again in this browser) or from Passport Home's "Ways to sign in", which shows a wallet with no backup:

1. the user signs in with the backup (an email code or Google) for the `link_new` nonce;
2. the passkey signs the `link_account` nonce (one more prompt);
3. the API relays `link_identity`; the window says the date and time the backup starts working.

Limits the window states honestly:

- **It starts working after 24 hours** in production (`change_delay_ms`; sandbox-dev's is one minute). Until then a
  lost passkey still means a lost wallet.
- **An email or Google account that already has a wallet in this scope can't be the backup**
  (`Sign-in method already has a wallet`). The window says to pick another, or to keep using that one.

### The takeover notice (D961, D962)

The member's notice protects whoever holds a **member** sign-in from landing in a wallet someone else controls. It
applies to passkey links without a new rule:

- **A passkey that is a member** (added to a Google or email wallet): at its sign-in the vault reads the member view
  on both RPC providers and the window asks before the wallet opens, with "this passkey" in the member's place.
- **An email or Google member of a passkey wallet:** the same notice, naming the other sign-in by its kind only:
  "a passkey". A backup made at sign-up is treated as any explicit link: the notice from its first sign-in.
- The link's id (`linkId`), the "That was me" memory, the refusal when the views disagree (D962) and "no time limit"
  (D961) are unchanged: they depend on identity keys and `effective_at_ms`, not on the kind of sign-in.
- The automatic-link variant of the notice never applies to a passkey.
- The wallet's own sign-in keeps its banners (D259, D875): a passkey root sees "a sign-in method was added" with
  Cancel or Remove.

### A lost passkey

| Situation | What happens |
|---|---|
| A synced passkey, the device is lost | The passkey is still in the user's passkey provider. A new device signs in as usual |
| The passkey is gone, a backup is active | The backup opens the same wallet. The lost passkey can be removed from the wallet and a new one added ([below](#removing-a-lost-or-copied-passkey-from-its-wallet)) |
| The passkey is gone, a backup is still waiting | The backup starts working when its wait ends; nothing else is needed |
| The passkey is gone, no backup | **The wallet can't be opened again by anyone**: not Journear, not the partner, not the MPC network. Only a key the user exported earlier still works |
| The passkey was copied or stolen (someone else can pass its Face ID or PIN) | That person can open the wallet and move the money at once. **Move the money to a new wallet: that is the remedy.** Removing the passkey afterwards stops new sign-ins with the copy, but anyone who already opened the wallet holds its key for good, so a removal does not make this wallet safe (corrected 2026-12-10, D1005); a thief who is watching can also stop the removal ([below](#removing-a-lost-or-copied-passkey-from-its-wallet)) |

**Device-bound and synced passkeys.** The authenticator's flags say whether a passkey can be synced (BE) and is
(BS). A device-bound one (a security key; Windows Hello, which keeps its passkeys on the device [documented]) is
lost with its device. The window reads the flags at sign-up and words the backup prompt more strongly for a
device-bound passkey; it stays skippable (D964). The contract stores neither flag.

### Removing a lost or copied passkey from its wallet

The review's point M1: in the first draft, a wallet whose passkey was lost stayed usable from its backup but could
never have a passkey again (the lost one still counted for "one per kind"), a backup could not remove anything, and
a copied passkey could never be shut out. This is the design that closes it. **It moves no address:** the wallet's
path keeps the removed passkey's `sub` for good; what changes is who may open it.

- **What it is.** `retire_root(scope_id, jwt, epoch, salt)`: the wallet's first sign-in stops being a way in. The
  proof is the root's own or an active member's, for a `link_change` nonce with the action `retire-root`.
- **Only for a passkey root, in this version.** A Google account and a mailbox can be recovered from their
  providers; a passkey is the one sign-in that can simply be gone. Leaving Google and email roots as they are also
  keeps this change out of today's sign-in paths ([decision 7](#the-decisions-and-their-reasons)).
- **It needs an active backup** when it is asked for: a member other than the root, past its own wait.
- **It waits `retire_delay_ms`, a setting of its own: 7 days in production** ([decision
  8](#the-decisions-and-their-reasons), D966), never shorter than a link's wait. The owner sets it, under the governance
  delay, between the link's wait and 30 days; sandbox-dev's is short, as its link wait is. The previous revision used
  the link's 24 hours, and the re-check showed why that is too short. One read of the backup's mailbox is enough to
  ask for a removal. A passkey has no address to warn. And once the removal is in force the passkey is refused for
  good and the root's powers pass on, so against someone with lasting access to the mailbox the owner could never get
  the wallet back. The wait is the only time in which the passkey's holder can stop the removal and throw the
  taken-over backup out, and 24 hours is shorter than an ordinary gap between two uses of a wallet. Seven days covers
  a week away. Fourteen would protect a holder who signs in rarely, and would cost a user who really lost their
  passkey only time before a new one can be added, since the backup opens the wallet throughout. Seven was the
  recommended balance, and was chosen (D966).
- **During the wait the passkey keeps every power it has.** It can cancel the removal at once
  (`cancel_retire_root`) and remove the backup that asked. Any active member can cancel too. A removal that is
  waiting or in force shows in `get_account` and `get_identity`.
- **It takes force only if an active backup still exists at that moment**: an active member other than the root. A
  waiting member doesn't count.
- **It voids itself if the last active backup goes during the wait.** The call that removes that backup (by the
  root, or by the backup itself) deletes the waiting removal in the same step, with the `root_retire_cancelled`
  event. Whether a removal that has come due is in force is a function of the time, the same for every reader
  (changed 2026-12-10 after the design's review: there is no settling step and no epoch bump when it takes force;
  the design's section 2), so when two things fall at the same moment their order is fixed.
- **Once it is in force, the account's last active sign-in can't be removed and can't remove itself**
  (`A wallet must keep one sign-in`). Together with the two rules above: **no sequence of calls leaves a wallet with
  no sign-in.** A test tries random sequences to break this ([Tests](#tests)).
- **Once in force** (stored in a new map `retired`, so no stored account is rewritten; *not in layout v6, D1005:
  the map comes with the removal piece's layout*):
  - the removed passkey is refused in this scope, through an app or through Home
    (`This sign-in was removed from its wallet`), for good. It can't be given a wallet of its own as an unlinked
    member is, because its own path **is** this wallet;
  - *(2026-12-10: superseded by [its design](#removing-a-passkey-the-design-of-its-own-piece-2026-12-10-d1005), "A removed passkey's open sessions": when a removal takes force,
    every session on the wallet's path opened before it is refused. The text that follows is the earlier design.)*
    sessions it had already opened keep working until they end, 24 hours at most, as for an unlinked member today
    [code: `links.rs` `unlink_identity`]; *(2026-12-09, from the security review of PR 292, **to carry into this
    design before it is built**: under layout v6 the contract's cap is 7 days (D999). A session opened through the
    API still ends within 24 hours, but one opened by a direct call to the contract can last 7 days, so "24 hours
    at most" becomes "up to 7 days for a direct caller". The removal design must say whether that is accepted, or
    whether a removed root is also refused at `derive_key` for its open sessions (the session stores the path, not
    who opened it, so that needs the session to record its opener or a per-root "sessions valid from" time), or
    whether removal sets `set_sessions_valid_from_ms`-like state for the one wallet. The same holds for an
    unlinked member's sessions today.)*
  - it no longer counts for "one per kind", so a new passkey can be added with `link_identity` (its usual wait);
  - the root's powers (removing a member, cancelling a waiting link) pass to the **oldest active member**, chosen by
    rule and not by any caller, so two members can't race for them.
- **It is per scope**, as accounts are. A lost passkey that opened wallets in three scopes is removed in each.

**How the passkey's holder finds out.** A passkey has no address of its own, so the notice has to meet the holder
where they already go:

- **At the passkey's next sign-in in any app of the scope**, before the wallet opens: the window shows that this
  passkey will be removed on the given date, with two buttons, **Keep this passkey** (the cancel) and **Remove the
  sign-in that asked**. The vault reads the removal on both RPC providers, as it does the member's notice (D962). It
  comes back at every sign-in during the wait.
- **In Passport Home**: signing in to Home with the passkey shows a waiting removal for every scope the passkey has
  a wallet in, with the same buttons. Home reaches every scope, so one visit covers them all.
- **At a sign-in to a different scope**: the window asks the wallet directory whether this passkey has wallets
  elsewhere and, if one has a removal waiting, points to Home. The directory is a hint only; the chain decides.
- **By email, when the backup is an email**: the mail that carries the code says what the code is for, and a notice
  mail goes to the address when the removal is recorded. The backup's mailbox is usually the passkey holder's own,
  so this reaches the right person even when someone else read the mailbox once. A Google backup has no such mail.
- A holder who meets none of these during the wait learns of it by being refused afterwards, with a message that
  says when the passkey was removed and by which kind of sign-in. That limit is real and is why the wait is long.

Replacing a lost passkey is therefore two waits in a row (remove, then add): about 8 days in production, during
which the backup opens the wallet as usual. Doing both in one wait is possible later and is left out to keep the
rule small.

What it does and doesn't do:

| Case | Outcome |
|---|---|
| The passkey is lost; a backup is active | Removed after 7 days; a new passkey added a day after that. Same wallet, same addresses |
| The passkey was copied; the thief isn't watching | The same, and the copy can open no new session once the removal is in force (sessions opened before it are refused from then). **If the copy was ever used to open the wallet, its holder has the wallet's key and the removal does not take it back**: move the money to a new wallet (corrected 2026-12-10, D1005) |
| The passkey was copied; the thief is watching | The thief can cancel the removal, remove the backup, and in any case move the money at once. No rule fixes a thief who holds the wallet's first sign-in while it is still that. Moving the money stays the remedy |
| Someone took over the **backup** (read the mailbox once, or keeps reading it) | They can already open the wallet and move everything in it. New: they can ask for a removal. The passkey's holder has 7 days to see it (at their next sign-in or in Home; Journear can't mail a passkey's holder, the design's "Who is told"), keep the passkey and remove the backup. If they don't, the passkey is refused for good and the wallet is the attacker's |
| The last backup is removed while a removal waits | The removal is void; the passkey stays the wallet's sign-in |
| The user wants a new passkey for any reason | Needs an active backup first; then remove, wait, add, wait |

### Removing a passkey: the design of its own piece (2026-12-10, D1005)

**Built so far (2026-12-10):** the contract's part, sections 1 to 3 (layout v7, D1013; branch
`feat/passkey-removal-contract`), and the API's part of section 6 with section 7's read-only command and playbook
(D1021; branch `feat/passkey-removal-api`, stacked on it): the three routes, the two methods in the session pool, the
removal code mail and the notice mail, the limits, and the cut-off session flag. Neither is deployed, and the API's
part is unreachable until an env's contract is v7 and `PASSKEYS` is on. **Of the pages, Passport Home's six lines and its
waiting-removal line are built (D1023; branch `feat/passkey-removal-pages`, not merged; the screens go to the Tech
Lead first).** **Not built:** the window's screens and Home's cancel (they wait for the passkey sign-in pages, piece
6, and a backup's flow for words that were not chosen: D1023 lists them), the vault and SDK parts, the chain watcher. D1021 lists what the build chose where this text was
silent. The notice mail's remaining words were approved by the Tech Lead on 2026-12-10 (the second table at the end,
row 18).
**Recorded by the security review of that build (PR 332), each a mainnet blocker (`mainnet-readiness.md` 4.30 to
4.33):** a removal sent straight to the contract notifies nobody until a chain watcher exists; a notice is tried
once; Google sign-ins, the passkey itself and email sign-ins not seen since the issuer's migration 0006 get no mail;
and the mail's button opens Passport Home, where a reader with only the email sign-in can't cancel (an open choice
for the Tech Lead). Two things differ from section 6's text as built: a notice sent when a code is issued never
replaces the notice of the request itself, and a cancel has its own limit and is not held by the shared link-change
window, the app's staff stop or the app's open passkey relays.

**Status: design only, its ten questions decided by the Tech Lead on 2026-12-10 (all as recommended; the table at
the end). The design's security review is done (2026-12-10): it recomputed the bytes and the vectors (all match),
agreed with the ten, and asked for six changes to this text, all made below and marked "review, point N"; the Tech
Lead decided three further points the same day, and the last four after that (the second table at the end).
Nothing in this design waits for the Tech Lead now; what does wait is said at the end of section 10. Nothing here is built, and nothing here is in
contract layout v6, except the staff command of section 7.** The Tech Lead decided on
2026-12-10 that the removal's state stays out of v6 and that removal is built soon, as a piece of its own with its
own review (D1005). The section above says what a removal is and why; it stands. This section makes it exact enough
to build: the bytes first, then the contract, then everything around it. Where the two differ, this one is the
later text and says so. The points that were open are collected at the end with the Tech Lead's decision on each.

**Built so far (2026-12-10, D1013; branch `feat/passkey-removal-contract`, not merged, not deployed): the contract
part, sections 1 to 3, as layout v7.** Not built: sections 4 to 9 (the API, the notices, the pages, the wording, the
staff side). The eleven wording options were chosen on 2026-12-10 (D1017, section 6) and are not built. The code follows this text; where the build
had to settle a detail the text leaves to the builder, or found something, it is listed here and in D1013:

- **How a passkey wallet gets its backup: option A, decided by the Tech Lead on 2026-12-10.** "Which layout" below
  says the removal depends on the links piece. The Tech Lead chose the smallest links change, in the same v7, as
  its own commit, with no new byte form: `link_identity` takes an ordinary passkey proof as `account_jwt` (the
  existing `link_account` preimage, the nonce being the proof's 32 bytes, `aud` `passkey:<scope_id>`, a registering
  proof refused); `cancel_link` and `unlink_identity` take an ordinary passkey proof as `jwt` with the existing
  `link_change` preimage; the NEW identity stays a token (an email or Google backup). **Left to the links piece:** a
  passkey as the NEW identity and the sign-up backup (`signup_link`). This answers the link half of [To
  confirm](#to-confirm) 22 for the account's side only. Vectors for these are in the removal vector file
  (`packages/core/test/vectors/passkey-removal-v1.json`, `links`).
- **The unlink cutoff's boundary, decided by the Tech Lead on 2026-12-10 (D1013):** the unlink cutoff also refuses
  a session opened in the very millisecond (the block) of the unlink; this text says "opened before" ("below") for
  it, and here the decision is the later word. The removal's own cutoff stays strictly "before", as written.
- `Sign-in method is not in this account` can't be reached in the two new methods (the root is looked up from the
  actor); the check stays as a guard.
- A waiting removal can be voided by a `cancel_link` made just after an unpause, while members that have not signed
  in since their wait are waiting again; it fails safe. **Left as built: decided by the Tech Lead on 2026-12-10
  (D1013).**
- **Under a removal in force, backups active at that moment are active for good (decided by the Tech Lead on
  2026-12-10, D1013 "Found after the review").** This text has "in force" recorded by a call of an active member,
  which that call marks active. That was not enough: once that member left, a backup that never signed in could be
  the only one, and an unpause sent it back to waiting with the passkey removed. Now the call that records the
  removal, and a member's leaving under a removal in force, mark every member active at that moment. Cost,
  accepted: such a backup does not wait again after an unpause.
- The removal wait after the upgrade is 7 days everywhere; sandbox-dev's 10 minutes is an owner call after the
  upgrade (`operations.md` "Upgrading the signer to v7").
- The relayer's keys can't call the two new methods until the API piece adds them to a pool.
- **For the API piece (from the security review of PR 322; not built):** check that the API handles `get_session`
  answering `null` while `session_key_in_use` answers `true`. Since v7 that is what a session refused by a cutoff
  looks like (a removal in force, or an unlink): the views read it as absent, but its key is still taken until the
  session ends, so the device must make a new session key to sign in again, not reuse the old one.

**Words.** *Root*: the wallet's first sign-in, here always a passkey; its `(provider, sub)` is in the wallet's path
for good. *Backup*: a member of the root's account (an email or Google sign-in) that is active, meaning past its own
wait. *Removal*: the root stops being a way in. *Actor*: whoever's proof a call carries.

#### 1. The bytes

No new challenge form, no new proof form, no new preimage form. A removal uses the existing `link_change` preimage
(`links.rs` `link_change_preimage`), with two new action strings and a fixed meaning for its `member` field:

```
preimage = "hana-id/link-change/v1" ‖ borsh(signer) ‖ borsh(scope_id) ‖ borsh(action)
           ‖ root_ik ‖ actor_ik ‖ epoch u64le ‖ salt
nonce    = SHA-256(preimage)                       (a token carries it base64url, unpadded; a passkey proof as 32 bytes)
```

| Part | Bytes |
|---|---|
| `"hana-id/link-change/v1"` | The 22 ASCII bytes, as today |
| `borsh(signer)`, `borsh(scope_id)` | Length as 4 little-endian bytes, then the text: the contract's account, the scope |
| `borsh(action)` | The same form. `retire-root` (11 bytes) asks for a removal. `cancel-retire-root` (18 bytes) cancels one. Lowercase ASCII, a hyphen (0x2D), nothing else. Today's actions `cancel` and `unlink` are unchanged, and no action is a prefix of another once its length is in front of it |
| `root_ik` | 32 bytes: the identity key of the root being removed, `SHA-256("hana-id/identity/v1" ‖ borsh(scope_id) ‖ borsh("passkey") ‖ borsh(sub))` |
| `actor_ik` | 32 bytes, in the field today's code calls `member`: **the identity key of the actor**. The root's own when the passkey signs; the backup's when a backup signs. (For `cancel` and `unlink` this field names the member acted on; for the two new actions there is no such member, and the field names who acts) |
| `epoch` | The account's epoch when the proof was made, 8 bytes little-endian |
| `salt` | 16 to 64 bytes chosen by the page (`assert_salt`) |

**Why `actor_ik` is there.** [Why two forms](#why-two-forms) requires that an ordinary passkey proof used outside a
session have a nonce that commits to the identity key. A passkey can only ever be the actor here as the root, so
`root_ik` already does that (it is a hash over the `sub`, which is a hash over the key). Putting the actor's key in
as well makes the rule hold by construction and not by that argument, makes a backup's proof useless to any other
member, and lets the events and the tests say who asked without trusting an argument.

**How a passkey names itself as a party.** By nothing new: the proof is an **ordinary** proof ([The proof's byte
form](#the-proofs-byte-form), `form` 1) whose `aud` is `passkey:<scope_id>`, whose `nonce` is the 32 bytes above and
whose `reserved` is zero. The contract takes the key from the record, computes `sub` from it and `actor_ik` from
that, and compares the nonce. **A registering proof is refused** by both methods (`A registering proof is not
accepted here`): a root has had its record since it opened the wallet, and the only place a record is written stays
the two session methods.

**This answers the removal half of [To confirm](#to-confirm) 22.** The other half (the sign-up backup's nonce) and
the nonces of a link with a passkey party belong to the links piece.

**Worked vectors.** Computed for this design with a throwaway script; they become
`packages/core/test/vectors/passkey-removal-v1.json`, read by the contract's unit tests and by `packages/core`, as
`passkey-proof-v1.json` is. Inputs: signer `signer.test`; scope `s5`; the root is an ES256 passkey whose key is the
P-256 base point compressed, `02 6b17d1f2 e12c4247 f8bce6e5 63a440f2 77037d81 2deb33a0 f4a13945 d898c296`; the
backup is `("google", "1098765432")`; epoch 3; salt sixteen bytes `09`; for the passkey's challenge, `aud`
`passkey:s5` and `expires_at_ms` 1767225600000.

| Value | Hex |
|---|---|
| root `sub` | `379f54d469b2dd9e651303d941dc0508a74773cac80f6b8caf49b8020f88a858` |
| `root_ik` | `152c55872661a07a42f01324a4dcedd4a9a9555b31f8986767a6d11c1d1932b7` |
| backup's identity key | `df8012fd9a4bf2fc62c5f1d41b501cbf00e453045c4eb1ca7d80272d379b25c6` |

| # | Action, actor | Preimage | Nonce (hex) | As a token's `nonce` claim | Passkey challenge |
|---|---|---|---|---|---|
| 1 | `retire-root`, the backup | 146 bytes | `b5b6bd1e4ec8012de36bd7c04520b1896523799c8984b7bda675114187a57f42` | `tba9Hk7IAS3ja9fARSCxiWUjeZyJhLe9pnURQYelf0I` | (a token) |
| 2 | `retire-root`, the root | 146 bytes | `4702171ee8a70d4be57c0413727a3a3459e5acc0939be1632a0fd9d221f90a89` | (a passkey) | `5c152d1a7aa64ceb9092acf300738d8e10705e1ca9f2d85d0486f4116ec1f6e2` |
| 3 | `cancel-retire-root`, the root | 153 bytes | `2191fb2388ff9978739e80bfc1a8ef252979a867be4360f69434eaa811a43f8d` | (a passkey) | `7b2ee12d3de1f514c475f18a4522d3350dc74f11b8be898142c08000c75abbf8` |
| 4 | `cancel-retire-root`, the backup | 153 bytes | `cd7bc525c8567ac35a2d9ba30513a0beb2970b8d946c71efa5d41acc781353ea` | `zXvFJchWesNaLZujBROgvrKXC42UbHHvpdQazHgTU-o` | (a token) |

Preimage 1, whole, so the layout can be checked by eye (the others differ only in the action and the second key):

```
68616e612d69642f6c696e6b2d6368616e67652f7631                      "hana-id/link-change/v1"
0b000000 7369676e65722e74657374                                    borsh("signer.test")
02000000 7335                                                      borsh("s5")
0b000000 7265746972652d726f6f74                                    borsh("retire-root")
152c55872661a07a42f01324a4dcedd4a9a9555b31f8986767a6d11c1d1932b7  root_ik
df8012fd9a4bf2fc62c5f1d41b501cbf00e453045c4eb1ca7d80272d379b25c6  actor_ik (the backup)
0300000000000000                                                   epoch 3
09090909090909090909090909090909                                   salt
```

The vector file also holds, as the proof vectors do, the cases that must fail: each action's nonce presented for
the other action; the backup's nonce presented by the root and the reverse; a nonce for epoch 2 or 4; another
scope; another signer; a salt of 15 and of 65 bytes; `Retire-root`, `retire_root` and `retire-root ` as the action;
a registering proof carrying a right nonce; a proof whose `aud` is `hana-home`, **for each of the two actions**
(review, point 6: neither method ever resolves a scope through the exit list, so no `hana-home` proof passes either;
a cancel made in Passport Home carries `aud` `passkey:<scope_id>` and is vector 3 itself, byte for byte: section 6
says why).

#### 2. The contract

**Which layout.** Not v6 (D1005 b). The removal is the layout that follows the one in which a passkey wallet can
have a backup. Today no passkey wallet can have one: every link method refuses a passkey proof and there is no
sign-up backup (D1001 questions 1 and 2), so a removal built now could never be asked for. **So this piece depends
on the links piece.** Two orders work. **Decided 2026-12-10: one upgrade, v7, with links** (question 1):

- *One upgrade:* links, the sign-up backup and removal go in together as v7. One `migrate`, one governance wait, one
  audit pass over `links.rs`.
- *Two upgrades:* links and the sign-up backup as v7, removal as v8. Smaller reviews; a period in which wallets
  have backups but a lost passkey still blocks a new one.

Nothing in the design depends on the number. Below, "this layout" means whichever it is. A later layout is cheap
here because the removal adds state and rewrites none: `migrate` appends two empty maps and one setting, touches no
account, session, record or path, and is refused on a state that is not the layout before it.

**New state** (each map under a new key appended to `StorageKey`):

| Name | Shape | Holds |
|---|---|---|
| `retired` | `LookupMap<IdentityKey, Retirement>`, keyed by `root_ik` | `Retirement { requested_by: IdentityKey, requested_at_ms: u64, effective_at_ms: u64, in_force_at_ms: u64 }`. One per root at most. `in_force_at_ms` is 0 until a successful call records the moment the removal took force ("In force", below); it is a fixed-size field, so recording it adds no bytes. Deleted by a cancel or a voiding; once `in_force_at_ms` is set it is never deleted |
| `wallet_sessions_from` | `LookupMap<IdentityKey, u64>`, keyed by `root_ik` | **Only for question 4** (review, point 3): the block time of the latest `unlink_identity` of an active member of that account, written by that call itself. Sessions on that wallet's path opened before it are refused (and, by the decision of 2026-12-10, D1013, those opened in its very millisecond). A removal does not use this map: its cutoff is read from its `Retirement` |
| `retire_delay_ms` | `u64` in the configuration, with a waiting value | 7 days in production (D966). Owner-set under the governance delay, never below `change_delay_ms` and never above 30 days (`Retire delay must be between the link wait and 30 days`). **The rule is kept from both sides** (review, point 6): the setter of `change_delay_ms` refuses a value above `retire_delay_ms` (`The link wait can't be longer than the removal wait`), each compared with the other's value in force and its waiting value, so the owner raises the removal wait first. On sandbox-dev it is 10 minutes, which is that env's link wait and so not below it. A change applies to removals asked after it is in force; a waiting removal keeps the time it was given |

No stored `Account`, `Member`, `Session` or passkey record changes shape.

**New methods.** Both payable as the link methods are (the caller pays for bytes added, a sponsor pays nothing),
both refused while paused (the pause rule is below), both taking the same arguments as `cancel_link` less the
member:

- `retire_root(scope_id, jwt, epoch, salt)`. In order: the salt's length; the proof (`jwt` is a token, or an
  ordinary passkey proof, through a third verifier entry that only these two methods call, so no other method comes
  to accept a proof by accident, as `verify_session_proof` is today); the scope through the registry
  (`session_scope`); the actor's identity key `j`; the root `r` (the actor's own account); the nonce for
  `retire-root` with `r` and `j`; then the rules, each with its own refusal:
  - the root's provider is `passkey` (`Only a passkey can be removed from its wallet`);
  - the actor is the root or an active member of its account (`Sign-in method is not in this account`, `Sign-in
    method link is pending`);
  - `epoch` is the account's (`Wrong epoch`);
  - no removal is waiting or in force for this root (`A removal is already waiting`, `This sign-in was removed from
    its wallet`);
  - **at least one active backup exists** (`A wallet must keep one sign-in`).
  Then it stores the `Retirement` with `effective_at_ms = now + retire_delay_ms` and `in_force_at_ms = 0`, bumps
  the epoch, and emits `root_retiring { scope_id, root, by, effective_at_ms }`.
- `cancel_retire_root(scope_id, jwt, epoch, salt)`. The same checks with the action `cancel-retire-root`; the actor
  is the root or any active member; a removal must be waiting (`No removal is waiting`; one in force can't be
  cancelled: `This sign-in was removed from its wallet`). It deletes the `Retirement`, bumps the epoch and emits
  `root_retire_cancelled { scope_id, root, by }`.

**In force: a function of time, not of who calls (review, points 2, 3 and 4).** The first text had a "settling"
step that bumped the epoch at the start of the next call. The review showed the fault: a refused call undoes
everything it did, the settling included, so a page could read epoch E, send a call that settles to E + 1, be
refused `Wrong epoch`, have the refusal undo the settling, and repeat for ever. So there is no such step:

- **A removal is in force at `now` when** `in_force_at_ms != 0`, **or** `now >= max(effective_at_ms,
  changes_unlock_floor_ms)` and the account has an active backup. That is the same form as a waiting member's
  (`member_active`: `active || (now >= effective_at_ms && now >= changes_unlock_floor_ms)`, `links.rs`), and every
  reader uses the one function: the session methods, the link methods, these two, the views.
- **Taking force bumps nothing.** The epoch moves on a request, a cancel and a voiding, never on the passage of
  time. Nothing needs it to: once a removal is in force a `retire-root` proof is refused `This sign-in was removed
  from its wallet` and a `cancel-retire-root` proof is refused the same way, whatever their epoch; and before it,
  a request's own bump has already killed every proof made before the request.
- **Recording it is a courtesy write, and only in a call that succeeds.** A call that touches the account and
  finds the removal in force with `in_force_at_ms == 0` writes `in_force_at_ms = max(effective_at_ms,
  changes_unlock_floor_ms)` (the moment it took force, **not** this call's `now`) and emits `root_retired { scope_id,
  root, in_force_at_ms }`, as `settle` marks a member `active` today. If the call is then refused the write is
  undone and nothing is lost: the next reader computes the same answer. No refusal ever depends on that write, so
  **the views say the same before and after it, and the same after a refused call** (tested).
- **The pause (decided by the Tech Lead 2026-12-10: the floor rule only).** Both methods are refused while the
  contract is paused, so a holder can't cancel during a pause. The 7 days keep running through it: paused time
  counts. What protects the holder is the floor the links already use: an unpause sets `changes_unlock_floor_ms` to
  at least `now + change_delay_ms`, and a removal not yet recorded as in force can't be in force before that
  floor. So after any pause there is at least one full link wait in which a cancel works again, and no more than
  that is promised. Two consequences, both the same as for a waiting member today and both tested: a removal that
  came due during a pause takes force at the floor, not at its own time; and a removal that came due, was never
  recorded (no successful call touched the account), and then met a pause and an unpause, waits again until the
  new floor, during which the passkey works again and a cancel is possible. A removal already recorded
  (`in_force_at_ms != 0`) is never undone by a later floor.
- **So "in force" is final only once it is recorded (the review of the revised text, 2026-12-10).** A view can say
  `in_force: true` and, after a pause and an unpause, `in_force: false` again, as long as no call has recorded it.
  The views therefore also say `recorded: true | false` (whether `in_force_at_ms` is stored), and **the sign-in
  window, Passport Home and the partner field `passkeyRemoval` must not treat a removal as final unless it is
  recorded**: an unrecorded one reads "This passkey has stopped working here" with the cancel hidden, never "was
  removed for good", is read again at every sign-in, and no page drops the passkey from its list, forgets it or
  offers "add a new passkey" on the strength of it. The partner field carries the same flag (`final: boolean`).
  Tested: a view that said in force and then says waiting; each of the three surfaces on an unrecorded removal;
  the same after a call has recorded it.
- **No active backup when the time comes:** the removal is not in force (the rule above needs one), and the next
  successful call that touches the account deletes the `Retirement` and emits `root_retire_cancelled { scope_id,
  root, by: null }`, with no epoch bump. It can only get here if the voiding below was somehow missed; the rule is
  kept so that the invariant does not rest on one code path.

**Voiding.** `unlink_identity` and `cancel_link` gain one step: after removing the member, if a removal is waiting
and the account now has no active backup, the removal is deleted in the same call (`root_retire_cancelled`).

**What a removal does not do (review, point 1; this is a promise the first text got wrong).** A removal stops the
passkey from **opening new sessions and getting new derivations** in this scope. **It does not take the wallet's key
back, and nothing can.** The key of a path never changes: the path holds the root's `(provider, sub)` for good, and
the MPC derives the same key for the same path every time. Whoever opened the wallet with the passkey, even once,
was sent that private key and may have kept it. To them the removal changes nothing: they can sign with the key
they hold, outside Journear, for ever. So "the copy stops working" is true of a copied passkey that has **not yet
been used** to open the wallet, and of nothing else, and the user can't know which case they are in. **A user who
thinks their passkey was copied or stolen must move their money to a new wallet; removing the passkey does not make
this wallet safe.** The Tech Lead decided on 2026-12-10 that the flow says so plainly (section 6 has the wording
options). The same holds for a member that is unlinked (question 4): unlinking stops its new sign-ins and, with
question 4, its open sessions; it does not take back a key it was already sent.

**Once in force:**

- the removed passkey is refused in this scope wherever a session would be opened, through an app or through Home
  (`This sign-in was removed from its wallet`). Its record is **not** deleted: the record is per passkey, not per
  scope, the same passkey may be the root of wallets in other scopes, and "a record is never changed or removed" is
  what the rest of the design rests on;
- it is refused as an actor of every link method, for the same reason;
- `assert_room` stops counting the root's kind, so a new passkey can join as a member (`link_identity`, its usual
  wait);
- **the removed root itself can never come back**, as a root or as a member (review, point 6): its identity key
  stays in `opened`, so `link_identity` refuses it as a new member (`Sign-in method already has a wallet`), and no
  method deletes a `Retirement` that is in force. Pinned by a test at the build;
- the root's powers pass to the **oldest active member** (the lowest `effective_at_ms`; the lower identity key
  breaks a tie), computed when needed and stored nowhere;
- the last active sign-in can't be removed and can't remove itself (`A wallet must keep one sign-in`);
- **sessions opened before it took force are refused from then on** (next). That stops further derivations through
  those sessions; it does not take back a key a session already fetched (above).

**A removed passkey's open sessions (the point carried from the review of PR 292).** Under v6 a session opened by a
direct call to the contract can last 7 days (D999), so "its sessions end within 24 hours" is no longer true of a
copied passkey: a thief who opened a 7-day session just before the removal took force would keep asking for
derivations through it for a week after. A session stores its path and when it was opened, not who opened it, so
the contract can't tell the passkey's sessions from the backup's. The design: **when a removal is in force, every
session on that wallet's path opened before the moment it took force is refused**, at `derive_key` and wherever
else a session is used (`This session was opened before a sign-in was removed, sign in again`). The backup signs in
once more and goes on.

How it is checked (review, point 3):

- **The cutoff is the removal's own time, read from its `Retirement`**: `in_force_at_ms` when recorded, else
  `max(effective_at_ms, changes_unlock_floor_ms)` when the removal is in force by the rule above. It is never the
  `now` of whichever call happened to notice. A session is refused when the removal is in force and the session's
  `created_at_ms` is below the cutoff. **The refusal reads and writes nothing else**, so it does not depend on a
  write that the refusal itself would undo.
- **The root's key comes from the session's stored path.** The path is `{scope_id}#{provider}#{sub}#{key_index}`;
  split on `#` it has exactly four parts, and `ik(scope_id, provider, sub)` of the first three is the root's key,
  as `note_opened` (`links.rs`) already computes it. The split is exact because none of the parts can hold a `#`:
  a scope id is made by the contract (`s` and a base-36 number, `insert_scope`) or is the one chosen id `global`,
  a provider is lowercase letters, digits, `_` and `-` (`valid_provider`), and a `sub` with a `#` is refused
  (`valid_sub`). A stored path that does not split into four parts is refused (`Corrupt session path`), never
  skipped. Nothing new is stored on a session.
- The cost is one storage read (`retired` under the root's key) per use of a session whose path's provider is
  `passkey`; a token wallet's sessions are not read for it. With question 4 there is a second read
  (`wallet_sessions_from`) for every session of an account that has ever had a member unlinked. Both are measured
  in the sandbox with a budget, as every figure of pieces 2 and 3 was.

**The same hole for an unlinked member (question 4, decided: in this piece, as its own commit).** `unlink_identity`
of an active member writes `wallet_sessions_from[root] = now` in the same call (the call succeeds, so the write
stands; the caller pays for the entry the first time, as for any byte it adds). Every session on that path with
`created_at_ms` below it is refused with the same text. Unlinking a member that was still waiting writes nothing:
it never had a session on this path.

**The invariant, tested by random sequences** (as the section above promises): after any sequence of the link
methods, these two, sign-ins and the passage of time, every account that has ever been opened has at least one
sign-in that the contract accepts, and a removal in force always has an active member.

**Views and events.** `get_account` and `get_identity` gain `retirement: { requested_by, requested_at_ms,
effective_at_ms, in_force, in_force_at_ms, recorded } | null`, where `recorded` says whether `in_force_at_ms` is stored (only then is the removal final), and where `in_force` is the rule above computed at the view's block
time and `in_force_at_ms` the moment it took force (the recorded one, else the computed one; null while waiting). Both
say the same whether or not a call has recorded it. Events `root_retiring`, `root_retire_cancelled`, `root_retired`, with identity
keys only and never a `sub`; the events version goes up by a minor.

**Storage and who pays.** `retire_root` adds one `Retirement` (about 100 bytes with its key; measured in the
build). Its caller pays for it as for a link (`charge_storage`); the API's relayer is a sponsor and pays nothing. A
cancel or a voiding frees those bytes and **nobody is refunded**: the contract has never refunded freed storage (a
removed member's bytes stay with the contract today), a refund would need the payer stored, and the amount is about
a thousandth of a NEAR. Taking force adds no bytes (`in_force_at_ms` is in the `Retirement` from the start), so
nothing is reserved and whoever's call records it pays nothing for it. The `wallet_sessions_from` entry of question
4 (about 50 bytes, once per account) is paid by the caller of the `unlink_identity` that writes it.

**Gas.** Both methods verify one proof and write one small entry: the cost of a `cancel_link` with the same kind of
proof, so about 5 TGas for an ES256 passkey and about 21 for RS256 or a token (the sign-in figures of piece 3).
Budgets are set from sandbox measurements in the build.

#### 3. Who may do what

| Who | Ask for a removal | Cancel a waiting one |
|---|---|---|
| The root passkey itself | Yes, if an active backup exists | Yes |
| An active backup | Yes | Yes |
| A backup still waiting | No | No |
| A sign-in that is in another account, or in none | No | No |
| Journear staff, the partner, the contract's owner | No. There is no method for it | No |

- **The only way in can't be removed.** With no active backup the request is refused, and a removal can't take
  force without one. A user whose passkey is their only sign-in adds a backup first and waits for it to become
  active. A user who lost that only passkey has lost the wallet; no rule here changes that, and the sign-up prompt
  for a backup exists to make it rare.
- **The wait is 7 days and nobody can shorten it**: not the user, not staff, not the owner for a removal already
  waiting. The owner can change the setting for later removals only, in public, after the governance delay.
- **A cancel is immediate** and needs one proof from any active sign-in of the wallet.
- **After a cancel, a new request starts a new 7 days.** There is no limit on how often; each one is a transaction
  the asker pays for or the API's limits count.

#### 4. What someone with one of the user's sign-ins can and cannot do

| They hold | They can | They cannot |
|---|---|---|
| **The passkey** (a stolen unlocked device, a copied synced passkey) | Open the wallet and move the money at once (true today, with or without this piece). Cancel a removal the user asked for from the backup, as often as it is asked. Remove the backup (the root's power). Ask for their own passkey's removal, which only locks themselves out | Shorten the wait. Remove the passkey's holder's other wallets in other scopes by this (each is its own account). Open a new session, or use one opened before, once a removal is in force. **But if they opened the wallet even once, they hold its private key, and no removal takes that back** (section 2, "What a removal does not do") |
| **The backup, once** (read one email code) | Open the wallet for as long as that session lasts, move the money, and keep the private key for good. Ask for a removal | Make it take force early. Hide it from someone who looks: it is on chain and shown at every other sign-in's next sign-in and in Home. (Who is told without looking is in section 6, and it is less than "everyone") |
| **The backup, for good** (owns the mailbox now) | All of the above, and ask again after each cancel | Stop the passkey's holder from cancelling, or from removing the backup (the root's power) within the 7 days. If the holder does neither in 7 days, the wallet is theirs: that is the limit the section above states, and why the wait is long |
| **One of two backups** (the wallet has two; one is stolen) | Everything in the two rows above. Also cancel a removal that the passkey's holder or the other backup asked for, as often as it is asked: any active sign-in of the wallet can cancel | Stay in the wallet against the passkey's holder: the root removes a backup at once, with no wait. So the owner removes the stolen backup first, then asks for the removal again |
| **A session key only** (malware that read one) | Use that session until it ends or is revoked | Ask for or cancel a removal: both need a fresh proof from a sign-in, and a session key is not one |

**The remedy for a copied or stolen passkey is to move the money to a new wallet. Removing the passkey is not the
remedy** (review, point 1). The removal is for what comes after: a lost device, a passkey no longer wanted, or
closing the door on a copy that has not been used yet. It does not make a wallet safe again once someone else may
have opened it, because the key they were sent is the wallet's key for good. The same is true of every row above:
whoever opened the wallet once has its key.

#### 5. Replay and reordering

- **Each proof works once.** Its nonce commits to the account's epoch, and a request, a cancel and a voiding each
  bump it. The same proof sent again is `Wrong epoch`. Taking force bumps nothing (review, point 2), and needs no
  bump: from that moment both actions are refused for this root whatever the proof's epoch.
- **A refused call changes nothing a page reads.** The epoch a page reads from the views is the epoch its proof
  must carry, before and after a removal comes due, and after any refused call.
- **A proof is for one action, one scope, one deployment, one actor**: the action string, `scope_id`, the signer's
  account and `actor_ik` are in the preimage. A `cancel` or `unlink` proof can't ask for a removal and the reverse.
- **A proof is fresh.** A token's `exp` and a passkey proof's `expires_at_ms` (at most an hour ahead) are judged
  against the block's time.
- **Someone who sees the transaction before it lands** can send the same proof themselves. It does exactly what the
  user's would have, once; they pay for it. They can't change the action, the wallet or the actor.
- **A proof that failed in public** (say, on `Wrong epoch` after another change) is dead: its epoch is past.
- **A passkey proof made for a session** can't be used here: a session's nonce has another domain string
  (`session_nonce_preimage`), and these methods never take the session payload.
- **Two calls in one block** are ordered by the chain; the second meets the first's epoch bump. A cancel in a
  block whose time is at or past the moment the removal takes force is refused as too late (`This sign-in was
  removed from its wallet`); a cancel one millisecond earlier wins. The tests pin both.

#### 6. API and SDK

All behind the `PASSKEYS` switch, and built only after the contract's part is reviewed.

| Surface | What |
|---|---|
| `POST /v1/link/retire` (beside today's `/v1/link`, `/v1/link/cancel`, `/v1/link/unlink`) | Relays `retire_root`. Body: the scope's app key as usual, `jwt` (a backup's token or the passkey's ordinary proof), `epoch`, `salt`. The API verifies the proof itself first, as for a sign-in, and takes an open-relay slot for a passkey proof (the existing brake). Limits: the existing per-address and per-app link limits |
| `POST /v1/link/retire/cancel` | Relays `cancel_retire_root`. The same shape |
| The account read the vault already makes (`get_account`, `get_identity`) | Gains `retirement`, read from both RPC providers and refused when they differ, as the member's notice is (D962) |
| The email issuer | **The code mail says what the code is for, and can't say otherwise** (review, point 5): a code for a removal is asked with the existing `link_change` purpose and its declared parts (`commitment.ts`), whose `action` gains `retire-root` and `cancel-retire-root`. The issuer computes the token's nonce itself from those parts and the pinned signer, as it does today, and picks the mail's first line from the same declared action. So a mail that reads as an ordinary sign-in can never carry a code whose token asks for a removal, and a page that declares one action and wants another gets a token the contract refuses. Tested by a mismatch |
| Notices (new mail; see "Who is told" below) | After the API relays a `retire_root` that succeeded, a notice goes to **every other active sign-in of the wallet** (decided by the Tech Lead 2026-12-10), not to the asker only |
| The vault and the sign-in window | Builds the nonce and the proof; shows a waiting removal before the wallet opens, with **Keep this passkey** and **Remove the sign-in that asked**; after a removal, the refusal's message with its date. The screen that asks for a removal carries the "move your money" line (below) |
| Passport Home | A waiting removal for every scope the passkey has a wallet in, with the cancel, beside today's `/v1/home/link/cancel`. New route `POST /v1/home/link/retire/cancel`. **Exactly what it sends** (review, point 6): for each scope, an ordinary passkey proof whose `aud` is `passkey:<scope_id>`, never `hana-home`, with the `cancel-retire-root` nonce for that scope. The contract resolves the scope with `session_scope`, as for every link method, and never with `exit_scope` (which stays private to `open_session`: an exit proof must never pass a link method). So a Home cancel is the same bytes as a cancel from an app's window: **vector 3 is its passing vector**, and a `hana-home` proof fails for both actions. ~~Home has no route that relays `retire_root`~~ *(superseded 2026-12-11, D1042: `POST /v1/home/link/retire`, for a backup's own fresh Google or email token only; note below)* |
| SDK (`packages/web`, `packages/react`) | Nothing a partner must call. The account object a partner can already read gains `passkeyRemoval: { effectiveAt, requestedByKind, inForce, final } | null` (`final` only once the removal is recorded on chain: section 2), so an app can show its own notice. It is filled from the same two-provider read as the vault's (`null` with an error, never a guess, when the providers differ). The request and the cancel happen in Journear's window, never in the partner's page |
| `packages/core` | The two action strings, the nonce builder, `passkey-removal-v1.json` |

**"Home may cancel, not ask" is kept by Journear's pages and API, not by the contract.** The contract can't tell
which page a `passkey:<scope_id>` proof was made on: every listed web address is Journear's own, and the rule is
that Home's page never builds a `retire-root` nonce and the API has no Home route for one. It is tested at the API
and in the page; it is not a contract promise, and this text does not call it one.

*Superseded on 2026-12-11 by the Tech Lead (D1042):* Home has its own route for a backup to ask, `POST
/v1/home/link/retire`, because the sign-in window's route needs an app's key and Home must not borrow one (D902). The
rule Journear's pages and API now keep: **Home's request is only ever a backup's own.** The route takes a fresh ID
token of the very Google or email identity Home is signed in with (never a passkey proof, never a `hana-home` proof,
never another account), then runs the app route's own checks and limits. Home's page builds a `retire-root` nonce
only in "Remove this passkey", only for a Google sign-in's own identity key, and only after the confirmation. As
built: a Google sign-in on a shared-client wallet, and (D1046) an email Home sign-in with a code from the issuer's
Home route (`POST /v1/email/home/start`, `kind: 'retire'`); the API takes an email proof there only with that route's
`jti` mark (`403 not_home_proof` otherwise).
Adding a backup from Home stays out of scope.

**Who is told, and who is not (review, point 5; the Tech Lead decided 2026-12-10 that every other active sign-in is
notified).** Said exactly, because the first text promised more than it could keep:

| Sign-in of the wallet | How it learns of a waiting removal |
|---|---|
| An **email** sign-in (not the asker) | A mail to its address, sent by the email issuer when the API has relayed the request. The issuer finds the address from the member's `sub` in its own directory; the API never holds it |
| A **Google** sign-in (not the asker) | **Only at its next sign-in** (the window shows the waiting removal before the wallet opens) and in Home. Journear holds no mail address for a Google sign-in. Said plainly in `security.md` |
| The **passkey** itself (when a backup asked) | **Only at its next sign-in**, and in Home. A passkey has no address. A holder who does not sign in for 7 days is not told by Journear; the partner's app can tell them (`passkeyRemoval`), and the long wait is there for this |
| The **asker** | The mail's own first line (an email asker), and the window |

- **A request sent straight to the contract, not through the API, is the attacker's path, and this piece covers
  half of it** (the review of the revised text, 2026-12-10). Someone who took over a backup and wants no notice
  sent will not use Journear's relay.
  - **An email asker is covered inside this piece.** The token for a `retire-root` can only come from the email
    issuer, and the issuer knows what it is for (it computed the nonce from the declared action). So **the issuer
    sends the notices to the wallet's other active sign-ins when it issues a token whose declared action is
    `retire-root`**, before the token leaves it, whatever is then done with the token. The notice says a removal
    "was asked for or is about to be" (the token may never be used); the API's notice after a relay is then not
    sent twice for the same request (one notice per wallet, root and epoch).
  - **A Google asker on the direct path is not covered.** Google issues that token, Journear sees nothing, and
    nothing in Journear watches the chain for `root_retiring` today. Only a chain watcher (a scheduled job that
    reads the contract's events and sends the same notices) closes it. Until one exists, a removal asked for with
    a taken-over Google backup straight at the contract is seen only by a sign-in that looks: at its next sign-in
    and in Home, which read the chain and not the API's memory. `mainnet-readiness.md` row 4.30 says this plainly
    and blocks mainnet on the watcher or on the Tech Lead accepting the limit (section 10). The first text's "the existing takeover-notice path, D961" was wrong: D961 is the
  window's "That was me" notice, not a mail, and no such mail path exists.
- The notice mail names no address of another sign-in and no `sub`; it says a removal was asked for, when it
  takes force, and how to stop it.

User-facing words (plain, per the wording rule; final texts go to the Tech Lead with the build): "Remove this
passkey from your wallet", "This takes 7 days. You can stop it any time before then.", "Keep this passkey", "This
passkey will stop working on 17 December", "This passkey was removed from this wallet on 17 December".

**The "move your money" line. Decided text (the Tech Lead, 2026-12-10, the shorter line S2, which replaces
wording A): "Removing this passkey won't make this wallet safe. If someone else may have it, move your money to a new wallet."** It shows on every removal screen. The options as they were first put, plainest first (A was
chosen first and then replaced the same day, under the rule that user-facing text is as short as possible):

| | On the screen that asks for a removal |
|---|---|
| A (chosen 2026-12-10, then replaced by S2 the same day) | "Removing this passkey does not make this wallet safe. If someone else may have it, move your money to a new wallet now." |
| B | "If someone else may have this passkey, they may still be able to use this wallet after you remove it. Move your money to a new wallet first." |
| C | "Removing a passkey only stops new sign-ins with it. It can't undo a sign-in that already happened. If the passkey may have been copied or stolen, move your money to a new wallet." |

**The line is shown on every removal screen** and not behind a "why are you removing it?" question (a user in a
hurry should not have to pick the right answer to be told). The same line, with "sign-in" for "passkey", goes on the
screen that removes a backup (question 4): "Removing this sign-in does not make this wallet safe. If someone else
may have used it, move your money to a new wallet now." (That backup line's own S2 was chosen on 2026-12-10, D1017, in
the table below.) The mail and the Home screen repeat the line.

**Shorter options for every line a user sees (the Tech Lead's rule of 2026-12-10: user-facing text is as short as
possible, because users skip long text).** Shortest first in each row. **One is chosen: S2 of the first row, on 2026-12-10, which is now the decided
"move your money" text. The other eleven rows were chosen by the Tech Lead on 2026-12-10 ("go all recommended", D1017): the text
marked chosen in each row.** They are built with the removal's pages. No option drops a safety fact: each keeps what the line must tell (in the last column).

| The line today | Shorter options, shortest first (the one marked chosen: the Tech Lead, 2026-12-10, D1017) | Must still tell |
|---|---|---|
| Wording A, replaced: "Removing this passkey does not make this wallet safe. If someone else may have it, move your money to a new wallet now." (22 words) | S1: "Someone else may have this passkey? Move your money to a new wallet. Removing it won't make this one safe." (20 words, the action first) · **S2, chosen by the Tech Lead 2026-12-10, the decided text:** "Removing this passkey won't make this wallet safe. If someone else may have it, move your money to a new wallet." (21 words) | Removing is not enough; the act is to move the money; it applies when someone else may have the passkey |
| For a backup: "Removing this sign-in does not make this wallet safe. If someone else may have used it, move your money to a new wallet now." | S1: "Someone else used this sign-in? Move your money to a new wallet. Removing it won't make this one safe." · **S2, chosen 2026-12-10:** "Removing this sign-in won't make this wallet safe. If someone else may have used it, move your money to a new wallet." | The same three facts |
| Title: "Remove this passkey from your wallet" | **Chosen 2026-12-10:** "Remove this passkey" | Which sign-in is removed |
| "This takes 7 days. You can stop it any time before then." | **Chosen 2026-12-10:** "Takes 7 days. You can stop it until then." | The wait; that it can be stopped |
| Button: "Keep this passkey" | **Chosen 2026-12-10:** "Keep this passkey" (already three words) | That the removal is stopped |
| Button: "Remove the sign-in that asked" | **Chosen 2026-12-10:** "Remove that sign-in" (beside the line that names which sign-in asked) | Which sign-in goes |
| Waiting, shown before the wallet opens: "This passkey will stop working on 17 December" | "This passkey stops working on 17 December" · chosen 2026-12-10, the passkey holder's waiting notice: "Another sign-in asked to remove this passkey. It stops working on 17 December." · **changed by the Tech Lead 2026-12-11 (D1027) to:** "Another sign-in asked to remove the passkey. It stops working on 17 December." | The date; on the passkey holder's screen, that someone asked for it |
| In force but not yet recorded: "This passkey has stopped working here" | **Chosen 2026-12-10:** "This passkey no longer works here" | Not "for good" (section 2: final only once recorded) |
| Removed, recorded: "This passkey was removed from this wallet on 17 December" | **Chosen 2026-12-10:** "Passkey removed on 17 December" | That it is final; the date |
| After the removal, a session opened before it: "Sign in again" with the reason | **Chosen 2026-12-10:** "Sign in again", with one line under it: "A sign-in was removed." | That nothing is lost; what to do |
| Notice mail, first line: "Someone asked to remove a passkey from your wallet. It stops working on 17 December unless you stop it." | **Chosen 2026-12-10:** "A passkey is being removed from your wallet on 17 December. Not you? Stop it:" then the button | That it was asked; the date; that it can be stopped and where |
| Code mail for a removal, first line: "This code removes a passkey from your wallet." | **Chosen 2026-12-10:** "This code removes a passkey from your wallet. Not you? Don't use it." | What the code does (never an ordinary sign-in line) |

The screens are still shown to the Tech Lead before any merge of the build, as for every screen.

**The wait and the dates follow the contract (D1017).** Dates above are examples, and "7 days" is the contract's
wait, never a fixed text: the number comes from the env's `retire_delay_ms`, written in the largest whole unit ("7
days", "1 day", "2 hours", "10 minutes" on sandbox-dev's 10-minute wait). Where the wait is under a day, every date
line also gives the time, as the day alone would not tell the user when: "17 December, 14:05 UTC" (the form approved
by the Tech Lead, 2026-12-10, D1021). **Every removal date is in UTC, on every screen and in every mail, and a time
says "UTC"** (chosen by the Tech Lead, 2026-12-11, D1023): the mail can't know its reader's time zone, and a page must
not say another day than the mail. One rule writes them all, `@hana-id/core/removal-text`. The list's other dates
(when a link started, when one starts) keep their existing form.

**Passport Home's ways-to-sign-in list: six more lines, chosen 2026-12-10 (D1017), built with the removal's pages,
not in PR 322.** They fill the places where, from layout v7, an existing sentence would be untrue in a wallet made
with a passkey and the row today shows no line (`docs/architecture.md` "Ways to sign in against a layout v7
contract").

| Where | Chosen 2026-12-10 |
|---|---|
| A passkey's own row | "This wallet was made with this passkey." |
| A removal waiting | "This passkey stops working on 17 December." |
| A passkey removed | "Passkey removed on 17 December" |
| The last sign-in left | "A wallet must keep one sign-in." |
| Another sign-in's row after the passkey is removed | "Only your oldest sign-in, or this sign-in itself, can remove it." |
| A waiting Google account viewing its own row in a wallet made with a passkey | "Only the passkey this wallet was made with can cancel this." then the existing warning "If you didn't set this up, don't add money to that wallet." (PR 322 already shows the warning alone) |

**Chosen by the Tech Lead on 2026-12-11 (D1023), with the build:**

| Where | Chosen 2026-12-11 |
|---|---|
| The passkey's row, its title | "A passkey" (in place of "Another way to sign in", for that row only) |
| A removal in force but not yet recorded | The same line as a recorded one, "Passkey removed on 17 December", dated when it took force |
| Under "Passkey removed" | The decided "move your money" line, exactly: "Removing this passkey won't make this wallet safe. If someone else may have it, move your money to a new wallet." |
| The dates of these lines | UTC, by the mail's rule (above); "17 December", or "17 December, 14:05 UTC" where the removal waited under a day. The list's other dates keep their form |
| "Only the passkey this wallet was made with can cancel this." | Said only where it is true (`cancel_link`): nothing else opens the wallet (an active added sign-in may cancel too) and the passkey's removal is not in force. Otherwise the warning alone. This makes the chosen line true; no new words |

**The removal flow's words, chosen by the Tech Lead on 2026-12-11 (D1027), with piece 6's design** (the window's
screens D1023 left out: [Piece 6](#piece-6-signing-in-with-a-passkey-the-design), section 6.5). Codes are the API's
refusals and the window's own outcomes. Dates follow `@hana-id/core/removal-text`.

| # | Where | Chosen 2026-12-11 |
|---|---|---|
| A | The button that confirms a request (in the window; Home's row button stays "Remove this passkey") | "Start removal" |
| B | While the request is sent | "Starting the removal" |
| C | While a stop is sent | "Stopping the removal" |
| D | After a request | "Removal started", then "This passkey stops working on 17 December.", then the existing "Devices signed in to this wallet, this one too, will be asked to sign in again." |
| E | After a stop | "Removal stopped", then "The passkey still works.", then the same devices line |
| F | The backup that asked, at its next sign-in | "You asked to remove this passkey. It stops working on 17 December." |
| G | Failure titles | "Removal not started" / "Removal not stopped"; a failed stop always adds "The passkey still stops working on 17 December." |
| H | `token_invalid`, `scope_mismatch`, `unregistered_client` | Reused: "We couldn't check it was you." with the existing Google hint |
| I | The sign-in was not proved | Reused: the existing `notProved` lines |
| J | `no_removal` | "Nothing to stop. The passkey still works." |
| K | `removal_waiting` | F or line 6 (the waiting notice above); no new words |
| L | `sign_in_removed` | "Too late. Passkey removed on 17 December" |
| M | `link_mismatch`, `stale_epoch`, `not_in_account`, `not_a_passkey`, `last_sign_in` | Reused: "Nothing was changed. The ways to sign in to this wallet may have changed after this window opened." |
| N | Rate limits, a pause, network and relayer refusals, `token_expired`, `nonce_mismatch`, `bad_request`, `link_pending` | Reused: "Journear couldn't do this just now." with "…again later to try again."; on a stop, G's date line is added |
| O | `link_in_flight`, no answer, a timeout, `relayer_unavailable` | Reused title "We couldn't check the removal", with "Something went wrong, so we can't tell whether the removal started [stopped]. Sign in again to check." |
| P | Under "A sign-in was removed." | "Nothing was moved." *(Not used on the card: the Tech Lead decided on 2026-12-11 that the card shows only "A sign-in was removed." with **Sign in again**, because the vault can't know whether another sign-in moved money; D1044.)* |

**D1017's line 6 changed the same day (D1027):** the waiting notice reads "Another sign-in asked to remove the
passkey. It stops working on 17 December." (it was "… this passkey …").

#### 7. Staff's part

Staff can't remove a passkey, cancel a removal or shorten a wait: there is no method, and that is the point of a
wallet only its user opens. What staff have:

- **Reading.** A read-only staff command, `admin <env> passkey:removal:show --scope <scope id> --key <identity key>`,
  prints what `get_identity` says of a removal (waiting until when, asked by which kind of sign-in, or in force
  since when), so support can tell a user what the chain says. It sends nothing.
- **A playbook**, `passkey-removal-disputed`: a user says they did not ask for a removal. The steps are the user's
  own (sign in with the passkey, Keep this passkey, remove the backup that asked, change the mailbox's password);
  staff's are to confirm the dates from the chain and never to promise an undo.
- **The passkey stop, now recorded (D1005 d).** `passkey:stop:set` and `passkey:stop:clear` take a required
  `--reason "<text>"` (refused when missing, empty, or longer than 200 characters) and write one `app_changes` row
  in the same statement batch as the stop's row, so there is never one without the other. Kinds
  `passkey.stop_set` and `passkey.stop_cleared`; the actor is the staff actor the ledger already has for staff
  commands; `detail_json` holds `{ reason }` only. An
  automatic stop (the API's, for an hour) writes no `app_changes` row in this piece: it already raises a security
  event, and it is not a person's act. The partner's console shows the row in the app's history. **The wording the
  partner reads goes to the Tech Lead before merge.** Options, plainest first:

  | | When a stop is set | When it is cleared |
  |---|---|---|
  | **A (chosen 2026-12-10)** | "Journear paused passkey sign-in for this app. Other ways to sign in still work. Reason: <reason>" | "Journear turned passkey sign-in back on for this app. Reason: <reason>" |
  | B | "Passkey sign-in is paused for this app by Journear staff. Reason: <reason>" | "Passkey sign-in is back on. Reason: <reason>" |
  | C | "Passkey sign-in paused (Journear). <reason>" | "Passkey sign-in resumed (Journear). <reason>" |

  Recommended: **A**. It says who did it, that the app's other sign-ins go on (the first thing a partner will ask),
  and gives the reason in staff's own words. Because the partner reads the reason as typed, the command prints it
  back and says "the partner will read this" before `--yes`.

  This command change needs nothing from the contract and can be built before the rest of the piece (question 7).

  **Built 2026-12-10** on branch `feat/passkey-staff-reason` (PR 299, not merged), with wording A. Two
  things the build settled that the text above left open, both confirmed by the Tech Lead on 2026-12-10: the partner reads the whole sentence as the row's label
  (console Audit page and the changes digest), while the row's short title, used where no reason is at hand, is
  "Passkey sign-in paused by Journear" / "Passkey sign-in turned back on by Journear"; and clearing a stop that was
  **not in force** (an automatic stop already ended, or the stop of a deleted app) writes no row, because nothing
  was turned back on and the history must not say something was. The reason is refused when empty or all
  spaces, over 200 characters, or not one line of plain text (a line break, a control, bidi or zero-width
  character, the rule an app's name has; added after the PR's review); it is stored NFC-normalised and is said
  once, in the sentence, not again in the row's details. No other row's wording changed.

#### 8. Not in this piece

- Links with a passkey party and the sign-up backup: the links piece, which this one needs.
- Removing a Google or email root. A passkey is the one sign-in that can simply be gone ([decision
  7](#the-decisions-and-their-reasons)).
- A second passkey in one wallet, and replacing a passkey in one step (remove and add in one wait).
- (Closing the same session gap for an **unlinked member** was listed here; the Tech Lead decided on 2026-12-10
  that it is **in** this piece, as its own commit: section 2.)
- **Taking a key back.** Nothing in this piece, or in any piece, makes a wallet safe again after someone else
  opened it: the key of a path never changes. Moving the money to a new wallet is the user's act, and this piece
  only tells them to.
- Any way for staff, a partner or the owner to remove, cancel or hurry a removal.
- Deleting a passkey's record, or reusing its storage.
- Auto-approve consents: they stay at 24 hours (D1005 c).
- `PASSKEYS` going on anywhere.

#### 9. Tests the piece must have

Unit (contract): every row of the "who may" table; every refusal text; the vectors, passing and failing; the
settle and void rules at the exact millisecond either side; the random-sequence invariant, whose sequences include
"no active backup when the removal comes due" reached **both ways** (the last backup unlinked or cancelled before
the due time, which voids at once; and the state forced in the test with the voiding skipped, where the rule "not
in force without an active backup" must hold by itself and the next call must delete the removal); `migrate` from the layout
before, byte for byte; the session refusal after a removal for a session opened one millisecond before and after.
Sandbox: a removal end to end by the passkey and by a backup, with the clock moved 7 days; a 7-day session opened
by a direct caller refused after the removal; gas and storage budgets; the upgrade through a council on real state.
`packages/core`: the vectors, and the differential check against the contract. API: the two routes, the limits, the
notice read from two providers. Scripts: `--reason` required, the `app_changes` row written with the stop and never
without it.

Added by the review (2026-12-10): the views (`get_account`, `get_identity`, the epoch) say the same one millisecond
before a removal comes due, after it, after a refused call that met it, and after the call that records it; a page
that reads the epoch and sends a call that is refused for another reason reads the same epoch again (no loop); a
session's cutoff is the removal's time and not the noticing call's (a session opened between the due time and the
first call after it is not refused); a stored path that does not split into four parts is refused; pause: both
methods refused while paused, a removal that came due during a pause takes force at the floor and can be cancelled
until then, the unrecorded removal that meets a later floor, the recorded one that does not; the removed root
refused as a new member; `hana-home` proofs refused for both actions, and vector 3 accepted when sent by Home's
route; the two delay setters, each refusing to cross the other, in force and waiting values; the issuer refusing a
declared action that does not match, and the mail's first line for each action; a notice to every other active
email member and none to the asker alone; the partner field from two providers that differ.

#### 10. The questions, decided

**All ten were decided by the Tech Lead on 2026-12-10, each as recommended (D1005).** The right-hand column is
therefore the decision. Where the text above says "question N", read "decided, below".

| # | Question | Decided (2026-12-10): as recommended |
|---|---|---|
| 1 | **One upgrade or two?** Removal can't be used until a passkey wallet can have a backup, which is the links piece. Links, the sign-up backup and removal together as v7; or links first as v7 and removal as v8 | **Together, as v7**, reviewed as two PRs on one branch. One governance wait and one audit pass over `links.rs`; and there is never a deployed state in which backups exist but a lost passkey can't be replaced. If the links design slips, removal does not block it: v8 costs one more `migrate` that appends two maps |
| 2 | **A removal ends every open session on that wallet, the backup's too** (they sign in again). The alternative is to store who opened each session, which changes the stored session's shape | **Yes, end them all.** It is one re-sign-in on the day a sign-in is removed, and it closes the 7-day hole without touching a stored session |
| 3 | **May the passkey ask for its own removal?** The section above says yes. It only matters to a user who still has the passkey and wants it gone (a copied passkey, a device being sold) | **Yes**, with an active backup, as specified. A thief gains nothing by it |
| 4 | **Close the same hole for an unlinked member in this piece?** Today a removed member's sessions on the wallet keep working until they end; under v6 that can be 7 days for a direct caller | **Yes, in this piece**, with the same mechanism, as its own commit and its own line in the review. It changes what `unlink_identity` does to open sessions, so it is asked and not assumed |
| 5 | **No refund when a removal is cancelled** (about a thousandth of a NEAR stays with the contract), as for every freed byte today | **Agree: no refund.** A refund needs the payer stored and pays the relayer, not the user, in almost every case |
| 6 | **Passport Home: may it cancel a removal, and may it ask for one?** Home signs in with the `hana-home` audience, which reaches every scope the passkey has a wallet in | **Cancel: yes. Ask: no.** A cancel can only keep things as they are, and Home is where a holder sees every scope at once. A request from Home would let one page remove sign-ins in every scope, which is more than any app's page can do. *(Superseded for Home's route on 2026-12-11, D1028: "Home may not ask" means Home's route may not ask. Home's passkey row offers "Remove this passkey", which opens the sign-in window for one scope and goes through the app's route, `/v1/link/retire`, with a fresh sign-in for that scope; [Piece 6](#piece-6-signing-in-with-a-passkey-the-design), question 9. Superseded again the same day, D1042: Home asks through its own route, `POST /v1/home/link/retire`, for a backup's own fresh sign-in, with no app key.)* |
| 7 | **Build the staff `--reason` and `app_changes` change now, ahead of the rest?** It needs no contract change | **Yes, as a small PR of its own**, once the wording (A, B or C above) is chosen |
| 8 | **The wording a partner reads for a staff stop**: A, B or C | **A** |
| 9 | **`retire_delay_ms` on sandbox-dev.** Production is 7 days (D966). Testing a 7-day wait by hand is not practical | **10 minutes on sandbox-dev**, the same as its link wait, set by the owner at the upgrade; the sandbox tests move the clock and test the real 7 days |
| 10 | **How many removals may wait or be asked per wallet per day?** The contract has no limit beyond "one at a time"; each request and cancel is relayed by the API | **No contract limit; the API's existing per-address and per-app link limits apply**, and a wallet with more than three requests in a day raises a security event for staff to read |

**Decided after the security review (the Tech Lead, 2026-12-10):**

| # | Point | Decided |
|---|---|---|
| 11 | A removal does not take the wallet's key back. Does the flow say so? | **Yes.** When a user removes a passkey because it may have been copied or stolen, the flow tells them plainly to move their money to a new wallet; removal does not make the wallet safe. Wording A, on every removal screen (row 14) |
| 12 | The pause: should paused time not count toward the 7 days? | **The floor rule only**: in force when `now >= max(effective_at_ms, changes_unlock_floor_ms)`. Paused time still counts |
| 13 | Who is notified of a request? | **Every other active sign-in of the wallet**, not only the asker (with the limits of "Who is told": a Google sign-in and the passkey itself learn at their next sign-in) |

**Decided last (the Tech Lead, 2026-12-10, each as recommended):**

| # | Point | Decided |
|---|---|---|
| 14 | The "move your money" wording | First **A** ("Removing this passkey does not make this wallet safe. If someone else may have it, move your money to a new wallet now."); **replaced the same day by the shorter S2, the decided text: "Removing this passkey won't make this wallet safe. If someone else may have it, move your money to a new wallet."** |
| 15 | Where it shows | **On every removal screen**, not only when the user says the passkey may have been copied |
| 16 | A request sent straight to the contract with a Google backup notifies nobody (nothing watches the chain) | **Accepted for testnet.** `mainnet-readiness.md` row 4.30 blocks mainnet until a chain watcher exists or the Tech Lead accepts the limit in writing |
| 17 | The two choices made in building the staff `--reason` change (PR 299) | **Confirmed**: no history row when the stop cleared was not in force; the short titles "Passkey sign-in paused by Journear" / "Passkey sign-in turned back on by Journear" |
| 18 | The notice mail's words beyond its first line, as built (D1021) | **Approved 2026-12-10.** Subject and heading: "A passkey is being removed from your wallet". Button: "Keep this passkey". A date when the wait is under a day gives the time: "17 December, 14:05 UTC". The code mail for cancelling a removal keeps the existing link-change wording. Where the button leads stays an open choice (`mainnet-readiness.md` 4.33) |

**What still waits, and for whom.** Nothing in this design is open except where the notice mail's button leads
(row 18). Before any of it is switched on for users the
Tech Lead approves every user-facing sentence from screenshots, as for every screen ([To confirm](#to-confirm));
the line for removing a backup and the other ten shorter lines were chosen on 2026-12-10 (D1017; section 6,
"Shorter options") and are seen then on the screens, as are Passport Home's six. The "move
your money" line is decided (S2). Before mainnet: row 4.30.

### A second passkey later

"One passkey per account" means: a wallet in a scope has at most one passkey among its sign-ins. A second passkey
used in the same scope is a different identity and opens a different, empty wallet. The window can't prevent that
(it can't know who the person is before they sign in), so **Create a passkey** says clearly that it makes a new
wallet. A replacement after a removal is not a second passkey: the removed one no longer counts.

Allowing more later moves no address: the contract's one-per-kind rule (`assert_room`) is relaxed for `passkey`, and
a second passkey joins as a member, opening the wallet's existing path. Its own `sub` follows the same identity rule.
Nothing needs to be reserved now. It is a contract upgrade, to be audited as one.

## Abuse: identities that cost nothing

With no attestation, a script can make passkey identities without limit and without a device (finding 2). No wallet
is at risk from that. What a script can spend, and the brake on each:

| What is spent | The brake |
|---|---|
| The relayer's gas, on sign-ups | An API limit on **first-time passkey identities** per app and per IP address: every registering proof, and every proof from a passkey the API has not seen succeed in that app. **Counted when a relay is attempted, not when it succeeds**, so a proof that the API accepts and the contract refuses still uses the limit up. An alarm when an app nears its limit |
| The relayer's gas, on proofs the API accepts and the contract refuses | There should be none: the tests run the same inputs through both ([Tests](#tests)). In production each one raises `passkey_verifier_mismatch` (target: zero), counts against the caller's IP address and the app. **Decided by the Tech Lead, 2026-12-07 (D972):** until the contract piece (3) exists the brake only alerts and stops nothing; after it, a handful within an hour of the contract's **own passkey refusals** (a fixed list of its panic texts) stops passkey relays for that app, and the stop lifts by itself after an hour |
| The relayer's gas, on the same refused request sent again | The API already answers a request it has just seen refused from memory, keyed by the request's exact bytes [code: `apps/api/src/panic-cache.ts`]. A proof has one byte form (borsh, low-S), so re-encoding it gives no new key; for passkey requests the key is also taken from the verified content (method, scope, `cred`, nonce) rather than the text |
| The relayer's gas, on expensive checks | RSA is 2048 bits only; every field has a size limit; a gas test on the worst case |
| The contract's storage: a record per passkey, a "has a wallet" entry per identity and scope | Relayed calls: the limits above. Direct callers attach the deposit themselves |
| "Has a wallet" entries in **every** scope, through Home | A passkey reaches a scope through Home only where it already has a wallet or is an active member ([Passport Home](#passport-home)). So Home can't be used to write entries, and no made-up identity appears as a Home login on a partner's statement |
| The MPC's work | One key request per relayed sign-up: the same limits |
| **A partner's usage bill** | The usage ledger marks a passkey identity's events `first_time` until that identity has signed in to the app on a second day or has a backup. **Decided: marked events are not billed to the partner;** Journear carries them, inside the limit. This is a commercial rule, accepted by the Tech Lead ([decision 11](#the-decisions-and-their-reasons), D966); how it fits the price list is outside this spec |

**The limit has a cost of its own.** When an app's first-time limit is reached, new passkey sign-ups for that app
are refused until the window ends. Existing users are not affected (their proofs are not first-time). So a script
can block **new** passkey sign-ups for an app by using its limit up. The stronger brake is a bot check on **Create a
passkey**, verified by the API before a registering proof is relayed (Cloudflare Turnstile is the obvious
candidate; that it is free at our volume is to confirm). Decided: before mainnet, not for the first testnet build
(decision 11, D966). A partner can also switch passkeys off for its app at once (`remove_client`).

**Built so far (piece 5, first part, D972; behind the API's `PASSKEYS` switch, off in every env).** At
`POST /v1/login` only. The Tech Lead decided the brake's behaviour and the per-address figure on 2026-12-07 (D972);
the per-app figures are to be confirmed with each partner at onboarding. All move to the manifest with piece 7:

| Brake | As built [code: `apps/api/src/passkey/limits.ts`] |
|---|---|
| First-time passkey identities | 30 an hour per IP address (across apps; the Tech Lead, 2026-12-07, was 10: an office or a mobile network shares one address); 100 an hour and 500 a day per app (to be confirmed at partner onboarding). Counted just before the relay; taken back only when the app's own quota then refuses the request. A `passkey_first_time_high` security event once an app passes 80% of its hour. "Seen" is a row in `passkey_seen` (migration 0039): a hash of the app and the key's fingerprint, nothing else |
| Verifier mismatch | One `passkey_verifier_mismatch` security event per refused transaction. 3 from one IP address in a clock hour: that address's passkey sign-ins are refused for an hour. For the app: from the 5th in a clock hour the event says `overThreshold` and the stop below is written (until piece 3 it only alerted; the Tech Lead, 2026-12-07) |
| The stop | A row in `passkey_relay_stops` stops an app's passkey relays while its `expires_at` is empty or ahead. **A person's stop** has no end and holds until deleted (`operations.md` "Passkey brakes"). **The automatic stop is on in the code since piece 3** (2026-12-09, D1003; like everything here, only where `PASSKEYS` is on): it is written only for refusals in `PASSKEY_VERIFIER_PANICS`, the contract's own passkey refusal texts, generated from the contract's source, less the two about a proof's time. 5 listed refusals for one app in a clock hour write a stop that lifts by itself after an hour and never replaces a person's. The stop and the block are checked before anything is read from the chain |
| What counts as a mismatch | A refusal in the signer's own receipt whose text is **one of the passkey check's own** (`PASSKEY_VERIFIER_PANICS`; since piece 3, D1003. Until then it was "none of the refusals the contract has today"). So the session's times, a session key in use, the registry and login-method refusals, every link state, a pause and the proof's own time never count: a request built to make the contract refuse for a reason of its own cannot block an address or stop an app. A test holds that the contract reuses no text between the two lists |
| Open relays | Every passkey relay, first-time or not, takes a slot before it is sent: 3 per IP address, 20 per app. The slot is given back when the relay ends; a mismatch keeps the address's for an hour, never the app's (20 mismatches must not amount to a stop). A slot is a **lease**: it ends by itself 180 s after it was taken (counted from the reserve, not the request's start). A passkey login's relay has an overall deadline of 150 s from the reserve (`notAfterMs`: the relayer starts no send, retry or failover after it and cuts every wait to fit; the caller has its answer 5 s after it at the latest, `504 timeout`), so the lease always outlasts the relay it covers. A request that never settles (cancelled by its caller, its Worker evicted) holds its slots for 180 s at most, never the hour; the settle runs on every path, in a chain `waitUntil` holds (about 30 s after a hang-up; beyond that the lease's end frees the slot). So requests sent side by side cannot outrun the counts above: one address causes at most 3 recorded mismatches an hour however it times them (a mismatch that goes unrecorded is the hang-up gap in `security.md` "Slots nobody settles"), and an app has at most 20 passkey relays open at once (`429`, "try again shortly") |
| The margins | A proof must have 60 seconds left, and end 60 seconds before the hour's edge; a passkey session must end at least 60 seconds from now and at most 24 hours less 60 seconds; a waiting passkey address counts 60 seconds after its time. Each is refused by the API without a relay: the contract judges the same fields by the block's time a few seconds later |
| What a success stores | The `passkey_seen` row, the usage event (as every login), and for a key export the `key_exported` row (an internal id, no `sub`). **No directory row from the login itself, and no Support ID in its answer.** *(2026-12-11, D1047, the Tech Lead: the wallet directory does hold a passkey's wallet. The vault's wallet record writes the user, the wallets and the passkey as the root row, its `sub` in clear, after any sign-in on the path, the passkey's own included; a backup's sign-in adds the backup's row and carries the Support ID.)* |
| The cache key | From the verified content: the method, the scope, `cred`, the key's fingerprint and the nonce |

**What an outsider can still do** (all of it only with the switch on). Use an app's first-time limit up, so new
passkey sign-ups to it are refused for the rest of the hour (the bot check is the answer, not built). Make the relayer
pay for failed transactions that are no mismatch, such as a session key already in use, within the app's relay quota
and the address's per-minute limit, as with a token today. Stop an app: only by finding five proofs in an hour that the
API accepts and the contract's passkey check refuses with one of its listed texts, from at least two addresses: a real
difference between the two verifiers, which is what the stop is for, and it lifts after an hour. Cause two record reads on the RPC providers per request with an ordinary
proof whose claims and statements are right for the session and whose signature is not, held by the address's
per-minute limit only.

Not built yet: the bot check, the usage ledger's `first_time` mark (`passkey_seen.returned_at` is stored for it), the
wallet directory's passkey part, and the limits in the manifest. *(2026-12-09: the staff commands to see, write and
clear a stop are built: `passkey:stop:list`, `passkey:stop:set`, `passkey:stop:clear`, `operations.md` "Passkey
brakes".)*

### Before the switch goes on

`PASSKEYS = "on"` in an env waits for every line here (D972; the list is kept current as pieces land):

1. **The contract pieces (2 and 3)** deployed to that env, with the view shapes and panic texts fixed
   ([To confirm](#to-confirm) 26); `apps/api/src/passkey/chain.ts` follows them, and `PASSKEY_VERIFIER_PANICS` is
   filled with the passkey check's refusal texts, which turns the automatic one-hour stop on (the test that holds
   the list empty is changed in the same branch). *(2026-12-09: piece 3's code is built with the views and texts
   fixed and the list filled; **not deployed**, and links, the sign-up backup and removal are not built.)*
2. **Two reliable NEAR RPC providers** as the API's first two endpoints (the manifest's `rpc`, then the first of
   `apiRpcFallbacks`). The Tech Lead kept the rule that two providers must agree on a passkey's record (2026-12-07),
   so a sign-in fails whenever either is down or throttled. sandbox-dev's second is the public testnet RPC, which is
   rate-limited: choose two providers that hold up before the switch goes on there.
   **To decide when piece 3 is built:** a passkey relay can now run up to 150 s, a fresh retry included, while a
   proof needs only 60 s left when the API takes it. Once the contract has refusals about a proof's time (for
   example "proof expired"), a slow relay could be refused on time alone. That refusal must never count as a
   mismatch against a network or an app: either such texts stay out of `PASSKEY_VERIFIER_PANICS`, or the proof's
   margin becomes longer than the relay's deadline. *(2026-12-09, piece 3, D1003: the texts stay out. "The passkey
   proof has expired" and "The passkey proof expires too far ahead" are never a mismatch; a test holds both in the
   generated list and out of the counted one. For the Tech Lead to confirm.)*
3. **The CPU confirmation on a deployed free-plan Worker** ([To confirm](#to-confirm) 25): the startup check is
   built; a deployed run confirms the startup and the first request both fit.
   *(Done 2026-12-09 in `apps/api/test/passkey-login.test.ts`, and a test holds the two lists apart.)*
   The piece-3 branch must also **test `login.ts` end to end with a non-empty `PASSKEY_VERIFIER_PANICS`** (a relay
   refused with a listed text, five times, through the handler: the stop row, its `expires_at`, the 503, the lift),
   which today's tests reach only through `recordPasskeyMismatch`; and the contract **must not reuse a refusal text
   it already has** for a passkey refusal (the API tells the two apart by text: a reused text would be in both
   lists, and the generated list of today's refusals wins, so it would never count).
4. **A staff command** to see, write and clear a stop (today a D1 statement), before an env used by partners.
   **Built 2026-12-09** (piece 5's second part): `passkey:stop:list`, `passkey:stop:set --app <app> [--yes]` and
   `passkey:stop:clear --app <app> [--yes]` in the admin CLI (`operations.md` "Passkey brakes"). They do what the
   three statements did, with the app looked up first, a dry run until `--yes`, and a clear that deletes only the
   row it showed (also the stop of an app deleted since; against the local database they say nothing deployed is
   affected). **Open, for the Tech Lead:** the commands write no row in `app_changes`, the ledger the partner's
   console shows as the app's history, and so ask for no reason. The other staff writes to an app leave one
   (`app:suspend`, the settings). A row there is something the partner reads, in words that would be new, and this
   spec does not say whether a partner should see a staff stop in its history or only be told by hand (the
   playbook's step 3). Recommended: yes, a row for a stop and one for a clear, with a `--reason` the row keeps,
   before the switch goes on in an env partners use; the words go to the Tech Lead first. *(**Decided 2026-12-10,
   D1005:** yes. A staff stop or clear takes a required `--reason` and writes an `app_changes` row; the exact
   wording goes to the Tech Lead before merge. Not built yet: the shape and three wording options are in the
   removal piece's design, "Staff's part".)*
5. **The manifest's own switch and limits** (piece 7), the app's `login_methods` carrying `passkey`, and the
   per-app first-time figures confirmed with the partner at onboarding.
6. **The pages** (piece 6), and for mainnet the bot check (decision 11).
7. **Before mainnet only: late relay outcomes are recorded.** Today a refusal is never recorded when the relay
   answers after the caller hung up and `waitUntil`'s allowance (about 30 s) ran out, or when the 150 s deadline
   ended the wait after the transaction was sent. The Tech Lead accepted this for testnet on 2026-12-07 (D972 T8;
   `security.md` "Slots nobody settles"). The fix: the relayer writes late outcomes to a queue the API reads and
   records. It does not hold the switch back on testnet.
   *(2026-12-16: **built** on `feat/passkey-late-relay-outcomes`, D1097, not merged: the relayer queues the failure
   in D1's `passkey_late_outcomes` (migration 0051) and the API's minute cron records it; `security.md` "Slots
   nobody settles".)*

## Threat model

| # | Threat | Outcome |
|---|---|---|
| 1 | **Phishing**: a look-alike site asks for the passkey | The browser gives a passkey only to its own domain. A signature made anywhere else carries another domain and address; the contract refuses both. Unlike an emailed code, there is nothing the user can be talked into typing |
| 2 | **A malicious partner page** (or a script on it) | It can open the sign-in window, which names the app and the page that asked, as today. It never receives the passkey's signature, can't choose the challenge, and a session it triggers is for its own app's scope. It can make prompts appear; a user who approves one signs in to that app, nothing more |
| 3 | **A malicious or compromised Journear API or relayer** | Can refuse or delay; sees every proof it relays. Can't make a proof: there is no Journear key for passkeys. Can't use one for another session: a proof is bound to a session key only the vault holds, and that key's signature covers the proof's exact bytes. Can't alter one: a changed key, id or byte is refused by the contract (row 19). Can replay a whole call unchanged, as for tokens today (`security.md` "Parties"). Can't block a sign-up by claiming its passkey's id (row 20) |
| 4 | **A malicious sign-in page** (Journear's own pages replaced: the page-serving trust root, as today) | Can ask a user who is signing in to sign a challenge for the attacker's session, and so open that user's wallet. It needs the user's live prompt each time: it can't open wallets of users who don't come, which a forged email-issuer key can. It could also attach its own backup to wallets created while it is in place. Still a trust root; the page rules in [What the passkey signs](#what-the-passkey-signs) and the small auth bundle are the mitigations |
| 5 | **Whoever controls the passkey domain's DNS** (or can get a certificate for it) | Can serve row 4's page on the exact address. For staging: the colleague's DNS account (testnet money). For production: the registry, the registrar account and the DNS account are trust roots for good, which is why it is one of its own (decision 14, D966; [Domains and pages](#domains-and-pages)) |
| 6 | **A name under the passkey domain is taken over** | The browser would let that page use the passkeys. The contract refuses its signatures (the address isn't on the list). Nothing should ever be hosted under the passkey domain all the same |
| 7 | **A sibling name** (`other.hanawallet.io`) | Can't use the passkey domain at all: it isn't that host or under it |
| 8 | **A lying RPC** | A wrong key for a passkey's id: the window's own signature check fails and nothing is sent; the contract uses its own record whatever the window was told. "No record": row 21. A wrong path: the existing rules (a member's path confirmed on both providers, D263; a view that disagrees refuses the sign-in, D962). A wrong registry answer: a refused sign-in. Never another user's wallet |
| 9 | **Replay** in another app, deployment or environment | The challenge commits to the signer account, the scope and `aud`; staging and production have different passkey domains and contracts. A replay in the same place meets a session key already in use, or an epoch that has moved, or the proof's end time |
| 10 | **A watcher of the chain, or of transactions before they execute** (an RPC node, a block producer) | Sees proofs, ids and public keys. Can't use a proof: no session key. Can't resubmit one changed: with another key or id it is refused (row 19), and it has one byte form, which the session key signed. Can replay a whole call unchanged (as today; the vault then finds its own session, opened with its own proof). Can't take a passkey's id (row 20). Can tie one passkey's wallets in different apps together (row 14) |
| 11 | **The contract's owner** (the council) | As today: an upgrade is total control, after 72 hours in public on mainnet. New: a passkey address is added after the same wait; a removal is immediate and only locks passkeys out. A token issuer named `passkey` can't be created at all |
| 12 | **Sign-ups that cost nothing** | [Abuse](#abuse-identities-that-cost-nothing). No wallet is at risk; the costs are bounded by limits that count attempts; new passkey sign-ups for one app can be blocked by using its limit up, until a bot check is added |
| 13 | **"User verified" turned off** | A page or server can't skip it: the contract requires the flag inside the signed statement. An authenticator that lies about it holds the key anyway; only its own user is exposed. **Attestation: none** (recommended). It would only name the authenticator's make; synced passkeys give none; requiring it would lock most users out and put certificate chains in the contract |
| 14 | **Privacy** | A passkey's `sub` and public key are the same in every app and are public in transactions, so one person's wallets in different apps can be tied together by anyone reading the chain. The same is true of a Google `sub` today. No name, email or device detail is ever on chain or known to Journear; a passkey-only user has no email for a partner to ask for |
| 15 | **Parser differences** | The proof itself has one byte form, so there is nothing to parse differently. The two signed statements are parsed by TypeScript (page, vault, API) and by Rust (contract); a difference can't open a wallet (the contract decides) but could make the relayer pay for refusals. Held by differential tests and a production alarm (row 12). Password-manager extensions build the browser's statement themselves and may order it differently, which is why the contract parses JSON rather than matching fixed bytes [to confirm with real devices] |
| 16 | **A passkey prompt reused for another purpose** | Each purpose the contract can tell apart has its own string, and no page signs bytes it didn't build. A future "confirm" prompt can't be turned into a sign-in. An export is a sign-in to the contract, by design, as for Google and email |
| 17 | **Signature and key tricks** | The upper-half twin of an ECDSA signature: refused (low-S only). An RSA key of another size, an even modulus, another exponent, a second spelling of the exponent: refused. An X at or above the field prime: refused by the contract itself. A user who registers a weak key exposes only themselves |
| 18 | **A second wallet by mistake** | A user who presses "Create a passkey" on a device where their passkey isn't present gets a new, empty wallet. Wording is the only defence; the old wallet is untouched |
| 19 | **Key swap and id swap** (found by the review) | Every ES256 signature also verifies under a second key, and WebAuthn doesn't sign a passkey's id. Closed three times over: a registering proof signs its own key and id; an ordinary proof carries no key and is checked against the record, which only a registering proof can write; the session key signs the proof's bytes. The contract refuses, not only the vault |
| 20 | **A passkey's id claimed by someone else** (found by the re-check) | A record is filed under the passkey's id **and** the key's fingerprint, so another key under the same id lands elsewhere and blocks nothing. No one can make a sign-up fail by getting in first. Left over, for RSA only: anyone can lengthen the list of RSA keys under an id, each at the price of a transaction and its storage; the real entry is read first unless someone got in during the seconds a sign-up was in flight |
| 21 | **"No record" from a slow or lying RPC** | The sign-in stops and nothing is sent. Nothing is deleted: the Signal API is not used, so no network answer can remove a passkey |
| 22 | **A taken-over backup removes the passkey** | Whoever holds an active backup can already open the wallet and move the money. Asking for a removal adds a lock-out of the passkey's holder, for good, once it takes force. The brakes: a wait of its own (7 days, D966), during which the passkey can keep itself and remove that backup; the notice at every passkey sign-in in the scope, in Home, and in the backup's mailbox when it is an email. A holder who meets none of these in the wait loses the wallet to whoever holds the backup. A removal never leaves a wallet with no sign-in |
| 23 | **A stranger's email attached at sign-up** | [A backup chosen at sign-up](#a-backup-chosen-at-sign-up): the email's holder gets the notice mail at once and the member's notice before the wallet opens, with no time limit; they lose the 24-hour waiting period that a later link has |

## What changes where

| Where | What |
|---|---|
| Contract | [Contract changes](#contract-changes-contractshana-signer): `webauthn.rs`, the funnel, sessions, links (the sign-up backup, removing a passkey), registry, exit, state v5, `migrate` |
| `packages/core` | **Built (piece 4, PR 202), in `packages/core/src/passkey/`, internal for now:** the two challenge builders and the identity rule, the proof's borsh form, the passkey CKD and creation payloads, a verifier used by the vault, the API and tests (P-256 through `@noble/curves`, RSA by the contract's own steps; no WebCrypto), DER → raw low-S signature, SPKI → identity-rule key, the shared vectors. Still to come, with the piece that wires it: the provider type gains `passkey` |
| Auth pages (`packages/web/src/auth`) | The chooser's passkey buttons, create, **Continue** and sign-in, finding the key from the signature and the record's read on both RPCs, the backup step at sign-up and the later prompt, the "not set up yet" screen, the notice's and banners' "passkey" wording, Home's sign-in and "Ways to sign in" with remove and replace; `Permissions-Policy` headers (`apps/api/src/pages`). No Signal API call anywhere |
| Vault (`packages/web/src/vault`) | The proof's own verification, the passkey CKD payload, `loginPath` / `isOwnLoginPath` for `passkey`, the registry check for the passkey client, link and removal tasks with a passkey as either party; no WebAuthn call ever |
| SDK | `hana.login({method: 'passkey'})`, `hana.linkAccount({method: 'passkey'})`, `passkey` in `loginMethods`; a minor version with release notes |
| API (`apps/api`) | **Built in part (piece 5, first part, D972; `apps/api/src/passkey/`, behind the `PASSKEYS` switch, off in every env):** `/v1/login` verifies a passkey proof before relaying (the settings and the record read from the chain, the record on both RPC providers), the first-time limit, the mismatch alarm and stop, the cache key, migration 0039; since then (2026-12-11, piece 6's P5-b, not merged) `/v1/link*` with a passkey as the account's side or the actor (6.11). **Still to build:** everything else in this row. The whole row: `/v1/login`, `/v1/link*`, a route for removing a passkey, Home's identity gate and Home's login accept and verify a passkey proof before relaying (the record read from the chain); `login_methods` gains `passkey` (a migration); the first-time limit counted on attempts, the mismatch alarm and stop, the cache key ([Abuse](#abuse-identities-that-cost-nothing)); the `first_time` mark on usage events; gas table; the wallet directory and the identity token's account kinds carry `passkey` |
| Email issuer | A new code purpose for the sign-up backup, with a mail that says what the code does, and its notice mail. It still never sees a passkey proof |
| Console and admin | An app's "Passkeys" switch (the `AddClient` owner action without a proof, the timelock shown; off is immediate); the Users screens show the kind `passkey`; statements show first-time passkey sign-ups apart |
| Watchdog | Pins for the passkey domains and addresses; alerts on `passkey_origins_set` and on a list that differs from the pins |
| Manifest and scripts | `passkey: {rpId, origins}` and the first-time limits in `envs/<env>.json` with schema rules (the host equals `authOrigin`'s outside dev envs; no `localhost` outside `local*`); `deploy-contract` sets the list; the admin CLI |
| Docs | [Docs to update when built](#docs-to-update-when-built) |

**Address freeze:** nothing here touches an existing address or the freeze's inputs. The identity rule joins the list
of things frozen at the address freeze, or from the first real passkey wallet if that comes first
(`architecture.md` "Key derivation"). The challenge forms, the proof's byte form, the record and the link rules are
not address inputs: they can change by upgrade without moving an address.

## Tests

- **Shared vectors** (`passkey-v1.json`): the identity rule and both challenge forms for ES256 and RS256, generated
  independently in Rust and TypeScript, pinned by hash; the refused key forms listed under
  [The identity rule](#the-identity-rule). Real signatures captured once from each authenticator family (Apple,
  Google, Windows Hello, a security key, two password managers) as fixed fixtures.
- **Key swap and id swap** (the review's H1), as contract tests and again through the API: from a valid proof, compute
  the signature's other key and resubmit, in each form; change `cred` in each form; send an ordinary proof for a
  passkey with no record; change `key_id` in an ordinary proof; record another key under the same id first, then show
  the real sign-up still succeeds and each key has its own record; replay a whole call unchanged; resubmit a login
  with one byte of the proof changed against the session key's signature. Every one must be refused **by the
  contract**.
- **Finding the key**: for every ES256 fixture the recorded key is among the keys recovered from the signature,
  the rare four-candidate case included; the RSA list with other people's entries before and after the real one; a
  `reserved` field that isn't all zero is refused, in both challenge forms.
- **Wycheproof** (the public test vectors for signature checks): the ECDSA P-256 with SHA-256 set and the RSA
  PKCS #1 v1.5 2048-bit SHA-256 set, run against the contract's checks in the sandbox (the real host function) and
  against the TypeScript verifier. The verdicts must match the vectors', except where this spec is narrower on
  purpose (upper-half `s` refused), and must match each other.
- **Differential fuzzing** (the review's M2): one generator feeds the same inputs to the contract's parsing code
  (built natively) and to the TypeScript verifier, and any disagreement about accept or refuse fails the run. It
  covers the proof text (base64url strictness, borsh, left-over bytes, every length limit), the browser's statement
  (repeated fields, escapes, a byte-order mark, lone surrogates, numbers, nesting, whitespace, field order) and the
  authenticator's statement (lengths, flags). A fixed corpus runs in `pnpm verify`; the generator runs longer in
  `pnpm verify --full`.
- **Contract unit (`tests.rs`)**: every check above, each with a failing case (wrong type, challenge, address,
  domain hash, missing UP, missing UV, BS without BE, `crossOrigin: true`, an expired or far-future proof, a 32- or
  34-byte key, a DER signature, an upper-half `s`, each refused RSA form, an oversized field, the wrong challenge
  form for the proof's form); a token claiming provider `passkey` is refused; `set_issuer("passkey")` is refused;
  the record's rules; the client shape; `AddClient` without a proof only for `passkey`; exit and its
  wallet-must-exist rule; pause; every place that must refuse a passkey proof.
- **Links**: a passkey root with an email and a Google member; the reverse; cancel and unlink by each party; two
  passkeys refused; a backup that has a wallet refused. **The sign-up backup:** accepted only when the passkey has no
  wallet, link or account; refused on a second sign-in, with a stripped or swapped token, with a token for another
  session. **Removing a passkey:** by the root, by an active member, refused for a waiting member and for a Google
  root; cancel by each; its own wait; it takes force only with an active backup and is void when the last one goes
  during the wait; the last sign-in can't be removed afterwards; random sequences of link, unlink, remove and cancel
  never leave an account with no active sign-in; the removed passkey refused through an app and through Home; a new
  passkey added afterwards; the oldest member's powers; **the wallet's path unchanged throughout**.
- **Sandbox (`contracts/integration-tests`)**: the real `p256_verify` host call (whether the unit-test VM has it
  is to confirm); gas of each call, the worst case included, each with a test that fails above a budget; storage
  per record; a full login against the mock MPC.
- **A sandbox upgrade, twice.** The toolchain step alone is deployed to sandbox-dev by the governed upgrade and the
  whole end-to-end suite re-run against it before anything else is built on it. Later, the v4 → v5 upgrade is
  rehearsed in the sandbox and on sandbox-dev with live sessions, accounts and waiting links, and every existing
  address is compared before and after. If the fingerprint map joins v5 (D967, parked), its own tests are in
  `instant-signin-spec.md` "Tests", and this rehearsal also writes a fingerprint from a session opened before the
  upgrade.
- **API and web unit (vitest)**: verify-before-relay for each refusal; the limit counting attempts; the mismatch
  alarm; the page and vault logic with a software authenticator; a test that fails if any Signal API call appears in
  the bundle.
- **Playwright**: Chromium with the DevTools virtual authenticator (user verification on and off, resident keys;
  Chromium only [documented]): sign-up with and without a backup, sign-in, a second browser profile standing in for
  a new device, "not set up yet", both directions of linking, the notice, removing and replacing a passkey, Home.
  For WebKit and Firefox: Playwright's own fake authenticator (`context.credentials`, P-256 keys) if it works there
  [to confirm], else an injected software authenticator; either tests our code but not the browser's. RS256 in a
  browser test is to confirm; the contract, core and API tests cover it with fixed vectors regardless.
- **By hand, on the staging domain, before any freeze**: iPhone and Mac (iCloud Keychain), Android (Google Password
  Manager), Windows Hello, a security key with a PIN, 1Password, Bitwarden, and the QR flow from a phone to a
  laptop. This is the one part no automation covers, and it needs people and devices.
- **In-app browsers, by hand**: the sign-in window opened from links inside the common apps (Instagram, Facebook,
  X, Telegram, WhatsApp, LINE, WeChat) on iPhone and Android. Many of these can't use passkeys at all. For each,
  record what happens; where passkeys don't work the window must say so and offer to open the system browser, not
  show an error.
- **A recovery drill, by hand, on the staging domain**: create a passkey wallet with a backup; delete the passkey
  from the device; sign in with the backup; remove the lost passkey; wait; add a new one; wait; sign in with it;
  check the addresses never changed. Then the same without a backup, to see the dead end and its wording. Written
  up as a playbook.

*(2026-12-09, piece 2 built these of the list above: the shared vectors read by the contract's tests unchanged; the
key-swap and id-swap cases that need no state (the signature's other key, a changed `cred` or `key_id`, an ordinary
proof with no record, another key recorded under the same place); Wycheproof in the contract's unit tests and in
the sandbox on the real host function; the differential test with its fixed corpus; the contract unit tests of
every check with a failing case; the sandbox's host call and the gas of a verification with budgets. Each rule of
the module was also taken out by hand, one at a time, to see a test fail: 123 changes, 112 fail a test, the other 11
are rules held twice whose double removal fails (D1000 lists them). Left for piece
3, because they need state or the funnel: a token claiming provider `passkey`, `set_issuer("passkey")`, the record's
rules, replay of a whole call, the links, the gas of each call, storage, a full login, the upgrade rehearsal.)*

## Audit scope

Passkeys are not in the first audit: they get a follow-up review of the change after it, before the address freeze
(decision 2, D966). This is the size of that review. Rough added source lines, tests not counted [estimate], against
D960's tiers (core 16,748, should 26,836):

| Tier | Added | What |
|---|---|---|
| Core (must) | ≈ 1.3–2.0k | Contract ≈ 0.9–1.4k (new module ≈ 350; changes across the funnel, sessions, links with the sign-up backup and the removal, registry, exit, config and `migrate` ≈ 550–1,050) and `packages/core`'s builders and verifier ≈ 0.4–0.6k |
| Should | ≈ 1.0–1.6k | The vault's and auth pages' passkey paths, the API's verification and limits |
| Optional | ≈ 0.5–1k | Console, admin, watchdog, scripts |
| If the fingerprint joins v5 (D967, parked; decided before piece 3) | Core ≈ +0.15–0.25k in the contract, plus the vault's sign-in path and `packages/core`'s builders; Should: its endpoints and the sign-in window's notice | `instant-signin-spec.md` "Audit scope and timing". Not counted in the rows above |

The contract today is about 4.5k source lines without tests [code], so passkeys add roughly 20–30% to it and touch
its most sensitive function (`verify_token`), the session payloads and the link methods. A reviewer of the change
must re-read those, not only the new file. The sign-up backup and the removal are about a quarter of the contract
change; both are in this build (decisions 6 and 7, D966).

## Build plan and timeline

### Pieces

Each is a reviewable PR (or a few), in dependency order. Days are working days of build and review [estimate].

| # | Piece | Needs | Days |
|---|---|---|---|
| 0 | This spec approved; DNS hand-over started (the decisions were answered on 2026-12-04, D966) | nothing | calendar, the Tech Lead |
| 1 | **Toolchain:** near-sdk at least 5.29.1 and Rust with it; every contract test and gas figure re-run; a sandbox test that calls `p256_verify` with Wycheproof vectors; deployed to sandbox-dev by the governed upgrade and the end-to-end suite re-run. **Does not wait for piece 0 and comes before any audit freeze** | nothing | 3–4 |
| 2 | Contract: `webauthn.rs`, the identity rule, the two challenge forms, the proof's byte form, vectors, the fuzzing harness. **Built 2026-12-09** (branch `feat/passkey-contract-p2`; with the sandbox test of `p256_verify` that piece 1 left) | 1 | 6–8 |
| 3 | Contract: the funnel, the session payloads, the record, registry, the exit rule, the RSA list, links, the sign-up backup, removing a passkey with its own wait, the address list and its governance, `migrate` v5 (**v6** since 2026-12-09, D998), events, gas tests. **Added 2026-12-09 (D999): the longest session becomes 7 days** (`MAX_SESSION_MS` and its refusal text in `sessions.rs`), with what D999 lists as following it. **Built in part 2026-12-09** (branch `feat/passkey-contract-p3`): everything but links, the sign-up backup and removing a passkey, which wait for the Tech Lead ([Notes from the build of piece 3](#notes-from-the-build-of-piece-3)); D999's API followers are the next piece's | 2 | 10–13 |
| 4 | `packages/core`: builders, verifier, shared vectors, the TypeScript side of the fuzzing | 0 (beside 2 and 3) | 4–5 |
| 5 | API: verification, routes, the migration, limits, the alarm, the ledger mark | 3, 4 | 5–7 |
| 6 | Web: sign-in window, vault, SDK, Home, notices. **Designed 2026-12-11, waiting for the Tech Lead's answers:** [its design](#piece-6-signing-in-with-a-passkey-the-design), which puts it at 17–21 days with three API parts of piece 5 first (P5-a to P5-c) and the sign-up backup (L) | 4 (beside 5) | 10–13 (17–21 by its design) |
| 7 | Console, admin, watchdog, manifest, scripts, the email issuer's new purpose | 3 (beside 5 and 6) | 4–5 |
| 8 | End-to-end tests, the device round, in-app browsers and the recovery drill by hand, two internal security reviews with fixes, reference docs | 5, 6, 7 | 12–15 |
| 9 | Testnet: the governed upgrade, the staging domain live, partners trying it, fixes | 8, DNS, testnet on company accounts (D404; decision 10) | 10–15 elapsed |

**What piece 3 takes over from piece 2** (2026-12-09). The verifier is `webauthn::verify(text, now_ms, origins,
record)`: piece 3 calls it from the funnel with the block time, the pairs in force and a reader of the `passkeys`
map, panics with `Refusal::message` on a refusal, and uses the result's `aud`, `sub` and `nonce_text()` as a
verified token's fields with the provider `passkey`. Piece 3 owns: "not paused"; that a text starting `passkey:` is
never read as a token and a token never as a proof; the record's write, **only from a result whose `registering` is
true**, under `(cred, key_id)` with the result's key; the storage reader; what `get_passkey` and
`get_passkey_config` answer ([To confirm](#to-confirm) 26); removing the unit test that holds the module unreachable
(`nothing_in_the_contract_reaches_the_module_yet`) and the `#[allow(dead_code)]` on the module; measuring the wasm's
size and each call's gas; and the 7-day session cap (D999) under layout v6 (D998).

**What piece 3 must do that the module cannot** *(2026-12-09, from the security review of PR 287 at `b2e5f70f`; a
checklist piece 3 must satisfy, each line with a test. The module verifies one proof's bytes against what it is
handed; everything below is outside what it can see.)*

1. **The time.** Pass the block time in milliseconds as `now_ms`. Never a value a caller supplied.
2. **The pairs.** Pass `origins` as `(rp_id, origin)`, in that order.
3. **The reader.** Only the contract's own storage is the record reader.
4. **The record's write.** Write a record only from a result whose `Verified.registering` is `true`, under
   `(cred, key_id)` taken from `Verified`, insert-if-absent, never overwritten and never deleted.
5. **The nonce.** Check the nonce against the purpose's preimage in every method that accepts a proof. The challenge
   holds no signer account, scope or session key: all binding to the deployment, the app and the session comes from
   the nonce plus `aud`.
6. **The app.** Check `aud` in the registry, and that its scope is the preimage's scope.
7. **The session key's signature.** The session key signs `sha256(proof text)`.
8. **Uses that are not session-bound.** Every use of an ordinary proof that is not bound to a session needs a nonce
   that commits to the identity key.
9. **Replay.** A proof verifies again for up to an hour. Single-use session keys and account epochs are what stop a
   replay; the module does not.
10. **The provider name.** Reserve `passkey`: refuse `set_issuer("passkey")` and any token claiming it; `migrate`
    refuses if such an issuer exists.
11. **The address list.** Its shape rules (https, the host is the `rp_id` or under it, no path) and the timelock on
    additions.
12. **Abuse limits.** Anyone can force about 17.5 TGas with a self-made RS256 proof. Any key holder can write
    unlimited `(cred, key_id)` records and RSA list entries under any `cred`.
13. **The wiring.** Panic with exactly `Refusal::message`; add "not paused"; refuse proofs where they are not
    accepted; then drop `#[allow(dead_code)]` and the test `nothing_in_the_contract_reaches_the_module_yet`.

Two things the module's result must not be read as saying (the field `Verified.cred` says so itself): for an
ordinary proof `cred` is chosen by whoever wrote the proof and is authenticated by nothing, so it must never drive a
decision (the identity is `key_id` / `sub` only); for a registering proof `cred` is signed, but never checked
against the authenticator's real credential id.

**Piece 5 is built in parts** (D972, 2026-12-07). The first part came before pieces 2 and 3, so it reads the
contract's two passkey views in shapes the build assumed ([To confirm](#to-confirm) 26) and stays behind a switch
(`PASSKEYS`, which no generated config sets). It covers `POST /v1/login`: verification before the relay, the
first-time limits, the mismatch alarm and stop, the cache key and migration 0039. Left for later parts, each needing
piece 3 or 7: `POST /v1/sessions`, `/v1/link*`, removing a passkey, Home's gate and login, `passkey` in
`login_methods` (a rebuild of `apps`) and in `GET /v1/app`, the sign-up backup's `linkJwt`
([To confirm](#to-confirm) 22), the usage ledger's `first_time` mark, the gas table, the limits in the manifest and
the staff command that clears a stop.

**The second part** (2026-12-09, branch `feat/passkey-p5-next`, built while piece 3 was being built) is what was
left of piece 5 that needs nothing from piece 3 and that this spec fully says:

- **The text limit in bytes** ([To confirm](#to-confirm) 27): `packages/core/src/passkey/proof.ts`.
- **The staff commands for a stop** ([Before the switch goes on](#before-the-switch-goes-on) line 4):
  `passkey:stop:list`, `passkey:stop:set` and `passkey:stop:clear` in the admin CLI (`scripts/lib/admin-passkey.ts`;
  `operations.md` "Passkey brakes").

**What is still left of piece 5, and what each waits for:**

| Left | Waits for |
|---|---|
| `PASSKEY_VERIFIER_PANICS` filled from the contract's `Refusal::message`, which turns the automatic one-hour stop on; `login.ts` tested end to end with the list not empty; which of the texts about a proof's time stay out of it (the 150 s relay deadline) | Piece 3 (the funnel panics with the texts) |
| `apps/api/src/passkey/chain.ts` reading the real `get_passkey_config` and `get_passkey`; whether a waiting change of the address list is an addition or a replacement | Piece 3 ([To confirm](#to-confirm) 26) |
| `POST /v1/sessions` with a passkey proof | Piece 3 (`create_session` accepting a proof and the bare session's payload). It could be built behind the switch on the assumed views as `/v1/login` was; with piece 3 days away it is better built against the real ones |
| `/v1/link*` with a passkey as either party; a route for removing a passkey and for cancelling a removal | Piece 3 (the link methods, `retire_root`), and the exact bytes of [To confirm](#to-confirm) 22 *(2026-12-11: **the link routes built as piece 6's P5-b**, branch `feat/passkey-p5b-links`: `/v1/link`'s `accountJwt` and `/v1/link/cancel`'s and `/unlink`'s `jwt` take the passkey's ordinary proof, see 6.11's as-built note. The new side stays a token: no contract method takes a passkey there.)* |
| The sign-up backup's `linkJwt` | Piece 3 (`signup_link`) and [To confirm](#to-confirm) 22 |
| Home's identity gate and Home's login | Piece 3 (the exit rule for `passkey`, "Nothing to open here"). *(2026-12-11: **built as piece 6's P5-c**, branch `feat/passkey-p5c-home`, D1032, behind `PASSKEYS`; with it off every Home route answers a passkey byte for byte as before, a test holds it. A Home proof is the passkey's ordinary proof for `aud` exactly `hana-home` with the Home nonce (the gate) or this session's nonce (`POST /v1/home/login`), made on the request's own `Origin`, while `("passkey", "hana-home")` is on the exit list in force; an app's `passkey:<scope_id>` proof, a registering proof, another Home key's or session's nonce and a broken signature are refused, the first three from the proof's bytes before any chain read, and the record is read only after the Home key's signature. The derive takes only the same passkey, only where it already has a wallet (an unread `opened` refused too), with the passkey CKD payload, the address's block before any chain read, an open-relay slot for the address and one from the wallet's own pool, and the mismatch logged (no app to stop). Choices the design left open: the origin check (one more than the contract's), the wallet's own pool, read-only Home routes not held by the address's block; the app list's route for a passkey is `exit`. **The Tech Lead decided (2026-12-11) that people who sign in only with a passkey have no name on Passport Home for now:** Home's name writes refuse a passkey (`403 passkey_no_name`; the rows key a `sub` in clear, D972 choices 8 and 18). From the security review of PR 349: a passkey whose removal is in force is refused every scope route, the derive included (`409 sign_in_removed`, read on two providers that agree; a waiting removal changes nothing); a passkey derive always counts in D540's 20% share; the gate remembers a verified proof for up to 60 s.)* |
| The gas table | Piece 3 (it measures each call) |
| The longer session's follow-ups in the API (D999: the bound on a session's end, the share's tombstone, `session_ttl_ms`) | **Built 2026-12-10 (D1008, branch `feat/session-7d-api`), behind a per-env switch that is off everywhere.** Auto-approve consents stay at 24 hours (the Tech Lead, 2026-12-10). A passkey session's end follows the same per-env bound as every other sign-in's |
| The usage ledger's `first_time` mark | Piece 3 for "or has a backup" (a link to a passkey wallet does not exist before it). Also not fully said here: where the API learns that a backup exists, and how statements show the marked events (piece 7). `passkey_seen.returned_at` already records the second day |
| The wallet directory's passkey part; `passkey` among the identity token's account kinds | Piece 3 (accounts with a passkey), and a design for a directory row that does not keep a passkey's `sub` in clear (D972 choice 18) *(2026-12-11, D1047: the Tech Lead decided the directory keeps a passkey wallet's rows as the code writes them, the root row with the passkey's `sub` in clear, for a passkey-only wallet and for one with a backup; no hashed row is designed. The token's account kinds are not changed)* |
| `passkey` in `login_methods` (a rebuild of `apps` that keeps `passkey_seen` and `passkey_relay_stops`, D972) and in `GET /v1/app` | Pieces 6 and 7: nothing can set it before the console's and the admin CLI's switch exists (7), and an app that lists a method the sign-in window cannot show is undefined before the pages (6). It needs nothing from piece 3. *(2026-12-11: **built as piece 6's P5-a**, branch `feat/passkey-p5a-method`, not as a rebuild: migration 0048 replaces the column, as 0046 did, so no row of `passkey_seen`, `passkey_relay_stops` or any other table changes. `GET /v1/app` lists `passkey` only with `PASSKEYS` on, the app's row and the scope's client in force; the protocol takes it in `hana.account()` and `linkChanged` (an SDK built from it) and still refuses it in everything a page asks for by name; the vault passes nothing about it on. Setting it is still piece 7's. `POST /v1/login` takes a passkey proof only for an app whose `login_methods` names `passkey` (`403 login_method_disabled`), so the scope's client in force for one app of a shared scope, or by staff, signs no one in to another. **For later pieces** (from the P5-a security review): piece 7 must give partners a passkey off switch, since today they can neither see nor turn it off, and the ledger and the admin mail's "Login methods now" leave it out; an API with `PASSKEYS` on and an app row naming `passkey` deployed before the vault that understands it makes the old vault's `isAppConfig` refuse that app's config, so the vault goes first (acceptable while no manifest has the block); a passkey-rooted session will need the SDK 0.8.0 gate in the vault's `readAccount` (`vault.ts`) and a look at the identity token's `login_methods: [root.provider]` (`identity/token.ts`).)* |
| The limits and the switch in the manifest | Piece 7. *(2026-12-11: **the switch is built as P5-a**: the manifest's `passkey: { rpId }` block, testnet only and exactly the auth origin's host, writes `PASSKEYS = "on"` and `HanaEnv.passkey`; no manifest has it. The limits are still piece 7's.)* |
| A ledger row for a staff stop, if the Tech Lead wants one ([Before the switch goes on](#before-the-switch-goes-on) line 4) | The Tech Lead's answer and wording |
| The generator of the contract's refusal list ([To confirm](#to-confirm) 29) | Nothing: fixed on its own branch, `fix/signer-panics-scan`, which is in `next` (D972's dated line of 2026-12-09). What is left of 29 is piece 3's half, the positive list |
| The bot check; late relay outcomes recorded; the CPU run on a deployed Worker ([To confirm](#to-confirm) 25) | Before mainnet (the first two); a deployed env with the switch on (the third) |

The longest chain is 1 → 2 → 3 → 6 → 8 → 9: **51 to 68 working days, about 10 to 14 weeks.** The first draft said 7
to 10; the review said 10 to 14 was more realistic, and it is right, for two reasons. The fixes and additions in
this revision (the two proof forms, the removal, the sign-up backup, fuzzing) add about two weeks. And the first
draft gave a new sign-in method too little time on testnet: email login reached sandbox-dev five days after its spec
was confirmed, and its linking was still being corrected five weeks later (D961, D962, 2026-12-03). Two things can't
be hurried by more hands: the rounds by hand (people and hardware) and the testnet period (real use finding what
tests didn't).

Started on 2026-12-08 and allowing for the year-end break, **a commit worth freezing for a review exists between
about 2027-02-25 and 2027-03-22**, later if the spec's approval or the DNS waits.

### Two variants for the audit

**Decided 2026-12-04 (decision 2, D966): Variant 2**, with the one exception below. Both variants are kept here for
the reasons.

The audit's dates aren't firm; the Tech Lead said on 2026-12-04 that it may come within 3 to 4 weeks (whether that is
the audit starting or the firm being chosen was still being asked; D965).

**In both variants the toolchain step (piece 1) is done before the first audit's freeze.** Otherwise the audited
contract would be built with one SDK and compiler and the shipped one with another, and the audit would not cover
the binary that goes live. If the audit may start within weeks, piece 1 starts now, whatever is decided about
passkeys. It starts now (decision 1, D966).

**Variant 1: passkeys inside the first audit** (D964's intention; not chosen).

- What must be true: the code freeze is no earlier than about **late February to late March 2027**; the decisions
  answered by mid-December; the staging DNS live by late January.
- Cost: if the firm could start in late December or January, the audit waits two to three months for passkeys.
  Freezing earlier would mean auditing code that hasn't had its rounds by hand or its testnet period, which this
  spec advises against for the function every sign-in passes through.
- Gain: one engagement, one report, and the audited contract is the one that goes to mainnet.

**Variant 2: the first audit covers today's system; passkeys get a follow-up review of the change before mainnet**
(chosen).

- The first audit freezes the system as it is (contract v4, on the new toolchain) as soon as the firm is ready.
  Passkeys are built beside it on their own branch and deployed to testnet. Before mainnet, the firm reviews the
  change from the audited commit to the passkey one: the contract's v4 → v5 difference and the key-handling code
  above ([Audit scope](#audit-scope)).
- Cost: a second, smaller engagement and its fee (unknown; to be asked for as a separate line in the quote now);
  the first audit's fixes will land in code passkeys also touch, so the passkey branch is rebased onto them; the
  change is not small for a reviewer, since it touches `verify_token`, the session payloads and the link methods;
  mainnet waits for both reviews.
- Gain: the first audit isn't held up; passkeys are reviewed on top of an audited, fixed base, by a reviewer who
  already knows the contract; the firm can read this spec during the first audit and object to the design before
  it is built in full.

**Variant 2 was recommended, and the Tech Lead accepted it (D966).** The first draft said to decide by the audit's
start date. With an honest estimate of 10 to 14 weeks and an audit that may start within weeks, Variant 2 is the
plan in every likely case, and the passkey work should never be what the audit waits for. This departs from D964's
intention ("part of the mainnet launch and inside the audit") in one respect only: passkeys are still part of the
mainnet launch and still audited before the address freeze (D965), but in a second review. D964 item 11's point,
that what is tested on testnet is what ships, holds in both variants.

**The one exception, part of the answer.** The review recommended Variant 2 whatever the start date. This spec
kept one exception. It was part of decision 2's recommendation, so "agree to all" covers it: if the firm's own first
available start turns out
to be later than the day passkeys have finished their testnet period (late March 2027 or after), fold them into the
one audit, because by then a single engagement costs no time and covers the contract that ships. That is not
something to plan around or wait for.

So: tell the firm now that a passkey change is coming, send them this spec, ask for the follow-up review's price as a
separate line (and, for the exception, the price of one audit with passkeys in it), and ask them to read
[What the passkey signs](#what-the-passkey-signs) early.

## Piece 6: signing in with a passkey: the design

**Status: design only, 2026-12-11, for the Tech Lead's answers** (the start was approved the same day). Nothing here
is built and no decision file is written yet: the decisions are written when the questions at the end are answered.
Every line a user reads is in the wording table at the end, with options; nothing is final until the Tech Lead picks
it and has seen the screens. The code was read on `origin/next` @ `dc1d5d4c`.

This section is the later text for piece 6. Where it differs from [Flows](#flows), [Domains and
pages](#domains-and-pages) or [Linking and recovery](#linking-and-recovery), it says so, and this text wins once
answered.

### 6.1 What exists today, exactly

Pieces 4 and 5 were read in the code, not taken from this spec's notes.

**Piece 4 (`packages/core`) is built in full** (`packages/core/src/passkey/`, reachable inside the repository as
`@hana-id/core/passkey`, not in the published build): the identity rule (`passkeySub`, `passkeyKeyId`), both
challenge forms, the session nonce for a passkey (`passkeySessionNonce`), the proof's byte form with its builders
(`buildRegisteringProof`, `buildOrdinaryProof`), the passkey CKD and creation payloads, the verifier
(`verifyPasskeyProofFor`), strict DER to low-S raw (`es256DerToRaw`, `es256LowS`), SPKI to the rule's key
(`passkeyKeyFromSpki`), **the two candidate keys of an ES256 signature (`recoverEs256Keys`)**, the shared vectors; and
from the removal piece, the removal nonces (`packages/core/src/links.ts`) and the date rule
(`@hana-id/core/removal-text`). **Missing for piece 6:** `passkey` is not a login method anywhere in the protocol
(`LOGIN_METHODS` is `['google', 'email']`, and `AccountMethod`, `LinkChange` and `GET /v1/app`'s `loginMethods` are
validated against it); the sign-up backup's nonce has no bytes ([To confirm](#to-confirm) 22).

**Piece 5 (`apps/api`) is built in part**, all of it behind `PASSKEYS` (no generated config sets it, so it is off in
every env):

| Built | Not built (and what needs it) |
|---|---|
| `POST /v1/login` takes a passkey proof: verified before the relay, the record read on both RPC providers, the first-time limits, the open-relay slots, the mismatch alarm and the automatic stop (`PASSKEY_VERIFIER_PANICS` filled, D1003), the cache key, migration 0039. **It refuses a `linkJwt` with a proof** | `POST /v1/sessions` with a proof (the split fallback: piece 6 never uses it, below) |
| The staff stop commands with `--reason` and the `app_changes` row (PR 299, D1005 d) | `/v1/link`, `/v1/link/cancel`, `/v1/link/unlink` with a passkey proof. **The contract takes one since v7** (option A, D1013: a passkey as the account's side or the actor; the new side stays a token). Needed for a backup added later and for "Remove that sign-in" |
| The removal routes: `POST /v1/link/retire`, `/v1/link/retire/cancel`, `/v1/home/link/retire/cancel`, the notice and code mails, the limits, the cut-off session flag (D1021, D1022) | Home's identity gate and `POST /v1/home/login` with a proof (`hana-home`). Needed for Passport Home |
| The 7-day session's API side (D1008, its own switch, off) | `passkey` in `apps.login_methods` (a rebuild of `apps`) and in `GET /v1/app`. Needed before any window can offer a passkey |
| | The sign-up backup (`linkJwt` on a passkey login): **the contract has no `signup_link`** (`A passkey login can't carry a link`, D1001) |
| | The usage ledger's `first_time` mark, the wallet directory's passkey part, Support IDs and the identity token's `login_methods` for a passkey wallet, the manifest's switch and limits (piece 7) |

**The contract (pieces 2 and 3, and v7) is built and merged into `next`, deployed nowhere.** sandbox-dev runs contract
v5. So today no env can open a passkey session at all, and no wallet made with a passkey exists anywhere. **A passkey
can be a wallet's first sign-in only**: no contract method takes a passkey as the new side of a link, so a passkey can
never be added to a Google or email wallet in this piece, and `hana.linkAccount({method: 'passkey'})` is not offered.

**The pages.** No page makes a WebAuthn call. The sign-in window's chooser (`packages/web/src/auth/login-page.ts`)
says in a comment that no passkey method exists. Passport Home's ways-to-sign-in list already says D1017's six lines
for a wallet made with a passkey (D1023), seen from a Google or email sign-in.

### 6.2 The shape in one paragraph

The passkey prompt runs only in Journear's sign-in window (and in Home and the export window, the same auth origin).
The window builds the challenge itself from the vault's parameters, as it already recomputes the Google nonce, asks
the device, and hands the result to the vault through the login relay, encrypted under the relay key exactly as a
Google token travels. **The vault does the chain work** (which passkey signed, its record on both providers, the
wallet's path) while the window shows "Signing in"; the window closes at the chain step as every sign-in does since
D990, and the wallet then loads quietly (D1009). The partner's page sees what it sees for Google: addresses, the quiet
loading flag, and nothing about the passkey.

### 6.3 The flows, second by second

Times are estimates for a phone or laptop on a good connection [estimate]; the device's own sheet (Face ID, Touch ID,
Windows Hello, a PIN) is the user's time and is shown as such. "Window" is the sign-in window; "card" is D1009's.
The chooser was first written as [question 2](#612-open-questions-for-the-tech-lead)'s recommendation (one passkey
button). **Changed by the Tech Lead on 2026-12-15 (D1083, confirmed and built on `feat/passkey-two-buttons`): two
passkey buttons from the start, "Sign in with a passkey" and "Create a passkey"; the backup screens in D1084's words
(confirmed 2026-12-16). The flows below describe the screens as built (the current state: `architecture.md` "The
sign-in window's passkey step").**

**A. Sign in, a device that has the passkey (the common case).** One click in the window, one device prompt.

| t | Partner page | Window | Vault (in the page) |
|---|---|---|---|
| 0.0 s | The user clicks Sign in; the SDK opens the window in the click (D959) | Opens, says hello | Makes the session key and nonce, sends `hana:auth-params` (`methods` includes `passkey`) |
| ≈ 0.3 s | | The chooser: Google, email, **Sign in with a passkey** (W1) and **Create a passkey** (W6), with "This makes a new, empty wallet." (W7) under them | |
| user | | The click starts `navigator.credentials.get()` at once: the challenge is already built from the parameters. The window says "Use your passkey." (W2) | On the progress signal `passkey` (new), starts its config reads early: the passkey settings and the scope's passkey client, both providers |
| user | | The device's sheet: pick the passkey, Face ID | |
| +0 ms | | The answer comes. DER to raw low-S, the proof built, **relayed at once** (≈ 0.1 s) | Reads the proof from the relay |
| +0.05 s | | "Signing in" | Computes the two candidate keys (RSA: reads the list, at most 20 entries, [To confirm](#to-confirm) 18); reads `get_passkey` for each and `get_identity` for each candidate's `sub`, **all side by side, on both providers** |
| +0.3 s | | | One record found, both providers agree; verifies the proof under it with the core verifier; the path, banners and notices as for Google (D961, D962); a waiting removal is read here |
| +0.35 s | `loginProgress: chain` | Gets `leave`; **closes** | Sends `POST /v1/login` (combined only) |
| +5 to 7 s | Addresses arrive; `walletLoading` ends; "Signed in." is spoken (D1009) | | The MPC's key, decrypted; the session stored |

So the window is gone about 0.3 to 0.5 s after the Face ID [estimate], against 3 to 6 s of Google's pages today.
Nothing after that is on screen unless D1009's card has something to say.

**B. Sign in on a new device, the passkey synced** (iCloud Keychain, Google Password Manager, a password manager)
or used from a phone by the browser's QR code: exactly A. The window holds no saved key, and the vault never needed
one. One difference: a phone used by QR code adds its own seconds to "user".

**C. Sign up, a new passkey.** Two clicks in the window, two device prompts (the second is forced by
[Why two forms](#why-two-forms): the first prompt can't sign a key that doesn't exist yet). Create runs from the
chooser's own **Create a passkey** (D1083), or from "No passkey here?" after a sign-in found none.

| t | Window | Vault |
|---|---|---|
| 0.0 s | The user clicks **Create a passkey** on the chooser; W7 ("This makes a new, empty wallet.") is already on that screen, under both passkey buttons, so it costs no click | |
| or | The user clicks **Sign in with a passkey**; the device finds none for this domain and shows its "no passkey" sheet; the user closes it. The window shows **"No passkey here?"** (W3), "Try again, or create a new one." (W4), buttons **Try again**, **Create a passkey** (W6) with W7, **Use another way** (W5); the user clicks **Create a passkey** | |
| user | `navigator.credentials.create()`: `rp.id` = the auth origin's exact host; a random 32-byte user handle; the name "Journear Passport · 11 Dec 2026, 14:05" (W26); ES256 then RS256; `residentKey: "required"`, `userVerification: "required"`, `attestation: "none"`; **`excludeCredentials` = the passkeys this browser made here before** (below). The device's sheet: save the passkey, Face ID | |
| +0 ms | Reads the id and the key (`getPublicKey()`, `getPublicKeyAlgorithm()`), converts it, saves `cred → {alg, key}` in the auth origin's `localStorage` | Warms its reads for the new `sub` (it is known now): `get_identity`, the client check |
| +0.05 s | **"Passkey created"** (W9), "Confirm once more to finish." (W10), the backup offer (D below), **Continue** (W11) | |
| user | **Continue**: `get()` with the **registering** challenge and `allowCredentials` = the new id. The device's sheet: Face ID | |
| +0 ms | Relays the proof | Verifies (no record read: a registering proof carries its key), checks the `sub` has no wallet, no link and no account in this scope |
| +0.2 s | Gets `leave`; closes | `POST /v1/login`; the contract records the passkey and opens the wallet |
| +5 to 7 s | | The wallet is ready (quiet, D1009) |

A browser that already made a passkey here (it saved the id) can't make a second one: `excludeCredentials` makes the
browser refuse with `InvalidStateError`, and the window says "This device already has a passkey here. Use it to sign
in." (W8), with **Sign in with a passkey** (W1) and **Use another way** (W5). That is the cheapest guard against threat 18 (a second,
empty wallet by mistake) that exists, and it needs nothing from the chain.

**D. The optional backup at sign-up.** The decided design (D966 decision 6) is the backup inside the sign-up
transaction, active at once, no third prompt. **It needs `signup_link`** ([question
1](#612-open-questions-for-the-tech-lead)), which contract v7 has (D1030); the vault reads the v7 mark on both
providers before offering it. So:

- **When `signup_link` exists** (the recommended order; built, gated on the v7 mark): between Create and Continue
  the window shows "Add a backup?" (W12 as a question, D1084), "If you lose this passkey, you lose this wallet.
  Nobody can get it back." (W13; W14 for a passkey that stays on its device: the authenticator's BE flag is 0),
  **Add email as backup** and **Not now** (W15). Email only, as built (D1038 item 11): the existing code step with a
  new code purpose, for the backup nonce. (Google, first designed here as the existing redirect back to the window,
  is not offered at sign-up.) Then **Continue** signs the sign-up; the backup's token
  rides as `linkJwt`, covered by the session key's signature. "Backup added." (W17) shows before Continue. Cost: the
  backup's own seconds, no extra passkey prompt.
- **On a contract without it:** the sign-up screen has no backup step at all (L gives the page a mark to read from the
  chain, so the same page gains the step the day the contract has it). The backup is offered afterwards (E).

**E. A backup added later** (built on `link_identity` with the passkey as the account's side, which v7 has). At a
passkey sign-in whose wallet has no active or waiting backup, the vault sends `leave` as usual with the offer as one
of its banners (D990: the window stays for a banner, and from `leave` on closing it is never a cancel), and the window
shows "Add a backup?" (W12 as a question, D1084) under the box "Your wallet in {App} at {address}", W13 (W14 for a
passkey only on this device), **Add Google as backup**, **Add email as backup** (when the app has email), **Not now**
(W15) and, from the second time, **Don't ask again** (W16). After a tap on **Add Google as backup** or **Add email
as backup** the offer stays, its buttons off, with "Adding your backup…" (D1090: a polite status line) until the
vault's word brings the next screen, or the error. When it ends with nothing added and the wallet may still have no
backup (the vault's `done` with `noBackup`: a signing call waits or the account couldn't be read; no proof for the
method chosen; the window's time limit), the finish says "Backup not added. Try again next time you sign in." and the
offer isn't counted as shown, so it comes back at the next sign-in; a backup that came some other way gets the plain
finish (D1090). It is shown at most once every 7 days per browser ([question 6](#612-open-questions-for-the-tech-lead)),
never on the sign-up's own run, and never when the partner's page is waiting on a signing call. Taking it: the
Google or email step for the `link_new` nonce, then one more passkey prompt for `link_account` ("Now confirm with your passkey." (W35), a click on
**Continue**), then `POST /v1/link`; "Backup added. It works from 12 December." (W18; the wait is the contract's
`change_delay_ms`: 24 hours in production, 60 s on sandbox-dev). The vault sent the sign-in at `leave`, so the
backup screens never hold the wallet back, only the window. Passport Home's "Ways to sign in" offers the same,
for every scope at once.

**F. A passkey the browser cannot offer.**

| Case | What the window does |
|---|---|
| No WebAuthn at all (`PublicKeyCredential` missing: many in-app browsers, old browsers) | The passkey button is not drawn; one muted line under the others: "Passkeys don't work in this browser." (W23). An app whose only method is a passkey ([question 7](#612-open-questions-for-the-tech-lead)) shows that line with "Open this app in Safari or Chrome." (W24) |
| The device has no passkey for the domain | The device's own sheet says so; to the page it is the same as a cancel (G) |
| The passkey is on another device | The device's sheet offers the QR code; nothing for the page to do |
| The device can't make one (`NotSupportedError`, or `getPublicKey()` answers nothing) | "This device can't make a passkey. Use another way." (W25), with **Use another way** |
| The page's domain isn't allowed (`SecurityError`: a set-up fault, never the user's) | "Sign-in stopped" with W25's second sentence; the error's code only in the window's report, no detail |

The window never asks the browser to forget a passkey: there is no Signal API call anywhere, and a test fails on one
in the bundle ([How the contract gets the public key](#how-the-contract-gets-the-public-key)).

**G. Cancel.** Two different things, kept apart:

- **Closing the device's sheet** (or its time running out, or "no passkey") is `NotAllowedError`. The window stays and
  shows "No passkey here?" (C's first row). Nothing was sent; the vault was told only `passkey` (a progress stage).
- **Closing the window** before `leave` cancels the sign-in exactly as today (D347): `login()` rejects with the
  existing code, the session key is dropped, nothing is relayed. After `leave` a close is never a cancel (D990).

**H. Errors.** Each with where it shows. Before `leave` the window shows it; after `leave` D1009's card does.

| What went wrong | Where | Words |
|---|---|---|
| The record isn't on chain (a sign-up that never finished, or providers a few seconds behind), and this browser holds the key | Window | "This passkey isn't ready yet." (W20) and **Continue** (W11): a registering prompt finishes the sign-up |
| The same, and this browser doesn't hold the key | Window | W20 and "Try again in a minute. Just made it on another device? Finish there first." (W21), **Try again**, **Use another way** |
| The two providers disagree about the record or the wallet, or one is down | Window | "Journear couldn't check your passkey. Try again." (W22, the existing Google and email pattern) |
| The proof fails the vault's own check (should not happen) | Window | W22; a `passkey_vault_refused` log line with the refusal code only |
| The passkey was removed from this wallet | Window, before anything is sent | Reused: "Passkey removed on 17 December" or "This passkey no longer works here" (D1017), the decided "move your money" line, **Use another way** |
| Its removal is waiting | Window, before the wallet opens | Reused (D1017, as changed by D1027): "Another sign-in asked to remove the passkey. It stops working on 17 December.", **Keep this passkey**, **Remove that sign-in** (6.5) |
| The API refuses: the app's passkey stop, a limit, the first-time limit, a relay that failed | Card (the window has left) | Reused (D1009): "Sign-in didn't finish." with **Try again**. Try again on a sign-up that never landed meets "not ready yet" with **Continue** (the key is saved), never a second wallet |
| A session cut off by a removal | Card | Reused (D1017): "A sign-in was removed." with **Sign in again** |

### 6.4 Each surface

**The sign-in window** (`packages/web/src/auth`, a new `passkey-page.ts` beside `email-page.ts`, reached from the
chooser without a navigation so no state is lost):

- the chooser gains one button, only when `methods` includes `passkey` **and** the env's build has a passkey domain
  (`HanaEnv.passkey`, below): two locks;
- `create()` and `get()` exactly as in 6.3, every call started from a click in the window; `rp.id` is
  `host(authOrigin)`, never a parent name;
- the challenge is the hash of a preimage the window builds itself from the vault's parameters, after it recomputed
  the session nonce as it does today; **no challenge is ever taken from a message or a server**;
- `localStorage` keeps `cred → {alg, key}` (public values only) for the "not ready yet" retry, the
  `excludeCredentials` list (at most 20, newest first) and nothing else; losing it costs only that retry;
- the proof goes to the vault through the login relay under the relay key, as the Google token does;
- new progress stage `passkey` on `hana:auth-progress` (the vault deploys before the pages, so it learns the stage
  first);
- the backup screens (D, E; on E's offer at `leave`, a tap on Add Google or Add email keeps the offer with its buttons
  off and "Adding your backup…" in a polite status line until the vault's next word; nothing added, "Backup not
  added. Try again next time you sign in." and the offer back at the next sign-in, D1090), the removal screens
  (6.5), the export window's passkey sign-in (one prompt, `maxUses` 1, as for Google), and the error screens of 6.3 H.

**The vault** (`packages/web/src/vault`; it never calls WebAuthn, and its frame is given `publickey-credentials-get=()`
and `-create=()`):

- reads the proof, finds the key as [How the contract gets the public key](#how-the-contract-gets-the-public-key) says,
  reads the record and the identity for each candidate side by side on both RPC providers, and refuses on any
  disagreement (D962's rule);
- verifies with `verifyPasskeyProofFor` (the allowed pairs from `get_passkey_config`, the record from the chain, the
  server-corrected clock), computes `sub`, and runs today's path rules (`loginPath`, `isOwnLoginPath`) with provider
  `passkey`;
- **always the combined login** (`/v1/login`), never the split fallback, whatever `loginFlow` says: `/v1/sessions`
  takes tokens only;
- re-sync after an unknown outcome as today (`recoverExisting`): the session key signed the proof's hash, so a session
  found under it was opened with this proof;
- reads `get_identity`'s `retirement` on both providers before `leave`, so a waiting or done removal is shown before
  the wallet opens;
- `hana_account`, `linkChanged`, `loginProgress: passkey` and the account's `passkeyRemoval` go only to an SDK of
  `PASSKEY_SDK_MIN` (0.8.0) or later ([question 3](#612-open-questions-for-the-tech-lead)).

**The SDK** (`packages/web`, `packages/react`; release 0.8.0). What partners see:

| New | Old SDKs (0.7.0 and earlier) |
|---|---|
| `hana.login({ method: 'passkey' })` opens the window on its passkey step (it still needs the click in the window) | The vault drops `passkey` from the window's methods for them, so their users never see it and no passkey wallet ever meets an old SDK (question 3). Nothing else changes for them |
| `'passkey'` among `AccountMethod.provider` and `LinkChange.provider` (`hana.account()`, `linkChanged`) | Not sent |
| `loginProgress` stage `passkey` (while the device's sheet is up) | An older SDK drops unknown stages already |
| `hana.account()` gains `passkeyRemoval: { effectiveAt, requestedByKind, inForce, final } \| null` (the removal design, section 6) | Not sent: an older SDK refuses an account answer with an extra key |
| No new error code. The window handles every passkey failure itself; `login()` settles as today | |

The identity token's `login_methods` claim gains `passkey` for such a wallet; partner backends that list the values
they accept must add it. Release notes say so (the API's part is piece 5's, not this piece's).

**Passport Home** (`packages/web/src/auth/home-*.ts`): "Sign in with a passkey" (W1, D1083; no Create) on Home's sign-in (an ordinary proof,
`aud` `hana-home`, Home's nonce); the apps where this passkey has a wallet, found by reading the chain per app that
accepts passkeys ([question 5](#612-open-questions-for-the-tech-lead)); for each, D1023's lines and, where a removal
waits, **Keep this passkey**: one passkey prompt per scope, an ordinary proof with `aud` `passkey:<scope_id>` and the
`cancel-retire-root` nonce, sent to `POST /v1/home/link/retire/cancel` (built). Home builds a `retire-root` nonce
only for a backup's "Remove this passkey" (D1042, 2026-12-11; before it, never). Opening a wallet and exporting a key from Home are a passkey prompt each, through the exit client.

**The notices.** No new mail.

- **The member's notice (D961) for a Google or email backup of a passkey wallet** names the other sign-in by its
  kind, "a passkey" (W34), in D961's existing sentences ("Since 12 December, a passkey opens the same wallet as this
  email address. …"). **A fix this piece must make:** `memberWords` in `packages/web/src/auth/email-page.ts` maps every
  root that is not Google to "an email address", so today such a backup would be told the wrong kind. No such wallet
  exists yet, so no one has seen it. The same holds for `providerName` in that file (the banner and the "Sign in with
  the … that opens this wallet" step).
- **A passkey can't be a member** (6.1), so the notice is never shown "to" a passkey.
- **A passkey root** sees today's banner, reused: "A sign-in method was added: Google on 12 December." with its
  buttons (D259, D875), in the window before `leave` (the window stays for it, as for Google).
- **The removal's notices** are D1017's and D1021's, shown as 6.5 says.

### 6.5 Removing a passkey, the window's part

What D1023 left out because no page signed in with a passkey:

- **The passkey holder's screens:** the waiting notice before the wallet opens (reused D1017 lines), **Keep this
  passkey** (one more prompt, `cancel-retire-root`, `POST /v1/link/retire/cancel`), then "Removal stopped" and "The passkey still works." (E of section 6's 2026-12-11 table);
  **Remove that sign-in** (one more prompt, `unlink_identity`'s `link_change` nonce, `POST /v1/link/unlink`, which must
  first take a passkey proof: P5-b in 6.11), then "Sign-in removed." (W28) and the decided backup line (D1017 S2).
- **A backup's own request** (from a Google or email sign-in of the wallet; where it starts is [question
  9](#612-open-questions-for-the-tech-lead)): the title "Remove this passkey", "Takes 7 days. You can stop it until then." and the decided
  "move your money" line (all reused, D1017), the button **Start removal** (A; Home's row button is "Remove this passkey"), then "Removal started" with "This
  passkey stops working on 17 December." (D). A backup that asked sees at its next sign-ins "You asked to remove this passkey.
  It stops working on 17 December." (F) with **Keep this passkey**. Failures: G to O of that table.
- **After the removal:** the refused passkey's screen (6.3 H); "A sign-in was removed." on the card.

The dates follow `@hana-id/core/removal-text` (UTC, D1023) everywhere.

### 6.6 The quiet sign-in and the speed rule

- **The window closes at the chain step, as every sign-in's does** (D990), and nothing shows after that (D1009). A
  passkey sign-in has fewer steps before that point than Google's: no redirect, no Google page, one device sheet.
- **One network wait between the Face ID and the window closing:** the vault's reads of the record and the wallet, on
  both providers, all started together ([question 4](#612-open-questions-for-the-tech-lead)). The config reads start
  earlier, when the window says `passkey`. For a sign-up there is no record read at all, and the identity reads start
  while the user is still at the second prompt.
- **What can hold the window**, and only when there is a reason: a notice before the wallet opens (a banner, a
  waiting removal), the backup offer (at most weekly), "not ready yet". Each is a choice the user makes, never a wait.
- **Never block the partner's page:** the SDK's `walletLoading`, `walletReady()` and a signing call that waits for the
  wallet (D1009 pieces 2 and 4) work unchanged; the passkey is gone from the picture by then.
- **Measured** with the existing marks (`hana-early:window-left`, `hana-early:wallet-ready`, `lastLogin.timings`) and
  two new ones, `passkeyPrompt` (from the click to the device's answer) and `passkeyCheck` (from the answer to
  `leave`). Target [estimate]: `passkeyCheck` under 0.5 s at the median and 1 s at the 95th percentile on sandbox-dev.

### 6.7 Security

**Already enforced, and the web relies on it but does not repeat it as the only check:**

| Property | Enforced by |
|---|---|
| The passkey domain and the page's exact web address; UP and UV; `crossOrigin` false; the challenge's form | The contract (`webauthn.rs`); the API and the vault check the same first |
| The proof names one identity: a registering proof signs its own key and id; an ordinary one is checked against the record | The contract; the vault's check |
| A session opens only with the proof its vault chose (the session key signs the proof's hash) | The contract (counter 1 and 0 payloads) |
| The app: `("passkey", "passkey:<scope>")` must be a client of the scope; Home only through `hana-home`, only where a wallet exists | The contract (`session_scope`, `exit_scope`, D1001) |
| Removal rules, the cut-off of sessions, "a wallet must keep one sign-in" | The contract (v7, D1013) |
| Limits, the stop, verification before paying for a relay, "Home's request is only ever a backup's own" (D1042; before it "Home may cancel, not ask") | The API (D972, D1003, D1021, D1042) |

**What the web must add** (each with a test):

1. **The window signs only challenges it built**, from parameters it authenticated and a nonce it recomputed; never
   a value from a message, a URL or a server.
2. **WebAuthn only in Journear's top-level auth pages**: `Permissions-Policy: publickey-credentials-get=(self),
   publickey-credentials-create=(self)` on them, `()` on the vault; the window refuses to run framed (it already does).
3. **No Signal API, and no path from a network answer to forgetting a passkey.**
4. **`userVerification: "required"`, `residentKey: "required"`, `attestation: "none"`, `rp.id` the exact host**,
   pinned in tests.
5. **The vault trusts no single provider**: record, identity and removal read on both, any disagreement refuses.
6. **Nothing secret in the browser's storage:** the saved values are a passkey's id and public key. The user handle is
   random and the passkey's name holds no email or name.
7. **Logs and errors** never carry a proof, a `cred`, a key, a `sub` or a path; refusal codes only.
8. **The partner's page learns nothing new about the person:** `passkey` as a kind, never an id or a key.
9. **A notice that must come before the wallet opens comes before `leave`** (a waiting removal, a banner, the
   member's notice naming "a passkey"), read from the chain, not from the API's memory.
10. **Home's page builds a `retire-root` nonce only for a backup's own request** ("Remove this passkey", after the
    confirmation, for the identity Home is signed in with; D1042, 2026-12-11, which replaced "never builds one". The
    rule the contract can't keep, removal design section 6).

### 6.8 What stays off, and how it is switched on per env

Five independent switches; all are off today, and a passkey button appears only when all are on:

| Switch | Where | Today |
|---|---|---|
| The contract: layout v7 deployed, the env's `(rp_id, origin)` pair added (`admin <env> passkey:origins`, waits the governance delay) | Chain | v5 everywhere |
| `PASSKEYS = "on"` | The API Worker | Set by nothing |
| The web build's passkey domain, `HanaEnv.passkey = { rpId }`, from the manifest's `passkey` block (absent: the passkey code is never reached) | The pages and vault build | No such field; proposed for P5-a (the manifest's switch only; the limits stay piece 7) |
| The app: `("passkey", "passkey:<scope>")` added to its scope (`AddClient`, waits `change_delay_ms`) and `passkey` in its `login_methods` | Chain and the API's D1 | Neither |
| The page's SDK is 0.8.0 or later | The partner | 0.7.0 is the newest sent; 0.8.0 prepared on `release/sdk-0.8.0` (D1050), not tagged |

**Order on sandbox-dev** (people's steps marked): the v7 governed upgrade (the Tech Lead and the council); its
removal wait set to 10 minutes (owner call, decided D1005 question 9); the pair added; one staff test app
(`pk_test_`) switched on by staff; the demo on SDK 0.8.0. Partners only after the questions below are answered, the
sign-up backup exists (the security review's condition on PR 292: "the backup must exist before `PASSKEYS` goes on
for anyone but staff"), the screens are approved and piece 7's console switch exists. Every wallet made on
sandbox-dev's `workers.dev` domain stops working when testnet moves to `passport-staging.hanawallet.io` (D966
decision 10); the test app says so in its own text.

### 6.9 Tests

**Unit (vitest):**

- window: the options of `create()` and `get()`; the challenge equals the vectors' for given parameters; a parameter
  changed in transit makes the window stop; every `DOMException` name to its screen; the saved values and their cap;
  `excludeCredentials`; the two locks on the button; no `signalUnknownCredential` (or any `signal*`) in the built
  bundle; the member's notice and the banner for a wallet whose root is a passkey say "a passkey", never "an email
  address";
- vault: candidates and record reads with fixtures (a real signature from each family once captured, the rare
  four-candidate case, an RSA list with other entries before and after); providers that disagree; "no record" with
  and without the key saved; a removal waiting, in force, recorded; split never used; the SDK gate for every message
  that names a provider; the re-sync after an unknown outcome;
- SDK: `method: 'passkey'` accepted by 0.8.0 and refused by the request check of older ones; the new types;
- API (in P5-b, P5-c): each link route and Home's routes with a passkey proof, refusals, limits, and `hana-home` never
  passing a link route.

**End to end (Playwright, Chromium, the DevTools virtual authenticator: `WebAuthn.addVirtualAuthenticator` with
`ctap2`, `internal`, resident keys and user verification):** the e2e chain mock gains `get_passkey_config`,
`get_passkey`, `get_rsa_passkeys` and a session open that checks a proof with the core verifier. Specs: sign up;
sign in; a second browser context with the credential copied in (`WebAuthn.addCredential`) as the new device; cancel
at the sheet (`isUserVerified: false`, or presence off) and cancel by closing the window; "not ready yet" with and
without the saved key; a second Create refused by `excludeCredentials`; a backup added later; the removal screens
(Keep, Remove that sign-in, a backup's request); Home's sign-in and cancel; export; the quiet sign-in's marks with a
passkey; **an SDK 0.7.0 page against the same app** (no passkey button, everything else as before). WebKit and
Firefox run the same specs with Playwright's own fake authenticator if [To confirm](#to-confirm) 8 says it works,
else they run the no-WebAuthn path only.

**Only by hand, on real devices** (the device round, piece 8): iPhone and Mac with iCloud Keychain; Android with
Google Password Manager; Windows Hello (RSA, device-bound: the stronger backup line); a security key with a PIN;
1Password and Bitwarden; a phone used by QR code from a laptop; whether Safari needs the **Continue** click (To
confirm 5) and clears the saved key after a week (13); `getPublicKey()` on Firefox and Windows Hello (23); DER forms
(24); in-app browsers (14); a screen reader through the window's passkey screens; the times of 6.6 on a mid-range
Android phone.

### 6.10 Not in this piece

A passkey added to a Google or email wallet, or as a member (no contract method); a second passkey in a wallet; the
bot check (before mainnet); the console's switch, the manifest's limits and the watchdog's pins (piece 7); starting
the device's sheet without a click (question 8); WebAuthn's newer "immediate" mode, which would tell "no passkey"
from a cancel without a sheet (not in browsers yet [to confirm]).

**Address impact: none.** Nothing here reads or changes a derivation input. The identity rule is frozen from the
first real passkey wallet ([What changes where](#what-changes-where)), and this piece is what makes one possible:
switching it on for partners does that; staff testing on sandbox-dev's throwaway passkey domain does not.

### 6.11 The PR split, in dependency order

Days are working days of build and review [estimate].

**First, from piece 5 (the API) and the links piece; they can start now, beside each other:**

| # | PR | Needs | Days |
|---|---|---|---|
| P5-a | `passkey` as a login method: the `apps` rebuild with `passkey` in `login_methods`, `GET /v1/app` lists it (only with `PASSKEYS` on and the scope's client in force), the core protocol's `LOGIN_METHODS` and parsers (the vault accepts first: it deploys before the API sends it), the manifest's `passkey` block that sets `PASSKEYS` and `HanaEnv.passkey` | nothing | 2 |
| P5-b | `/v1/link`, `/v1/link/cancel`, `/v1/link/unlink` take an ordinary passkey proof as the account's side or the actor, with the passkey brakes (as `retire.ts` does) | nothing | 2–3 |
| P5-c | Home's identity gate and `POST /v1/home/login` take a passkey proof (`hana-home`) | nothing | 2–3 |
| L | The sign-up backup: its nonce's bytes and vectors (To confirm 22), `signup_link` in the contract (a new method, no layout change), `linkJwt` on a passkey login in the API, the email issuer's code purpose and mail | its own design review; a governed upgrade | 6–8 |

**Row L as built (2026-12-11).** The contract part: PR 347, D1030. **The API part: D1034**, branch
`feat/passkey-signup-link-api`. With `PASSKEYS` on, `POST /v1/login` takes a passkey proof with `linkJwt` (a Google or
email token, never with `linkImmediate`), relays `link_jwt` alone, and first refuses what `signup_link` would: links
not open, a passkey that has a wallet, link or account (`not_new_wallet`), a nonce other than this session's and
passkey's `signup_backup` nonce, a backup with a wallet or in an account, a session signature that doesn't cover the
token; with the switch off, every answer is byte for byte as before (`api.md` "The backup chosen at sign-up").
**The email issuer's part: D1034**, same branch: the code purpose `signup_backup` (commitment: the sign-up's session
and the passkey's identity key; the `signup_backup` nonce computed by the issuer) and two mails, in the words the
Tech Lead chose on 2026-12-11:

- *Code mail* (its own purpose, D199): subject "Your code to add this email as a backup in App"; heading "Your code
  to add this email as a backup"; first line "Your code to add this email as a backup in “App”:", then the code; last
  line "Didn’t just sign up with a passkey? Ignore this email."
- *Notice mail* once it is a backup: subject and heading reused (subject "A sign-in method was added in App", heading
  "A sign-in method was added"); "This email and
  a passkey now both open your Journear wallet in “App”."; then "Not you? Someone made a wallet with your email as its
  backup. Change your email password, then sign in to “App” with this email to remove it. Don’t add money to that
  wallet."
- *When:* at minting, as the automatic link's notice is (no new route), only to the address being added.
- *Rendered under the house rules:* subjects carry the app's name without the curly quotes, headings carry no app
  name (D687); the lines above are as rendered.
- *Gate* (the issuer review of PR 352): the API tells the issuer per app `signupBackupOn` (`PASSKEYS` on and the app
  naming `passkey`); the issuer refuses `signup_backup` unless it is true, at `start` and again at `verify`
  (`403 signup_backup_disabled`); a missing field (an older API) is off.

**For 6-4** (the security review of PR 352): the login-CSRF risk D1030 accepted stands, so the sign-in window shows
the backup's email address or Google account to the person before the backup is sent with the sign-up. *(Amended by
D1038, the Tech Lead's decisions of 2026-12-11: the sign-up backup is email only, the typed address being shown;
Google's account chooser counts as showing the account for the later backup.)*

*P5-b as built (2026-12-11, branch `feat/passkey-p5b-links`, not merged, not deployed):* `apps/api/src/links.ts`, with the relay's settling shared with `retire.ts` (`passkey/relay.ts`). `/v1/link`'s `accountJwt` and `/v1/link/cancel`'s and `/unlink`'s `jwt` take the passkey's **ordinary** proof for `passkey:<scope_id>` with the same nonce's 32 bytes a token carries; `newJwt` stays a token. Only with `PASSKEYS` on and a v7 contract (`passkeyLinksOn`, the removal routes' rule); otherwise every route answers exactly as before (the same `400` words; with the switch off nothing more read; tested byte for byte). Refused before any relay: a registering proof, a `hana-home` or another scope's proof, a broken signature, an unknown passkey, a nonce for another action, epoch or salt, and a passkey whose removal is in force (`409 sign_in_removed`). **The app's choice (D1031):** an add (`/v1/link`) needs `passkey` in the app's `login_methods` and is held by the app's stop, as a sign-in (P5-a) and as an email token's add; a cancel or unlink is gated on neither, as email's removal (review L6) and `retire.ts` are not, so a hostile link can be cancelled and a hostile backup removed (6.5's "Remove that sign-in") after a partner turns passkeys off or staff stop them. The open-relay slot: an add's from the app's pool, a cancel's or unlink's from the wallet's own. Every route keeps the address's block, and a contract refusal of the proof is settled as a sign-in's. For 6-4: a later backup from Passport Home has no route yet (Home has no app, and `/v1/link` needs one); for 6-5, "Remove that sign-in" is `/v1/link/unlink` with the passkey's proof, allowed while the removal waits. After the security review of PR 348, `/v1/link/unlink` also judges the holder of the root's power as the contract does once a removal is in force (the oldest active member, `acting_root`) and refuses an unlink that would leave no active member (`last_sign_in`) before a relay.

**Then piece 6:**

| # | PR | Needs | Days |
|---|---|---|---|
| 6-1 | The vault's passkey path: proof intake, finding the key, both-provider reads, verify, path rules, combined only, the removal read before `leave`, the SDK gate; `Permissions-Policy` headers; the no-Signal test | P5-a | 3–4 |
| 6-2 | The sign-in window: chooser, sign in, sign up with Continue, saved keys and `excludeCredentials`, "not ready yet", the no-WebAuthn and error screens, the export window; the e2e chain mock and the Chromium specs | 6-1 | 4–5 |
| 6-3 | SDK 0.8.0, React, the demo's button, release notes; the old-SDK e2e spec | 6-1 (beside 6-2) | 2 |
| 6-4 | Backups: the later backup in the window, Home's "Ways to sign in" add; the member's notice and the banner naming "a passkey" (`memberWords`, `providerName`); the sign-up step when the contract has `signup_link` (it shows the backup's email or Google account before sending it: row L "as built") | 6-2, P5-b; L for the sign-up step | 3 |
| 6-5 | Removal in the window (6.5) | 6-2, P5-b | 2–3 |
| 6-6 | Passport Home with a passkey: sign-in, the wallets from the chain, Keep this passkey per scope, open and export. *(Notes from P5-c, D1032: the Tech Lead decided 2026-12-11 that people who sign in only with a passkey have no name on Passport Home for now, so the page hides the name section for them (the API refuses the writes, `403 passkey_no_name`); a name for passkey-only users may come later. The page gives the API's `409 sign_in_removed` (a scope where the passkey's removal is in force) its own state, security.md's follow-up (2); `GET /v1/home/config` says nothing about passkeys yet: this piece decides what it needs.)* | 6-2, P5-c | 3–4 |

*2026-12-11, 6-1 as built (D1033; branch `feat/passkey-6-1-vault`; `architecture.md` "The vault's passkey sign-in",
`security.md` "Passkey sign-in in the vault"). No contract change; no path or derivation input changes. Where it
differs from the text above, or settles what the text left open:*

- *The window relays the device's raw answer, not a proof (`RelayPasskeyAnswer`: form, credential id, the two
  statements, the DER or RSA signature, and for a registering answer the key it read at creation). The vault builds
  the proof from its own claims (6.3 A said the window builds it): the window can't know an ordinary proof's key id
  on a device without the saved key, and the vault then never takes a claim from the relay. The window builds only the
  challenge, from auth-params' new `passkeyExpiresAtMs` (the vault's corrected clock + 10 min), `scopeId` and the
  session nonce.*
- *A refusal before anything is sent is a follow-up notice, `passkey_check` (`not_ready`, `unchecked` with the
  refusal's code, `removed`, `removal_waiting` with its date), answered in the next slot with another passkey answer
  (try again, or a registering Continue), `{choice: 'keep'}` after a waiting removal (go on; the Keep and Remove
  requests themselves are the window's, 6-5), or `{error}` (the sign-in ends `login_cancelled`). At most three
  notices, so `leave` still fits the channel; then an existing code. 6.3 H's `passkey_vault_refused` log line has no
  home in the vault (it logs nothing): the code rides in the notice for the window's report.*
- *A registering answer whose identity already has its wallet opens that wallet (the contract leaves an existing
  record alone and opens the same path), rather than 6.3 C's "checks the sub has no wallet": the same key is the same
  wallet, and a sign-up retried after its first try landed must open it.*
- *The manifest now refuses the `passkey` block without `rpcFallback` (6.7 item 5: one provider refuses every passkey).*
- *A passkey sign-in's timings have no stage of their own: the port record has no room (`TIMINGS_MAX_KEYS`), so the
  hello → answer residual is `google` and the vault's check is in `verify`. For 6-2: give the passkey its own stage
  label once the record has room (dropping or merging an unused key).*
- *Until 6-2 the window drops `passkey` from `methods` and ignores a follow-up key sent only for a passkey; the vault
  drops that channel when a Google token arrives instead, so a Google sign-in is today's message for message.*
- *A passkey wallet's saved session reopens only for an SDK of 0.8.0 or later in a build with the switch (an older
  page of the same app leaves the record alone); `hana.account()` names a passkey root only to such an SDK;
  `hana_linkAccount` and key export refuse a passkey wallet (6-4, 6-2). `passkeyRemoval` in `hana.account()` is 6-3's.*
- *Left for 6-2 to design: how "Use another way" continues the same sign-in after a `passkey_check` (the token slot is
  spent by then); today the window can only end it (`{error}`) and the page signs in again.*

*2026-12-11, 6-2 as built (D1035; branch `feat/passkey-6-2-window`; `architecture.md` "The sign-in window's passkey
step", `security.md` "Passkey sign-in in the sign-in window"). No contract change; no path or derivation input
changes. Where it differs from the text above, or settles what the text left open:*

- *The step lives in `/login` (`passkey-page.ts`) and reads the vault's notices itself: `passkey_check` screens and
  answers there; `leave` with no banner closes the window; any other notice is handed to `/login/email`'s follow-up
  mode with the notice it already read (a slot is read once). `/login`'s CSP lists the API only with `PASSKEYS=on`.*
- *Timings: 6-1's note is done. `passkeyPrompt` (the device's sheets, the window's) and `passkey` (hello → answer
  residual) are their own stages; a record holds them or Google's and email's, never both, so the limit holds.*
- *`passkey_check` `removed` gains `waitMs` and `recorded`, `removal_waiting` gains `waitMs`, so the window writes
  D1017's dates as D1023 does ("Passkey removed on 17 December" only once recorded, else "This passkey no longer
  works here").*
- *"Use another way" after a `passkey_check` (the Tech Lead's decision, 2026-12-11, D1035 item 8): on W21's screen
  the window answers `{choice: 'other'}` and shows the chooser with Google and email only; the vault drops the passkey
  attempt and reads a Google or email token from a **switch leg** (core `passkeySwitchLeg`: a first slot and a
  follow-up key of its own, derived from the login's follow-up key and the notice slot), checked as a first answer.
  Google's callback and the email step run unchanged on the leg. The removed passkey's screen keeps no button (below).
  Before anything is relayed, W5 goes back to the chooser as 6.3 C says.*
- *`login({method: 'passkey'})` (D1035 item 9; the vault side is 6-3's): the window opens on "Signing in" with W2,
  the W1 button and W5; without WebAuthn, the chooser with W23.*
- *A removed passkey's screen has no button: the window ends the sign-in at once (`{error: 'passkey_removed'}`).
  A waiting removal's screen has **Continue** only (`keep`); **Keep this passkey** and **Remove that sign-in** are
  6-5's.*
- *W8 and W25 are shown whole under "Signing in" (they are one line each); W22 under "Signing in" too.*
- *Each sheet's WebAuthn `timeout` is the time left before `passkeyExpiresAtMs` less 30 s, held to 30 s … 300 s;
  with none left the window stops instead of prompting. Device and check codes appear only on the support line.*
- *The export window's passkey step is **not built**: the vault still refuses key export for a passkey wallet
  (`isOwnLoginPath`), so no one meets it. It needs the export page's own check of the answer (the vault's
  `checkPasskeyAnswer` on its two providers) and a passkey `/v1/login` body: a follow-up PR.* *(Built since: the note
  below.)*
- *The e2e chain mock is the spec's own: `apps/e2e/tests/passkey-window.spec.ts` plays the vault (auth-params, the
  relay, the notices) against PASSKEY_ENV's real `/login` at `localhost`, and checks each answer with the vault's
  `checkPasskeyAnswer` over an in-test chain. After 6-3, `demo-passkey-button.spec.ts` joins `method: 'passkey'` end
  to end (the SDK, the vault's auth-params, the window's passkey step); the whole stack through `/v1/login` with a
  passkey needs a `localhost` vault and API, and is not in the e2e yet.*

*2026-12-11, 6-4 as built (D1038; branch `feat/passkey-6-4-backups`; `architecture.md` "A passkey wallet's backup
added later", `security.md` the same). No contract change; no path or derivation input changes. What it settles:*

- *The later backup (6.3 E) runs on the follow-up channel: `leave` and `done` carry `backup` (the offer; `done` with
  Google's `link_new` nonce and, with email, email's `link_new` commitment); the window answers with the new
  sign-in's token; the vault sends `prove` with provider `passkey` (`link_account`: both identity keys, epoch, salt,
  an end time, the credential id); the window asks that credential only, with a challenge it rebuilt; the vault
  checks it (`checkPasskeyAnswer`) and calls `/v1/link` (P5-b). The window lives in `/login/email`, whose
  Permissions-Policy now allows `get` (never `create`).*
- *Offered only to a wallet already opened with no member, after an ordinary proof, never while a signing call waits
  for the sign-in; at most once every 7 days per browser, "Don't ask again" from the second showing (D1028).*
- *W14 (device-bound) is chosen from the BE bit of the sign-in answer's authenticator data.*
- *W18 shows as the heading "Backup added." and the line "It works from <date>.". Refusals show W19 or D881's
  reused lines under W12 with the code for support. W35's screen has Continue only (closing the window ends it).*
- *The member's notice and banners name a passkey as "a passkey" (`memberKindWords`, `providerName`).*
- *Decided by the Tech Lead on 2026-12-11 (D1038): Google's account chooser (`prompt=select_account`, no hint)
  counts as showing the Google account for the later backup; the sign-up backup is email only.*
- *A `/v1/link` with no refusal (`link_in_flight` included) is judged from the chain (both providers, up to three
  reads): added, or `link_unknown` (D1038 item 10).*
- *`link_unknown` shows "We couldn't tell if the backup was added." (the Tech Lead's line, 2026-12-11; D1038 item 12).*
- *The sign-up step (D1038 item 11; the Tech Lead, 2026-12-11), email only, gated on the v7 mark (`get_config` lists
  a positive `retire_delay_ms`) read by the vault on both providers, failing closed; a contract test pins that a v7
  build has `signup_link`. Between Create and Continue: W12, W13/W14, "Continue with email", "Not now"; the email code
  step on `/login/email` (`signup_backup`); "Backup added." (W17) with W10 and Continue; the token rides beside the
  registering answer as `backup` and goes to `/v1/login` as `linkJwt`. A refusal (`passkey_check` `backup_refused`)
  shows the offer again with W19 or its code.*
- ***Not built:** Home's "Ways to sign in" add (6-6 gave Home a passkey sign-in; the add needs a route of its own:
  `/v1/link` and the email issuer need an app).*

*2026-12-11, 6-3 as built (branch `feat/passkey-6-3-sdk`; `integration.md` "Release notes" 0.8.0, sections 3, 4, 10
and 15; `architecture.md` "The vault's passkey sign-in"; `security.md`; the React and demo READMEs). The SDK side of
0.8.0, without the version bump (the release commit moves the version, D1024): until then the SDK names 0.7.0 in its
hello, so the gate keeps every page off the passkey path. No contract change; no path or derivation input changes.
Where it differs from the text above, or settles what the text left open:*

- *`hana.login({method: 'passkey'})`: core's `hana_login` takes `passkey` (`emailHint` only with `email` or no
  method); `hana_linkAccount` still refuses it. The vault refuses it `login_method_unavailable` unless every lock of
  `passkeyOffered` is open (the switch, the app, the SDK), and otherwise sends auth-params with `method: 'passkey'`
  among `methods`. Core now takes `method` in auth-params when it is one of `methods` (passkey included): **6-2's
  window must open on its passkey step for it**; the 6-1 window ignores it, so a Google-and-passkey app goes straight
  to Google until 6-2.*
- *`passkeyRemoval` is `{effectiveAtMs, requestedByKind, inForce, final} | null` (the table's `effectiveAt` renamed to
  the SDK's `…Ms` form, as in `AccountMethod` and `LinkChange`). `requestedByKind` is `passkey` when the passkey
  itself asked, the member's provider when a member asked, and null when the asker is no longer in the wallet;
  `effectiveAtMs` is the in-force time once in force; `final` is in force and recorded. An SDK of 0.8.0 or later
  always gets the key (null for a Google or email wallet); an older one gets `{methods}` exactly. A passkey wallet's
  account is read on both providers (`readPasskeyAccount`), and a disagreement or a provider down is
  `api_unavailable`, never an answer from one provider.*
- *The demo's button says "Sign in with a passkey", like "Sign in with Google" and "Sign in with email" beside it
  (the Tech Lead's choice, D1036; the window's chooser keeps W1), and W2 is its progress line. The "Last login" stats cell shows the time alone for a passkey login (no note). It shows only when the demo's build has the manifest's `passkey` block (none today). For a
  passkey `login_method_unavailable` it shows the SDK's own sentence, since the demo's sentence for that code is
  about email.*
- *The e2e stack has passkeys on (`E2E_ENV.passkey`, `PASSKEYS: 'on'`, the scope's passkey client on the mocked
  chain for apps that list it; the preview and live envs without them). `passkey-old-sdk.spec.ts` shows a page naming
  0.7.0 is offered Google and email only, sent nothing naming a passkey, and refused a passkey by name, against the
  same app where a page naming 0.8.0 is offered one; `demo-passkey-button.spec.ts` covers the demo's button.*

*2026-12-11, 6-5 as built (D1037; branch `feat/passkey-6-5-removal`; `architecture.md` "Removing a passkey in the
sign-in window", `security.md` the same). No contract change; no path or derivation input changes. Where it differs
from 6.5, or settles what it left open:*

- *The holder's Keep this passkey and Remove that sign-in are inside the passkey sign-in, driven by the vault: the
  `removal_waiting` notice carries the change's parts (`change`: identity keys, epoch, salt, the asking member when it
  is an active Google or email sign-in; `self` when the passkey asked), the window signs the `link_change` nonce of
  the clicked action and relays `{removal: {action, passkey}}`, the vault checks, relays and answers with
  `passkey_removal` (done, none, refused, late, unknown). The window never calls the API.*
- *Continue (W11) stays beside Keep and Remove ("decide later"): the holder may sign in without choosing. Close on a
  result goes on signing in (both decided by the Tech Lead on 2026-12-11, D1037); after L ("Too late") the window ends the sign-in. F is shown to the passkey holder too when the passkey
  itself asked (no Remove then).*
- *Remove that sign-in's busy and failure screens reuse D881's words for a sign-in's removal ("Removing the Google
  account", "The Google account wasn't removed", "Nothing changed. The Google account still opens this wallet.",
  the can't-tell lines). H, M and N's advice is D881's ("Close this window, then sign in to <app> again [later] to try
  again." / "… to see them as they are now."), not "the existing Google hint" (the holder signed in with a passkey).
  J and L sit under G's "Removal not stopped"; O's title is "We couldn't check the removal".*
- *An offer only while `passkey_removal` and `leave` still fit the follow-up channel (checks ≤ 3, notices ≤ 4).*
- *After the security review of PR 357: "Remove that sign-in" first shows D881's confirm screen (its title, cost and
  later lines, "Remove it" / "Go back"; not its check line, the check being the passkey prompt); a success is shown
  only once both providers show it (else O); a removed sign-in with another backup left and no notice left signs in
  as Continue does; an outcome for another action ends the sign-in.*
- **Not built in 6-5** *(each needs a piece or a decision):* *(1) a backup's own request (A, B, D): Home's "Remove this
  passkey" opening the window for one scope and `POST /v1/link/retire` "through the app's route" (D1028 question 9)
  needs an app's publishable key, which Home doesn't have; which app's key Home uses is open for the Tech Lead.
  (2) F with Keep this passkey for a backup at its next Google or email sign-in (the vault's Google and email paths,
  no passkey prompt there; the cancel needs that sign-in's token and a code mail for email, D1021's route). (3) The
  card's "A sign-in was removed." with P ("Nothing was moved.") after a session is cut off.*
- **After 6-5 (branch `feat/passkey-6-5-backup-keep`, D1044):** *(3) is built: when the API answers a sign-in
  `409 session_cut_off`, the error keeps its code (`api_unavailable` at the relay, `derive_failed` at the derive),
  says "A sign-in was removed." and carries `data.reason: 'session_cut_off'`; once the window has
  left, the card shows "A sign-in was removed." with **Sign in again** (without P, the Tech Lead's decision of 2026-12-11), which opens
  a fresh sign-in (a new session key). `404 unknown_session` with `sessionKeyInUse` is not read as a removal (a
  revoked session answers the same). (2) is NOT built, and can't be yet: the vault refuses a Google or email sign-in
  that is a member of a passkey's wallet (`pathIdentity`: `root_unsupported`) on every branch, so a backup has no
  sign-in at which to see F, and "the backup opens the wallet throughout" (the removal design) is not true of the
  vault today. Letting a backup's sign-in open a passkey's wallet is a piece of its own, open for the Tech Lead; the
  notice, the vault's proof check and the window's screens written for F are kept unmerged on
  `feat/passkey-6-5-backup-keep-wip`.*
- **After D1045 (branch `feat/passkey-6-5b-backup-keep`, D1048):** *(2) is built. A Google or email backup that signs
  in while its wallet's passkey removal waits sees, after the member's notice and before the wallet opens, F (when it
  asked) or D1017's line 6, with **Keep this passkey** and **Continue**. Keep is a fresh sign-in of the same method
  (Google again, or one more code) over the `link_change` nonce of `cancel-retire-root` with the backup as the actor;
  the vault checks that token, relays `POST /v1/link/retire/cancel` once and says what became of it from the chain on
  both providers (E, G to O; I when the check didn't finish). Close goes on signing in, after L too (a backup still
  opens the wallet). No new words. Not shown for a removal in force; within a minute of its time, Continue only. If
  the NEAR providers don't agree whether a removal waits, the window says so (O's title, Continue only). Once the
  removal is in force, the member's notice reads "A passkey was removed", "On 17 December. Whoever had it may still
  be able to use this wallet's money." (the Tech Lead's words, 2026-12-12), with its advice and buttons unchanged.*

*2026-12-11, 6-6 as built (D1039; branch `feat/passkey-6-6-home`; `architecture.md` "Passport Home with a passkey",
`security.md` "Passport Home with a passkey"). No contract change; no path or derivation input changes. Where it
differs from the text above, or settles what the text left open:*

- *`GET /v1/home/config` gains `passkeySignIn` (only with `PASSKEYS=on`: `true` while `("passkey", "hana-home")` is in
  force). Home shows W1 only with it, a passkey domain in the build and that domain as the auth origin's host; W33
  under it, W23 in its place without WebAuthn. W4 isn't shown on Home.*
- *Home checks its own sign-in proof before using it (the vault's checks: both providers, this env's domain, the auth
  origin's address) and after the sign-in offers only that passkey (`allowCredentials`).*
- *Wallets: every listed scope's `get_identity(scope, "passkey", sub)` on both providers (five at a time); an own,
  opened identity is a wallet; any difference fails the list. No wallets: W32. A removal in force: the wallet shows as
  not openable here, and "Ways to sign in" shows "Passkey removed on <date>" and the money line.*
- *The name row and "What this app gets" are hidden for a passkey (D1032 point 6).*
- *Opening and moving a wallet: the exit route, one prompt, the passkey CKD payload; `409 sign_in_removed` reads
  "This passkey no longer works here".*
- *Keep this passkey: on the passkey's own row while its removal waits; one prompt, one
  `POST /v1/home/link/retire/cancel`; lines C, E, G, J, L, O, and Home's existing reasons for M, N, H. After every
  answer the identity is read again on both providers; a result only where the chain agrees, else O (PR 359 review).*
- *As the viewer, the passkey gets no line sending it to the sign-in window to remove or cancel (the window offers a
  passkey sign-in neither); a waiting sign-in keeps its warning alone.*
- *Not built: the export window's passkey step (still refused by the vault, as 6-2 says).*
- *Remove this passkey, for a backup (2026-12-11, branch `feat/passkey-home-remove`, D1042; not merged, not
  deployed): `POST /v1/home/link/retire` (`handleHomeRetire`, `apps/api/src/retire.ts`) and `home-passkey-remove.ts`.
  The passkey's row offers it to a Google Home sign-in that opens the wallet, on the shared Google client, with no
  removal waiting and the contract's wait read on both providers. Screens: D1017's title, wait and money line with
  D881's Google line, A and "Go back"; D902's sign-in step; B; D with the devices line; F and line 6; G with Home's
  forms of H, I, M, N; L; O. A result only where both providers agree with it. Built after it (D1046): an email Home sign-in's
  request, with D881's "We’ll send one more code to your email address to check it’s you." and Home's code step. Not built: a sentence under the list for where the
  button is offered (the two existing ones are left out there).*
- *The Tech Lead's words (2026-12-11, D1039): the top bar says "Signed in with a passkey"; before moving a wallet out,
  "Confirm with your passkey first."; the signed-out small print starts "Sign in the way you do in those apps." for
  every way Home offers.*

*2026-12-11, a backup opens the passkey wallet, as built (D1045; branch `feat/passkey-backup-signin`;
`architecture.md` and `security.md` "A backup opens the passkey wallet"). The vault's side of "Linking moves nothing: a
backup opens the passkey wallet's existing path" and "A lost passkey", which no piece above had built: until now the
vault refused such a sign-in (`root_unsupported`). No contract change, no API change; no path or derivation input
changes. What it settles:*

- *A Google or email sign-in that is an active member of a passkey wallet opens `{scope}#passkey#{sub}#{key_index}`,
  the path the passkey's own sign-in derives (the contract's `settle` already gave such a session that path). Only
  in a build with the switch and for an SDK of 0.8.0 or later; elsewhere it is refused as before. The gate is not
  the app's list of methods.*
- *A member's rules are unchanged: both NEAR providers must name the same root, the member's notice comes first (it
  names "a passkey"), a waiting backup is `link_pending`. With no channel for the notice, the backup is refused.*
- *Removals are the contract's: a removed backup opens only its own wallet; a removal of the passkey, waiting or in
  force, leaves the backup opening the wallet. The notices of 6.3 F stay 6-5's.*
- *"Key export is a sign-in": a session a backup opened exports through the export window, where that backup signs in
  again and gets the passkey's path. A session the passkey opened gets the passkey step (D1041); one a backup opened never does. Passport Home refuses as before.*
- *The wallet directory (D1047, the Tech Lead): a passkey's wallet has its rows like any other (the vault's wallet
  record writes them, the passkey as the root row); a backup's sign-in adds the backup's row and
  carries the Support ID; Home then treats the backup as a member of that wallet (the lost-passkey table's "the backup
  opens the same wallet").*
- *Not built, for the Tech Lead (D1045's open points): an automatic link into a passkey wallet at sign-in; a waiting
  backup's "Cancel this link" (no chosen wording for a passkey wallet).*
- *2026-12-14, as built (passkey linking piece 5, D1062; branch `feat/passkey-link-piece5`; D1059 answers 8 and 9):
  the "no channel" refusal above is kept unreachable: a manifest with a `passkey` block must have `emailIssuer`
  (`packages/env`). A stolen backup's repeated Keep is accepted and written down (`security.md` "A stolen backup can
  Keep again and again"): with the passkey lost and the other backup stolen, the answer is to move the money.*

*2026-12-14, linking (D1059: the Tech Lead's eleven answers to the linking design; five pieces). Piece 1 as built
(branch `feat/passkey-link-piece1`; `architecture.md` and `security.md` "A passkey wallet's owner cancels or removes
a sign-in from the banner"): "The wallet's own sign-in keeps its banners … a passkey root sees 'a sign-in method was
added' with Cancel or Remove" (Linking and recovery) is now true: the actions are proved by the passkey over the
`link_change` nonce of the button's action, checked by the vault with D1037's `checkRemovalAnswer`, then by the API
(P5-b) and the contract, offered only from the account both NEAR providers agree on; three chosen lines reused, none
new: "Confirm with your passkey first." (Remove's confirm, D1039), "Use your passkey." (W2) and "Wrong passkey."
(D1041); Passport Home's passkey viewer gets
the "sign in to the app … and choose" lines. No contract or API change; no path or derivation input changes. Still to
build, in order: the waiting email backup's Cancel ("A passkey is being linked to this email"), no automatic link
(issuer and API), `hana.linkAccount()` on a passkey wallet, the manifest rule (passkey needs an email issuer) and the
written limits.*

*2026-12-14, linking piece 2 as built (D1063, D1059 answer 7; branch `feat/passkey-link-piece2`; `architecture.md`
login step "`LinkWaiting`", `security.md` "The email that waits to join cancels it itself"): "during the wait their
sign-in is refused and offers Cancel (D864)" (the sign-up backup section) is now true for a passkey wallet's email
backup, the sign-up's or a later one: D864's screen, headed "A passkey is being linked to this email", with "a
passkey" in its body and "that passkey" in its results; only in a build with the switch and on SDK 0.8.0 or later
(elsewhere the plain `link_pending`, as before). The D1045 open point "a waiting backup's Cancel this link" is closed
for email; a waiting Google backup's own Cancel stays a separate decision (D1059 answer 11). No contract, API or
issuer change; no path or derivation input changes.*

*2026-12-14, linking piece 4 as built (D1065, after D1059 answers 3 to 5; branch `feat/passkey-link-piece4`;
`architecture.md` "Linking" step 9, `security.md` "`hana.linkAccount()` on a passkey wallet"): `hana.linkAccount()`
works on a passkey wallet and asks for the passkey. Same call and answer, the 24 h wait, 6-4's screens from a first
"Add a backup" screen, no new words; the passkey step is 6-4's own (`passkeyLinkStep`, shared, 6-4 unchanged). Only
the passkey proves an add (the API also refuses a backup's token there, `passkey_required`); no add while the
passkey's removal waits or is in force (vault, and the API's `409 removal_waiting`). After a refusal the window
shows, the page is answered once the window has gone (the SDK closes it on a rejection). No contract change; no path
or derivation input changes; no SDK protocol change.*

*2026-12-11, the export window's passkey step as built (D1041; branch `feat/passkey-export`; `architecture.md` "Key
export", `security.md` "Key export of a passkey's wallet"). No contract or API change; no path or derivation input
changes. Where it settles what the text above left open:*

- *The prompt runs in the export window itself, as 6.2 says and as Home's move does (piece 6-6, PR 359), not in a child sign-in
  window (6.4's list put it under the sign-in window's step): no relay and no notices; `/login` in export mode still
  offers no passkey.*
- *The vault's `hana:export-context` gains `passkeySub` (public: the path's 64 hex characters), only for a passkey's
  wallet, in a build with a passkey domain and for SDK 0.8.0 or later. The window uses a checked proof only when it
  is of that passkey.*
- *The challenge is built from the export window's own one-use session (its key, end, salt, `max_uses` 1), for
  `passkey:<scope>`, with a 10 minute end; the answer is checked with the vault's `checkPasskeyAnswer` on both
  providers before `POST /v1/login`, whose session signature covers the proof (the passkey CKD payload).*
- *A removal in force sends nothing and shows the sign-in window's screen for it; a waiting one shows D1017's line 6
  with **Continue** (W11) before the key is fetched, and the key then held is erased at the removal's time at the
  latest. Only the wallet's own passkey's removal is shown: another passkey's reads "Wrong passkey.".*
- *Words: "Confirm with your passkey first." (the Tech Lead's line for Home's move, 2026-12-11, piece 6-6) under the window's own "Sign in again to continue"; W2, W11,
  W20, W22, W23 and D1017's lines 6 to 8. Another passkey than the wallet's reads "Wrong passkey." (the
  Tech Lead's choice, 2026-12-11); the device refusing the page's domain keeps the window's existing "The export
  could not start.".*
- *Left open for 6-4: a backup's export of a passkey wallet (this window would ask a backup's session for the
  passkey).*

**Piece 6 is 17 to 21 days, not this spec's 10 to 13:** the old estimate had no removal screens, no Home cancel, no SDK
gate and one backup path. With P5-a to P5-c (6 to 8) running first or beside, and 6-4 to 6-6 side by side, the
elapsed time from start to staff testing on sandbox-dev (after 6-1, 6-2, 6-3 and the v7 upgrade) is about 10 to 12
working days, and to partner-ready (everything above, L included, screens approved) about 18 to 22 [estimate].

### 6.12 Open questions for the Tech Lead

**Answered by the Tech Lead on 2026-12-11 (D1028): questions 1 to 9 all as recommended** (question 10, the wording:
D1027). Also confirmed the same day: the backup at sign-up stays optional, and wallets whose only sign-in is a passkey
are allowed (D964, D966). Question 9 supersedes D1005 question 6 for Home's route (below). The right-hand column is
therefore the decision. **Question 2 was changed by the Tech Lead on 2026-12-15 (D1083): (b), two buttons from the
start; its wording confirmed the same day and built on `feat/passkey-two-buttons`.**

Each with a recommendation. None changes an address.

| # | Question | Recommended |
|---|---|---|
| 1 | **The backup at sign-up.** It needs `signup_link`, which no contract has. (a) Build it (L above: a new contract method, no layout change, a governed upgrade) and ship the sign-up step on it; (b) drop it and rely on the later backup (a third prompt, and the backup works only after 24 hours, so a device-bound passkey lost on day one loses the wallet) | **(a)**, as D966 decided. Staff test on sandbox-dev without it; partners only once it is in. The later backup (E) is built either way |
| 2 | **The chooser: one passkey button or two.** (a) One, **Continue with a passkey**: a returning user gets the prompt at once; a new user meets the device's "no passkey" sheet once, closes it, and then sees **Create a passkey** with "This makes a new, empty wallet."; (b) two buttons, sign in and create (this spec's [Flows](#flows)); (c) one button that opens a small screen with both | **(a).** Fewest steps for the user who comes back, the chooser stays three buttons, and a new wallet can be made only after the device said it had no passkey here, which guards against threat 18 |
| 3 | **Offer passkeys only to pages on SDK 0.8.0 or later?** An older SDK refuses an account answer that names `passkey`, so `hana.account()` would fail for those users | **Yes.** An old SDK page behaves exactly as today; a partner turns passkeys on with 0.8.0 |
| 4 | **The window hands the proof to the vault before any chain read, and the vault reads everything side by side** (both candidates' records and wallets, on both providers: about twice the reads of today's spec, and 0.2 to 0.4 s sooner) | **Yes** |
| 5 | **How Home finds a passkey's wallets.** The wallet directory keeps no passkey row (D972 choice 18) *(corrected 2026-12-11, D1047: it holds a passkey wallet's rows, written by the vault's wallet record; Home still reads the chain for the passkey itself)*. (a) Read the chain for each app in Home's list that accepts passkeys; (b) design a directory row with a hashed key first | **(a)** now (testnet has few apps); (b) only if Home gets slow |
| 6 | **How often the later backup is offered** (it holds the window open for a click) | **At most once every 7 days per browser, never on the sign-up's own run, "Don't ask again" from the second time** |
| 7 | **May an app offer a passkey without Google?** Today every app lists Google | **Not in this piece.** Decide with piece 7's console switch |
| 8 | **Start the device's sheet without a click** when the partner asked for `method: 'passkey'` (Chromium is thought to allow it and Safari not [to confirm]; a refusal for want of a click looks the same as a cancel) | **Not now.** The button always; decide after the device round |
| 9 | **Where a backup asks to remove a lost passkey.** D1005 question 6 decided Home may cancel but not ask, so no page offers it today. (a) Home's passkey row gets **Remove this passkey**, which opens the sign-in window for that one scope; the request goes through the app's route (`/v1/link/retire`) with a fresh Google or email sign-in for that scope, one window per scope, as an app's window could do; (b) a line in the window after a backup's sign-in to such a wallet (gone in a moment when the window closes at the chain step); (c) only through support, by the playbook | **(a).** It is where people look for their sign-ins, and it gives Home no more power than one app's window has. It reads D1005's "Home may not ask" as "Home's route may not ask", so it needs your yes. *(Decided (a) in D1028; replaced on 2026-12-11 by the Tech Lead, D1042: Home's own route, because the app's route needs an app key Home must not borrow.)* |
| 10 | **The wording**: the table below, 35 lines | **The recommended option in each row** |

### 6.13 Every user-facing line this piece needs

Shortest option first in each row. "Reused" lines were chosen before and are not asked again; the number of lines
to choose is at the end. Dates are examples. "Journear Passport" is the product's name as `@hana-id/brand` has it
today (a placeholder, D789).

**Chosen by the Tech Lead on 2026-12-11 (D1027): the recommended option of every row, except W27, W29, W30 and
W31, which the removal flow's set replaces** (section 6, "The removal flow's words": W27 is its E, W29 its A in
the window and "Remove this passkey" on Home's row, W30 its F, W31 its G and the reused failure lines).
**D1083 (2026-12-15, confirmed by the Tech Lead and built on `feat/passkey-two-buttons`): W1 is "Sign in with a
passkey" (window and Home); W6 and W7 are on the chooser too, and on the by-name screen ("Sign in", without W2's line);
W8's button reads W1, with W5. The demo's button is "Use a passkey". D1084 (the same day; confirmed by the Tech Lead
2026-12-16): the three screens that offer a backup (after a passkey sign-in, at sign-up after Create, and
`hana.linkAccount()`'s first screen) read "Add a backup?" (W12 as a question) with the buttons "Add Google as backup"
and "Add email as backup"; the offer after a passkey sign-in has the box "Your wallet in {App}" (not "Signed in to":
it can show at `leave`, before the chain step has finished); W12 stays on the screens after a choice.**

**The lines:**

| # | Where | Options, shortest first | Recommended | Must still tell |
|---|---|---|---|---|
| W1 | Chooser button (window and Home) | "Passkey" · "Use a passkey" · "Continue with a passkey" | "Continue with a passkey" (the same form as "Continue with Google" and "Continue with email") | That it is a way to sign in |
| W2 | Under "Signing in" while the device's sheet is up | "Use your passkey." · "Confirm with your passkey." · "Follow the steps on your device." | "Use your passkey." | Where to look |
| W3 | After a cancel or no passkey, heading | "No passkey?" · "No passkey here?" · "Didn't find your passkey?" | "No passkey here?" | That none was used |
| W4 | Under W3 | "Try again or create one." · "Try again, or create a new one." · "Try again, use your phone, or create a new one." | "Try again, or create a new one." | Both ways forward |
| W5 | Button | "Back" · "Use another way" · "Other ways to sign in" | "Use another way" | That Google and email are still there |
| W6 | Button | "Create one" · "New passkey" · "Create a passkey" | "Create a passkey" | What it does |
| W7 | Beside W6 | "This makes a new wallet." · "This makes a new, empty wallet." · "This makes a new wallet. Have one? Use that passkey instead." | "This makes a new, empty wallet." | New and empty, so not the old one |
| W8 | The device already made a passkey here | "You already have a passkey here." · "This device already has a passkey here. Use it to sign in." | The second | What to do instead |
| W9 | After create, heading | "Passkey saved" · "Passkey created" · "Your passkey is ready" | "Passkey created" | That it worked |
| W10 | Under W9 | "One more step." · "Confirm once more to finish." · "Confirm with your passkey once more to open your wallet." | "Confirm once more to finish." | A second prompt is coming |
| W11 | Button | "Next" · "Continue" · "Finish" | "Continue" | |
| W12 | Backup, heading | "Add a backup" · "Add a backup?" · "Add a second way in" | "Add a backup" | |
| W13 | Backup, body | "Lose this passkey, lose this wallet." · "If you lose this passkey, you lose this wallet. Nobody can get it back." · "If you lose this passkey, nobody can get this wallet back, not even us. Add your email or Google as a second way in." | The second | Loss is for good; nobody can undo it |
| W14 | Backup, body, a passkey that stays on its device | "This passkey is only on this device." · "This passkey is only on this device. Lose the device, lose the wallet." | The second | The device is the risk |
| W15 | Backup, skip | "Skip" · "Not now" · "Skip for now" | "Not now" | It will be asked again |
| W16 | Backup, never ask | "Don't ask again" · "Don't ask again on this device" | "Don't ask again" | |
| W17 | Backup added at sign-up | "Backup added." · "Backup added. It works now." | "Backup added." | |
| W18 | Backup added later | "Works from 12 December." · "Backup added. It works from 12 December." · "Backup added. It can open this wallet from 12 December." | The second | The wait |
| W19 | The backup has a wallet here already | "This Google account already has a wallet here." · "This Google account already has a wallet here. Use another one." (the email form: "This email …", from the existing "This email already has a wallet") | The second | What to do |
| W20 | Record not on chain, heading | "Not ready yet" · "This passkey isn't ready yet." | The second | |
| W21 | Under W20, no saved key | "Try again in a minute." · "Try again in a minute. Just made it on another device? Finish there first." | The second | Where to finish |
| W22 | The chain couldn't be checked | "Couldn't check your passkey. Try again." · "Journear couldn't check your passkey. Try again." | The second (the existing Google and email form) | |
| W23 | No WebAuthn in this browser | "No passkeys here." · "Passkeys don't work in this browser." | The second | |
| W24 | The same, an app with passkeys only | "Open this app in Safari or Chrome." · "Passkeys don't work here. Open this app in Safari or Chrome." | The second | What to do |
| W25 | The device can't make one | "This device can't make a passkey." · "This device can't make a passkey. Use another way." | The second | |
| W26 | The passkey's name in the device's list | "Journear Passport" · "Journear Passport · 11 Dec 2026" · "Journear Passport · 11 Dec 2026, 14:05" | The third (two passkeys can be told apart) | Which service, and when made |
| W27 | Removal kept | "Kept." · "Removal stopped." · "This passkey keeps working." | **Replaced (D1027):** "Removal stopped" + "The passkey still works." (E) | That it worked |
| W28 | The sign-in that asked was removed | "Removed." · "Sign-in removed." | "Sign-in removed." | |
| W29 | A backup asks for a removal, button | "Remove" · "Remove passkey" · "Start removal" | **Replaced (D1027):** "Start removal" (A) in the window; "Remove this passkey" on Home's row | |
| W30 | A backup that asked, at its next sign-in | "You asked to remove this passkey. It stops working on 17 December." · "Removal waiting: this passkey stops working on 17 December." | **Replaced (D1027) by F**, the same words: "You asked to remove this passkey. It stops working on 17 December." | Who asked, the date |
| W31 | A request or a stop that failed | "Didn't work. Try again." · "Nothing changed. Try again." | **Replaced (D1027)** by G and the reused failure lines (H to O) | That nothing happened |
| W32 | Home, a passkey with no wallet yet | "No wallets yet." · "This passkey has no wallets yet." | The second | |
| W33 | Home's sign-in, under W1, for a holder who lost the passkey | "Sign in with your backup." · "Lost this passkey? Sign in with your backup." | The second | |
| W34 | The kind's name inside D961's member notice and the banner, for a passkey | "a passkey" · "a passkey (on a phone or computer)" | "a passkey" | Which kind of sign-in, never which one |
| W35 | Before the passkey's prompt in a later backup | "Confirm with your passkey." · "Now confirm with your passkey." | The second | A prompt follows the Google or email step |

**Reused, already chosen** (not asked again): "Signing in"; "Signed in" and "You can close this window. Your wallet is
loading in the app."; "Sign-in stopped"; "Try again"; "Continue with Google" and "Continue with email" (as the
backup's buttons); "Sign-in didn't finish." with "Try again", and "Sign-in stopped." with "Sign in again" (D1009);
"A sign-in method was added: Google on 12 December." (the existing banner); from D1017: "Remove this passkey",
"Takes 7 days. You can stop it until then.", "Keep this passkey", "Remove that sign-in", "Another sign-in asked to
remove the passkey. It stops working on 17 December." (as changed by D1027), "This passkey no longer works here", "Passkey removed on 17
December", "A sign-in was removed." with "Sign in again", the "move your money" line (S2) and its backup form; from
D1023: "This passkey stops working on 17 December." and the UTC date rule. **22 reused.**

**Chosen 2026-12-11 (D1027):** W1 to W35, 31 as recommended and four replaced by the removal set. The
questions of 6.12 are not answered by this.

## What the Tech Lead and their colleague do

The Tech Lead:

Done on 2026-12-04 (D966): the go-ahead for the toolchain step (decision 1), the answers to all
[14 decisions](#the-decisions-and-their-reasons), the identity rule approved in principle (decision 3), and the
audit variant (Variant 2, decision 2). Still to do:

1. Sends [Appendix A](#appendix-a-dns-hand-over-note) to the colleague who holds `hanawallet.io`'s DNS now
   (decision 10).
2. Approves the identity rule as final when its vectors are written and reviewed (decision 3).
3. Approves every user-facing sentence from screenshots, as for the link notice (D961).
4. Provides or borrows the devices for the rounds by hand (an iPhone, an Android phone, a Windows PC with Hello, a
   security key) and runs them, and the recovery drill, with the build.
5. Asks the audit firm for the follow-up review's price, the price of one audit with passkeys in it, and the start
   date ([above](#two-variants-for-the-audit)).
6. Before mainnet: chooses the name of production's passkey domain, a domain of its own, and sets up how its
   registrar and DNS are held (decision 14); has the bot check in place and fits the billing rule into the price list
   (decision 11).

The colleague: the DNS change in Appendix A, once; after that, tells the Tech Lead before any change to that name,
to the zone's name servers or to its CAA records, and keeps two-step sign-in on the DNS account.

## The decisions and their reasons

**All 14 decided by the Tech Lead on 2026-12-04, each as recommended ("agree to all", D966).** In the order they
were put; the [table at the top](#decisions-answered-2026-12-04-d966) is the short form. The reasons, and the view
not taken where the independent review answered differently from the first draft, are kept.

1. **The contract's SDK and Rust toolchain: raise them now?** Decided (D966), as recommended: yes, to near-sdk 5.29.1
   or later, as a change of its own with every test and gas figure re-run, before any audit freeze. The first draft
   offered a fallback (declaring the host function by hand on the old SDK); the review's answer, adopted, drops it:
   it would leave the audited contract on an old toolchain and the unit tests unable to call the real function. Cost
   to change later: small before the audit's freeze; a re-review after it.
2. **Passkeys inside the first audit, or a follow-up review of the change?** Decided (D966), as recommended: a
   follow-up review (Variant 2). The review said so whatever the start date; this spec kept one exception (the firm
   can't start until after passkeys have finished on testnet), which was part of this recommendation, so "agree to
   all" covers it. Cost to change later: scheduling and
   a second fee, no code.
3. **The identity rule.** The first draft asked for it to be approved as final now. The review's answer, which this
   spec adopted and the Tech Lead accepted (D966): approve it in principle now (hex text, no prefix, the key alone),
   and treat it as **final only once the exact byte forms and both challenge forms are in pinned vectors and
   reviewed**, before the first passkey on any environment partners use. Cost to change later: free until the first
   real passkey wallet; impossible after (every passkey address would move).
4. **The passkey's public key recorded on chain?** Decided (D966), as recommended: yes, **under the passkey's id and
   the key's own fingerprint, written only by a proof that signs the key and the id** (the review's condition and the
   re-check's fix, both adopted). About 0.0015 NEAR per passkey, paid by the contract for relayed sign-ups. The
   alternative, a directory on Journear's server, makes a new device's sign-in depend on that server. Cost to change
   later: adding the record later would need a backfill of every passkey from transaction history.
5. **Reserve 32 bytes in what a passkey signs?** From the Tech Lead's instant sign-in study (2026-12-04): a passkey
   could later vouch for a record of the wallet's addresses, so a new device can show them without an extra prompt.
   Decided (D966), as recommended: yes. Both challenge forms and the proof carry a 32-byte `reserved` field that must
   be all zero in this version ([What the passkey signs](#what-the-passkey-signs)). It costs 32 bytes a proof now.
   Using it later is then a small contract change (the zero check gives way to the new rule) that moves no address
   and leaves the proof's layout, its vectors and every parser as they are; without the field it would be a new proof
   version. A variant, not taken (not recommended before the instant sign-in design exists): let the contract
   accept any value now and only bind it into the signature, which would need no upgrade at all later but puts 32
   unreviewed bytes in every proof today. Cost to change later: adding the field after launch means a second proof
   and challenge version beside the first.
6. **A backup chosen at sign-up: active at once, or after 24 hours like every other link?** The first draft: wait (no
   new rule; one story). The review: at once (an empty wallet has nothing for the wait to protect; no third prompt);
   its re-check judged the design here safe. **Decided (D966), as recommended: at once, in the sign-up transaction
   only** ([A backup chosen at sign-up](#a-backup-chosen-at-sign-up)). What it gives up: the email holder's waiting
   day (the member's notice remains, with no time limit). What it costs: one new contract rule for the passkey review
   to cover. Backups added later keep the 24-hour wait in both answers. Cost to change later: an address-neutral
   contract upgrade.
7. **Removing a lost or copied passkey from its wallet.** (a) In this build, or after launch? Decided (D966), as
   recommended: in this build; without it a passkey-first wallet whose passkey is lost can never have a passkey
   again. Leaving it out saves about 3 to 4 days and some audit surface. (b) For passkey roots only, or for every
   kind? Decided, as recommended: passkey roots only, so nothing changes for Google and email wallets. Cost to change
   later: an address-neutral contract upgrade either way.
8. **How long removing a passkey waits.** Decided (D966), as recommended: **7 days** in production, a setting of its
   own (`retire_delay_ms`), not the link's 24 hours. The wait is the only time in which the passkey's holder can stop
   a removal started from a taken-over backup. The alternative, not taken, was 14 days: safer for a holder who signs
   in rarely, slower for a user replacing a lost passkey (the backup opens the wallet meanwhile). Cost to change
   later: an owner setting within bounds the contract fixes; no upgrade.
9. **RSA passkeys: 2048 bits only, or up to 4096?** Decided (D966), as recommended: 2048 only (the review's
   suggestion): it is what Windows Hello uses [to confirm], and larger keys let free identities burn about four times
   the relayer's gas. Cost to change later: an address-neutral contract upgrade.
10. **Which environment sits on `passport-staging.hanawallet.io`?** Decided (D966), as recommended: build on
    sandbox-dev with a throwaway passkey domain; make the staging domain the testnet environment's `authOrigin` when
    testnet moves to Custom Domains; send Appendix A now, since the DNS change takes other people's time. Not taken:
    a new staging environment; and, not recommended: only the passkey step on that domain, with the rest of the
    sign-in window elsewhere (two addresses in one sign-in, and unlike production). Cost to change later: testnet
    users make new passkeys; Google redirect addresses are re-registered.
11. **Sign-ups that cost nothing** ([Abuse](#abuse-identities-that-cost-nothing)). Three parts. (a) Limits that count
    attempts, with alarms: in the build. (b) First-time passkey sign-ups not billed to partners until the identity
    returns on a second day or has a backup: yes; a commercial rule. (c) A bot check on "Create a passkey": before
    mainnet, not for the first testnet build. All three decided (D966), as recommended. Cost to change later: API and
    pages only.
12. **Passkey sign-in inside a native Android app** (the `android:apk-key-hash:` origin). Decided (D966), as
    recommended: refused for now, as designed; the native-apps plan signs in through the system browser and isn't
    affected. Cost to change later: a contract upgrade and its review.
13. **A passkey confirmation before key exports and large approvals** (D964's open point)? Decided (D966), as
    recommended: not in this build. An export already does a fresh sign-in, which for a passkey user is the passkey.
    A confirmation checked only by Journear's pages is not a security boundary (the contract is public; the pages can
    be bypassed), so it must be worded as a confirmation, never as protection. If wanted later for Google and email
    users, it needs a linked passkey and its own challenge string. Cost to change later: none; pages only.
14. **Production's passkey domain** (left open on purpose, D964 item 7). Decided (D966), as recommended: **a
    registrable domain of its own**, bought for this and used for nothing else, on a long-established generic
    top-level domain, held like the contract's owner keys; the production auth origin's exact host. Not a name inside
    a zone other things share, and not `.io` ([Domains and pages](#domains-and-pages)). The name itself is still to
    choose: before the mainnet contract is configured, not before the audit. Cost to change later: it can't be
    changed once a real passkey exists.

## To confirm

Each is checked before or during the piece named; none changes the design's shape.

| # | What | When |
|---|---|---|
| 1 | `p256_verify` behaves in a sandbox as documented: 64-byte `r‖s`, a 32-byte prehash it doesn't hash, a 33-byte compressed key, false for a bad point, an abort on a wrong length; what it does with an X at or above the field prime (the contract refuses it first either way). **Answered 2026-12-09 (piece 2; near-sandbox 2.13.4; `contracts/integration-tests/tests/webauthn.rs`, which prints each case):** as documented for the signature, the key and the prehash; `false` for a key with no point and **`false` for an X equal to or above the field prime** (not reduced, no abort); both twins of a signature accepted; an abort ("invalid signature length", "invalid public key length") for a signature that is not 64 bytes or a key that is not 33, an uncompressed 65-byte key included. **One thing is not as written: a digest of another length is no abort.** A shorter one, the empty one included, answers `false`; of a longer one the host reads the first 32 bytes (a valid digest followed by one more byte verified). The contract always passes exactly 32 bytes through the SDK's fixed-size argument, so nothing depends on it; it is recorded because the documentation says otherwise. Piece 1 had not built this test | Piece 1; done in piece 2 |
| 2 | Whether the unit-test VM of the chosen near-sdk implements `p256_verify`, and what the SDK and Rust upgrade changes in the wasm's size and every measured gas figure. **Answered:** the second half by the toolchain step (`contract-interface.md` "Gas and size after the toolchain step"); the first on 2026-12-09: near-sdk 5.30.2's unit-test VM implements `p256_verify` and charges its gas (about 1.4 TGas a check, the same as the sandbox), so the contract's unit tests verify real signatures, Wycheproof included. A unit test that verifies thousands of proofs has to start a new mocked chain now and then, because the mock stops at 300 TGas | Piece 1; done |
| 3 | Gas of each passkey call, the worst case included; storage per record; wasm size. *(2026-12-09: the verification alone is measured, with budgets held by a sandbox test: [Gas, storage and size](#gas-storage-and-size). The calls, the storage and the size are still piece 3's.)* *(2026-12-09, piece 3: **answered**, measured in the sandbox with budgets: [Gas, storage and size](#gas-storage-and-size). The sign-up backup's cost waits for it to be built.)* | Piece 3, sandbox |
| 4 | The browser's statement as real browsers and password-manager extensions write it (field order, `crossOrigin` present), and whether all of them use the standard's one fixed form | Pieces 2 and 8, real devices |
| 5 | Whether Safari allows a second passkey prompt without a new click (only to know whether **Continue** could ever be dropped; the design doesn't depend on it) | Piece 8 |
| 6 | Cross-origin frame support per browser (it only matters as a thing to keep switched off) | Piece 6 |
| 7 | Windows Hello's RSA key size and exponent (expected 2048 bits, 65537); Apple's and Google's providers being ES256 only | Piece 8; if Windows Hello's keys are not 2048 bits, decision 9 goes back to the Tech Lead |
| 8 | Playwright: `context.credentials` on WebKit and Firefox; RS256 credentials in the Chromium virtual authenticator | Piece 8 |
| 9 | The auth page Worker has no binding to another Worker (it matters only for Appendix A's option 1a) | Before the DNS note is acted on |
| 10 | Cloudflare roles available to an invited member on a free plan; that Custom Domains carry no charge; **whether Cloudflare for SaaS asks for a payment card on the free plan** (its 100 included hostnames are confirmed) | The same |
| 11 | The audit firm's start date and its price for a follow-up review of the change | Now |
| 12 | Which protocol version switched `p256_verify` on (the function's presence on both networks is measured) | Piece 1; documentation only |
| 13 | Safari clearing a site's storage after a week without a visit, and what that means for the saved key (only the "sign-up never finished" retry depends on it) | Piece 6 |
| 14 | Which in-app browsers support passkeys | Piece 8 |
| 15 | Cloudflare Turnstile's price at our volume | Before decision 11(c) |
| 16 | The argument that a signature which names its own key can't be moved to another key, checked by the auditors | The audit |
| 17 | The status of the `.io` top-level domain | Before decision 14 |
| 18 | How many entries of the RSA list a device reads before it gives up | Piece 6 |
| 19 | The later use of the `reserved` field (the instant sign-in study), designed and reviewed before the zero check is ever relaxed | Its own design |
| 20 | When testnet moves to company accounts: the rounds by hand on the staging domain, the recovery drill and piece 9 need the staging domain, which decision 10 ties to that move. The build and all other testing run on sandbox-dev's current address; passkeys made there stop working after the move | Before the rounds by hand (piece 8) |
| 21 | Whether `add_updater_key`, `delete_updater_key` and `new` should accept only ed25519 keys. Since the toolchain step (near-sdk 5.30.2, D966 item 1) near-sdk's `PublicKey` also parses `ml-dsa-65:` keys (1,952 bytes); these three owner-only methods are the only way one reaches the contract. A stored one would also stop a rollback to a pre-step build, which can't read it (the rollback fails and changes nothing). Not changed in the toolchain step, which changes no source | Piece 1, with the passkey contract change |
| 22 | The exact bytes of two things this spec names only in words: "the passkey's identity key" in the sign-up backup's nonce, and the action string of a removal's `link_change` nonce with the way it names a passkey party. Each defined byte for byte, with a shared vector, and the purposes of an ordinary proof checked against [Why two forms](#why-two-forms) (session-bound, or a nonce that commits to the identity key) *(2026-12-09, piece 3: **still open, and it now blocks**: piece 3 built no link with a passkey party, no sign-up backup and no removal because these bytes are not defined; every link method refuses a passkey proof. [Notes from the build of piece 3](#notes-from-the-build-of-piece-3).)* *(2026-12-10: **the removal's half is answered** in [its design](#removing-a-passkey-the-design-of-its-own-piece-2026-12-10-d1005), "The bytes": the actions `retire-root` and `cancel-retire-root` in the existing `link_change` preimage, whose `member` field carries the actor's identity key, with worked vectors. The sign-up backup's half is still open and belongs to the links piece.)* *(2026-12-11, D1030: **the sign-up backup's half is answered**: "the passkey's identity key" is `ik(scope_id, "passkey", sub)`, the 32-byte identity key every link nonce names an identity by, so the nonce is SHA-256("hana-id/signup-backup/v1" ‖ borsh(signer) ‖ borsh(scope_id) ‖ sha256(session nonce preimage) ‖ passkey_ik), carried as the backup token's `nonce` claim; vectors `packages/core/test/vectors/passkey-signup-backup-v1.json`.)* | Before the links piece |
| 23 | Whether every browser answers `getPublicKey()` with SPKI for the keys it makes (Firefox; Windows Hello's RSA keys). The core module has no COSE path; if one is needed it is added then, with vectors | Piece 8, the device round |
| 24 | Whether any real authenticator returns an ES256 signature the page's strict DER conversion refuses. Each refusal is recorded; the rule is widened only for a form seen on a device | Piece 8, the device round |
| 25 | **Whether an ES256 check fits the Workers free plan's 10 ms of CPU a request.** Measured 2026-12-07 inside workerd (the API's own test runtime, on a laptop; its clock has 1 ms steps; fresh isolates): the **first** ES256 check an isolate makes took 10 to 25 ms (noble builds its tables then), the second 0 to 6 ms, and after that about 0.5 to 1 ms a check and about 0.7 to 1.4 ms for a whole proof. RS256: at most 1 ms first, about 0.1 ms after. Warm, both fit with a wide margin; the first ES256 check does not fit 10 ms on its own. **Decided by the Tech Lead, 2026-12-07, and built: one known-answer check at Worker startup** (`apps/api/src/passkey/warm.ts`), which has its own 1 second budget and is no request's. It runs only where `PASSKEYS` is on (read from the runtime's module-level `env`), so an env with the switch off pays nothing; a failure never stops the Worker (logged once, the first real check then builds the tables). **Re-measured the same day with the real startup check** (4 fresh isolates, the machine under heavy load): the startup check 14 to 28 ms (it makes two checks: the right answer and a wrong one), then a request's first ES256 check 0 to 2 ms in three runs and 15 ms in one (the times are wall clock on a loaded laptop, an upper bound on CPU); without it the first check took 11 and 21 ms. **Still to confirm: a run on a deployed free-plan Worker** (Cloudflare's machines differ from the laptop, and local workerd enforces no limit): the startup inside its budget, and the first request inside 10 ms. A paid plan is not needed either way; it would be the Tech Lead's decision if it ever were. The measurement is `apps/api/test/passkey-cpu.test.ts` (run on request only; `VITE_PASSKEY_CPU=startup` runs the Worker's own startup check first) | Before the `PASSKEYS` switch goes on in sandbox-dev (piece 9 at the latest) |
| 26 | **The contract's side of what the API's first part assumed** (D972): the JSON of `get_passkey_config` (`{origins: [[rp_id, origin]], pending_origins: [{rp_id, origin, effective_at_ms}]}`) and of `get_passkey({cred, key_id})` (hex in; `{alg, key}` with the key in hex, or `null`), and the panic texts of the proof checks, which become `PASSKEY_VERIFIER_PANICS`: the positive list that alone can stop an app automatically (the Tech Lead, 2026-12-07; empty until then, so the brake only alerts). Piece 3 fixes them; `apps/api/src/passkey/chain.ts` and `isPasskeyVerifierMismatch` follow (the generated list of today's refusals, `signer-panics.ts`, must not simply take the new passkey refusals in: they are what is to be counted). **Open point:** the API reads `pending_origins` as additions to the list in force. If piece 3 makes a waiting change a **replacement** list instead, the API's reading is wrong in the unsafe direction (it would keep accepting an address the contract has dropped, each such proof a paid refusal); piece 3 states which, and `passkeyOrigins` follows. *(2026-12-09: the refusal texts of the proof checks now exist, `Refusal::message` in `webauthn.rs`, equal to the TypeScript messages; they become panic texts, and `PASSKEY_VERIFIER_PANICS`, when piece 3 wires the module. The views are still piece 3's.)* *(2026-12-09, piece 3: **answered.** The views answer in exactly the shapes the API assumed; `pending_origins` are additions, so `passkeyOrigins` is right as it is. The contract panics with exactly `Refusal::message`; `PASSKEY_VERIFIER_PANICS` is generated from it (`apps/api/scripts/passkey-verifier-panics.ts`), less the two refusals about time, and `isPasskeyVerifierMismatch` is now "a listed text" (D1003).)* | Piece 3 |
| 27 | **The text limit is counted differently on the two sides** (found in piece 2): the contract counts 4,096 bytes, as this spec says; `packages/core/src/passkey/proof.ts` counts 4,096 UTF-16 units. Every proof text that can be accepted is ASCII, where the two are the same, and a text that is not ASCII is refused by both, so no accepted proof differs; only the refusal's name can. Recommended: make the TypeScript side count bytes, in the next change to that module, so the differential test needs one exception fewer *(2026-12-09: recommended by both the builder and the security reviewer of PR 287; proceeding unless the Tech Lead objects (told 2026-12-09): the TypeScript side counts UTF-8 bytes, in piece 5's next part.)* **Done 2026-12-09 (piece 5's second part, branch `feat/passkey-p5-next`):** `passkeyProofBytes` refuses a text of more than 4,096 UTF-8 bytes as `text_too_long`, before every other check, as `proof_bytes` in `webauthn.rs` does. A text over the limit in UTF-16 units is over it in bytes and is refused without being encoded, so at most 4,096 units are ever encoded. The shared vectors are unchanged (they hold no text that is not ASCII, and the contract's tests pin their count). The corpus was written again under the same seed (the generator did not change): 4 verdicts moved from `text_base64` to `text_too_long`, and nothing else. The contract's differential test needed no change to pass; its arm for the old difference is now dead and is piece 3's to delete *(deleted 2026-12-09, branch `feat/passkey-contract-p3`: the differential test lists three differences)* | Done, piece 5's second part |
| 28 | **Keep the contract's "on the curve" check of a registering ES256 key, at 3.2 TGas a sign-up?** (measured in piece 2: big-number arithmetic in wasm, about twice the rest of an ES256 verification). It is required by the identity rule and the shared vectors as they stand (`key_not_on_curve`), and it is what makes the refusal exact. Without it nothing unsafe is accepted: the host function answers `false` for an X with no point, so such a proof is refused as an invalid signature and no record is written. Recommended: keep it (a sign-up happens once per passkey per device, and the exact rule is what the vectors and the audit read); revisit only if sign-up gas matters *(2026-12-09: recommended by both the builder and the security reviewer of PR 287; proceeding unless the Tech Lead objects (told 2026-12-09): the on-curve check is kept.)* | Before piece 3 freezes the gas table |
| 29 | **The API's generated list of the contract's refusals misses some** (found in piece 2; not changed there): `apps/api/scripts/signer-panics.ts` stops reading each source file at its first `#[cfg(test)]`, which in `lib.rs` is the line that declares the test module near the top, so the refusals written in `lib.rs` after it (`Invalid aud`, `Only the owner can do this`, `Too many sponsors` and the rest) are not in `SIGNER_PANICS_BEFORE_PASSKEYS`. The effect today is on the alarm only: such a refusal of a passkey login would be counted as a verifier mismatch. Recommended: cut only at a `#[cfg(test)]` that opens an inline `mod … {`, regenerate the list, and add a test that a text from `lib.rs`'s body is in it *(2026-12-09: recommended by both the builder and the security reviewer of PR 287; proceeding unless the Tech Lead objects (told 2026-12-09): the generator is fixed now, in a branch of its own (`fix/signer-panics-scan`), AND piece 3 writes the positive list `PASSKEY_VERIFIER_PANICS` from `Refusal::message`; both before the `PASSKEYS` switch goes on.)* *(2026-12-09: **both done.** The generator fix is merged (PR 288); piece 3 wrote the positive list.)* | Piece 5's next part, before the switch goes on |
| 30 | **`cargo-fuzz` or not** (piece 2 chose not): the fuzzing built is the differential corpus and seeded properties, which run in the ordinary test suites. A coverage-guided fuzzer would find deeper inputs than a seeded generator; it needs a nightly toolchain and its own crate. Recommended: add it as a separate, non-shipping crate (like `webauthn-probe`) before the audit freeze if time allows, and wire the longer differential run into `pnpm verify --full` either way *(2026-12-09: recommended by both the builder and the security reviewer of PR 287; proceeding unless the Tech Lead objects (told 2026-12-09): cargo-fuzz as a separate, non-shipping crate before the audit freeze; the longer differential run is wired into `pnpm verify --full` now, in piece 2's branch: its step `passkey-diff` writes 40,000 inputs under a fixed seed with the TypeScript verifier's verdicts and gives them to the contract's verifier built natively, about 70 seconds (30 to write, 40 to compare, on a busy machine).)* | Before the audit freeze |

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
`decisions.md` (D38, D66, D119, D124, D133, D137, D259, D263, D404, D468, D482, D864, D875, D959 to D965). For the
revision also: `links.rs` (`auto_link`, `unlink_identity`, `cancel_link`, `Account`), `sessions.rs`
(`linked_ckd_request_bytes`, `create_proof_bytes`, `exit_scope`), `oidc.rs` (`verify_rs256`),
`apps/api/src/panic-cache.ts`, `packages/web/src/vault/login.ts` (`recoverExisting`), `architecture.md` ("Key
export", Home's billing), `native-apps-spec.md`. The independent review of the first draft (PR 195 @ `a62dc1f5`,
2026-12-04).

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
  https://github.com/near/near-sdk-rs/blob/master/CHANGELOG.md (5.29.0, 2026-07-13: "add `p256_verify`"; 5.29.1,
  2026-08-27: "confirm `p256_verify` on sdk to recommended in NEP-635"); nearcore 2.13.0's release notes ("This
  release upgrades the protocol version from 84 directly to 86"): https://github.com/near/nearcore/releases/tag/2.13.0
  ; the commit that stabilised the function: https://github.com/near/nearcore/commit/beebacaba7
- Wycheproof test vectors (ECDSA P-256, RSA PKCS #1 v1.5): https://github.com/C2SP/wycheproof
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

To send as written, after filling the values in angle brackets. One of the two DNS cases applies, depending on where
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
- Please reply with which DNS provider hosts `hanawallet.io`, so we know which DNS case below applies.

**DNS case 1: `hanawallet.io` is on Cloudflare** (in an account other than the one our Workers run in).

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
  it needs a domain of our own on Cloudflare.

**DNS case 2: `hanawallet.io`'s DNS is hosted somewhere else** (a registrar, Route 53, and so on).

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

- 2026-12-04 (the Tech Lead): `hanawallet.io` is hosted on Cloudflare in the Hana Tech company account, so DNS case
  1 applies, and the note's question about the DNS provider is answered. Whether that is the account testnet moves
  to (D404, readiness row 4.21) is not yet confirmed; if it is, the note below about that account applies and no
  note is needed.
- Facts behind the note [documented, Cloudflare docs read 2026-12-04]: a Custom Domain can't be made "on a zone you
  do not own"; subdomain setup is Enterprise only; partial (CNAME) setup is Business or Enterprise; Cloudflare for
  SaaS includes 100 custom hostnames on the Free plan (confirmed), supports a Worker as
  the fallback origin (a `*/*` route on our zone), and does not support pre-validation when the customer's zone is
  already on Cloudflare (hence no TXT in option 1b). **Where the free tier can't do it:** handing the single name to
  our account as its own zone, in either DNS case.
- Option 1b and DNS case 2 need a zone of our own on Cloudflare. The account sandbox-dev runs on has none; the
  company account testnet is moving to (readiness row 4.21) needs one anyway. **Whether Cloudflare asks for a
  payment card to switch Cloudflare for SaaS on at the free plan is not confirmed [to confirm].** If it does, a card
  on file is a change to D417's "free tiers only" rule in form, though not in cost: the Tech Lead's call, before
  option 1b or DNS case 2 is chosen.
- If the company account testnet moves to turns out to be the account that already holds `hanawallet.io`, no note is
  needed at all: the auth Worker gets `passport-staging.hanawallet.io` as an ordinary Custom Domain in the move.
- Option 1a puts one Worker of the environment in another Cloudflare account. The deploy tooling pins one account
  per environment today (`cloudflare.accountId`), so it would need a per-Worker account; and the auth page Worker
  must have no binding to a Worker in our account [to confirm].
- With a Worker as the fallback origin, our Worker must not answer `/.well-known/acme-challenge/*` or
  `/.well-known/pki-validation/*` itself, or the certificate checks fail.
- After the name is live: the owner sets the pair (`passport-staging.hanawallet.io`,
  `https://passport-staging.hanawallet.io`) with `set_passkey_origins`, and the manifest and watchdog pins follow.
