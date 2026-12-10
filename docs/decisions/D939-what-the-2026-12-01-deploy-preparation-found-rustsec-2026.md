### D939. What the 2026-12-01 deploy preparation found: RUSTSEC-2026-0620 (curve25519-dalek's AVX-512 backend) triaged until 2026-12-31, host and test builds only; the admin ledger tests that failed on the 1st of a month get last month's partition; the per-app User IDs e2e test gets a scope per browser, and Home's two real-sign-in device tests a Google account each; the runbooks name the 13 pending migrations and an older API's refusal to resume a partner suspension
- Date 2026-12-01 · Status: **built** (branch `chore/deploy-prep-1201`, PR 166, from `next` @ `1c85a86f`, not merged,
  not deployed); **settled by the Tech Lead 2026-12-01**: the advisory triage accepted ("reviewed, not applicable"),
  and the real scratch-copy rehearsal on Cloudflare (D916, the deploy list's B4) chosen over the local one alone · Relates to D451, D454 (the dependency audit and its triage
  rule), D924 (the deploy preparation) · Built: `scripts/dep-audit-allow.json`, `docs/security.md` (OPER-9);
  `apps/admin/test-ops/fakes.ts` (`partitionMonth`), `test-ops/daily.test.ts`, `test-ops/settlement.test.ts`;
  `apps/e2e/tests/app-user-ids.spec.ts`, `tests/home-devices.spec.ts` (`ownAccount`); `docs/operations.md` ("Platform app operations" rollback, "Ledger rebuild"),
  `docs/go-live-after-freeze.md` (phase 2's lists, 1.5, phase 3's rollback row)
- **What happened.** The 2026-12-01 preparation of the sandbox-dev deploy ran `pnpm verify --full --base origin/develop`
  on `next` @ `1c85a86f`. Its dependency advisories step failed in 9 s, before anything else ran: RUSTSEC-2026-0620,
  published 2026-11-29, "Scalar Multiplication Arithmetic Bug in AVX-512 Backend", against curve25519-dalek 4.1.3 in
  four lockfiles (`hana-signer`, `integration-tests`, `hana-guestbook`, `hana-stamps`). Nothing in the repository
  changed; the advisory database did. Without an entry, the go-live checklist's 1.5 fails on the day.
- **Why it can't be reached here.** (1) The crate comes in through near-sdk → near-crypto → ed25519-dalek 2.2.0 (and
  near-vm-runner): `cargo tree --locked --target wasm32-unknown-unknown -e normal -i curve25519-dalek` prints nothing
  for the three contracts, so it is in no contract wasm; it runs only in host unit tests and the sandbox tests. (2) The
  advisory names x86_64 only, and for 4.0.0 to 4.1.3 the AVX-512 backend is compiled only by a nightly rustc (then
  picked at run time on a CPU with `avx512ifma` and `avx512vl`). Every crate pins a stable toolchain
  (`rust-toolchain.toml`: 1.85.1; `integration-tests` 1.94.1), and nothing sets `curve25519_dalek_backend`,
  `target-cpu` or `RUSTFLAGS` (grep of `contracts/`, `scripts/`, `.github/`). (3) Even there the worst case it names
  for ed25519-dalek is a valid signature reading as invalid, in a test.
- **Decision.** Triage it like D451's host-only advisories, `reviewBy` 2026-12-31 (the same date as every other entry),
  rather than upgrade: the fix is only in curve25519-dalek 5.1.0, which ed25519-dalek 2 (near-crypto 0.34's) doesn't
  accept, so it waits for near-sdk.
- **The second failure: a test that fails on the 1st.** With the advisory triaged, `verify --full` failed in the unit
  tests: `apps/admin` `test-ops/daily.test.ts` "raises one alert per org and day over 5 % with at least 100 relayed
  attempts; below either, nothing", `error: no partition of relation "events" found for row`. The ledger's migrations
  create `usage.events` partitions from the current UTC month on (`usage.ensure_partitions`), and the test writes
  events dated yesterday into a fresh ledger: on the 1st of any month yesterday is last month, which has no partition.
  A test's date, not the product's: the deployed ledger has every month's partition since its first migration, so the
  rejection check reads yesterday's events there. The nonce check in the same file (events an hour old) fails the same
  way before 01:00 UTC on the 1st, and `settlement.test.ts` (events up to a minute old) in a month's first minute.
- **Decision (the tests).** `ledgerDb` already takes extra months; `partitionMonth(t)` (fakes.ts) names one, and both
  files pass the month of their oldest event (yesterday's; an hour ago). On any other day the month is the current one,
  which `CREATE TABLE IF NOT EXISTS` leaves alone, as `support.test.ts` already does.
- **The third failure: one e2e test across browsers.** With both fixed, `verify --full`'s Playwright step failed
  `tests/app-user-ids.spec.ts` "one wallet on every app of a shared scope …" on Firefox and WebKit (Chromium passed):
  `expect(user!.userId).toBe(first.sub)` received the same User ID on both, Chromium's. One local stack serves all
  three browser projects, and the test marks its fixed scope `p6addr` as shared: the second project's "app of before"
  was already on a shared scope, so its token carried a per-app User ID while the directory kept the scope's. Since P6
  (PR 148, D919) merged, only Chromium had run it (`pnpm verify` without `--full`). A test's isolation, not the
  product's. **Decision:** a scope per project (`p6addr` on Chromium, `p6addr<browser>` on the others), as
  `home-devices.spec.ts` already does; the pinned addresses (captured on `p6addr` before per-app IDs) are checked on
  Chromium's run, the others hold every app's addresses to their first sign-in. Rerun of both files on all three
  browsers: 18 passed.
- **The fourth failure, the same kind: Home's device list across browsers.** `home-devices.spec.ts:194` (WebKit,
  "signing a device out in Hana Home ends an open tab … within about a minute, by itself") failed in all three
  three-browser runs (`.home-device` count 0 in the group `homeoutwebkit`, 10 s) and passed alone, with only its own
  file on three browsers and in the WebKit project alone. **Not a timing flake and not the limiter's clock**: the e2e
  API's `RATE_LIMITER` is `allowAllLimiter` (`apps/e2e/src/server/workers.ts`: `reserveFresh` always `'ok'`, no stored
  clock), the read answered `200` (an expired Home sign-in is `401 home_identity_expired`), and the specs' simulated
  clocks (`page.clock`, `context.clock`) are browser-side only. **Root cause:** `GET /v1/home/devices` lists the
  account's scopes `HOME_DEVICES_PAGE` (10) at a time in `scope_id` order, with "Show more" for the rest (`docs/hana-home-spec.md` "Home: list and revoke";
  the page), and both device tests signed in with the Google stub's default first account, which the whole suite uses
  on dozens of scopes in all three browsers. The failing run's trace shows the first page's groups (`e2e`, `e2elive`,
  `hochmx48dv3s`, `hofimx48hnhf`, `homechromium`, `homedevwebkit`, `homefirefox`: the other browsers' scopes sorting
  before it) and the "Show more" button: `homeoutwebkit` was on page 2. Alone, fewer scopes sort before it.
  `homedev…` (`:108`) fits today only because it sorts earlier. **Decision:** each of the two tests signs in with a
  Google account of its own (`ownAccount`, as `home-export.spec.ts`'s `freshAccounts`), so its scope is that
  account's only one; the paging itself is product behaviour, unchanged and covered by the "every screen" test's routed
  pages. **Production: not affected** (a person with more than ten scopes gets "Show more", as designed). Scanned for
  the same sharing: the other tests that read Home's lists with the default account route those answers (`home.spec.ts`,
  `home-devices.spec.ts` "every screen"), or read a list ordered by recency (`hand-browser.spec.ts`'s "Your wallets",
  the 30 most recent, Chromium only, skipped in `verify`), or look up the wallet directory by address (per scope);
  `app-user-ids` is fixed above. On the production analogue the coordinator asked about: Home's single-use counter
  (`reserveFresh` on the `home-key:<hash>` object, D935) is per Home key, the caller is the Worker's own `Date.now()`,
  and the object takes a caller's time at most 5 s ahead of its own, so `home_identity_expired` can come at most 5 s
  before a sign-in's real end, never from another user or test.
- **The runbooks.** `go-live-after-freeze.md` phase 2 still listed the seven API migrations of 2026-11-25 and the
  console's 0004 ("anything else: stop"); it now lists the thirteen (0022 to 0028, 0030 to 0035) and the console's
  0004 to 0007, and says the API's and the console's `deploy` refuse until they are in; 1.5's "6–10 minutes" is about
  25 to 35. `operations.md` "Platform app operations" now says, as a rollback caution, that an API from before D929
  can't resume an app whose partner suspension this build set: 0033's trigger `apps_partner_bit_by` refuses clearing
  bit 4 while `partner_bit_by` is set (shown on node:sqlite with the real migrations: the older resume is refused, a
  staff bit-1 suspension still works, clearing both together works). The go-live rollback row for phase 3 names it with
  0035's (frame-only fails open) and 0034's (staff adds fail closed).
- **Consequence for the deploy.** The commit to deploy is `next` with this branch merged (its tree), not `1c85a86f`:
  no runtime code, migration, manifest or Worker changes; the Workers built from either are the same. Without the
  test fixes, the go-live checklist's 1.5 (`verify --full`) fails on any 1st of a month, and on any day in its
  Playwright step.
- Address impact: **none.** A triage file, tests and docs; no contract, key, path or derivation change (the e2e test
  still pins `p6addr`'s addresses on Chromium).

