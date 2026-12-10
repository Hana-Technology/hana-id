### D475. A limiter call's row reads don't depend on how many single-use markers the object holds
- Date 2026-11-09 · Status: decided while building, confirmed by the user 2026-11-09 · Built: `apps/api/src/rate-limiter.ts` (`reserve`,
  `scheduleMarkerSweep`, `prune`), `apps/api/test/rate-limiter-marks.test.ts` · H1's independent security review (low,
  cost) · Address impact: none
- Decision: `reserve` no longer sweeps expired markers on each call; the object's alarm deletes them. `prune` lists only
  the keys of the limits being hit (prefix `<name>@`), not every key. `homeGate`'s per-key limit and counter now read
  about three rows on the Home key's object however many markers it holds, where they read about two per marker: enough
  for one identity to spend a large share of the free tier's Durable Object row reads (D417) and fail every limiter
  closed.
- The alarm had to change too: `scheduleMarkerSweep` used to move an armed alarm out to each new marker's end, which on a
  shared object with steady traffic (`owner-actions:tokens`, `link-tokens`) never fires, and the per-call sweep was what
  was really cleaning those objects. The alarm is now armed only when none is armed, and it re-arms itself for the
  latest live marker. An expired marker is gone within one further marker lifetime (at most the longest the object sees:
  an owner token's `exp`, 10 min for a link claim, 20 min for a Home counter), and each marker is read at most a couple of
  times in all.
- Unchanged: a marker is refused while live and free from exactly `untilMs`, whether or not it has been swept; `release`;
  `hit`'s windows and refusals; every caller of `reserve` (owner and step-up tokens, identity proofs, link claims, mainnet
  demo proofs, Home counters).
- Options: a `limit` on the sweep (still a cost per call, and a sweep that can fall behind for good); Home's markers in
  their own object (fixes Home only, and adds a limiter call).
- Note, 2026-12-07 (branch `fix/reserve-sweep-alarm`, D956's fourth dated line): every call that writes a marker now
  answers only once the alarm is armed; if it can't be armed, the marker is taken back and the call fails (`hitMark`
  answers `marked: false` instead).

