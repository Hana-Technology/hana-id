### D159. Gmail canonical form: dots ignored, each `+tag` its own identity
- Date 2026-11-02 · Status: confirmed by the user (2026-11-02), amending Q7 (D123) · Source: spec Q7 (D123), checked
  against Google's help pages on 2026-11-02 (cited in `packages/email/test/vectors.test.ts`); the user's choice of
  `+tag` behaviour
- Decision: `gmail.com` and `googlemail.com` → `gmail.com`; every dot in the username (before the first `+`) is
  dropped; a non-empty `+tag` is kept as typed (lowercased, its dots and further `+` kept), so `name+1@gmail.com`
  and `name+2@gmail.com` are separate identities with separate wallets; an empty tag (`name+@gmail.com`) is the plain
  username; an empty username (`+tag@gmail.com`) is refused. Other domains keep dots and `+` as typed.
- Why dots: Gmail delivers every dot spelling to one inbox and nobody can register another spelling
  (support.google.com/mail/answer/7436150), so ignoring dots keeps one person from getting a second, empty wallet
  by typing their address differently, and keeps D119 matching against Google's reported address working.
- Why `+tags` kept (the user's choice): a tag is typed on purpose, so it can't split a wallet by accident, and it
  gives one inbox many wallets for testing and for users who want them, as Privy does. Security is unchanged: only
  the inbox owner receives a tag's codes. Costs: one person can hold many email wallets (partners running rewards
  should know); a Google login links automatically only with the untagged email identity; the identity token's email
  for a tagged login carries the tag.
- Cited and open: a deleted Gmail address can't be used by anyone in the future (support.google.com/mail/answer/61177,
  /56256); no current Google page says `googlemail.com` is the same mailbox as `gmail.com` (it is, historically); a
  Gmail user can now change their address, the old one becoming an alternate that still receives mail
  (support.google.com/accounts/answer/19870), so the same person can then have two email identities (the spec's
  "address changes between logins" case; nothing merges them).
- Rate limits: since tags are distinct identities, `normalizeEmail` also returns `mailbox` (the address without its
  `+tag`, on every domain), and the issuer's limits on codes sent key on it, so cycling tags can't mail one inbox
  without bound (automated security review of this change). It is never an identity or a recipient.
- Rejected: dropping `+tags` (the spec's rule: one wallet per inbox); keeping dots significant (an accidental second
  wallet); Gmail rules for Workspace domains (`+tags` elsewhere may be distinct mailboxes).

