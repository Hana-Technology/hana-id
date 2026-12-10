### D937. No organisation's console suspensions or kill-switch budget are blockable by other organisations: kill switches in a budget class of their own (each org's kill bucket and a global one, each org's first 5 a minute past it), suspensions out of the console's breaker on the org's own 20 a clock hour, the console breaker's first 3 an org past the global 20 within a global overflow of 60 (a hard 80 an hour), rotation stays in the breaker, no token refunds
- Date 2026-11-26 · Status: **built** (branch `fix/console-kill-limits`, from `next`, not merged, not deployed); the fix
  of D935's point 8 **approved by the Tech Lead 2026-11-26**; the design and every figure below are the coordinator's,
  **to confirm (the Tech Lead)**, but for points 1, 8 and 9 of "To confirm", **settled by the Tech Lead 2026-11-26**
  (below; 9 built as D938) · Relates to D935 (point 8 of its "To confirm", its residual risk (g), its recorded
  open point on the console `revokeKey`'s reserve tokens), D228 (the console's reserve and share), D918, D930 · Built:
  `apps/api/src/rate-limiter.ts` (`ConsoleAdmission`, `consoleAdmit`, `consoleSettle`), `changes/guard.ts`
  (`CONSOLE_LIMITS`, `CONSOLE_SUSPENSIONS`, `withStopQuota`, `withSuspensionQuota`), `rpc/console.ts` (`setSuspended`,
  `rotateKey`), `rpc/common.ts`; the e2e admin lane's allow-all `consoleAdmit` answers `at`
- **What was recorded.** D935's point 8: the console's suspend and web address removal stay under the console's breaker
  (5 an org, 20 across orgs a rolling hour), so four organisations using their 5 fill the global 20 and every other
  organisation's console suspensions and removals are refused for up to an hour. An owner suspending a compromised app
  must never be refused because of other organisations. D935's residual risk (g): the console's own budget's reserve
  and refunds, not reviewed again.
- **What was found at the bucket level (proved on the code before this branch, against the real `console-rpc` object
  and the real handlers).** Kill switches spent the shared buckets' reserves (the last 10 of an org's 40, the last 20 of
  the global 60, at most 12 reserve tokens an org a minute), so:
  1. **Other orgs' ordinary calls cut every org's kill switches to its share.** Four orgs reading every 100 ms hold the
     global bucket at its reserve; a victim trying a kill switch (cost 5) once a second had 4 of 60 admitted in the
     minute, 56 refused `budget_reserve`.
  2. **Two orgs' stops that change nothing emptied the reserve.** With two orgs' reads at the reserve, two orgs whose
     console revocation quota (D935) was full fired 4 revocations, each refused by the quota (`rate_limited`, nothing
     revoked) but keeping its reserve tokens (`rate_limited` isn't among the settled outcomes); the victim's suspend was
     then refused (`{"ok":false,"code":"rate_limited"}`, the app not suspended; the object's answer `budget`, 1 s). The
     same for an owner action's safety method refused by its precheck (`forbidden`) and any `internal`.
  3. **Sustained**: with 40 or 160 orgs spending their 12-token shares a minute on such refused stops, the victim had 3
     of 60 admitted. The refusal lasted only while the flood went on (the global bucket refills 30 a second), but it
     scaled with the number of organisations, which the console doesn't cap.
  4. The same class of bugs D935 removed from the platform's path: refunds into the shared bucket, and a settlement
     matching its reserve entry by its time alone (two same-millisecond takes of one org swapped, the share undercounted
     by the difference). Not a token-minting refund (the refund never exceeded what was taken), but all of it was
     replaced, not patched.
- **What it does.**
  1. **Two budget classes that never charge each other** (as the platform's, D935). An **ordinary** member call takes
     its cost from its org's bucket (10 statements a second, burst 40) and the console's global bucket (30 a second,
     burst 60), with **no reserve** (nothing left for the reserve to protect). A **kill switch** (`setSuspended(true)`,
     `removeOrigins`, `frameOnlyOrigins`, `turnOff`, `revokeKey`, `removeLabels`, `cancelPlatformKey`, an owner
     action's safety methods) takes its cost from its org's **kill bucket** (`console:kill:org:<org>`, 1 a second,
     burst 60: 10 of the largest kill switch, 6, at once, 10 a minute after) and the console's **global kill bucket**
     (`console:kill`, 10 a second, burst 300: 50 at once, 100 a minute), and nothing else.
  2. **Each org's floor through the global kill bucket.** Each org's first 5 kill switches of a rolling minute
     (`console:kill:floor:org:<org>`, every admitted kill switch counted) pass whatever the global kill bucket holds,
     still taking what it holds (never below zero). Five: one app's every stop in one minute (suspend it, remove its
     web address, revoke its key, turn off raw signing or the policy, cancel a platform key). The global kill bucket
     bites only when more than ten orgs use kill switches at their full rate at once (10 = 10 × 1 a second).
  3. **No token is ever given back.** A kill switch that changed nothing (a no-op, a refusal by its quota) has paid
     its own org's kill bucket and floor; the only refund left is exact: a breaker call that changed nothing gets its
     breaker slot back (`consoleSettle`), as before.
  4. **Suspension is a pure, reversible stop: out of the breaker.** `setSuspended(true)` is held instead to its org's
     own 20 a clock hour (`CONSOLE_SUSPENSIONS` on `console-stops:<org>`, the object D935 gave `revokeKey`), taken just
     before the batch, so a suspension that changes nothing (already suspended, not found) never counts and a take-over
     of the platform's suspension (a write, D930) does; given back when the batch fails with no ledger row; a limiter
     error refuses it (`internal`, fail closed, as the revocation's). 20: every app of an org of up to 20 apps in one
     hour (one app per partner is recommended, D926; a platform org creates at most 10 by default, against the
     platform's 60 suspensions for its 10), with room for a suspension made again after a resume; low enough to bound
     suspend-and-resume churn (5 statements each) on the hot D1. **Resume** stays what it was: an ordinary call
     (`setSuspended(false)`: the org's and the global ordinary buckets, not a kill switch, not in the breaker, not
     counted), the console asking for a fresh sign-in first (the `app.resume` action).
  5. **The breaker keeps removals, frame-only tightenings, rotations and a web-client change** (5 an org, 20 across
     orgs a rolling hour). With the global 20 full, **each org's first 3 of its rolling hour still pass while a global
     overflow (`console:breaker:overflow`, 60 a rolling hour) has room**, counted there and on the org's and the global
     list (an admission answers `overflow: true`; its settlement gives the slot back on all three). Three of five: one
     incident's removals on up to three apps (one removal call can remove every web address of one app); a floor of 5
     would leave the global count meaningless. Refused by the global count, the object's wait is the sooner of the
     global list's slide below 20 and the later of the org's floor's and the overflow's slides (a retry then is
     admitted); with the org's own 5 full too, the later.
     **What the global breaker is for, and why the overflow is bounded** (after the automated review of this branch's
     first commit, Medium: a floor alone made the ceiling 3 × N + 20, unbounded since console organisations aren't
     capped): a hard ceiling on mass destructive changes across many organisations at once (many stolen owner sessions,
     or one console bug every session runs), so staff can react before partners' users are signed out everywhere. Only
     owners make these calls, and only a staff invite creates an organisation (D89: a member can't), so holding many
     organisations is costly but not impossible over time. **The hard ceiling: 20 + 60 = 80 breaker calls across every
     org in any rolling hour** (non-floor admissions need the global count under 20, floor admissions the overflow
     under 60), however many organisations. 60 is 20 organisations' floors: a burst three times the global limit,
     which no shared incident of a few partners reaches, so the floor holds for every org in all but a flood by
     dozens of organisations. **What that gives back** (the trade-off): about 24 organisations' owners at once (4
     filling the global 20, 20 more spending their 3; 80 calls, each one whose batch ran: after PR 164's review a refusal
     before the batch gives its slot back) can again refuse every other org's console removals,
     frame-only tightenings and rotations for up to an hour, where before D937 4 organisations and 20 calls did it. The
     victim can still suspend the app (never refused by other orgs: its own 20 and its kill floor), revoke its keys,
     turn things off, and ask staff, whose removal in the admin portal is never limited. **The platform's breaker floor
     (D935) has the same shape and is already bounded**: by the cap of 20 organisations with the platform on, at most
     5 × 20 + 30 = 130 removals an hour; unchanged here.
  6. **Rotation stays in the breaker, as an ordinary call.** It stops nothing now (the old key works for its 24 h grace;
     `revokeKey` is the immediate stop, outside the breaker and never blockable by other orgs), so it needs no kill
     switch's guarantee; but it can't be undone (an unwanted rotation breaks the partner's site when the grace ends)
     and it creates a key, so it stays destructive. What rotation does is unchanged.
  7. **Honest waits per stage.** `consoleAdmit` answers the longest wait among everything the call is short of on that
     object (the org's or global ordinary bucket, the org's kill bucket, the global kill bucket unless within the
     floor, then the sooner of its refill and the floor's slide, the breaker as in 5); a cost no bucket can hold is an
     hour. The suspension and revocation windows answer their clock hour's end. **The RPC answer carries no wait**
     (`RpcFail` has none; the console shows its own message): unchanged here, listed below.
  8. **Unchanged:** staff (`AdminRpc`) uncounted and audited as today; every role check, fresh sign-in, audit row and
     what each action does; the link cancels' own limits; the platform's limits and tests; the one `console-rpc`
     object, its monotone clock.
- **The bounds.**

  | Limit | Before this branch | Now |
  |---|---|---|
  | Console kill switches' budget | the shared buckets with reserves: the last 10 of the org's 40 and the last 20 of the global 60, at most 12 reserve tokens an org a minute | the org's kill bucket (1 a second, burst 60) and the global kill bucket (10 a second, burst 300) only; each org's first 5 a rolling minute past the global one |
  | Ordinary console calls | org 10 a second, burst 40 (30 usable); global 30 a second, burst 60 (40 usable) | org 10 a second, burst 40; global 30 a second, burst 60; no reserve |
  | Token refunds | a kill switch that changed nothing gave its reserve tokens back, charged to its org (which could go below zero) | none |
  | Console breaker: what it counts | suspend, rotate, remove, frame-only, a web-client change | rotate, remove, frame-only, a web-client change |
  | Console breaker numbers | 5 an org, 20 across orgs a rolling hour (20 at most) | the same; past the global 20 each org's first 3 of its hour while a global overflow of 60 has room (80 at most) |
  | Console suspensions | the breaker (5 an org with every other destructive call) | 20 an org a clock hour, only those that change something; never another org's |
  | Console resume | ordinary | ordinary (unchanged) |
  | Console `revokeKey` | 20 an org a clock hour (D935), spending the reserve | the same 20, on the kill buckets |
  | Console rotation | breaker, ordinary budget | unchanged |
  | Staff (`AdminRpc`) | uncounted | uncounted |
  | Console's hard ceiling on the hot D1 | every console call: 1 860 statements in a first minute, 1 800 a minute after | ordinary 1 860 then 1 800; kill switches min(120 N, 900 + 30 N) then min(60 N, 600 + 30 N) |

  **The hard ceiling from console kill switches**, N the organisations using them: per org its own 60 + 60 in a first
  minute and 60 a minute after; together the global kill bucket's 300 + 600, then 600 a minute, plus each org's floor
  beyond it (5 calls of at most 6: 30 a minute an org). So **min(120 N, 900 + 30 N) statements in a first minute and
  min(60 N, 600 + 30 N) a minute after**: 1 200 at N = 20 (20 a second), 3 600 a minute at N = 100 (60 a second, the
  platform's whole ceiling again), 18 600 at N = 600. **Console organisations are not capped** (unlike the platform's
  20, D935): the floor's part grows by 30 statements a minute per organisation, without bound; today the bound on N is
  staff's onboarding (a new organisation comes only from a staff invite, D89: a member can't create one, and it has
  apps only once staff assign it a scope). The trade-off: a guaranteed floor for
  every organisation means a ceiling that grows with the organisations; a fixed ceiling means a floor some
  organisations don't get under a flood. Proposed bound (to confirm): keep the floor, review it before the console
  passes 100 organisations (lower it to 3, 18 a minute an org, or cap the organisations as the platform does).
  Before this branch the console's kill switches were inside its 1 860 / 1 800; they are now on top of it.
  **What a compromised console session can do in an hour**, at most, per organisation: suspend 20 apps (before: 5
  destructive calls of any kind; staff and the owners resume), revoke 20 publishable keys (unchanged), make 5 breaker
  calls (3 of them past a full global count while the overflow has room), and turn off, remove labels and cancel platform keys at its kill rate (10
  a minute); suspending and removing are an owner's in the console.
- **Tests** (`apps/api/test/console-kill-limits.test.ts`, its own database and objects, the real `console-rpc` object
  and the real ConsoleRpc handlers; `rpc-cas.test.ts`, `platform-keys.test.ts`, `platform-ops.test.ts`,
  `platform-request.test.ts` updated where they named the reserve or counted suspensions in the breaker):
  - the limits as built; a kill switch takes only its org's kill bucket and the global kill bucket, an ordinary call
    never a kill bucket; a settlement gives back a breaker slot only, never a token;
  - the starvation above now gone: two orgs' revocations refused by their quota leave a third org's suspend and
    removal passing; four orgs reading at full rate, with and without 4 more flooding kill switches, leave a victim's
    kill switches at its own rate (12 of 12 in the minute; before: 4 of 60);
  - **a victim beside 4, 20, then 40 organisations exhausting their limits** (each with its 20 suspensions and 20
    revocations of the hour used, rotating until its breaker refuses, then firing stops that change nothing until its
    own kill bucket refuses, and one more between each of the victim's calls; one stop of the victim every 12 s): its
    20 suspensions (its own limit) pass in all three, its 21st is refused; its 3 removals (its floor) pass beside 4 and
    20 (48 of the overflow used), and beside 40 (the overflow full: 80 breaker calls, the ceiling) are refused, as is
    its 4th in every case; staff's removal passes; with 40 others the global kill bucket is kept empty (the victim's
    suspensions passed on its kill floor), with 4 it isn't;
  - the breaker's hard ceiling: 100 orgs trying 5 each at once, exactly 80 pass; 100 orgs at random times over three
    hours, no rolling hour above 80 (and one at 80); the overflow full, a victim under its floor refused with the sooner
    of the global count's and the overflow's slides (30 min), refused a second earlier, admitted at it; its suspension
    passes; a settlement gives back exactly one slot from the lists the call was on (the overflow only for an overflow
    admission, beside another of the same millisecond); through the handler, a removal on the overflow that changed
    nothing (`not_found`, `version_conflict`) leaves all three lists as they were, a real one adds one to each;
  - parallel calls at each edge: 5 suspensions at 18 of 20, exactly 2 pass; the breaker's floor (global 20 full, an
    org at 2 of 3), 3 removals at once, exactly 1; the overflow (58 of 60), four orgs' removals at once, exactly 2,
    their suspensions all passing; the org's breaker (4 of 5), 3 rotations at once, exactly 1; the kill
    floor (global kill bucket empty, an org at 3 of 5), 4 suspensions at once, exactly 2;
  - no-ops: 30 suspensions that change nothing (already suspended, not found) count nothing towards the 20, a
    take-over of the platform's suspension counts; 40 orgs flooding no-op stops leave another org's kill bucket, floor,
    breaker list, ordinary bucket and both quotas exactly as they were, and its stops pass with the global kill bucket
    emptied;
  - fail closed: a limiter error refuses a suspension and a removal (`internal`, nothing written), and so does an error
    of the org's stops object alone; staff's 30 suspensions and a removal pass with the org's limits used up, audited
    as `hana`; a resume passes with the org's kill bucket empty and waits with its ordinary bucket empty; the setup of
    `setSuspended(true)` (kill switch, no breaker), `setSuspended(false)` (ordinary) and `rotateKey` (ordinary, breaker);
  - honest waits: a property test over three seeds (30 orgs; every refusal retried exactly at its stated time and
    admitted; `budget_org`, `budget`, `budget_kill`, `budget_kill_global`, `breaker_org` and `breaker_global` all met);
    the breaker past the floor answering the sooner of the two expiries, whichever it is (one second earlier refused);
    a kill switch past its floor answering the sooner of the refill and the floor's slide, and with its own bucket
    short too, the later;
  - token conservation: three seeds of random admits and settles, stale and future caller times, clock jumps, costs 0
    to 1 000, 24 orgs: every bucket (the org's and global ordinary, the org's and global kill) at or below its start plus
    its refill on the object's clock less what it gave, never negative, its `at` never past the clock;
  - the hard ceiling at N = 20 and N = 100 over ten idle minutes and two burst minutes (within min(120 N, 900 + 30 N)
    and min(60 N, 600 + 30 N), each org's floor reached);
  - untouched and passing: `platform-limits.test.ts` and the freeze-mirror interleaving test.
- **After PR 164's independent review (2026-11-26)** ("simple and sound enough to merge"; nothing Medium or above
  introduced; small items), each fixed or recorded, with tests (`console-kill-limits.test.ts` "after PR 164's review"):
  - **Low (proved), fixed: a breaker call refused without changing anything kept its slot.** Only `not_found`,
    `conflict`, `version_conflict`, `already_applied` and `bad_request` were settled, so a web-client change refused
    `policy_invalid` (a session TTL lowered under a stored or proposed policy, before any write) or `near_unavailable`
    held its org's, the global and the overflow slot (the reviewer's run: the global 20 full, one org with a pending
    policy proposal, four such calls: 20/0/0 → 23/3/3, the app row unchanged). So, contrary to what this entry said
    before, holding breaker and overflow slots did **not** need calls that change something. **Now:** `runWrite` marks
    the writer `batched` just before it sends its batch, and a call refused before that is settled whatever its code;
    once a batch was sent, only the outcomes above are (the commit row didn't apply), and an unknown outcome
    (`internal` after the batch) keeps its slot. Safe: every breaker call (`removeOrigins`, `frameOnlyOrigins`,
    `rotateKey`, `updateSettings`) changes state only through that one D1 batch, with no other effect, so no batch
    means nothing changed; a call that did change something always sent its batch and is settled only when D1 says
    its commit row didn't apply. Holding a slot now takes a call whose batch ran. Tested: the reviewer's sequence (the
    lists as they were, the org's 3 floor removals still passing), a web-client change to the client already set
    answering `ok` six times with no slot kept (the no-op case `rpc-cas` lost when the suspension left the breaker),
    and a batch failing with an unknown outcome keeping its slot.
  - **Low (reasoned), accepted and recorded: one compromised owner session can hold its own org's kill bucket near
    zero cheaply.** An `ownerAction` safety method that changes nothing (a precheck refusal) costs 2 kill tokens; sent
    about every 2 s it keeps the org's kill bucket (1 a second) under 5, so the real owner's console suspend (5) or
    removal (6) is refused for as long as the script runs (before this PR, from the org's ordinary bucket of 10 a
    second, it took about 5 calls a second). Not fixed: charging the kill bucket only once a call is known to write
    would let pre-checks run free (a probe), and a separate budget for them is machinery; the fix isn't a few lines with
    an obvious proof. Mitigations: staff's stops (the admin portal) are never limited, the platform's stops are
    separate, and an owner removes the hostile member.
  - **Notes:** an organisation's own kill switches now run at about 12 at once (60 tokens at a cost of 5), then one
    every 5–6 s (before: from the org's ordinary bucket, 10 statements a second); residual risk (g) corrected below;
    the follow-ups below added to "To confirm". Nothing was settled by the Tech Lead then (three points were later:
    "Settled by the Tech Lead", below).
- **Settled by the Tech Lead (2026-11-26)** (he answered "ok" to the three recommendations):
  1. **The removals trade-off is accepted** (point 1 below): a hard ceiling of 80 console breaker calls an hour across
     every organisation (the global 20 and the overflow of 60); about 24 organisations' owners at once making 80 calls
     whose batch ran can refuse a victim's console removals, frame-only tightenings and rotations for up to an hour,
     while suspensions, revocations and staff's removals are never refused.
  2. **The own-organisation weakness is accepted** (point 8 below): one compromised owner session can hold its own
     organisation's kill bucket down (`ownerAction` safety calls that change nothing, 2 tokens about every 2 s);
     staff's stops are unlimited, and an owner can remove the member.
  3. **The follow-up is approved** (point 9 below): the platform's ordinary calls stop using the console's
     `console:bucket`. **Built as D938.**
- **To confirm (the Tech Lead):** (points 1, 8 and 9 settled, above; the others open)
  1. **Settled (above): bounded.** **The trade-off on removals: a hard global ceiling against never refusing a victim's removal.** The console
     breaker's floor at 3 of each org's 5 a rolling hour, within a global overflow of 60 a rolling hour: a hard 80
     breaker calls an hour across orgs. Bounded (built): about 24 organisations' owners at once (80 calls whose batch
     ran) can refuse other orgs' console removals for up to an hour, while suspensions, revocations and staff's
     removals are never refused. Unbounded (the floor alone): no org's first 3 removals are ever refused, but removals
     across orgs grow 3 an hour per organisation with no cap. **Recommended: bounded**, since the real emergency stop
     is the suspension, which is never blockable, and a hard ceiling on mass removals is the breaker's whole purpose;
     revisit the 60 (or the 3) if the console's organisations grow past about 100.
  2. The console's kill buckets: each org 1 statement a second, burst 60 (10 kill switches at once, 10 a minute; about
     12 at once of cost 5, then one every 5–6 s); every org together 10 a second, burst 300.
  3. Each org's floor through the global kill bucket: its first 5 kill switches of a rolling minute.
  4. Console suspensions at 20 an org a clock hour, apart from the breaker; resume unchanged (ordinary).
  5. Rotation stays in the breaker as an ordinary call (not a stop).
  6. The reserves removed: ordinary console calls now have their buckets' whole burst (40 an org, 60 together, from
     30 and 40); the console's kill switches are on top of the console's 30 statements a second.
  7. The bound on the number of console organisations: the kill-switch ceiling grows by 30 statements a minute per
     organisation with no cap. **Proposed backstop (the reviewer's), not built:** give the kill floor to at most M
     distinct organisations a minute (hard ceiling 900 + 30 M statements in a first minute), as the platform's
     `platform:kill:orgs`; trigger: before onboarding passes about 50 organisations, or before the one-partner gate
     lifts on mainnet.
  8. **Settled (above): accepted.** The accepted weakness above: one compromised owner session can hold its own org's kill bucket under a stop's cost
     with `ownerAction` safety calls that change nothing (2 tokens about every 2 s); mitigations: staff's stops are
     unlimited, an owner removes the hostile member.
  9. **Settled (above): approved; done by D938.** Stop charging the platform's ordinary calls to the console's
     `console:bucket`, so the two surfaces never share a bucket (their combined ordinary ceiling 1 800 → 2 400
     statements a minute: the console's 30 a second and the platform's 10 a second apart). See residual risk (g).
  10. The RPC answers carry no retry-after; the console shows a fixed "try again" message for a refused stop.
  11. **Open point (pre-existing):** no playbook covers the console's `breaker` security event (org or global).
  12. **Related open point, not built (from D935's point 7):** console key creation has no quota, so a hostile console
      member can create and revoke 20 keys and use up the org's 20 console revocations for the rest of the clock
      hour; owners still suspend, and staff and the platform revoke. Possible fix: a console key-creation quota
      (counted on `console-stops:<org>`, before the batch, as these).
- **Residual risks.** (0) The breaker's bounded overflow (above): about 24 organisations' owners at once, 80 breaker
  calls whose batch ran, refuse every other org's console removals, frame-only tightenings and rotations for up to an
  hour (before D937: 4 organisations, 20 calls); suspensions, revocations, the other kill switches and staff's removals
  stay open. (a) Under a coordinated flood by more than ten organisations' members at once, an org's kill switches
  beyond its 5 a minute wait for the global kill bucket (seconds); its first 5 never do. (b) The ceiling grows with the
  number of organisations (above). (c) An org's own no-ops (a script, a person clicking fast) use its own kill bucket
  and floor; a compromised owner session can hold it down (above). (d) The suspension and revocation windows are clock
  hours (up to 40 across a boundary). (e) A hostile owner can spend the org's 20 suspensions with suspend-and-resume
  cycles (each resume a fresh sign-in); an owner can do far more, and staff clear any suspension. (f) A compromised
  console session suspends up to 20 apps an hour instead of 5. (g) **A console ordinary flood starves the platform's
  ordinary calls; this was already true on `next` before D937** (the reviewer measured 0 admitted on both branches
  with three organisations' members flooding reads): `platformAdmit` needs `console:bucket` at the call's cost plus 30,
  which protects the console from the platform, not the reverse; the console's ordinary calls taking the bucket to
  zero (where the reserve used to stop them at 20) changes nothing for that. This PR improved the kill-flood cases
  (platform ordinary calls admitted beside a console kill flood 1 of 300 → 93 of 300, since console kill switches no
  longer touch that bucket); the platform's kill switches never use it. Follow-up in "To confirm" 9. **Fixed by D938**
  (the platform's ordinary calls on its own buckets only: beside 3 or 10 organisations' console floods, every
  network's ordinary calls exactly as with no console traffic, 164 of 900 tries, the platform's whole 10 a second).
- **Docs:** `security.md` (the console's bound in "Invariants"), `api.md` ("Breaker and budget", the limiter's keys, the
  objects), `operations.md` ("The partner console's kill switches"), `architecture.md` (the RPC writes row); the
  console README lists no limits.
- Address impact: **none.** Limiter state and admission rules; nothing touches the contract, a key, a path or an
  address derivation.

