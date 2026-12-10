### D671. The code is not in the preview line
- Date 2026-11-10 · Status: decided while building, **confirmed by the user 2026-11-10**
- Decision: the hidden preview line (preheader) says what the code is for and that it expires ("Your code to sign in to Hana Home. It expires in 10 minutes."), never the code, and is padded so a client doesn't fill the rest of the preview from the body (where the code is). The subject already never holds it (Q8).
- Why: the preview shows on lock screens and in notification banners to anyone near the phone; the plain mail used to put the code in that preview (its first lines). Keeping it out matches the subject rule.
- Cost: a user can't read the code off a notification; they open the mail (iOS and macOS can still offer the code from the mail's body for AutoFill).
- Option: put the code in the preview (faster, as many services do); recommended against.
- Amended 2026-11-10 (the security review, Low 3): this is **best effort**. What it covers: clients that build the preview from the HTML part and show up to about 300 characters (the preheader, padded with about 300 invisible characters since this amendment, up from 120), which is Gmail, Apple Mail and Outlook's usual preview. What it doesn't: a client that previews the text part (it opens "Your code to … :" and then the code, on purpose: the text part stays as users know it), a client that shows a longer preview than the padding, and a notification that shows the body. The subject never holds the code in any client.

