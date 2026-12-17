### D1155. An approval window's reload no longer rejects its request
- Date 2026-12-17 · Status: **decided by the hana-id-build session as a bug fix (no wording or contract change), for the Tech Lead's review** · Branch: `fix/approve-reload-no-reject`
- **Decision.** `/approve` answers nothing when its page goes away (`pagehide`): it only stops and clears the guard,
  so nothing can be approved once it is gone; a page shown again from the back/forward cache (`pageshow` with
  `persisted`) reloads, says hello and gets a fresh guard. A closed window's request is still rejected (4001) by
  the vault's 0.5 s poll of the window's `closed`, whichever page opened it; a reloaded window says hello and the
  vault sends it the request again, as it already did in Chromium and Firefox.
- **Why.** `pagehide` fires for a reload as for a close, and the page can't tell them apart. The Reject it posted
  there reached the vault only in WebKit (Chromium and Firefox deliver it with `event.source` null, and the vault drops
  it), so in Safari a reload silently ended the request with 4001 and the window then waited 8 s with nothing to show
  (the D1128 hand check). The closed-window poll was already the only path that worked in Chromium and Firefox.
  Nothing else depended on the `pagehide` Reject: the window can't be closed unseen by the poll (`/approve` sends no
  COOP; a window opened with `noopener` or with its opener cut never says hello, so it shows nothing to reject; a
  COOP switch makes the handle read closed sooner, not later). A window navigated to another site keeps its request
  until it is closed or 5 min pass, which is what `docs/security.md` already said and what Chromium and Firefox did,
  or sooner in Safari, where the vault's handle reads closed after a navigation to another site (4001 within about
  2 s). The close is noticed by a timer of the vault's frame, which browsers slow or pause in a background tab, so
  on a phone the 4001 may come only once the app's tab is in front again (as it already did in Chromium and Firefox).
- **Rejected.** A deferred Reject (sent at `pagehide`, taken only if no hello follows within a few seconds): Chromium
  and Firefox drop the message anyway, and a reload whose files fail (D1118's line, then "Try again") would still lose
  the request. A heartbeat to spot a navigated-away window: a new protocol message for a rare case that ends safely
  at the close or the 5 min. The page telling the app why (option C) and a "nothing to show" screen (option B): for the
  Tech Lead (wording, SDK contract).
- Address impact: **none**.
