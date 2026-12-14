### D1065. Passkey linking piece 4: hana.linkAccount() on a passkey wallet, as built
- Date 2026-12-14 · Status: **built on this branch per D1059 answers 3 to 5 (the Tech Lead, 2026-12-14); not merged,
  not deployed, unreachable in every env (no manifest has the `passkey` block)** · Branch: `feat/passkey-link-piece4` ·
  Relates to D1059, D1038, D1041, D1031, D1045, D881
- **Decision.** `hana.linkAccount({ method })` on a wallet made with a passkey adds a Google or email backup, proved
  by the wallet's passkey (D1059 answer 3), as built:
  1. **Same call, same answer**: `{provider, status: 'pending', effectiveAtMs}` after the 24 h wait starts, or an
     existing code (`link_refused` with `unsupported`, `wrong_account`, `provider_taken`, `account_full`,
     `already_linked`, `has_wallet`; `busy`; `login_cancelled`; `api_unavailable` `link_unknown` or
     `identity_unchecked`). No SDK protocol change.
  2. **The window**: the link task carries `backup: true`; the window opens on "Add a backup" (W12, W13, the one
     method asked for, Cancel), then Google's chooser or the email code, then 6-4's "Now confirm with your passkey."
     and its outcomes ("Backup added.", W19, "Wrong passkey." from D1041, "We couldn't tell if the backup was
     added.", D881's lines). No new words.
  3. **One passkey step**: 6-4's step is lifted out of `BackupAfterword` into `passkeyLinkStep`, which both flows
     call; 6-4's behaviour is unchanged (its tests pass as they were).
  4. **Only the passkey proves an add** (answer 4): in the vault, and at the API (`422 link_refused`
     `passkey_required` for a backup's token as the account's side; the contract would take it).
  5. **No add while the passkey's removal waits or is in force** (answer 5): refused before the window is asked
     anything, again at the passkey's answer, and at the API (`409 removal_waiting`, nothing relayed).
  6. **The credential id** is named in `prove` only when the passkey opened this session (kept in memory with it);
     otherwise the sheet lists the site's passkeys and the vault's check decides.
  7. **Decided by the Tech Lead, 2026-12-14: keep it.** After a failure the window stays open showing why, and the
     app's call settles when the person closes it (at most 5 minutes); documented for partners in `integration.md`;
     no SDK change. As built: after a refusal the window shows, the page is answered once the window has gone (its handle reads closed; a handle Google's page cut off counts as gone at once), at most
     `AFTERWORD_MS`, and at once on a sign-out or a replacing sign-in; the call no longer counts as running meanwhile.
     The SDK closes the window when the call rejects (its rule for every refusal), which would otherwise hide the
     approved failure screens.
- **Why.** D1059's reasons (one rule: every later sign-in of a passkey wallet was approved by its passkey). Point 4's
  API rule: a refusal only in the vault stops nobody who runs their own client (D1059's own reason for answer 1).
  Point 7: the failure screens are approved (D1027, D1038, D1041) and must be seen; waiting in the vault keeps the
  SDK and its protocol unchanged.
- **Rejected.** For point 7: changing the SDK to leave the window open after a rejection (a protocol change for
  every link, D1059 said none), or the window telling the vault when Close is pressed (a new answer in the follow-up
  channel). For point 6: storing the credential id with the saved session (a new stored field for a hint the check
  doesn't need).
- Address impact: **none**.
