### D1086. The deploy console, phase 1: a local status page for deploys and the council
- Date 2026-12-16 · Status: **the four choices decided by the Tech Lead 2026-12-16** (the proposal's recommended
  options, relayed through the decisions session); **built** in `feat/deploy-console-phase1`, merged into `next` 2026-12-16 (PR 441; follow-ups PRs 443 and 457) ·
  Branch: `feat/deploy-console-phase1` · Relates to D1051 (`deploy:all`), D958 (`deploy:env`), D991 (the contract's
  steps), D772 (the design system)
- **Decision.** The Tech Lead's four answers:
  1. **A local app first.** `pnpm deploy:console [env]` starts a page on `127.0.0.1` on the operator's own machine;
     hosting it is a later question.
  2. **Phase 1 only shows status.** Deploys still start with `deploy:all` (or `deploy:env`) in the terminal. The page
     has no button that changes anything: every endpoint is a read.
  3. **Deploy history stays on the deploying machine**, in that env's `.secrets/<env>/runs/` (files 0600, folder
     0700). The git deploy tag stays the shared record.
  4. **It lives in this repo as `apps/deploy-console`**, so it ships and is tested with the scripts it calls.

  What phase 1 shows, and how (decided while building): where each env landed (every piece's build against HEAD,
  `origin/develop` and the last deploy tag, through `deploy-check`'s own `checkTargets`, `observe` and `judge`; the
  admin's and watchdog's builds and the databases' waiting migrations through wrangler, on a button); the contract and
  council (`contract-upgrade`'s `readChain` and `nextStep`, public NEAR views only: live code hash and layout version,
  a pending upgrade with its countdown, open proposals and who voted, the next command); the live legs of a running
  `deploy:all` or `deploy:env`; and history (run records and deploy tags). The deploy libraries gained an optional
  `onEvent` in their deps; the two CLIs write those events to `.secrets/<env>/runs/<run id>.jsonl` and the run's text
  and step logs to `.secrets/<env>/runs/<run id>/` (no longer the system temp folder). Events carry step ids, verdicts,
  times and short reasons, never a command's output, an env value or the confirmation code; every string is passed
  through a redaction filter before it is written. The step logs and `summary.txt` beside them are each command's own
  output and are **not redacted** (as before, when they sat in the temp folder); the console shows only a redacted
  tail of one. The newest 30 runs per env are kept (a new run prunes older run folders, never its own, never through
  a link). A record that can't be written never stops a deploy: the run goes on with its logs in a temp folder, removed when the run passes and kept when it fails. Seed phrases are matched against the BIP-39 English list, so ordinary sentences stay readable. The
  console has no deploy logic of its own. Its wrangler button runs what `deploy-check --d1` runs, including `wrangler
  d1 migrations list --remote`, which in wrangler 4.151.1 may `CREATE TABLE IF NOT EXISTS` the migrations table (a
  no-op on a deployed database): the one write phase 1 can cause, and only that one.
  Security of the port: bound to `127.0.0.1` only; a random token per start in the URL the command prints, good once,
  swapped for an HttpOnly SameSite=Strict cookie with its own random value (named for the port; browsers don't scope
  cookies by port); any other `Host`, a cross-site `Origin` or `Sec-Fetch-Site`, and any
  method but GET and HEAD are refused; strict CSP, no outside scripts; it never reads `.env*`, key files,
  `~/.near-credentials`, Neon URLs or Cloudflare tokens (the only files it reads under `.secrets/<env>/` are `runs/`,
  `contract-upgrade.json` and `contract-verified.json`, which hold no secret).
- **D658, D958, D989 and D991 are unchanged by phase 1**: the console sends no transaction and starts no deploy step, so every changing
  step is still run by a person in their own terminal. Letting the page run a step (phases 2 and 3 of the proposal)
  needs its own decision amending those four.
- **Why.** A deploy's progress was text lines in one terminal and its logs were lost in the temp folder; where an env
  landed was split across the terminal, `deploy-check`, the admin portal and `governance:status`; the contract's state
  between commands meant running `contract:prepare` again. A local status page fixes those without a new credential
  or a new way to change an env.
- **Rejected.** A hosted page first (needs a writer for history: a new credential, D409); a hosted runner (D387, D415);
  wallet votes now (needs real per-person council accounts); history in a service (the git tag is the shared record);
  a separate repository (it would drift from the scripts it calls).
- Address impact: **none**. Nothing here changes a path, a key, the derivation or the contract.
