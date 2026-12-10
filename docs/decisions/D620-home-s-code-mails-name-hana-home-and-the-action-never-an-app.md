### D620. Home's code mails name Hana Home and the action, never an app
- Date 2026-11-10 · Status: built; **confirmed by the user 2026-11-10** · Built: `mail.ts` (`purposeText` for `home` and `home_session`)
- Decision: "Your sign-in code for Hana Home" ("sign in to Hana Home"), and "Your code to open a wallet in Hana Home" ("open one of your wallets in Hana Home, where its private key can be shown to move it to another wallet app", and "Never give this code to anyone: it opens your wallet"). No app is named.
- Why: the issuer reads no app for Home (D616), and a name the page sent would let anyone put words in a Hana mail. The design's "name the action and the app" is met for the action only.

