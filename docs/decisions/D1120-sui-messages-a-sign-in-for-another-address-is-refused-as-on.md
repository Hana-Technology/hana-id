### D1120. Sui messages: a sign-in for another address is refused, as on Solana
- Date 2026-12-16 · Status: **decided (the Tech Lead's answer of 2026-12-16: option A)** · Branch: `fix/message-marks-and-sui-other-address`
- **Decision.** A Sui personal message whose letters hold the Sui sign-in header's words, and whose first line is
  the exact header, is signed only when its second line (a trailing `\r` dropped) is exactly the user's Sui address,
  `0x` and 64 lowercase hex characters. Otherwise it is refused before any window: 4100, reason
  `sui_sign_in_other_address`, words "This sign-in message is for another Sui address". As Solana's (D1110 point 1)
  the comparison is exact, so the user's address in capitals, with `0X`, without `0x`, in a short form, with an extra
  leading zero, or with a space or tab before or after it is refused too, and a missing or empty second line names no
  one's. The check runs in `classifySuiMessage`, which now takes the user's address (and throws for one that isn't
  canonical, as `classifySolanaMessage`): the vault checks against the session's address, the window against the
  request's (which it checks is canonical), the signer `signSuiPersonalMessage` against its own key's. The order is
  Solana's: the address before the domain, so a site-less sign-in for another address gets the address words; an
  inexact header (not on line 1, respelled, split) stays `sui_message_not_text` (D1111 point 4).
- **Why.** The same reason as Solana's: a sign-in names the account it signs in; one naming someone else's is a
  mistake or an attempt to pass the user's signature off as another account's login, and the user can't be expected
  to compare two 66-character addresses.
- **Rejected.** A warning instead (an amber line is easy to click past). Comparing addresses loosely (any case, short
  forms: the app's server reads the exact text, so a loose match would sign a login for a string the user didn't
  check). Moving an inexact header to the new reason too (it is already refused, in approved words).
- Address impact: **none**.

Amends: D1111, D1112
