### D953. Four tests that timed out by chance under load on 2026-12-02, each fixed at its cause: the rate limiter's long simulated-time tests make their calls inside the limiter object (the Worker round trip a call was their whole cost), the linking tests count their filler look-ups on the objects, the secret-scan self-test runs gitleaks once, and the two every-code-point sweeps ask the old patterns once a code point with a limit of their own; their neighbours of the same shape with them; no product fault found
- Date 2026-12-02 · Status: **built** (branch `fix/flaky-tests-1202`, from `next` @ `519bafc7`, not merged, nothing
  deployed); **asked for by the Tech Lead 2026-12-02** (four tests seen timing out in `pnpm verify` on branches that
  did not touch them, while several agents ran verify, 1-minute load averages about 30–110) · Amends D942 ("Flakes
  fixed at their cause": the 120 s limit it gave `user-linking.test.ts` "an org: 1000 a UTC day…" is gone, the test now
  well inside the suite's 30 s; its note that `platform-limits.test.ts` "with 5 other orgs…" once ran past 180 s is
  answered by the same fix) · Relates to D944 (the same method) · Built: `apps/api/test/platform-limits.test.ts`,
  `user-linking.test.ts`, `surface-buckets.test.ts`, `console-kill-limits.test.ts`, `platform-request.test.ts`; `packages/core/test/display-safe.test.ts`;
  `scripts/secret-scan-selftest.mjs`, `scripts/test/platform-guide-java.test.ts`; `docs/operations.md` ("CI and git",
  the unit tests' bullet) · Number note: D949, D951 and D952 are held by work in flight; on `next` the last is D950
- **Method.** For each test: what it spends its time on (read from the test, then measured), its time alone on this
  machine, then under deliberate load. Load: the file run 5 at a time from the branch and 5 at a time from `origin/next`
  side by side, beside `yes` CPU burners (16 to 48), after a 40 s warm-up, 20 runs a side; and for the API the whole
  unit suite, which is where its failures happened. Every number below is from the dev Mac (16 cores) with other
  agents' work on it as well; the evidence is in the session's scratch runs (not kept in the repo).
- **1. `platform-limits.test.ts` "six orgs alternating stale and fresh … for a minute" (timed out at 120 s): 7 200
  Worker round trips.** The test simulates its minute with caller timestamps (the limiter honours them in the tests'
  env, D935), so no real time passes and nothing sleeps: it is 600 ticks × 6 orgs × 2 `platformAdmit` calls, each an
  awaited RPC from the test to the `RateLimiter` object. Measured with a probe: 0.25–0.40 ms a round trip on a quiet
  machine (a read-only call 0.25–0.33 ms, a writing one 0.39–0.40 ms: the round trip, not the storage commit), and
  0.007 ms for the same call made inside the object. Alone 1.7 s; in a whole run of the API's suite (load average
  falling from 136 to 45), 48 s, because the file runs while 14 other workerd processes do the same and each round trip
  waits on the scheduler (the suite's CPU use was only 2.7 cores on average); past 120 s on 2026-12-02. **Fix:** a
  helper, `inside`, runs a test's loop inside the object through `runInDurableObject`, calling the instance's methods
  directly: the same code on the same storage, in the same order, at the same simulated times; the answers compared as
  before. The calls that need only a few round trips still go through the stub (so the RPC path stays covered: "a kill
  switch takes only its org's kill bucket", "a stale call never refills", the 21st org, L3 "one at a time", M1, L1, L2).
  Mutation check: with the object's clock taking a stale caller time (H1 broken), the in-object tests fail as before.
  After: 32 ms alone. Loaded (load average mean 53, max 98, 16 burners): before median 5.75 s, max 9.1 s; after median
  96 ms, max 150 ms; 20 of 20 pass each side.
- **2. `user-linking.test.ts` "an alert whose write fails …" (timed out at 30 s): 500 filler look-ups, two round
  trips each.** About 541 `admitLinkLookup` calls one after another, each two awaited RPCs (the member's object, then the
  org's), and 500 of them only bring a new org's week to its 500 before the crossing look-up. Alone 0.61 s; 7.5 s in a
  whole suite run. Not the alert write path: a failed write costs nothing (the stand-in rejects at once) and the retry
  is one INSERT. **Fix:** `countLookups` counts such filler look-ups straight on the objects `admitLinkLookup` counts
  them on (`hit` with `LINK_MEMBER_LIMITS` and `LINK_ORG_LIMITS`, the same times, the same order within each object), one
  `runInDurableObject` per object, and the test asserts each answer: admitted by both, no soft window named. That is
  exactly when `admitLinkLookup` answers 'ok' and does nothing more (no count to give back, no event, no marker), so the
  state left is the same; before, the filler look-ups asserted nothing in this test. The crossing look-ups, the failed
  write and the retry still go through `admitLinkLookup`. Mutation check: with the week's alert marked written even
  when its write failed, the test fails. After: 0.30 s alone. Loaded (load average mean 163, 24 burners): before median
  1.87 s, max 2.65 s; after median 0.57 s, max 0.93 s; 20 of 20 each side.
- **3. `display-safe.test.ts` "accepts and refuses exactly what the old patterns did …" (timed out at 5 s, load 112):
  pure CPU, already near its minimum.** It checks every code point (1 114 112), each alone and inside text, against both
  rules: 4.4 million calls of the rule (the subject) and, before, 4.4 million of the old patterns (the oracle). Alone
  0.44 s; under load it gets a fraction of a core. Reproduced: 1 of 20 runs failed at 5.1 s (5 at a time beside 48
  burners, load average up to 137). **Fix, in two parts.** (a) Less work for the same check: the old patterns are each
  one character class holding neither `a` nor `b`, so their answer for `a${c}b` is their answer for c; they are asked
  once a code point (the test asserts neither matches `ab`), half the oracle's calls; every code point, alone and
  inside text, is still checked against both rules, and a mismatch now says which. 0.44 → 0.35 s alone. (b) What
  remains is the rule itself on every code point, so this sweep and the next ("displaySafeLine replaces exactly …",
  2.2 million calls, 0.18 s alone, up to 2.3 s loaded) each get a limit of their own, 30 s, with the measurements in a
  comment: the last resort D944 named, justified per test. Side by side under load (load average mean 238): before
  median 2.3 s, max 3.3 s; after median 1.9 s, max 2.9 s; 20 of 20 each side.
- **4. `secret-scan.test.ts` "catches every Hana secret shape …" (timed out at 5 s): 40 processes a run.** The test runs
  `scripts/secret-scan-selftest.mjs`, which wrote each of the 39 cases into its own folder and ran gitleaks once a case,
  then once for the look-alikes: 40 gitleaks starts (each loading the config and compiling its rules), and the file's
  three tests each run it. 0.75 s a self-test alone; under a busy machine's process and CPU contention, past 5 s.
  **Fix (the self-test, not the test):** the cases and the look-alikes are written into their folders as before and
  gitleaks runs once over all of them; each finding is the case's whose folder holds the file, and a finding outside
  every folder fails the run. The path a rule sees is the same full path as before (checked: gitleaks reports and
  matches the path under the folder it was given, `root/caseN/…` either way), so path rules (`hana-secret-file`) see
  the same strings. Checked: the new and old self-tests print the same line for every case; a config with
  `hana-vault-kek` renamed fails four cases; the test that runs gitleaks' defaults alone still fails as it must. The
  report file now goes beside the scanned folder, not in it. After: 0.06 s a self-test. Side by side under load (load
  average mean 117, max 256, 48 burners): before median 2.85 s, max 3.17 s; after median 0.36 s, max 0.52 s; 20 of 20
  each side.
- **Neighbours of the same shape, changed with them.** `platform-limits.test.ts`: "one org alternating … within one
  second", the isolation tests with 5 and 19 other orgs (17 100 and 54 900 round trips; their 180 s limits), the hard
  ceilings with 20 orgs (48 000; 240 s), L3's random retries (1 200; 120 s) and token conservation (3 000 with its state
  reads; 120 s): inside the object, their raised limits removed (the suite's 30 s). Loaded, before → after (medians):
  19 other orgs 37.8 s → 0.69 s (max 44 s → 1.06 s), 5 other orgs 12.0 s → 0.24 s, 20 orgs 29.8 s → 0.69 s, token
  conservation 3.2 s → 1.8 s. `user-linking.test.ts`: "an org: 1000 a UTC day …" (D942's 120 s removed; its 1 000
  filler look-ups counted on the objects, each answer asserted, the alerts' soft windows named past 30 a member and past
  200 and 500 for the org; unlike the old look-ups through `admitLinkLookup`, it no longer writes those alert events
  while filling: their writes are the subject of the alert tests, which still go through `admitLinkLookup`, D956;
  loaded 6.5 s → 0.81 s median, 7.3 s → 1.1 s max), "the alert …" (its org-day filler, 159
  look-ups) and "the week …" (its 500, each asserted admitted with no soft window: the same claim as "no daily alert";
  2.2 s → 0.25 s). `console-kill-limits.test.ts` and `surface-buckets.test.ts`, the same simulated-time loops on the
  limiter through the stub (in a whole suite run the second- and third-slowest tests of the API, 38.5 s and 28.4 s):
  in `console-kill-limits.test.ts` "sustained: four orgs …" (180 s), "100 orgs each trying 5", "100 orgs … over three
  hours" (3 000 round trips under the suite's 30 s), the retries (120 s), token conservation (180 s) and the hard
  ceiling with 20 and 100 orgs (240 s); in `surface-buckets.test.ts` both console floods and the platform flood (180 s),
  "5 or 20 organisations" (120 s), both floods at once (240 s), token conservation (240 s) and the interleaved retries
  (120 s): inside the object, their raised limits removed. Loaded (both files side by side with the old ones, load
  average mean 49, 16 burners; 20 of 20 each side), before → after, median (max): console flood of 10 orgs 25.5 s
  (37.8 s) → 0.30 s (0.61 s); of 3 orgs 21.1 s (32.0 s) → 0.19 s (0.32 s); both floods 20.0 s (23.8 s) → 0.29 s
  (0.75 s); "sustained" 15.0 s (17.4 s) → 0.23 s (0.34 s); 100 orgs' hard ceiling 25.4 s (30.1 s) → 0.37 s (0.47 s);
  "over three hours" 6.7 s (11.9 s) → 0.24 s (0.43 s); the token-conservation tests 7.4 s (17.3 s) → 1.9 s (2.2 s) and
  6.1 s (6.5 s) → 3.0 s (3.2 s), now their own per-step assertions. Mutation check: with an ordinary platform call also writing the console's bucket (the fault
  D938 fixed), the in-object surface tests fail. `display-safe.test.ts`' second sweep (above). In the scripts package,
  `platform-guide-java.test.ts` "compiles as printed …": two JVM runs, 1.3 s alone and up to 4.9 s of vitest's 5 s in the
  same loaded runs (10 at a time, load average about 120): nothing to remove, so a limit of its own, 30 s, with the
  measurements in a comment.
- **Found by this branch's own verify (first attempt): `platform-request.test.ts` "invalid self-revokes go through the
  key's windows like any call …" timed out at 30 s** (0.38 s alone; its file took 153 s in that run against 40 s in a
  whole-suite run earlier, the other agents' load back to about 80 during it). The same cause through the real handler:
  120 signed requests one after another, each several limiter round trips, D1 and a signature check, to show 60 recorded
  and "the rest 429"; the 60 past the limit were the same four invalid bodies 15 times each. **Fix:** 64 requests, the
  minute's 60 and then one of each invalid body, which must be exactly `[429, 429, 429, 429]`; the limit, the 60
  recorded, nothing stored past it and the valid stop after it all asserted as before. 0.27 s alone. Mutation check:
  with the self-revoke's path let through a full key window, it fails. Through the real handler, it stays on the
  stub: that path is its subject.
- **The API's whole suite, before and after** (its main config, as `pnpm verify` runs it first; the old and the new
  suite one at a time, alternately, twice each, beside 16 CPU burners; load average mean 85, max 132; every run
  passed): the suite 254–268 s before, 135–151 s after. Inside it, before → after: "six orgs …" 64.5 s and 97.1 s (of
  its 120 s) → 45 and 72 ms; "an alert whose write fails …" 6.5 s and 18.9 s → 0.54 s; "an org: 1000 …" 15.1 s and
  35.3 s → 0.58 and 0.88 s; "with 19 other orgs" 25.7 s and 32.9 s → 0.52 and 0.67 s; console-kill-limits' "sustained"
  35.0 s and 73.4 s → 45 and 74 ms; surface-buckets' console flood of 3 orgs 72.5 s and 76.2 s → 68 and 82 ms. This is
  where the failures happened: the same tests run alone beside burners never failed (as D944 found, a plain loop
  doesn't give the suite's own contention).
- **No product fault.** The time was the tests' own round trips and processes. In production each request makes one
  call to each limiter object it needs; `admitLinkLookup`'s two sequential calls (the member's count is given back if
  the org's refuses) and its alert write behaved as designed in every run, and under contention nothing was admitted
  that should not have been.
- **Not done, and why.** No retries, no blanket limits. Left as they are: the tests whose real clock is the subject
  (`platform-limits.test.ts`' 5 s body deadline, 3 s upload and 11 s D1 stall; D942's (2)); the real-handler scenarios in
  `console-kill-limits.test.ts` (4, 20 and 40 other orgs, their 120–300 s limits; each step is a ConsoleRpc call
  against D1) and `surface-buckets.test.ts` ("through the real handlers"); `user-linking.test.ts` "a member: 60 an
  hour …" (its 300 look-ups are its subject, through `admitLinkLookup`: 1.8 s median, 2.5 s max loaded). **Still open
  from D942:** `popup-close.spec.ts`' quick-close cases on the real clock (To confirm, 7), untouched here.
- Address impact: **none.** Tests, the secret-scan self-test and docs; no contract, key, path or derivation change.

