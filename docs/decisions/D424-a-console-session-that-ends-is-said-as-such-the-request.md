### D424. A console session that ends is said as such: the request waits, nothing typed is lost, Try again sends it
- Date 2026-11-06 · Status: **asked for by the user 2026-11-06** ("sessions can expire quietly, this UX is
  terrible", after "Send invite" on sandbox-dev's admin answered "Can't reach the admin console … Error code network":
  the 1 h Access session (D409) had ended and the fetch's redirect to `<team>.cloudflareaccess.com` was blocked by
  CORS); the design choices decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) with the screenshots · Built: `apps/admin/public/`
  (`send`/`api`, `session`, `renderSession`, `/signed-in`), `apps/admin/src/access.ts` (`exp` on the staff check),
  `routes.ts` (`GET /api/me` `accessExp`), `test-spa/session.test.ts`, `test-spa/preview.ts`
  (`PREVIEW_SESSION_MIN`); `apps/console/web/src/api.ts` (`request`, `session`, `sessionStore`),
  `web/src/session.tsx` (`SessionBanner`), `pages/Action.tsx`, `apps/console/src/sessions.ts` and `bff.ts`
  (`GET /api/me` `sessionExpiresAt`), console-core `meAnswer`, `web/test/session.test.tsx`, the preview's
  `session-ending` and `session-ended` · Extends D420 and D421 (their UI principles) · Number note: D424 was the next
  free number on `origin/develop` (D423 the highest); `feat/email-sharing` holds D420–D425 locally and renumbers at
  its merge
- Decision:
  1. **Detected, not guessed.** Admin: every `/api/*` fetch is sent with `redirect: 'manual'`; an `opaqueredirect`
     (status 0), any 3xx, or the Worker's 401 `unauthenticated` is an expired sign-in, distinct from a rejected fetch
     (`network`, wording unchanged). 403 `not_staff` and `csrf` stay errors (another account, another problem).
     Partner console (its own cookie, no redirect): a 401 after this tab has had a session is a session that ended
     (2 h idle, 12 h absolute, revoked); a 401 before that (a fresh visit) still goes to `/signin`.
  2. **The request waits; nothing is lost or claimed.** It isn't failed: its page, the typed values and the busy
     button stay, and a banner at the top (`role=alert`): "Your sign-in has expired" / "Your session has ended",
     **Sign in again** (a link to a new tab: the admin's `/signed-in`, which Access signs in to reach and which says
     to go back; the console's `/signin`; the cookie is the tab's too) and **Try again** (every waiting request sent
     again with the same method, path, headers and body bytes; if still signed out, the banner says so). Back on the
     tab (focus, visibility) after signing in elsewhere, the sign-in is checked and the banner becomes "You're signed
     in again" until Try again sends what waited: nothing is sent without the click. A success re-renders as usual;
     the banner goes. Moving to another page drops what waited there (never sent later); a reload loses it, as before.
  3. **Warned before.** The admin's `GET /api/me` answers the verified Access token's `exp` (`accessExp`, seconds);
     the console's answers the session's absolute end (`sessionExpiresAt`, ms). 5 minutes before, an amber banner
     (`role=status`): "ends in N min" with Renew / Sign in again (the same new tab; back on the tab the end is read
     again). At the end the server is asked once (the reader's clock may be off), so the ended banner shows before
     the next click. The console's 2 h idle end isn't warned of: each request moves it, and a check to find it would
     itself be activity. The fresh sign-in page says when the session ends inside the confirmation's 5 minutes
     (a confirmation counts only with the session that started it: `session_ended`).
  4. **Memory only.** Waiting requests (an invite's email among them) live in the tab's JavaScript; nothing goes to
     `localStorage`, `sessionStorage`, IndexedDB or a cookie (source checks in both apps). No token is answered: only
     the end time.
- Found, not changed: Cloudflare Access mints a new application token only once the old session has ended (an
  unexpired `CF_Authorization` cookie is simply accepted), so the admin's Renew before `exp` usually changes nothing;
  the banner then says so ("Access kept your current sign-in: it still ends at …") and the expired path keeps the
  work. Untested on Cloudflare (no deploy on this branch): whether opening the team's login URL
  (`https://<team>/cdn-cgi/access/login/<host>?kid=<aud>&redirect_url=/`) in the new tab would mint a fresh token
  while the global session lasts; worth a try on sandbox-dev before changing Renew to it.
- Why: a silent expiry read as a network failure sent staff to check their connection, then reload and lose the form.
- Rejected: following the redirect in a hidden iframe or popup to re-sign in silently (Access's login page refuses
  framing, and `frame-ancestors 'none'` is ours too); retrying on its own once the sign-in is back (a write must be
  the user's click); keeping a form draft in `sessionStorage` across a reload (it holds emails: the no-storage rule);
  sending the whole window to sign-in (loses what was typed).
- Amended 2026-11-06 (tested by the user on sandbox-dev): opening the team's login URL for the application while the
  token is still valid **does** mint a fresh one (the banner's end moved). Renew now opens `GET /api/me` `renewUrl`
  (`https://<team>/cdn-cgi/access/login/<host>?kid=<aud>&redirect_url=%2Fsigned-in`, built by the Worker from the
  team domain and AUD, public values); "Sign in again" after the end keeps `/signed-in` (Access asks there). The SPA
  accepts only an `https://<x>.cloudflareaccess.com/cdn-cgi/access/login/` URL and falls back to `/signed-in`.

