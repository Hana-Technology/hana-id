### D1059. Passkey linking: the Tech Lead's eleven answers to the linking design, and its build order
- Date 2026-12-14 · Status: **decided by the Tech Lead, 2026-12-14, all eleven as the design recommended; piece 1
  (answer 6) built on this branch, not merged, not deployed, unreachable in every env (no manifest has the
  `passkey` block); pieces 2 to 5 to follow, one branch each** · Branch: `feat/passkey-link-piece1` · Relates to
  D1037, D1038, D1039, D1045, D1048, D864, D865, D881, D961, D1031
- **Decision.** The design "Passkey wallets: the three open linking gaps" (2026-12-14, read from `next` at
  `95572a8d`; no contract change, no address change) put eleven questions. The Tech Lead's answers, 2026-12-14:
  1. **An automatic link into a wallet made with a passkey: never.** Enforced at the email issuer (`decide.ts`
     `judge` answers `linkable: false` when the target account's root is a passkey, and no `auto_link` token,
     code challenge or ticket is minted for it) and at the API (`link-precheck.ts` refuses such a `linkJwt` login
     before any relay), not only in the vault (`judgeLink`, whose refusal stays).
  2. **The sentence** for an email address whose Google account is a backup of a passkey wallet, exactly:
     "This email's Google account opens a wallet here. Continue with Google."
  3. **`hana.linkAccount()` on a passkey wallet: build it**, proved by the wallet's own passkey (an ordinary proof
     over the `link_account` nonce), always the 24 h wait, piece 6-4's screens (D1038), no new words, no SDK change.
  4. **A backup may not add another backup**: only the passkey proves an add (the contract would allow any active
     sign-in). Cost, accepted: someone who lost the passkey can't add a second backup.
  5. **An add is refused while the passkey's removal waits** (or is in force), in the vault and in the API's
     `/v1/link` (`409`, nothing relayed).
  6. **The passkey owner's Cancel / Remove on the "A sign-in method was added" banner: build it, and first**; its
     confirm screen reuses "Confirm with your passkey first." (D1039's line for Home's move) where Google's form
     says "Google will ask you to sign in again to check it's you."
  7. **A waiting email backup's screen names the passkey**, heading exactly "A passkey is being linked to this
     email" (D864's screen; the body says "a passkey" where it names the other sign-in, the results "that passkey"
     where they say "that sign-in").
  8. **No channel for the member's notice: keep refusing** (D1045 point 6), and make it unreachable: an env
     manifest with a `passkey` block must have an email issuer (a schema rule in `packages/env`).
  9. **A stolen backup's repeated Keep: accept**, document it in `security.md` (the case whose only remedy is "move
     your money": the owner holds one backup and has lost the passkey, a thief holds the other), no contract change.
  10. **The two optional contract rules** (`auto_link` refuses a passkey root; `link_identity` refuses while the
     root's removal waits): **not now**; list them for the next contract upgrade made for another reason.
  11. **A waiting Google backup's own Cancel** (missing for every wallet kind today): out of this design's scope;
     a separate decision.

  **Build order** (one branch and PR each, into `next`, all behind the existing passkey switch): piece 1, the
  owner's Cancel / Remove (answer 6; the design's gap 3a, which its own order also puts first, so there is no
  conflict); piece 2, the waiting email backup's "Cancel this link" (answer 7); piece 3, no automatic link
  (answers 1 and 2); piece 4, `hana.linkAccount()` (answers 3 to 5); piece 5, the manifest rule and the written
  limits (answers 8 and 9). Pieces 1 to 4 each get a security review before merge.
- **Why.** The design's reasons: a refusal that lives only in the vault stops nobody who runs their own client, so
  the automatic-link rule is enforced where the token is minted; "every later sign-in of a passkey wallet was
  approved by its passkey" is one rule that answers 1, 3 and 4 together; and 6 goes first because the spec's remedy
  for a stolen or unwanted backup ("the owner removes it") and answers 1 and 3 ("the owner can undo it") rest on it.
- **Rejected.** For 1: allowing automatic links (a silent join into a wallet a passkey controls, D961's trap with
  the warning removed) or allowing them after a notice (new words, still a backup bringing in a backup). For 4: any
  active sign-in proving an add (a stolen backup plants a second way in). For 7: the generic "Another sign-in …"
  (tells the person nothing). For 8: a follow-up channel for every Google sign-in in a passkey build (a new window
  mode for a state no real env is in). For 10: a governed upgrade for these rules alone.
- **Piece 1 as built** (`architecture.md` and `security.md` "A passkey wallet's owner cancels or removes a
  sign-in from the banner"): after a sign-in with the wallet's own passkey (an ordinary answer with its record),
  the vault offers each banner's Cancel (a waiting member) or Remove (an active one) with a passkey proof
  (`PasskeyChangeProve`: root, member, epoch, salt, an end time 10 minutes on, the credential id), only from the
  account both NEAR providers agree on, while the passkey's removal is not in force and two more notices fit the
  channel. The window prompts that passkey over the
  `link_change` nonce of the action its button names; the vault checks the answer (`checkRemovalAnswer`, the
  sign-in's own record), relays `/v1/link/cancel` or `/unlink` (P5-b, unchanged) and believes only both NEAR
  providers, read again as `linkLanded` does. Three chosen lines reused, none new: "Confirm with your passkey first." (D1039), "Use your passkey."
  (W2), "Wrong passkey." (D1041). Also, since the window now offers it, Passport Home gives a passkey viewer the
  same "sign in to the app … Cancel this link / Remove it" lines as any wallet (D1039's "no pointer for a passkey"
  superseded); a stop with `sign_in_removed` reads as nothing sent ("busy").
- Address impact: **none**. No path, key or derivation input changes; no contract change.
