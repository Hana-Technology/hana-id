### D1064. The consent window says Allowed only once the consent is recorded and stored
- Date 2026-12-14 · Status: **decided by the Tech Lead 2026-12-14; built on the branch, not merged, not deployed** · Branch: `fix/consent-allowed-after-saved`
- **Decision.** For the automatic-approvals consent window only, the vault gives the window its word on an Allow
  (`hana:approve-answered`) after the consent is recorded with the API and stored, not when it takes the press.
  The gap it closes: under D1054 the vault posted `approved` when it took the Allow (`approvals.ts`), and only then
  did `askConsent` (`vault.ts`) register and store the consent. If the register failed, `hana_requestAutoApprove`
  refused with `api_unavailable` (`granted: false`) and nothing was turned on, but the window had already said
  "Allowed".
  1. **The answer waits.** `Approvals.requestConsent` now resolves `{outcome, saved(ok)}`. For an Allow taken the
     window hears nothing until the vault calls `saved`: `saved(true)` once the register succeeded and the consent is
     stored (`approved`: "Allowed", as before), `saved(false)` for anything else (a register refusal or network
     failure, a timeout, a store failure, the session ending). `askConsent` calls it in a `finally`, so every Allow
     gets an answer. While the vault saves, the window shows what D1055 shows for a slow word: nothing for 3 s, then
     "Still checking. See {App}.", with Close now.
  2. **A new outcome, `not_recorded`** (`hana:approve-answered {id, outcome}`, `packages/core/src/protocol.ts`), sent
     only for a consent the vault couldn't save. The window shows the consent screen's existing lines for it,
     **"Not allowed"** and **"Automatic approvals weren't turned on."** (the Don't allow screen, with its countdown and
     Close now; now the constant `NOT_ALLOWED_TEXT` in `approve-page.ts`). No new wording. The vault's `rejected` (too
     late, a mismatch) still shows D1054's "Not approved" for every window, the consent's included. A page from
     before this drops the message (its validator refuses the new value) and keeps saying "Still checking": never
     "Allowed". A window still open from before it (or cached) shows "Still checking" with Close now for a failed
     save: safe, it never says "Allowed".
  3. **A timeout on the register.** The vault waits at most `CONSENT_REGISTER_TIMEOUT_MS` (15 s, as touch and unlock)
     for each register call. It had no bound: an API that never answered held the Allow, the app's call and the
     per-app lock for ever. The call itself is not aborted: it is left to finish, so a success after the timeout is
     seen here (an aborted fetch always fails, which would hide it). The outcome is unknown at the timeout, so the
     consent is revoked to be safe: at once, then again after 30 s, 60 s and 120 s (`CONSENT_REVOKE_RETRY_MS`) while a
     revoke fails (network, its own timeout, 429, 5xx) or finds nothing to stop (`unknown_consent`: the API may still
     be finishing the register), stopping at the first that stops it; and the same again, from the start, if the
     register call succeeds after all. Each revoke is given up after `CONSENT_REVOKE_TIMEOUT_MS` (6 s: it holds the
     per-app lock, which signing in every tab waits for; nothing holds the lock between tries). No more than those
     four tries (a test pins it). When the session ends (or goes dormant) the retry timers are cleared and each consent
     not yet stopped gets one last revoke at once, outside the lock and not waited for; so does a register that
     succeeds after the session ended. The consent is never stored, so this vault never auto-signs under it whatever
     the API answers (a row the API keeps can only stop auto-signing, and the next Allow's register revokes it); a
     revoke that fails is logged (`console.warn`, no consent id) and changes nothing else: it fails closed. Residual: a
     row the API keeps after every try stays listed as on in Hana Home until its end or
     the next Allow; it allows nothing. Security review of the branch, 2026-12-14: retries on failure, a reachable
     late-success revoke, a shorter revoke timeout and the timers cleared at the session's end; re-review: one last revoke at the session's end,
     the retry bound pinned in a test.
  4. **The app** gets the same refusal as before (`api_unavailable`, `data: {granted: false, reason:
     'consent_not_recorded'}`), now about 15 s after the press at most when the API doesn't answer, instead of never.
  Unchanged: one-off approvals (answered when taken, D1054), Don't allow (answered `rejected` at once), each Allow's
  new consent id (a retry can't double-grant), the register's retries on `session_not_visible`, the 60 s pause before
  a covered request offers the screen again after a failed register.
- **Why.** "Allowed" must mean automatic approvals are on. A consent is a permission, not a signature: it is on only
  once the API has it (Hana Home lists it and can stop it) and the vault has stored it. Waiting costs little: the save
  is one API call, and the window already says "Still checking" for a slow word.
- **Rejected.** Sending `rejected` for a failed save and drawing "Not allowed" for every consent `rejected`: it would
  also change D1054's "Not approved. This request took too long..." for a consent answered too late, which wasn't
  asked for. Answering `approved` at the press and correcting it afterwards: the window would say "Allowed" for a
  while before saying otherwise. No timeout (as before): a hung register could leave the window "Still checking" and
  the app's call pending for ever. Storing the consent when the register's outcome is unknown: it may not be on the
  API, and the vault registers before use (D98).
- Address impact: **none**.

Amends: D1054
