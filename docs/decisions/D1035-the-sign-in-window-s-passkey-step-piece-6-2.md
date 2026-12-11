### D1035. The sign-in window's passkey step (piece 6-2)
- Date 2026-12-11 · Status: **built in piece 6-2, for the Tech Lead's review on its PR** (not merged, not deployed); "Use another way" after the vault's check **decided by the Tech Lead on 2026-12-11** (item 8) and built · Branch: `feat/passkey-6-2-window` · Relates to D1033, D1028, D1027, D990
- **Decision.** (1) The passkey step runs inside `/login` (`passkey-page.ts`), reached from the chooser's third button
  without a navigation, so the device's sheet opens in the chooser's own click; it is the only part of `/login` that
  calls the API (the login relay), and the page's CSP lists the API only in a build with a passkey domain
  (`PASSKEYS=on`). (2) The step reads the vault's notices itself: `passkey_check` gets its screen and answer there,
  `leave` with no banner closes the window; any other notice is handed to `/login/email`'s follow-up mode with the
  notice already read (`ahead` in the login entry, since a slot is read once), which now starts before its email
  issuer check. (3) Passkey timings are their own stages, `passkeyPrompt` (the device's sheets) and `passkey` (the
  hello → answer residual); a record holds either the passkey stages or the Google and email ones, never both, so the
  48-key limit holds. (4) `passkey_check` `removed` carries `waitMs` and `recorded` (so the window can say "Passkey
  removed on …" in D1023's date form), `removal_waiting` carries `waitMs`. (5) On "removed" the window answers
  `{error: 'passkey_removed'}` at once and keeps the screen; on a waiting removal its one button is Continue (`keep`),
  since Keep and Remove are piece 6-5's. (6) Every sheet has a WebAuthn `timeout`: the time left before
  `passkeyExpiresAtMs` less 30 s, held to 30 s … 300 s; with none left the window stops (`passkey_expired`) rather
  than prompt. The notices are read for at most 10 minutes from the login entry's time. (7) Because the email step's
  follow-up mode now starts before its issuer check, a Google sign-in's follow-up in an env without email login (a
  record or task login there) reads its notices instead of stopping with `email_unavailable`; without a follow-up
  entry, the email step still stops so.
  (8) **The Tech Lead's decision (2026-12-11):** "Use another way" after a `passkey_check` carries on with Google or
  email in the same window. The window answers `{choice: 'other'}` (a third `MemberChoice`) after the notice, then
  shows the chooser with Google and email only (no passkey button, no W23 line; chosen words only). The sign-in goes
  on as a fresh one by that method on a **switch leg** (core `passkeySwitchLeg(followKey, atSlot)`): a first slot and
  a follow-up key of its own, both HMAC-SHA256 of a base keyed by the login's follow-up key and the notice slot
  (domain `hana-id/relay-switch/v1`), so only the vault and the window can name them and no slot of the passkey
  attempt is reused. The window stores the login entry again under the leg's slot (same relay key, the login's own
  session nonce, the leg's follow-up key where the app has email or a record; the entry's time stays the login's),
  and Google's callback and the email step run unchanged on it. The vault takes `other` only as the answer to a
  `not_ready` `passkey_check`, where the window offers it (`PasskeyOther`), drops everything of the attempt (answers, proof, identity, removal read, the
  passkey nonce, its notices' channel), reads the leg's token and checks it as a first answer (`TokenCheck` against
  the login's nonce); a passkey answer on the leg is refused (`passkeySwitched`). `other` anywhere else (after a removal, the
  login's first slot, a member's notice) is `token_invalid`; the page's progress ends on `token` again after the leg's token. Offered on W21's screen (not ready, no saved key), as spec 6.3 H
  says; the removed passkey's screen keeps no button (item 5); W22's and the waiting removal's keep their own way on.
  Timings: the attempt's `passkeyPrompt` and `passkey` are folded into the chosen method's residual (`google`, or
  `emailRelay`) and its `choose` into the leg's, so a record never holds both kinds.
  (9) From the SDK review (6-3, PR 356): the window honours `method: 'passkey'` in `hana:auth-params` (only with
  `passkey` among `methods`, the core check matching PR 356's): it opens on the passkey step's first screen, "Signing
  in" with W2 and W1's button, since the sheet still needs a click in the window (6.12 Q8), and W5 to the chooser; a
  browser without WebAuthn (W23) gets the chooser. The vault side (sending it) is PR 356's.
- **Why.** (1) Spec 6.4 asks for the step beside the chooser without a navigation, and the click must start the
  WebAuthn call. (2) Every banner and last-word screen already lives in the follow-up mode; duplicating it would
  fork that code. (3) 6-1 left the passkey under `google` because the record was full. (5) A removed passkey has no
  way on in this sign-in; ending it at once lets the page sign in again.
  (8) The same sign-in goes on (no second popup, no page round trip); a leg of its own keeps the passkey attempt's
  slots and the follow-up channel's notice count out of the token sign-in, and deriving it from the follow-up key
  keeps the API and the page from naming or filling it.
- **Rejected.** A navigation to a separate passkey page (loses the click's activation, and the Permissions-Policy
  allows WebAuthn on `/login` only). For "Use another way" after a check (item 8): ending the sign-in with `{error}`
  and letting the page sign in again (a second popup for the person); restarting the whole sign-in inside the window
  (a new session key the vault never made); reading the token from the next follow-up slot of the same channel (it
  would share the notice count and slot numbering with the token sign-in's own follow-up notices).
- Address impact: **none**. No path, key or derivation input changes; no contract change.
