### D681. A hidden tab pauses the share check and checks at once when shown again
- Date 2026-11-10 · Status: **confirmed by the user 2026-11-10** (as built) · Built: `onVisibilityChange`, `statusReadWanted`, `VaultHost.visibility`
- Decision: the share check runs only while the tab is shown (`document.visibilityState`, which a frame takes from its tab). Hidden: no share reads. Shown again (a page restored from the back/forward cache included): one read at once if the interval has passed since the last answer, else the timer goes on; being shown counts as activity (D694). A policy app's background read keeps running while hidden, as before, at the idle pace once nothing happens (D684).
- Why: a hidden tab can't start an approval (the launcher or the partner's button needs a click in the shown tab), browsers throttle hidden timers anyway, and D682 and D692 check before every approval signature and cached identity token, so "about a minute for a tab someone is using" holds at no cost for hidden tabs.
- Residual: after a sign-out, a hidden tab keeps the key in memory and reports `logged_in` until it is shown, its idle limit, a reload or its next signature or identity-token request (which end it); it can complete no signature and hand out no cached token meanwhile.
- Amended 2026-11-10 after the re-review (Low 6): a `pageshow` with `persisted` (a back/forward-cache restore) is handled as the tab being shown, beside `visibilitychange`.


Amends: D465, D662
