### D1110. Solana messages: sign-ins only for your own address, and combining marks allowed again
- Date 2026-12-16 · Status: **decided (the Tech Lead's answers of 2026-12-16 for PR 464)** · Branch: `feat/solana-sign-message`
- **Decision.**
  1. **A sign-in for another address is refused: detect loosely, accept strictly** (after the security review of
     951a288c and 363640b0). A Solana message (text, or an off-chain message's body) reads as a sign-in when the whole
     text, made NFKD, lower-cased and with every character but `a` to `z` taken out (spaces, line breaks,
     punctuation, digits, marks, and letters of other scripts, so letters that look like punctuation, such as
     U+02BC, U+A78C, U+0640, U+FF70, U+02C8 or U+01C0, or a CJK or Arabic letter put inside the header, can't break
     it up; after the review of cdc703ea, which found `\P{L}` kept them), contains `wantsyoutosigninwithyoursolanaaccount` (so a space or tab or
     mark after the colon, another case, full-width forms, a double or thin space, punctuation inside it such as
     `sign-in` or `Solana_account`, the header split across lines, or the header on a later line can't hide it). Such a message is signed only when its first line, a
     trailing `\r` dropped, ends exactly " wants you to sign in with your Solana account:" and its second line, a
     trailing `\r` dropped, is exactly the user's base58 address. Otherwise it is refused before any window, 4100,
     reason `solana_sign_in_other_address`, words "This sign-in message is for another Solana address". A sign-in
     with no second line, or an empty one, is refused the same way (it names no address, and a real Sign In With
     Solana message always has one). A sign-in that names no site (its domain empty, a bare `https://` or only
     spaces) is refused as `solana_message_not_text`, even for the user's own address: it would show as a plain
     message with no site to compare (found while building Sui's message rule). A `\r` not followed by `\n` anywhere in a Solana message is refused as
     `solana_message_not_text` (a line break some readers see and others don't). The check is in
     `classifySolanaMessage`, so the vault, the window and the signer all run it; `solanaSignInLines` reads the two
     lines for it and for the window's sign-in headline. **Known gap:** a header spelled with look-alike letters of
     another script (a Cyrillic о in "Solana") still reads as other words and is shown as a plain message; there is no
     confusables table. Such a message also fails a real Sign In With Solana check on the app's server, which reads
     the exact words.
  2. **Combining marks are allowed again on Solana**, so Hindi, Tamil, Thai, Arabic (with or without vowel marks) and
     decomposed accents can be signed. Three or more combining marks in a row (more than two on one base character,
     `SOLANA_MAX_MARKS`) are refused, `solana_message_not_text` ("Journear signs only readable text on Solana"); the
     run also counts the other characters that join the one before them (Grapheme_Extend, such as U+FF9E–U+FF9F, and
     the skin-tone modifiers), so a joiner-like character between two pairs doesn't reset it (the joiners themselves
     are default-ignorable, refused anyway). Refused with the same reason: the enclosing marks (`\p{Me}`) and the
     overlay marks (U+0334–U+0338, U+20D2–U+20D3, U+20D8–U+20DA, U+20E5–U+20E6, U+20EA–U+20EB), which strike through
     or deface a letter and which none of these scripts needs. The rest of D1105 point 8 stays: no default-ignorable
     code point and no blank-looking character (U+2800, U+3000, U+00A0, U+1D159).
- **Why.** 1: a sign-in names the account it signs in; a message naming someone else's is either a mistake or an
  attempt to pass the user's signature off as another account's login, and the user can't be expected to compare two
  44-character addresses; matching the header exactly let a trailing space or a changed case turn a sign-in into
  a plain message with no warning. 2: refusing every combining mark refused most of South and South-East Asia's scripts and
  vowelled Arabic; a stack of three or more marks is what can pile up over a character and hide it, and no ordinary
  text in those scripts needs more than two on one base character.
- **Rejected.** A warning instead of a refusal for the other address (an amber line is easy to click past, and there
  is no good reason to sign it). Accepting a sign-in with no address line (nothing in it binds it to the user).
  A confusables table for the header (large, and the exact-words check on the app's server already rejects such a
  header). Counting marks per grapheme or per script (more code for the same practical bound). A per-script allow list of
  marks (long, and still wrong at the edges).
- Address impact: **none**.

Amends: D1105
