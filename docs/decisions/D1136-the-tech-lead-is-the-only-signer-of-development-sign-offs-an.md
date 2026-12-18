### D1136. The Tech Lead is the only signer of development sign-offs; an agent re-check is a check, not a signer
- Date 2026-12-17 · Status: **decided by the Tech Lead 2026-12-17** (relayed by the hana-id-decisions session; their
  words: "make it so that only me myself sign this (and also anything else similar to this), Mark should never need to
  be involved in the development process") · Branch: `chore/tech-lead-sole-signer`
- **Decision.** The Tech Lead (Ting Tze Chuen) is the only person who signs Journear's development sign-offs. No second
  person signs, confirms or re-derives any of them, and no other person is named as a reviewer in any step or plan.
  This covers:
  1. program reviews (`docs/program-review.md`): piece C's four reviewed-call entries, the partner fee's `fees`
     (piece D), piece F's networks, the Solana and Sui mainnet entries, and every later entry;
  2. pin re-derivations: the Permit2 code hash pins (Arbitrum Sepolia's included, gate A4; the list
     `PERMIT2_PINS_AWAITING_SECOND_PERSON` becomes `PERMIT2_PINS_AWAITING_TECH_LEAD`), the harmless notes' pins, and
     a new value in the Sodax upgrade watch's record;
  3. the "a security review, then a second person confirms before merge" steps of a switch-on (the linked-member
     rule, the sign-in-first switch) and any similar development sign-off.
  Where a procedure had a second person, an **independent agent re-check** stays as an extra check: an agent that did
  not draft the evidence reads every source again and reports what differs. It is a check, never a signer: it signs,
  approves and confirms nothing, and an item with only an agent's re-check is unsigned. In code, a reviewed call's
  record has one `signer` (the Tech Lead; anyone else, or a record naming a `second` person, is no review) and an
  optional `agentRecheck` note that is never a signature.
  This replaces D1078 decision 4 and the two-person parts of D1089 (point 7 and the "two people" of point 3), D1127
  ("until the two-person review"), D1131, D976 (pins "no two people have pinned"), D1043 (point 6), D1057 (the go-live
  steps), D1101 and D1107 (the Permit2 pin's second person). It also settles the Solana and Sui mainnet study's Q2
  and Q7, and point 6 of PR 498's decision on that study's answers (who signs those entries: the Tech Lead alone).
  **Unchanged:** on-chain governance (the sandbox and mainnet contract councils, their approvers and votes, the
  multisig owner); product features where a partner's or Journear staff's second person confirms something (origin
  confirmations and four eyes on shared wallets, platform keys, frame-only origins, the admin app's emails and
  notices, migrations 0028, 0034 and 0035); operations runbook steps outside development (a passkey removal's second
  person, a direct D1 statement checked by a second person, a staff tick); GitHub's code-owner setting
  (`.github/CODEOWNERS`, `mainnet-readiness.md` 6.7), left for the Tech Lead to decide.
- **Why.** The Tech Lead's call: the development process should never need another person. A fresh agent's re-read
  still catches what one reader misses, without anyone waiting on a second person.
- **Rejected.** Dropping the re-read altogether (it is cheap and finds mistakes); an agent as a second signer (an agent
  re-check is a check, and a record never counts on one); keeping two named people in the code and leaving one slot
  unused (the gate would still ask for a second name).
- Address impact: **none**.

Amends: D1078, D1089, D1127, D1131, D976, D1043, D1057, D1101, D1107
Superseded by: D1142: the "Unchanged" list's operations runbook steps (a passkey removal's second person, a direct D1 statement checked by a second person, a staff tick) and GitHub's code-owner setting: the Tech Lead alone does those steps, and `@tzechuen` is the only code owner (the Tech Lead, 2026-12-17)
