### D687. A code mail's heading is fixed words; the app's name is unlinked text
- Date 2026-11-10 · Status: from the security review (Medium, item 1), **confirmed by the user 2026-11-10** · Built: `apps/email-issuer/src/mail.ts` (`CODE_HEADINGS`, `withApp`), `packages/brand/src/email.ts` (`{ unlinked }`), `apps/admin/src/email/render.ts` · Amends D670
- Decision: the HTML part's heading, `<title>` and preview line are fixed per purpose ("Your sign-in code", "Your code to add this email to your wallet", "Your code to allow another sign-in method", "Your code to remove a sign-in method", "Your code to link your Google sign-in", "Your sign-in code for Hana Home", "Your code to open a wallet in Hana Home"; the link notice "A sign-in method was added"), never the app's name. The name appears only in the body sentence, quoted as before, with each `.`, `/`, `#`, `?` and `=` in its own element so no client finds a host in one text node; the designed invite's paragraphs are written the same way. The text part can't be styled: a plain-text client may still link a name that looks like a host; D686 stops new ones, and mails show existing ones as "an app".
- Address impact: none.


Amends: D670
