### D408. The admin console keeps Cloudflare Access (Zero Trust Free); sandbox never goes past the free tier
- Date 2026-11-05 · Status: **decided by the user** ("let's stick with Zero Trust then … make sure we never hit
  overage for Zero Trust on sandbox") · Reconfirms D75 and D88 · Written: `docs/operations.md` "Admin Worker" step 1
- Context: Zero Trust's Free plan asks for a card authorised for usage past the free limits. Alternatives weighed the
  same day: our own Google staff sign-in (2–4 days; the admin console then public, sessions, CSRF and login abuse
  ours; the issuer would verify Google's own ID token to keep staff identity unforgeable by the admin Worker), a
  two-mode build switching to Access later (no breaking change, but throwaway work), Supabase Auth (a second account
  able to admit staff), CLI only.
- Decision: keep Access. On sandbox it stays inside the free tier: 50 seats, 2 used; the policy names exact emails
  only, Google is the only login method, and no other Zero Trust feature is enabled (Gateway, WARP enrolment,
  Browser Isolation, DLP and CASB are billed or metered per seat). Seat usage and billing are checked after setup and
  monthly; adding staff or a feature is checked against the free limits first.
- Why: Access keeps the admin console off the public internet and signs staff identity outside our code, for $0 at
  our size; the guard answers the card authorisation.
- Rejected: our own staff sign-in (more exposed, more code on the most sensitive screen), two modes (throwaway work),
  Supabase Auth.
