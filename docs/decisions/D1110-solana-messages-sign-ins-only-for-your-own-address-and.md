### D1110. Solana messages: sign-ins only for your own address, and combining marks allowed again
- Date 2026-12-16 · Status: **decided (the Tech Lead's answers of 2026-12-16 for PR 464)** · Branch: `feat/solana-sign-message`
- **Decision.**
  1. **A sign-in for another address is refused.** A Solana message (text, or an off-chain message's body) whose
     first line, a trailing `\r` dropped, ends " wants you to sign in with your Solana account:" is signed only when
     its second line, a trailing `\r` dropped, is exactly the user's base58 address. Otherwise it is refused before any
     window, 4100, reason `solana_sign_in_other_address`, words "This sign-in message is for another Solana address".
     A sign-in with no second line, or an empty one, is refused the same way (it names no address, and a real Sign In
     With Solana message always has one). The check is in `classifySolanaMessage`, so the vault, the window and the
     signer all run it; `solanaSignInLines` reads the two lines for it and for the window's sign-in headline.
  2. **Combining marks are allowed again on Solana**, so Hindi, Tamil, Thai, Arabic (with or without vowel marks) and
     decomposed accents can be signed. Three or more combining marks in a row (more than two on one base character,
     `SOLANA_MAX_MARKS`) are refused, `solana_message_not_text` ("Journear signs only readable text on Solana"). The
     rest of D1105 point 8 stays: no default-ignorable code point and no blank-looking character (U+2800, U+3000,
     U+00A0, U+1D159).
- **Why.** 1: a sign-in names the account it signs in; a message naming someone else's is either a mistake or an
  attempt to pass the user's signature off as another account's login, and the user can't be expected to compare two
  44-character addresses. 2: refusing every combining mark refused most of South and South-East Asia's scripts and
  vowelled Arabic; a stack of three or more marks is what can pile up over a character and hide it, and no ordinary
  text in those scripts needs more than two on one base character.
- **Rejected.** A warning instead of a refusal for the other address (an amber line is easy to click past, and there
  is no good reason to sign it). Accepting a sign-in with no address line (nothing in it binds it to the user).
  Counting marks per grapheme or per script (more code for the same practical bound). A per-script allow list of
  marks (long, and still wrong at the edges).
- Address impact: **none**.

Amends: D1105
