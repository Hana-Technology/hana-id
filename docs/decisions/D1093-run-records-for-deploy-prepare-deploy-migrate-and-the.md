### D1093. Run records for deploy:prepare, deploy:migrate and the contract upgrade's steps, linked by build and proposal
- Date 2026-12-16 · Status: **built** in `feat/deploy-console-contract-legs`, merged into `next` 2026-12-16 (PR 449) (choices made while
  finishing D1086's phase 1; they keep D1086's four answers) · Branch: `feat/deploy-console-contract-legs` · Relates
  to D989 (`deploy:prepare`, `deploy:migrate`), D991 (the contract's steps)
- **Decision.** The deploy console also shows the legs and history of a standalone `deploy:prepare`, `deploy:migrate`
  and each of the contract upgrade's five steps (`contract:prepare`, `contract:propose`, `contract:approve`,
  `contract:execute`, `contract:verify`):
  1. **The same optional `onEvent`** in their libraries' deps (`scripts/lib/deploy-prepare.ts`,
     `scripts/lib/contract-upgrade.ts`), called through `safeOnEvent` (a hook that throws is said once and never
     stops the command), and **the same recorder** (`scripts/lib/run-record.ts`: the redaction, 0600/0700, no link
     followed, the pruning, a record that can't be written never stops a command). Without the hook every command
     prints, asks and sends exactly as before (tested byte for byte).
  2. **Events only.** These records are `.secrets/<env>/runs/<run id>.jsonl` with no run folder beside them: no
     `run.log` of the terminal's text and no step log. Each event is a step id, a verdict, a time and a short reason;
     the contract steps add one `upgrade` event: the build's code hash, the layout version after it, the council's
     proposal id and the member when the step knows them. Never a key, a key file's contents, a signature, a
     transaction or its hash, a Time Travel bookmark, a snapshot path or a command's output. A `--dry-run` writes
     no record, and a manifest these commands refuse (mainnet, not a sandbox council env) writes none, as before.
  3. **One upgrade's steps together.** The console links a contract step's run to an upgrade by the proposal id
     and the code hash together. A step names the proposal only once the chain shows it is exactly this build's
     `propose_upgrade`: `contract:approve`'s `--proposal` after its check reads it, and the id `contract:propose`
     made after it reads the proposal back. A mistyped `--proposal` never links. The same id with another build (a
     new council starts again at #0) is another upgrade. The steps that don't know the proposal (`contract:prepare`,
     `contract:execute`, `contract:verify`, a refused approval) join the latest upgrade of the same code hash. The
     Deploy view shows the newest upgrade's legs (prepare, propose, each approval by who, execute, verify) under the
     last deploy; History shows each upgrade as one row. Run records stay on the machine that ran the step (D1086's
     answer 3), so another person's approval shows there only from the chain (the Contract section), and a step not
     run here shows as "not run here".
  4. **The newest 30 runs are kept per group**: the full deploys (`deploy:all`, `deploy:env`), the step-by-step ones
     (`deploy:prepare`, `deploy:migrate`) and the contract steps, each counted on its own. A day of prepares never
     removes a deploy, and a day of deploys never removes the last upgrade's steps.
  5. **Inside `deploy:all`** its prepare and migrate legs stay its own record's legs: it opens no `deploy:prepare` or
     `deploy:migrate` record of its own.
  6. **The console after a stop.** A finished `deploy:prepare` (it only reads) never replaces a deploy that stopped
     (failed, errored or ended without a word) as the one shown: that deploy's "What stopped" and its resume command
     stay up. A `deploy:migrate` that throws or is killed during a database's apply says that database may be partly
     changed. While only a contract step runs, the section's title names it.
- **Why.** A contract upgrade spans days and several people; its legs and history were missing from the console, and
  so were a standalone migration's. Events only, because these commands have no step logs, and their terminal text
  names key files, transaction links and bookmarks that the record needs none of. A send's error names the
  transaction's hash, so the record says a fixed sentence instead. Per-group pruning, because `deploy:prepare` runs
  often and full deploys and upgrades less.
- **Rejected.** Recording the transaction hash (public, but the explorer link is in the terminal and the chain has
  it; less recorded is less to review); a `run.log` for these commands (its text names key files and bookmarks);
  linking by code hash alone (the same build proposed twice, after the first proposal expired, is two upgrades);
  linking by proposal id alone (a typo, or a new council's #0, would take another build's steps);
  one count of 30 across every command (a run of prepares would push the upgrade out).
- Address impact: **none**. Nothing here changes a path, a key, the derivation or the contract; the signing steps get
  their keys and send exactly as before.

Amends: D1086
