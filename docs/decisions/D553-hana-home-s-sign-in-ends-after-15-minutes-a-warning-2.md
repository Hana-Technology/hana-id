### D553. Hana Home's sign-in ends after 15 minutes: a warning 2 minutes before, the screen kept, nothing fetched, a new key at each sign-in
- Date 2026-11-10 · Status: built on `feat/hana-home-h7`; **confirmed by the user 2026-11-10** (the 2 minutes and the same-account rule) · Built: `home-page.ts` (`HOME_EXPIRY_WARN_MS`, `checkSession`, `signedIn`) · Implements the spec's "Expiry" (D424's rules for Home) and the plan's "One `hk` per sign-in"
- Decision: the page tells the end from the identity's own `expiresAtMs` (timers, and a check whenever the page is shown or focused and before every request) and from any 401. Two minutes before, a notice says so and offers "Sign in again". At the end the key and token are dropped; everything on screen stays; a click that needs the API sends nothing and the notice asks for a new sign-in. The page never sends a request again by itself, after an error or after a new sign-in. A new sign-in always makes a new key. If it is for the same Google account (the `sub`, compared in memory), the screen stays exactly as it was and nothing is fetched until the user acts; for another account the screen is cleared and that account's list is loaded.
- Why: "lose nothing" and "never retry" together mean the user, not the page, decides what is asked again; comparing the account stops one person's list staying on screen under another's sign-in.
- Memory only: the key, token and `sub` are never written to storage, a URL or a log; a reload signs out.
- Note 2026-11-23 (D888): the notice is now a row of Passport Home's top bar (sticky on a desktop) instead of sitting at
  the top of the page's content; a sign-in again that fails is said there too. Its words, timing, "Sign in again" and
  live region are unchanged.
- Address impact: none.

