### D1063. Passkey linking piece 2: a waiting email backup of a passkey wallet cancels its own link
- Date 2026-12-14 · Status: **built on this branch (D1059 answer 7, decided by the Tech Lead 2026-12-14), not merged,
  not deployed, unreachable in every env (no manifest has the `passkey` block)** · Branch:
  `feat/passkey-link-piece2` · Relates to D1059, D864, D865, D961, D1038, D1045
- **Decision.** D864's "Cancel this link" for an email sign-in refused `link_pending` is offered when the account's
  root is a passkey too, where the vault holds passkey wallets at all (`passkeyWalletsOpen`: the build's passkey
  switch and SDK 0.8.0 or later); elsewhere the popup gets the plain `link_pending` stop, as before. Nothing else
  differs from D864: the proof is one more code to the same address over the `link_change` "cancel" nonce for this
  member (here with the passkey's identity key as the root), checked by the vault (the chain's email keys, the
  signed-in `sub`), the identity read again before the relay, `POST /v1/link/cancel` (`cancel_link` by the pending
  identity itself), the outcome from the chain; "now active" leads to D865's removal of this email. Stricter than
  D864 for a passkey root (security review of PR 394, as piece 1): "cancelled" and "already cancelled" only once both
  NEAR providers show the email gone from the passkey's account, else "We couldn't check the link" (`unchecked`). The notice
  carries `provider: 'passkey'`; the window's words are D1059 answer 7's: the heading "A passkey is being linked to
  this email", "a passkey" in the body where it names the other sign-in, "that passkey" in the results; D865's
  removal screens name "passkey" as D961's member notice does (W34). No new line beyond answer 7. The email issuer
  takes a `link_change` "cancel" commitment with a passkey root as any other (no change; pinned by a test). No
  contract or API change.
- **Why.** The person D961 worries about (someone whose email was attached to a stranger's wallet) had no way out
  while the wallet was a passkey's; the spec's sign-up backup section already counted on D864's Cancel. The gate is
  the one a passkey wallet's session is held by (D1045), so no page that can't hold such a wallet is offered a change
  to one, and every env today stays exactly as it was.
- **Rejected.** Gating on the app listing `passkey` (a cancel must still work after a partner turns passkeys off,
  D1031); the generic "Another sign-in …" (D1059 answer 7); a Google backup's own Cancel (D1059 answer 11: a
  separate decision, for every wallet kind).
- Address impact: **none**. No path, key or derivation input changes.
