### D1083. Two passkey buttons from the start: sign in, and create
- Date 2026-12-15 · Status: **the two buttons decided by the Tech Lead 2026-12-15, after testing passkeys on
  sandbox-dev; the wording and the details below confirmed by the Tech Lead the same day; built on
  `feat/passkey-two-buttons`, not merged, not deployed** · Branch: `docs/passkey-two-buttons` (built on
  `feat/passkey-two-buttons`) · Relates to D1028 (question 2), D1027 (W1 to W35), D1035 (item 9), D1036, D1039, D1084
- **Decision.** The Tech Lead's words: "as for the pass key window let's do two buttons from the start, otherwise
  it's very confusing." The sign-in window's chooser shows two passkey buttons at once, one to sign in with a passkey
  the person has and one to create one, in place of the one button whose "Create a passkey" came only after a closed
  or empty device sheet ("No passkey here?"). This replaces D1028's answer 2 (a) with its (b). **Confirmed:** the
  Tech Lead answered "yes" on 2026-12-15 to the question "Shall I build the two buttons as A and the backup screen as
  option 1?" (A: the words below; the backup screen's option 1 is D1084). Mockups and the other options were put to
  the Tech Lead with this decision. The by-name screen's heading is "Sign in", as in the mockup:
  1. **Where and the words.** In the vault's `/login` chooser, last, under Google and email: **"Sign in with a
     passkey"** (W1, was "Continue with a passkey"), then **"Create a passkey"** (W6, unchanged), with "This makes a
     new, empty wallet." (W7, unchanged) under it. The screen for an app that asked for a passkey by name (D1035 item
     9) shows the same two buttons, W7 and "Use another way", without W2's line. Passport Home keeps one button, with
     W1's new words, and no create: Home makes no wallet, so a passkey made there would open nothing. W33 stays.
  2. **What each does.** Sign in: the device's sheet for any passkey here, as today. Create: the device's create
     sheet in the same click, still with `excludeCredentials` (the passkeys this browser made here), then "Passkey
     created" and what follows, as today.
  3. **Someone with a passkey taps Create.** Where this browser made it, the device refuses and the window says W8,
     unchanged ("This device already has a passkey here. Use it to sign in."); its button reads W1 in place of "Try
     again", and "Use another way" is added. Where the passkey is on another device, or this browser's list is gone,
     a new, empty wallet is made: W7 is the only guard, as spec threat 18 says. The old wallet is untouched.
  4. **Someone without a passkey taps Sign in.** The device's own "no passkey" sheet, then "No passkey here?" (W3,
     W4) with Try again, Create a passkey with W7, and Use another way, exactly as today. That screen keeps its role:
     the browser never tells a closed sheet from an empty one.
  5. **The demo page.** Its one button becomes **"Use a passkey"** (D1036 said "Sign in with a passkey") and opens
     the window on the two buttons. No SDK change.
- **Why.** A new user tapped the one button and met an empty device sheet before any way to create: the Tech Lead
  found it very confusing. Two buttons say both things before any sheet. "Sign in" and "Create" are the two words
  that tell them apart; "Continue" fits both. W7 moves up with Create because, from the start, it is the only thing
  between a returning user on a new device and a second, empty wallet.
- **Rejected.** Keeping one button (D1028 answer 2 (a): the Tech Lead's test). Shorter words, "Use a passkey" and
  "New passkey" (neither says sign in, nor that a wallet is made). One "Passkey" row with two half-width buttons
  (small targets, labels that need the word above them). A confirm screen after Create (one more click for every new
  user; W7 beside the button costs none). Create on Passport Home (no wallet to open). Two demo buttons (a new SDK
  option for one page; the window needs its own click for the device's sheet anyway, D1028 answer 8).
- Address impact: **none**. No path, key or derivation input changes; wording and screen order only.

Amends: D1027, D1028, D1035, D1036
