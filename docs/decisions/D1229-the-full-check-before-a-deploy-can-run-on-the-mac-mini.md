### D1229. The full check before a deploy can run on the Mac mini
- Date 2026-12-22 · Status: **decided by the Tech Lead 2026-12-22; the design points are the assistant's, marked below** · Branch: `feat/release-check-mini`
- **Decision.** This amends D1200's point 1 (`verify --full` stays on the laptop). One command on the laptop,
  `corepack pnpm verify:mini`, sends an exact commit to the Mac mini, runs `verify --full` there and brings back a pass
  as the record `deploy:env` reads. The Tech Lead's rules:
  1. It takes the Mini's shared lock ahead of waiting merge checks and never stops a running one.
  2. Only a full pass brings a record back, after a check that the commit, the tree, the format and the age match what
     was sent. `deploy:env` is unchanged.
  3. Deploys and every secret stay on the laptop. Nothing secret goes to the Mini; nothing from it is run on the laptop.
  4. A failed, partial or stopped run leaves no record on either machine. A dropped connection neither loses a finished
     pass nor makes one up.
  5. A Mini that can't be reached is said plainly, with the laptop run offered and never started by itself. A busy Mini
     is not an unreachable one.
  6. The output shows verify's own lines, and a failure's logs and traces are copied back.

  The assistant's design points:
  - **The code is in this repository, with tests** (`scripts/verify-mini.mjs`, `scripts/release-check-runner.mjs`),
    since a deploy gate depends on it. Where the Mini is stays outside git (the repository is public).
  - **The run belongs to the Mini, not to the connection**: a process of its own, with a random id made on the laptop.
    The laptop keeps that id and asks again.
  - **The record is not copied**: the laptop checks each field and writes the record itself. It is stricter than for
    its own runs: a skipped step, a pass put together from more than one run, or a reviewed NEAR rebuild that skipped
    itself is refused.
  - **No `--resume` on the Mini**: every run there runs every step.
  - **A clone of its own** on the Mini, cleaned of everything but installed packages and Rust's build folders, and a
    small fixed environment, in which the Sodax SDK is required.
  - **The Mini's contract builds name the laptop's cargo folder.** Found in the first trial: a contract's bytes hold the
    path of the builder's cargo folder, so the reviewed NEAR rebuild failed there under another user name. With the path
    rewritten the hash is the deployed one; it is still compared, so nothing else can pass.
  - **All three browsers are started once before the check.** In the third trial WebKit did not start, with nobody logged
    in on the Mini's screen since a restart, and each of its tests waited three minutes. Someone has to log in there
    after a restart; the check says so within about a minute and doesn't run without it.
- **Found on the way: our contracts can't be checked by others yet.** A deployed contract's bytes hold the path of the
  builder's cargo folder, `/Users/<name>/.cargo/registry/…`, for each crate that can panic (in the laptop's builds of
  2026-12-22: 42 such paths in hana-signer, 23 in the stamps contract, 18 in the guestbook). Measured on the guestbook,
  with the same source, Rust 1.85.1 and cargo-near 0.22.0: the Mini's build differed from the deployed one, and was the
  same byte for byte once that path was rewritten. So someone who rebuilds a deployed contract from our source to
  compare it gets another hash, and could take honest code for changed code. Until mainnet they need the same path, or
  the compiler option `--remap-path-prefix`. The answer for mainnet is the pinned build image, where everyone has the
  same path: `mainnet-readiness.md` row 3.3. The user name in those bytes is public on chain; it is not a secret.
- **Why.** The full check takes the laptop for about 20 minutes, and its load has made timing tests fail. The Mini is
  there, idle for part of the day, and has the tools.
- **Rejected.** Copying the record file as it is (its text and times would be the Mini's word alone). Running the check
  inside the ssh session (a drop would end it). Carrying the record back by git (the laptop would fetch from the
  Mini). Falling back to the laptop by itself. A signed record: the key would be on the same Mini account that runs
  the branches' code, so it would prove nothing more.
- Address impact: **none** (no contract, build command or recorded hash changes).

Amends: D1200
