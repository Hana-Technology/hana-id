### D1020. The SDK marks a sign-out in the page's own storage and replays it at the next start; it ships in 0.7.0
- Date 2026-12-10 · Status: **built, for 0.7.0 before it is tagged (chosen by the Tech Lead on 2026-12-10; not merged, not tagged, not deployed)** · Branch: `fix/sdk-signout-mark`
- **Decision.** The SDK closes the two residuals D1019 left, inside 0.7.0 (no version bump: 0.7.0 is in `next`,
  not tagged, sent to no one).
  1. **The mark.** `hana.logout()` (so also wagmi's disconnect through `wallet_revokePermissions`, and the Stellar
     Wallets Kit module's `disconnect()`) writes a mark in the page's own localStorage, synchronously, before anything
     is sent: key `hana.signed-out.<vault origin>|<publishable key>`, value a random 32-hex token
     (`packages/web/src/client/sign-out-mark.ts`). No user data. A destroyed client marks nothing.
  2. **The replay.** A client that is created and finds the mark sends `hana_logout` to the vault before anything
     else, and shows nothing the vault restores meanwhile: the status goes `unlocking`, then `logged_out`, with no
     addresses, no `accountsChanged`, and `eth_accounts` waits for it (bounded, as for any sign-out) and answers `[]`.
     One replay per client.
  3. **When the mark goes.** When the vault answers the sign-out without an error, and only if the mark is still that
     sign-out's token (a later sign-out's mark is left for it); when a sign-in finishes in the client (`login()`'s
     result); and when the vault reports a sign-in on its own (one it started) whose addresses are new to the client
     (none before, or others) while the client has no sign-out in flight. The session a client already shows,
     reported again, removes nothing: it may be the one another tab's unfinished sign-out is about (PR 331's
     security review; today's vault sends addresses only when a sign-in finishes, never on a wake). Never at the
     start of `login()`: an abandoned sign-in must not make an unsent sign-out forgotten. A vault that answers with an error, or never answers, leaves it for the next client.
  4. **Sooner on the port.** `hana_logout` is posted as soon as the vault has said `connected`, not after `ready`
     (`VaultConnection.requestConnected`), ahead of every request that waits for `ready`. A vault still starting
     therefore hears it and sets its own mark (D1019); it answers after its start. A sign-out asked for before
     `ready` also hides the sign-in that `ready` then reports. A vault that never says `connected` gets it right
     after `ready`, still first. A handshake that fails rejects it as it rejects `ready`.
  5. **What it cannot do.** A stale mark never ends a sign-in made after it: the replayed sign-out is ahead of any
     `login()` on the port, and a finished sign-in removes the mark in every case tested (sign out then in again at
     once; two tabs; a second person on the same browser). Another app (another key) and another environment (another
     vault origin) have their own marks. Only this origin's scripts can write the mark; a script on the partner's
     page that plants one only signs the user out, which it can already do with `hana.logout()`; the value is never
     sent anywhere. A browser that refuses localStorage has no mark and behaves as before.
  6. **Same site, another origin: fails safe.** The mark is per origin. A partner that sends the user to another
     origin of the same site right after a disconnect can leave the mark on the first; the vault's storage is shared
     by the site, so a later visit to the first origin signs out a session made on the second. It only signs out.
  7. **A sign-out that cannot be sent or is refused.** The page still shows `logged_out` (or `error` when the vault
     never answered the hello), `logout()` rejects as before, and the mark stays for the next load.
  8. **Older SDKs** (every release before 0.7.0, and a build of the 0.6.0 draft) keep both residuals; the vault's own
     mark (D1019) covers them wherever the vault ran the sign-out's first task.
- **Why.** D1019's fix is in the vault, so it needs the vault frame to run the sign-out's message. Two cases
  never get that far: a frame that gets no time inside wagmi's 100 ms, and a Disconnect pressed while the vault is
  still starting, which every SDK so far kept on the page until `ready`. In both a reload brought the user back
  signed in. The page is the only place that can note the sign-out synchronously in the click. 0.7.0 is not tagged, so
  it can carry this without another release. One thing found while testing: when a page reloads, the browser ends the
  vault's unlock request, the starting vault says `ready` in the page's last moments, and an older SDK may still get
  its held sign-out through; that is a race, not a guarantee.
- **Rejected.** (a) A mark with a fixed value: a client's answer could remove the mark of a later
  sign-out; the token costs nothing. (b) An expiry on the mark: a sign-out that was asked for stays asked for, and a
  finished sign-in removes it. (c) sessionStorage: it is per tab, so a sign-out followed by closing the tab would be
  forgotten. (d) Sending every request at `connected`: only the sign-out needs it, and the rest of the protocol keeps
  its order. (e) A cookie or anything the server sees: nothing about this needs to leave the page.
- Address impact: **none**.
