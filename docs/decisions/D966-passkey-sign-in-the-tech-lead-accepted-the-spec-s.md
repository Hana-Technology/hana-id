### D966. Passkey sign-in: the Tech Lead accepted the spec's recommendation on all 14 of its decisions (the toolchain raised now; passkeys reviewed on their own after the first audit; the identity rule approved in principle; a backup chosen at sign-up active at once; a lost passkey removable after 7 days; production's passkey domain one of its own)
- Date 2026-12-04 · Status: **decided by the Tech Lead 2026-12-04** ("agree to all", the answer to the 14 decisions
  in `passkey-spec.md`) · Built: nothing · Docs: `passkey-spec.md` (the status, the table at the top, "The
  decisions and their reasons", which replaces "Open decisions for the Tech Lead", and the places that called them
  open), `roadmap.md` (the passkey row, the 8 questions' intro, questions 1, 4, 5 and 8, the paragraph after them, the
  Simpler approvals row, open decision 2),
  `README.md` (the spec's row), D964 and D965 (a dated line each) · Settles the three points D964 left open (passkeys
  in the audit, production's passkey domain in shape, a passkey confirmation) · Relates to D960, D964, D965 · Number
  note: D966 appeared on no remote branch on 2026-12-04.
- Decided, each as `passkey-spec.md` recommended (the reasons, and the view not taken, are in the spec under the
  same number):
  1. **The contract's SDK and Rust toolchain are raised now**, to near-sdk 5.29.1 or later, as a change of its own
     with every test and gas figure re-run, before any audit freeze. It doesn't wait for the rest.
     - 2026-12-04 (branch `chore/contract-toolchain-upgrade`, PR 197, after its review; not merged, not deployed):
       built as **near-sdk 5.30.2** (pinned `=5.30.2`) and **Rust 1.95.0**. Not 5.31.0: it was published on
       2026-12-03, inside the 7-day minimum release age the repo applies to new packages, while 5.30.2 (2026-11-13)
       already has `p256_verify` (since 5.29.1) and the same floor (Rust 1.95, protocol 85); the lockfile also holds
       back every crate under 7 days old. The demo contracts (guestbook, stamps) and mock-mpc stay on near-sdk 5.24.0
       and Rust 1.85.1: the demo contracts' reviewed builds are pinned by hash (their toolchain file included), so
       moving them is a review of its own, and nothing they or mock-mpc do needs the new SDK. cargo-near stays 0.22.0
       (it builds 5.30.2 with Rust 1.95.0; `deploy-contract` now requires it). The contract's Cargo version stays
       0.1.1: builds are told apart by code hash, and whether each build gets its own version is settled with
       readiness row 3.3.
  2. **Passkeys are not in the first audit.** The first audit covers today's system; passkeys get a follow-up review
     of the change after it, before mainnet and before the address freeze (D965). The audit never waits for passkeys.
     One exception: if the firm can't start until passkeys have finished their testnet period (late March 2027 or
     later), they go into the one audit. It was part of decision 2's recommendation, so "agree to all" covers it.
  3. **The identity rule is approved in principle** (a SHA-256 of the passkey's public key, written as hex, no
     prefix, the key alone). It becomes final only when its exact byte forms and both challenge forms are in pinned
     test vectors and reviewed, before the first passkey on any environment partners use.
     - 2026-12-04 (branch `feat/passkey-core`, PR 202; not merged): the identity rule's test cases were written
       (`packages/core/test/vectors/passkey-v1.json`, pinned by SHA-256: the accepted and refused key forms and both
       challenge forms) and independently reviewed on 2026-12-04. The rule is final once the spec corrections that
       review asked for (`passkey-spec.md`, marked "review of piece 4") are merged with them.
  4. **Each passkey's public key is recorded on chain**, under the passkey's id and the key's own fingerprint, written
     only by a proof that signs both.
  5. **32 bytes are reserved in what a passkey signs**, all zero for now, so a passkey can later vouch for a record of
     the wallet's addresses on a new device without a new proof version.
  6. **A backup chosen during sign-up works at once**, in the sign-up transaction only. A backup added later keeps
     the 24-hour wait.
  7. **Removing and replacing a lost or copied passkey is built now**, for wallets whose first sign-in is a passkey
     only.
  8. **Removing a passkey waits 7 days** in production (a setting of its own, `retire_delay_ms`), not 14.
  9. **RSA passkeys: 2048 bits only.**
  10. **Staging's passkey domain:** the build runs on sandbox-dev with a throwaway passkey domain; testnet's sign-in
     address moves to `passport-staging.hanawallet.io` when testnet moves to company accounts (D404); the DNS note
     (the spec's Appendix A) goes to the colleague who holds `hanawallet.io`'s DNS now.
  11. **Sign-ups that cost nothing:** limits that count attempts, with alarms, in the build; first-time passkey
     sign-ups are not billed to partners (until the identity returns on a second day or has a backup); a bot check
     on "Create a passkey" before mainnet, not in the first testnet build.
  12. **No passkey sign-in inside a native Android app for now.** The planned native apps sign in through the system
     browser and need nothing new.
  13. **No passkey confirmation before key exports and large approvals in this build.**
  14. **Production's passkey domain is a registrable domain of its own**, bought for this and used for nothing else,
     on a long-established generic top-level domain (not `.io`), held like the contract's owner keys; it is the
     production auth origin's exact host. Its name is chosen before the mainnet contract is configured, not before the
     audit.
- What this changes in D964: item 11 said the passkey contract change is built and tested on testnet before the
  audit's code freeze (D960); now only the toolchain step (1) comes before that freeze, and passkeys are reviewed
  after the first audit (2). The intention to include passkeys in the mainnet launch (D964 item 5) is unchanged.
- Still to do, not done: the Tech Lead sends Appendix A to the colleague (10); the audit firm is told a passkey change
  is coming and asked for the follow-up review's price, the price of one audit with passkeys in it, and the start
  date (2); production's passkey domain name is still to choose (14).
- The audit's scope document (kept outside the repository) already leaves both paths open: passkey sign-in is planned
  for the mainnet launch, is not built or counted in the tiers, and "will either be added to this scope before the
  code freeze, with updated line counts, or reviewed separately before mainnet". That matches D966 as it stands;
  narrowing it to the separate review, when the firm is told, is optional (2).
- A fact from the Tech Lead, 2026-12-04 (not a decision): `hanawallet.io` is hosted on Cloudflare in the Hana Tech
  company account, so the spec's Appendix A DNS case 1 applies. Whether that is the account testnet moves to (D404)
  is not yet confirmed; if it is, no DNS note is needed at all (the spec's Appendix A notes).
- The spec stays a draft: the 14 answers do not approve it as a whole, and its "To confirm" items are still open.
- 2026-12-08: item 1's toolchain step is **on sandbox-dev**: the governed upgrade of that day deployed it with D969,
  code hash `2Vv9ihzaKq1fWbP3isJgTtZJy8cJjUEg2PkVc7rUCKB3`, `state_version` still 4 (D969's dated line;
  `operations.md` "What sandbox-dev runs").
- Address impact: **none now** (nothing is built). Decision 3 is the one that fixes passkey users' addresses, once
  final; it moves no existing address. Decisions 4 to 9 are not address inputs. Decision 14 fixes in practice which
  passkeys production accepts, because a passkey exists only for its domain.


Amends: D960, D964
