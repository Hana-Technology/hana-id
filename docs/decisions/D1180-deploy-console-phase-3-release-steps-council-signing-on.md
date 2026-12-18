### D1180. Deploy console phase 3: release steps, council signing on sandbox envs, NEAR read retries
- Date 2026-12-18 · Status: **decided by the Tech Lead 2026-12-18; to be built in pieces** · Branch: `docs/d1179-console-phase3`
- **Decision.** Phase 3 puts the release's command-line steps in the deploy console (design: phase 3 release steps, sections 2 to 4). Seven choices:
  1. The console signs the sandbox council votes (propose, approve) and the contract execute. Sandbox envs only, one typed code per transaction, worked out from exactly what is signed (signer, key, receiver, each action). This **amends D1086's "the console never reads key files"**: key files are read only inside a send, in the console's process, and never reach the browser. Never for mainnet, which keeps four eyes on separate people and devices. It builds on D991 (the guided contract upgrade) and D658 (the command that sends chooses, not the panel): the same lib code signs, with no second signing path.
  2. Signing is on only when the console is started with `--sign`. Without it the console only watches.
  3. The typed code is shown on the page, next to what is signed.
  4. The release PR merge into `develop` stays as now: the Tech Lead says go, Claude merges. No Merge button.
  5. The SDK tag and tarballs come from the console, only after the deploy checks and the COOP canary pass. Tarballs are kept in `~/Documents/hana-id-releases/sdk-<version>/`.
  6. NEAR RPC reads (`status`, `block`, `query`, `tx`) retry automatically for up to about 20 s, in the terminal commands too. Sends (`send_tx`) are never retried automatically. After an unclear send, check by transaction hash; "Try again" runs the whole step again with a new code.
  7. No auto-execute: the Execute button turns on after the governance wait, and the Tech Lead clicks it.
- **Why.** The release steps are run by hand in a terminal, and a busy NEAR node (HTTP 429) stopped a run. One page for the whole release is faster and less error-prone. A code bound to the exact transaction means what is shown is what is sent. Signing stays limited to testnet sandbox envs, where the Tech Lead already holds the council keys, so the console adds no power another program running as the same user lacks.
- **Rejected.** Signing left in the terminal with the console only showing the command. Signing always on for sandbox envs. The code shown only in the terminal (it stops a rogue browser extension, but needs two windows). A Merge button using the GitHub login. Tarballs kept in `/tmp` (wiped on restart). Auto-execute when the wait ends ("Execute when ready" switch). Automatic retry of sends (risk of a double effect).
- Address impact: **none**.

**Build order** (one branch each, tests and docs in the same branch):
1. NEAR read retry in `scripts/lib/near.ts`: allowlisted methods only, 4 tries, about 20 s; a send is called once.
2. Build and Check buttons (`contract:prepare`, `contract:verify`; no key).
3. This decision.
4. The transaction plan and its code in the lib (`TxPlan`, `txCode`; sends built from the plan). Critical review.
5. Propose, Approve, Execute buttons with the console-level sandbox gate and `--sign`. Critical review plus a security review. Needs 4.
6. COOP check button.
7. SDK tag and tarballs, refused off the deployed commit or without a COOP pass.
8. Release panel (read only).
9. Optional: log counts, Dependabot count.

Amends: D1086
