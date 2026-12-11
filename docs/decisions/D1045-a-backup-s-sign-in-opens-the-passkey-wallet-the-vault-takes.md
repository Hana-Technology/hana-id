### D1045. A backup's sign-in opens the passkey wallet: the vault takes a passkey root's path
- Date 2026-12-11 · Status: **built, for the Tech Lead's review on its PR** (not merged, not deployed; unreachable while no manifest has the `passkey` block and no released SDK is 0.8.0) · Branch: `feat/passkey-backup-signin` · Relates to D1028, D1038, D1030, D1031, D1041, D263, D865, D961, D962
- **Decision.** (1) A Google or email sign-in that is an active member (a backup) of a wallet made with a passkey
  opens that wallet. The vault names the account's root as the chain gives it, so the path is the passkey's own,
  `{scope}#passkey#{sub}#{key_index}`, the one the passkey's own sign-in derives and the one the contract already
  gives such a session (`sessions.rs` `settle`, `path_identity`). Until now the vault refused it
  (`login_method_unavailable`, `reason: root_unsupported`), so a passkey wallet's backup could be added (D1038,
  D1030) but never used. (2) The contract and the API are unchanged: both already treat such a member as any other
  (the contract's own tests; `/v1/login` relays the backup's token and its standing is on the root's path).
  (3) Core's `pathIdentity` takes an option, `passkeyRoot`; without it a passkey root is `unsupported` as before.
  Only a root `sub` of 64 lowercase hex characters is taken. (4) The vault sets the option only where it holds a
  passkey wallet's session at all: the build has the passkey switch and the page's SDK is 0.8.0 or later
  (`passkeyWalletsOpen`, the rule a saved passkey session is reopened by). An older SDK, and a build without the
  switch, refuse as before. The app's own list of methods is not part of the gate: a backup must still open the
  wallet after an app stops offering passkeys. (5) Every rule of a member's sign-in applies unchanged: the path is
  confirmed on both NEAR providers (D263), the member's notice comes first (D865, D961, D962; it names "a passkey",
  D1038 item 7), the device's pin, a waiting member is `link_pending`. (6) A backup with no follow-up channel to show
  the notice on (an app without email in an env without the email issuer's record step) is refused as before
  (`root_unsupported`) instead of let in without the notice. (7) The removal rules are the contract's: a waiting
  backup opens nothing; a removed backup is on its own again (its own wallet, once both providers say so); a removal
  of the passkey, waiting or in force, leaves the backup opening the wallet on the same path (the path keeps the
  removed passkey's `sub`). The notices for a removal that waits (spec 6.3 F) are piece 6-5's. (8) Key export: a
  session knows whether a member opened it (`viaMember`, kept in the record, outside its authenticated data: it
  decides only whether the export window is started, and that window signs in again and checks everything itself).
  For a passkey wallet's session a backup opened, `hana_export` starts the export window, and the window
  (`exportPath` with `passkeyRoot`, in a build with the switch) gives that backup's fresh sign-in the passkey's
  path, confirmed on both providers. A session the passkey itself opened gets the passkey step instead (D1041); the vault
  never names the passkey to the window for a session a backup opened (`passkeySub` is null when `viaMember`), since
  the person may no longer hold it. Passport Home's export does not pass the option and refuses as before.
- **Why.** The spec's recovery path ("Linking moves nothing: a backup opens the passkey wallet's existing path";
  "A lost passkey: the backup opens the same wallet"; "Key export is a sign-in") had no vault side: with a lost
  passkey the wallet could not be opened at all. Taking the root from the chain's answer, under the rules every
  linked sign-in already follows, adds no new way to reach a path.
- **Rejected.** Gating on the app's `login_methods` naming `passkey` (an app that drops passkeys would lock every
  passkey wallet's backup out). Letting a backup in without the member's notice when there is no channel (the notice
  is what tells that sign-in's holder that a passkey they may not hold opens the same wallet). Opening it for every
  SDK (an older page would hold a passkey wallet's session, which D1028 rules out). Putting `viaMember` in the
  record's authenticated data (it would change the record's format for every wallet, for a flag that grants nothing).
- **Open points, for the Tech Lead.** (a) An automatic link into a passkey wallet at sign-in (`judgeLink`, case A)
  stays refused: the spec does not decide it. (b) A waiting email backup's "Cancel this link" (D864) is not offered
  for a passkey wallet: the relay's notice takes Google or email only, and its line would need wording that has not
  been chosen. (c) The wallet directory: a backup's sign-in writes the wallet's user, a root row for the passkey
  (its `sub` is the key id, the text the path carries on chain) and the backup's row, by the rule for any member
  (D314), and the answer carries that user's Support ID; a passkey's own sign-in still writes none (D972 choice 18).
  Nothing in the API changed; pinned by `wallet-directory.test.ts`. (d) Point 6 locks out a backup of a passkey
  wallet in an app without email where the env has no email issuer (whether any env with passkeys will be so set
  up was not checked here).
- Address impact: **none**. No path or key derivation changes. A backup's session is on the passkey wallet's
  existing path; no identity's own path changes, and no new address is made.
