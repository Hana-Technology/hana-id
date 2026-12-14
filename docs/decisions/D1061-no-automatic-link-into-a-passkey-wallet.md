### D1061. No automatic link into a passkey wallet
- Date 2026-12-14 · Status: **built, not merged, not deployed (inert in every env today: no env has passkeys on, so none has a passkey wallet)** · Branch: `feat/passkey-link-piece3`
- **Decision.** Piece 3 of the passkey-linking design the Tech Lead approved on 2026-12-14 (D1059, its section-9
  decisions 1, "Never", and 2, the B′ sentence): a wallet made with a passkey never takes an automatic link. When
  the target account's root is a passkey, the email issuer judges the join not linkable (`decide.ts`: `linkable:
  false`, no join, `root: 'passkey'`), so it mints nothing an automatic link could use: no silent `auto_link` token at
  google-match (A′, Google-hosted), no code challenge (A′, not hosted), no case-B ticket at `verify` (B′). The
  decision is still reported; `verify`'s case-B answer gains `root: 'passkey'` (optional; an older window ignores
  it). The API's `/v1/login` link precheck refuses such a link anyway (`409 link_refused`, `reason: passkey_root`,
  after every refusal the contract's own rules give), before any relay. The vault's own refusal (`root_unsupported`)
  stays as the third layer. The person is sent to the sign-in that already opens the wallet: A′ gets the existing
  `use_email` screen (then the member's notice, then the passkey's wallet); B′ gets "Continue with Google" only,
  under the Tech Lead's line "This email’s Google account opens a wallet here. Continue with Google." (drawn only in
  a build with passkeys, and only when the issuer says `root: 'passkey'`; otherwise today's sentence). No contract
  change: one contract test pins that today's `auto_link` still takes such a link, for the optional rule of the
  design's section 7 to flip in a later upgrade.
- **Why.** Both shapes pair two backups while the wallet's root proves nothing, which no Google or email root allows
  (one sign-in per kind always involves the root). Silent A′ is D961's trap without its warning: someone makes a
  passkey wallet with the victim's email as its backup, and the victim's next Google sign-in joins it. Before this,
  the issuer said "linkable" and minted the token and only the vault refused: a dead end for honest users and no stop
  for anyone with their own client. The issuer is the real gate (without its token `auto_link` cannot run).
- **Rejected.** Allowing it with the existing rules, or after a notice first (the design's options b and c): both let
  a backup bring in a backup with no wait and nothing from the root. A contract rule now: it needs a governed
  upgrade, so it rides along with the next one made for another reason. `422` for the API's refusal (the code the
  precheck gives for the contract's own rules): this one is a policy refusal, which the design names `409`. New
  words for A′: the existing `use_email` screen already says it.
- Address impact: **none**.
