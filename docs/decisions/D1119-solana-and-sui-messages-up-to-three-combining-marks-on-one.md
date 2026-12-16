### D1119. Solana and Sui messages: up to three combining marks on one letter
- Date 2026-12-16 · Status: **decided (the Tech Lead's answer of 2026-12-16: option A)** · Branch: `fix/message-marks-and-sui-other-address`
- **Decision.** `SOLANA_MAX_MARKS` goes from 2 to 3: a Solana message (text, or an off-chain message's body) and a Sui
  personal message may carry up to three combining marks in a row on one base character; four or more are still
  refused, `solana_message_not_text` / `sui_message_not_text`. Sui shares the constant through `readableText`, so one
  change covers both chains; the regular expression is now built from the constant, so they can't drift apart. The
  run still counts the other joining characters (Grapheme_Extend, the skin-tone modifiers) as D1110 says, and the
  enclosing and overlay marks stay refused at any count. The rest of D1110 point 2 stands.
- **Why.** Common Hindi words put a nukta, a vowel sign and an anusvara on one letter (ज़िंदगी, पढ़ें, बड़ों, कपड़ों):
  three marks, refused under D1110. Four is still a stack no ordinary text in these scripts needs.
- **Rejected.** Keeping two (refuses everyday Hindi). No limit, or a per-grapheme or per-script count (D1110's reasons:
  a stack of marks can hide the character under it, and more code buys no practical gain).
- Address impact: **none**.

Amends: D1110
