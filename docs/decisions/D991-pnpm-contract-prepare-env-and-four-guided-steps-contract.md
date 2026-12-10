### D991. `pnpm contract:prepare <env>` and four guided steps (`contract:propose`, `contract:approve`, `contract:execute`, `contract:verify`): a council upgrade of `hana-signer` on a sandbox env as commands people run; each step that signs sends one transaction after the env name is typed, and one run casts at most one approval
- Date 2026-12-09 · Status: **asked for by the Tech Lead on 2026-12-09** (fewer hand-run deploy commands; the contract
  upgrade was the part D989 left open in `roadmap.md`'s "A shorter deploy"); the details below **decided while
  building**, for the Tech Lead's review in the PR (the command summary is shown before merge) · Built:
  `scripts/contract-upgrade.ts`, `scripts/lib/contract-upgrade.ts`; root `contract:prepare`, `contract:propose`,
  `contract:approve`, `contract:execute`, `contract:verify`; `NearRpc.codeSize` and `blockTimeMs`
  (`scripts/lib/near.ts`); `executeUpgradeAction` shared by `deploy-contract` and `contract:execute`
  (`scripts/lib/deploy-run.ts`); `deploy:env`'s contract warning names `contract:prepare`; tests
  `scripts/test/contract-upgrade.test.ts` (against `scripts/test/sim-chain.ts`, which gained the code size, the block
  time and the layout version after an upgrade) · Docs: `operations.md` ("Upgrading the contract", the governance table,
  "Upgrading the governance contract" as the fallback, the v5 runbook's steps 3 to 5, "Simpler deploy", "One-command
  deploy"), `security.md` ("Owner (D81)"), `roadmap.md`, `README.md`, `CLAUDE.md` (Commands) · Relates to D80 and D81
  (the delays and the council), D86 and D457 (published builds outside dev envs), D415 (keys never chosen by a tool),
  D966 (cargo-near builds only), D989 (`deploy:prepare`'s style and checks), D987 (v5) · Number note: D989 was the
  highest on every `refs/remotes/origin` ref on 2026-12-09 (`next` @ `c3d8ebae` has D988); D990 is left for the
  instant sign-in branch `feat/instant-signin-window-leaves`, which takes a number the same day.
- Context: on 2026-12-09 the Tech Lead upgraded sandbox-dev's contract to v5 by hand: the wasm build (`cargo near build
  non-reproducible-wasm --no-abi`; without `--no-abi` the hash differs), the council's proposal, approvals by two
  members, the 60-second governance delay (two tries before it was over did nothing), `execute_upgrade`, reading the
  code hash and `state_version`, then replacing the session-pool relay keys so they could call the new method. Many
  hand-run commands, easy to mistime. D989 made the database part two commands; this does the same for the contract.
- **What `contract:prepare` does**: `deploy:env`'s own checks (testnet, a clean tree, a deployable commit, a recorded
  `verify --full` pass), the build exactly as `deploy-contract` runs it, its size and code hash, `STATE_VERSION` of this
  checkout, then public RPC views only: the live code hash and size, `state_version`, the pending upgrade, the waiting
  time (`governance_delay_ms`), the council DAO (pinned code, the manifest's 2-of-3 policy, open proposals), the free
  balance against what the new code locks, the migration flag (`unrecorded_wallets`), paused, and the relay keys whose
  methods match no pool of this build. One summary, a record (`.secrets/<env>/contract-upgrade.json`, 0600, no secret)
  and the next command for where the upgrade stands. It sends nothing.
- **The steps that sign**: `contract:propose --member <m>` (the DAO's proposal of `propose_upgrade(<hash>)`, exactly as
  `deploy-contract` and `admin owner:call` make it), `contract:approve --proposal <id> --member <m>` (one
  `act_proposal(VoteApprove)`), `contract:execute` (`execute_upgrade` with the wasm, signed by the relayer's keychain
  key, as `deploy-contract` does). Each shows what it sends and the key file it signs with by its path only, asks for
  the env name, reads the chain again after the answer, sends one transaction and reads the result back. Each refuses,
  sending nothing, unless the chain is what it expects: the record's commit checked out clean, the wasm on disk the
  recorded build, the RPC on testnet, the signer owned by the council DAO with the pinned code and the manifest's 2-of-3
  policy; for propose, nothing pending and no open upgrade proposal; for approve, the named proposal exactly this build's
  `propose_upgrade` (gas, deposit and description as `contract:propose` makes them), open, and not yet voted on by that
  member; for execute, this build pending, the wait over by the chain's clock (else it prints the time to run it), the
  free balance enough, the wasm small enough for one transaction. `contract:verify` reads only: the code hash, the
  layout version, nothing pending, the migration flag as before, the balance; exit 0 only when all pass.
- **Four eyes (D81)**: a run casts at most one vote, as the member it is told; `--member` is required (no default), there
  is no `--approve-with`, and a flag given twice is refused. On sandbox-dev every council key is on one machine
  (`.secrets/sandbox-dev/council/`), so the tool can't tell two people apart there: that two different people approve
  is a rule the people keep. **The hash match is not an independent check of the code** (corrected after PR 269's
  security review): the approval compares the proposal's hash with this checkout's record, which on sandbox-dev is the
  proposer's own record and wasm; on another machine the non-reproducible build gives another hash, the approval is
  refused, and that approver could vote with `admin owner:vote`, which checks no code. Residual risks, kept: (a) one RPC
  (the env's `rpc`) is trusted for the proposal's content, and the vote isn't tied on chain to it: the pinned Sputnik's
  `act_proposal(id, action, memo)` (3.31, `7764926c`, `sputnikdao2/src/proposals.rs`) takes no proposal kind, checked on
  2026-12-09 (a proposal can't change after it is added and ids aren't reused, so the risk is a lying RPC); (b) the
  terminal check is `process.stdin.isTTY`: it stops accidents (a script, an assistant's shell), not someone running it
  under a pseudo-terminal wrapper.
- **After PR 269's security review** (2026-12-09): `contract:approve` refuses while another upgrade proposal is open, as
  `contract:propose` does (`execute` doesn't: it acts only on the pending upgrade, which must be this build, and another
  proposal passing first would make it refuse); the shared build (`cargoBuildWasm`, used by `deploy-contract` too)
  deletes the wasm an earlier build left before building and refuses `CARGO_TARGET_DIR`/`CARGO_BUILD_TARGET_DIR`, so an
  old file can't be recorded as this commit's build; a send that fails after the answer says a transaction may have
  been sent and points at `contract:prepare`, and execute's "no answer" case says it may still land.
- **Open, for the Tech Lead to decide** (no code): (1) refuse `deploy-contract --upgrade --approve-with` (two members'
  votes in one run) once these commands have done one clean real run: the reviewer and the builder both recommend it;
  (2) never relax the approval's hash match to let an approver on another machine through: real cross-machine four
  eyes needs `cargo near build reproducible-wasm`, and both recommend that instead.
- **Decided while building**: (1) **Sandbox envs owned by their council only**: elsewhere new code is a published
  reproducible build (D86, D457), which `deploy-contract --upgrade --wasm` takes; any non-testnet manifest is refused
  first. (2) **No `--yes`** on the steps that sign, unlike `deploy:migrate`: a signature on the contract's governance is
  always a person at a terminal; without one a step refuses before reading anything; `--dry-run` shows the plan. (3)
  **`--member` and `--proposal` are required**: the tool never picks a key or a proposal (D415). (4) **Refuse rather than
  replace** another pending upgrade or another open upgrade proposal (`deploy-contract` replaces a different pending
  hash with a warning): an approval would otherwise cancel someone's upgrade without anyone deciding to, and two open
  upgrade proposals race. (5) **No age limit on the record**, unlike D989's 30 minutes: it holds no chain state a step
  relies on (each step reads the chain again), only the commit, the build and the values `contract:verify` compares
  with; approvals by different people can take hours. A record dated in the future is refused. (6) **The wait is judged
  by the latest final block's time plus 5 s** (`EXECUTE_MARGIN_MS`), not the local clock: the contract measures it by
  block time. (7) **The balance**: free = `amount` − `storage_usage` × 10¹⁹ against (new code bytes − live code bytes +
  2,000) × 10¹⁹; the live size from `view_code` (the whole new code when it can't be read). `deploy-contract`'s own check
  compares the total balance only (operations.md's v5 step 1). (8) **The migration flag** is
  `get_config().unrecorded_wallets`, the contract's only one: it must read as before. (9) **The relay keys** are listed
  from the chain alone (no key file is read) and replaced afterwards by `deploy-contract <env>`, which already swaps each
  key in one transaction per pool from the pool files: no new code path loads a key. (10) **Signing steps don't repeat
  the `verify --full` and deployable-commit checks** (prepare made them); they hold the checkout to the record's commit,
  clean, so a later `git fetch` moving `origin/develop` doesn't stop an approval.
- Rejected: one command for the whole upgrade (each signature is a different person's, D81); waiting inside `execute`
  until the delay passes and then sending (the person runs it at the printed time; nothing is sent unattended); the
  relay key swap inside `execute` (a new path that loads pool keys; `deploy-contract` does it); changing
  `deploy-contract --upgrade --approve-with` (kept as the fallback; an open question in the PR).
- Address impact: **none.** Nothing here changes a path, a key, the derivation or the contract's code; it sends the
  same transactions the hand path sends.

