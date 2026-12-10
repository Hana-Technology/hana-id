### D333. One pending-upgrades view for both consoles, and a release registry for the commit and build
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built: `packages/console-core/src/governance.ts`
  (`pendingUpgradesView`, `CONTRACT_RELEASES`, `releaseProblems`), `apps/api/src/rpc/{admin,console}.ts`
  (`pendingUpgrades`) · Source: governance-spec "Alerts" (the page shows "code hash, source commit,
  reproducible-build command, diff to the last release, countdown"), D86 Q11, Q14
- Decision:
  - The page shows the pending upgrade, owner transfer, withdrawal, delay decreases and console-audience additions,
    each with its time and `readAtMs` (countdowns are the reader's clock), and the pause state. Partners and staff
    get the same view, built in the API from the `GET /v1/governance` snapshot. It carries nothing staff-only (no
    access keys, watchdogs, key changes or the cron's state) and nothing of any org.
  - The code hash is on chain; its source commit, build command and diff are not. They come from
    `CONTRACT_RELEASES` in console-core (oldest first; a test checks each entry: base58 hash, x.y.z version, 40-hex
    commit, exactly the reproducible build command, `previousCommit` chained). The diff is shown as the command `git
    diff <previous>..<commit> -- contracts/hana-signer` (the repo is private). A hash not in the registry is shown as
    **not a published release**, a warning. The registry is empty today: testnet upgrades are non-reproducible
    builds, so that warning is accurate on sandbox-dev.
  - Publishing a release = adding its entry and deploying the API **before** the owner proposes (operations.md
    "Pending upgrades page").
- Why: D86 Q14 needs the hash, commit and command published before the proposal; a registry in the repo is reviewed
  like code and served to partners by the API they already trust for the view.
- Rejected: reading release metadata from a URL at request time (one more party to trust and fail); leaving the
  commit and command out until mainnet (the page would ship without what the spec says it shows).

