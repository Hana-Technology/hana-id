### D808. Design A: a plain summary at the top of every approval; the technical details behind "Show details", which the user can always open
- Date 2026-11-17 · Status: **decided by the user 2026-11-17** (Design A); the layout's details **confirmed by the user
  2026-11-17** (with D810 amended) · Built on `feat/approval-plain-summary` (from `next`), not merged, not deployed:
  `packages/core/src/decode/summary.ts` (`summarizeApproval`), `packages/web/src/auth/render-approval.ts`
  (`renderApproval`, `detailsSection`, `DETAILS_LABELS`), `auth/approve-page.ts`, `auth/css/approval.css`; tests
  `packages/core/test/approval-summary.test.ts`, `packages/web/test/auth/approval-summary.test.ts`,
  `apps/e2e/tests/approval-summary.spec.ts`.
- Decision: every approval starts with one plain headline ("{App} wants to send 0.1 NEAR to bob.testnet", "{App} wants
  to use stamps.testnet (collect)", "{App} wants you to sign a message for {recipient}"), a few plain lines, and two facts:
  the network and the most the network fee can be ("Network fee: up to 0.0001 ETH"; for a relayed NEAR action "paid
  for you by a relayer, not from your account"). The technical details (nonce, sequence, block and transaction hashes,
  gas limit and per-gas prices, access list, ledger footprint, the Stellar passphrase string, validity windows, the raw
  arguments of a call the summary already names, the field-by-field operation and action lists, the Support ID and its
  hint, a summarised typed-data tree) are in a native `<details>` the user opens with "Show details" (the label reads
  "Hide details" while open). The details always start folded, for every request (D810 as amended by the user). No
  partner setting: a partner setting that starts the details open may come later, and
  nothing a partner controls may ever reduce what a user can see.
- Why: the Tech Lead's audience; the facts a user decides on stay in view, the rest is one click away for those who
  want it.
- Not changed: what is decoded, what the vault checks and signs, the approval digest, the Approve guard (D36, D113:
  opening or closing the details neither arms nor resets it, a test checks), auto-approve.
- Address impact: none.
- 2026-12-07, the Tech Lead: the approval windows are still too wordy for most users ("it feels like reading a legal
  document") and scare them. Direction for the next step, on the roadmap under "Next", nothing built: a clean,
  at-a-glance window in the manner of the leading wallets (the Tech Lead's example was Phantom's "Confirm
  Transaction"): the app's icon and website; what leaves and what arrives as short rows of amounts; the network and
  the fee as rows; one short caution line; the rest behind one "Advanced" fold; two buttons. A design with mockups
  comes to the Tech Lead before any build. It has to say how D809 (warnings always visible) and D810 (a request
  Journear can't explain states its risk) hold in the shorter window; neither is changed by this line.
  The same day the Tech Lead asked for an investigation of transaction simulation (showing which tokens a request
  moves, as that example does): an outside service (Portals' Foresight was named as one to look at) or our own. It
  is a roadmap row of its own; nothing is chosen.
- Amended 2026-12-07 by D974 (the Tech Lead's "yes to all"): the window is the shorter "at a glance" layout; the
  headline is a short title without "{App} wants to" (the header names the app); the fold's label is "More details" /
  "Hide details". The fold still always starts closed.


Amends: D723, D765
