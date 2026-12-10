### D675. The issuer's link notice, unlock and confirm mails get the layout, their link as one button
- Date 2026-11-10 · Status: decided while building, **confirmed by the user 2026-11-10**
- Decision: these user mails already carried one link (to `authOrigin`); in the layout it is a button ("Open the cancel page", "Open the sign-in link", "Receive codes again") with the URL again as text. Code mails still have none.
- Why: they are user-facing and low risk; leaving them bare beside designed code mails would look inconsistent. The button labels are new words (the text part is unchanged).

