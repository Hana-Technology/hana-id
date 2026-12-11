### D1041. The export window's passkey step: a fresh proof of the wallet's own passkey, asked in the export window
- Date 2026-12-11 · Status: **built, for the Tech Lead's review on its PR; not merged, not deployed, unreachable in every env** (no env's build has a passkey domain, and no passkey wallet exists; the builder's choices where the design left a detail open) · Branch: `feat/passkey-export` · Relates to D1035 (the sign-in window's step, which left this one out), piece 6-6 (Passport Home's move, PR 359 on `feat/passkey-6-6-home`, not merged: its approach and its line are followed here; its decision record comes with that branch), D1028 and D1027 (the design's answers and the words), D1017 and D1023 (the removal's lines), D111 and D430 (the export window's rules)
- **Decision.** `docs/passkey-spec.md` "Key export" ("for a passkey user that sign-in is the passkey: one prompt, an
  ordinary proof") and 6.2 ("the passkey prompt runs … in the export window, the same auth origin"), built as follows.
  1. **The vault names the passkey, and only that.** `hana_export` is no longer refused for a wallet a passkey opened
     (a session whose path is `{scope}#passkey#{sub}#0`, in a build with a passkey domain, for an SDK of 0.8.0 or
     later: the only place such a session can be live). The vault's `hana:export-context` then carries one more public
     value, `passkeySub` (the 64 hex characters of the path: a hash of the passkey's public key, which the chain
     holds). For every other wallet the message is exactly the one it was, and so is everything after it.
  2. **The prompt is the export window's own.** No child sign-in window and no relay: on the click the window asks
     the device itself (`navigator.credentials.get`, user verification required, this env's passkey domain, no
     credential named). Its session key is made before the click, so the device's sheet opens inside it.
  3. **The proof is bound to this export by the window's own session.** The challenge is the hash of the export
     session's commitment (the window's own session key, end, salt, `max_uses` 1) for the scope's passkey audience,
     with the proof's own end (10 minutes, never past the session). No part of it comes from a message, a URL, the
     partner's page or a server. A proof made for any other session, sign-in or export fails the nonce check.
  4. **Checked before anything is sent, as the vault checks a sign-in** (`checkPasskeyAnswer`, the vault's own code):
     the passkey settings, the record and the identity on both NEAR providers, any difference a refusal; the proof
     built and verified from the window's own claims; this env's domain and the auth origin's own address.
  5. **Only the wallet's own passkey.** A checked proof is used only when its `sub` is the vault's `passkeySub`. A
     proof of any other passkey, one with its own record and wallet included, sends nothing (the Google export
     finds a wrong account only after the derive; this one can know before).
  6. **A removal, as the sign-in has it.** In force: nothing is sent; the screen is the sign-in window's ("Passkey
     removed on <date>" once the chain recorded it, else "This passkey no longer works here", with the "move your
     money" line). Waiting: the notice first ("Another sign-in asked to remove the passkey. It stops working on
     <date>.") with **Continue**; the export then goes on with the proof already checked, unless the removal took
     force meanwhile or is within a minute of it (the contract's clock), which stops it as removed. **After the
     security review of PR 361 (2026-12-11):** a key held after Continue is erased at the removal's time at the
     latest (its deadline is the soonest of 5 minutes, the session's end and that time), and the export then stops
     as removed; and a removal screen is shown only for the wallet's own passkey: another passkey's removal, in
     force or waiting, is the wrong passkey (item 8's line), so nobody is told to move the money of a wallet whose
     passkey is fine.
  7. **Then the export as it was.** `POST /v1/login` with the proof as `jwt` (the session key signing the passkey CKD
     payload, which covers the proof's exact text), the passkey's own path, the pairing check, the address the same
     as the vault session's, the typed word, the guarded Show and Copy, the 5 minute erase, the session's end. The
     API's refusal of the proof reads as the passkey's line, never as a Google sign-in's.
  8. **The words** are all chosen ones: "Confirm with your passkey first." (the Tech Lead's line for Home's move, 2026-12-11) under the window's own "Sign in
     again to continue"; "Signing in" with "Use your passkey." (W2) and, while the answer is used, "Finishing
     sign-in…"; "This passkey isn't ready yet." (W20); "Journear couldn't check your passkey. Try again." (W22);
     "Passkeys don't work in this browser." (W23); D1017's lines 6 to 8 with "Continue" (W11). A closed sheet goes
     back to the first screen and says nothing (as on Home). Another passkey than the wallet's reads
     "Wrong passkey." under "Export stopped": **the Tech Lead's choice, 2026-12-11** (the build first reused the
     window's "This export couldn't be checked…" line and proposed this one). The device refusing the page's
     domain keeps the window's existing "The export could not start." (the Tech Lead, the same day).
  9. **Not built here.** A backup's export of a passkey wallet: no such session can exist yet (the vault refuses a
     Google or email member of a passkey root, piece 6-4), and when it can, its context will name the passkey and
     ask for it. Piece 6-4 must decide what a backup's export does (a person who lost the passkey has only the
     backup). The whole stack in the e2e (the vault's page with a passkey session) waits for SDK 0.8.0, as for 6-2.
- **Why.** The window is on the passkey domain already, and Home asks the same way: one prompt in the page that
  will show the key, with nothing relayed and no second window to mistake. Checking on the page, on both providers,
  keeps a wrong passkey, a removed one or a lying provider from costing a relay, a first-time slot or a
  `key_exported` row for a wallet that isn't the one on screen. The export stays a sign-in to the contract, as the
  spec says: no new string, no contract or API change.
- **Rejected.** The sign-in window as the export's child, with its passkey step (the spec's first reading, 6.4): it
  needs the vault's whole notice protocol played by the export window (`passkey_check`, the follow-up slots,
  `leave`), and would offer "Create a passkey" and "Use another way" where neither can lead anywhere. A nonce or
  challenge handed over by the vault: the session key that must sign the derive is the export window's, so a nonce
  from elsewhere would commit to nothing this window holds; the vault's part stays public values. Naming the
  credential (`allowCredentials`): the vault keeps no credential id, and the `sub` check does the same work after the
  device answered. A separate challenge string for exports: the spec's "Key export is a sign-in" stands. A line of the
  builder's own for the wrong passkey: the Tech Lead chose it (item 8).
- Address impact: **none** (the passkey path is the vault's, `{scope}#passkey#{sub}#n`; nothing here reads or changes a derivation input).
