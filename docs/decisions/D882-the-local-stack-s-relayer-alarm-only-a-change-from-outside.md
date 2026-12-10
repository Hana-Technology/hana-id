### D882. The local stack's relayer alarm: only a change from outside the alarm comes soon; while halted the product runs every 15 s
- Date 2026-11-19 · Status: the finding and the local fix decided while building (test tooling and tests only, no
  product code), to confirm; one open question for the Tech Lead (below) · Built: `apps/e2e/src/server/workers.ts`
  (`MemoryStorage`: `setAlarm`, `sync`, `runAlarm`; `MemoryNamespace` routes a direct `alarm()` call through
  `runAlarm`); tests `apps/e2e/test/stack.test.ts` ("soonAlarmMs: only a change from outside the handler fires soon"),
  `apps/api/test/evm-relayer.test.ts` ("while halted, the alarm comes back on its own cadence", and the next alarm
  asserted in the two `relayer_cannot_send` insufficient-funds tests); docs `apps/e2e/README.md`,
  `docs/operations.md` ("Trying the staff admin portal by hand on the local stack"). Number: D879 and D881 are taken on
  `feat/admin-gas-sponsorship-wording` and `feat/link-notice-wording` (not merged), so this is D882.
- What happened: on the hand-run local stack, after `staff-demo out-of-money` paused the relayer
  (`relayer_cannot_send`, `insufficient_funds`, one transaction waiting), its alarm ran about 4 times a second for 24
  minutes (5,714 `evm_relay_rebroadcast` log lines) until the lane was reset. Measured on this branch's own stack:
  77 such lines in 20 s before the fix, 1 after (then one every 15 s).
- The finding (product, nothing changed): in that state the product runs every 15 s, with no backoff and no spin.
  `#schedule` sets `now + EVM_RELAYER_ALARM_MS` on every run while a record is unmined and no endpoint took it
  (`urgent`), halted or not, and `alarm()` catches everything and sets 15 s itself. Pinned now for each pause, each
  halted run starting when its alarm is due: `relayer_cannot_send` (at send, and found by a later run) and
  `stuck_past_deadline` every 15 s exactly (5 runs each); `nonce_consumed_elsewhere`, `nonce_gap` and
  `foreign_transactions` (records a node took) 15 s after a change (the 60 s fee bump) else doubling, so 15 s, 30 s,
  60 s in turn; `key_mismatch` (nothing can be signed, so nothing changes) doubling to 5 minutes. None ever at or
  before now.
- The cause (local only): the in-memory storage fired any alarm asked for at most 15 s ahead after `soonAlarmMs`
  (250 ms on the hand-test lane and on the main stack's relayer). The relayer's own `now + 15 s` always fell in that
  window, so it ran again every 250 ms, for ever.
- Decision (the local stack): `soonAlarmMs` applies only to a change from OUTSIDE the alarm handler.
  1. An alarm set from outside the handler (a send, a staff action) at most 15 s ahead fires after at most
     `soonAlarmMs`, as before: the first run after a send or a staff tool still comes in 250 ms.
  2. An outside `sync()` (a request confirming its writes: the relayer's send does it after leaving a pending alarm
     at most 15 s away in place) brings that pending alarm's timer forward the same way, so a send made while the
     relayer's own 15 s alarm is pending is still looked at in 250 ms.
  3. An alarm the handler sets for itself, from anywhere in its awaited run, fires at the time it asked: 15 s, or the
     backoff, as deployed. The stored alarm (`getAlarm`) is always the time asked for; only the timer is shortened.
  4. An outside set or sync while a run is in progress makes that run's own later set soon too (in workerd the
     handler's set replaces the request's: there is one alarm; here the request's "soon" carries over). One outside
     change shortens at most that run's next alarm, so nothing loops.
  5. Which run a call belongs to follows the async context (Node's AsyncLocalStorage), not a flag: a request served
     while a run awaits is outside it; a nested run, or two runs side by side, each have their own; a call after its
     run ended is outside. A lane control's direct `alarm()` call (`POST /__e2e/lane/run`, a scenario's `until`) is
     a run too, so what it sets keeps its time.
  Who depended on the fast repeat runs: nothing in the suite (the test lanes' alarms run only by their controls; the
  scenarios reach each state with `run` and `until`). On the hand-test lane each staff tool's result shows at once or on
  the first run after it (250 ms: the tool's own reschedule is an outside set); checked by hand-equivalent requests for
  Fill a gap, Cancel, Close, Set the next slot number and Resume after a refill. The hosted demo's gas-free check-in
  never waited on the relayer's alarm: the send request itself polls the chain for the receipt (`waitForReceipt`) and
  answers "done"; the relayer's own record settles on the run 250 ms after the send.
- Open question for the Tech Lead (product, not changed): should the relayer back off while it is paused with a
  transaction no endpoint took? Today it tries every 15 s for as long as the pause lasts (5,760 tries a day of RPC
  calls and `evm_relay_rebroadcast` warnings). Backing off (up to 5 minutes, as for an accepted record) would cut that,
  but a refill or a fix would then be noticed up to 5 minutes later unless staff press Resume (Resume checks the
  network at once). While NOT paused the 15 s is deliberate (that record may hold every later one up).
- Rejected: (a) dropping `soonAlarmMs` (every hand step after a send or a staff tool would wait 15 s); (b) a flag set
  for the handler's duration (it would leak to a request served while the handler awaits, and a nested or concurrent
  run would clear it early); (c) a lower bound on any repeat timer (it would still run several times faster than
  deployed and hide a real spin); (d) changing the relayer to back off while paused (a product decision: the open
  question above).
- Security: test tooling only; nothing in production changes.
- Address impact: none.
- To confirm (decided while building): items 2 and 4 (an outside sync, or an outside change during a run, makes the
  next alarm soon).
- Open question answered by D890 (2026-11-23): while paused for money the relayer now runs every 15 s for the pause's
  first 10 minutes, then every 60 s (with or without a record waiting), so a refill is noticed within about a minute and
  restarts it by itself (D890's checks); about 10,000 provider calls a day instead of 35,000. Other pauses keep the
  cadence pinned above.


Superseded by: D890: A pause for money ends by itself after a refill when every check passes (at most 3 a UTC day, not within 30 minutes of the last one), recorded and raised as `evm_relay_auto_resumed`; every other pause as before; while paused for money every 15 s for 10 minutes, then every 60 s; the steps ask for the real minimum once and say it restarts by itself (was: D851: nothing clears a halt by itself; only staffResume; D882: while paused with a record no endpoint took, the relayer runs every 15 s for as long as the pause lasts; the out-of-money steps "Send at least {lowBalanceEth + dailyBudgetEth} … press Resume")
