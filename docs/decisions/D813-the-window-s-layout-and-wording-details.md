### D813. The window's layout and wording details
- Date 2026-11-17 · Status: decided while building, **confirmed by the user 2026-11-17** · Built: as D808.
- Decision: order: the asker, the account line, the email sharing line; then the headline (`h2`), the red banners
  and the red lines (moved up after the security review), the amount figure where D765 shows one, the summary's lines
  (at most four grouped lines, D814), the network and fee rows, the amber lines, the request's own facts (the NEAR leaving the account, a NEP-413 recipient, the message), the page's notes
  (test-app note or mainnet demo banner, the out-of-policy reason), the details, the buttons. The request's kind ("EVM
  transaction", "NEAR transaction, fee paid by a relayer") moves into the details as their first heading. A relayed
  NEAR action's fee line says "paid for you by a relayer", not "Journear pays": the popup can't know which relayer
  will send it (a partner can relay it itself). A fee-bump's payer is a summary line ("Your account pays the network
  fee for a transaction from …", or "The network fee is paid by …, not your account"), replacing the old amber
  line; an operation on another account says so in its own step.
- After the second security review: the page builds a request's or consent's screen off the page before showing it;
  if building fails it shows "Journear can't read this request, so it can't be approved." with no Approve (or the
  consent's refusal with no Allow), never the previous screen, and only then is the new request the one on show.
  Reject and Approve answer only the request they were drawn for.
- After the third security review: a Stellar address is the user's when it is the user's account or that account in
  muxed form (M…, `stellarBaseAccount`): every comparison with the user's address uses that (the sources counted in
  "XLM leaving your account", the transaction and operation sources, recipients, claimants, a Soroban `from`), worded
  "your account (muxed id N)". The vault signs a transaction with a muxed source after the user approves it (the
  policy matcher treats it as another source, so it is never signed automatically); it debits the base account.
  EVM addresses are compared case-insensitively; NEAR account ids are lowercase by the protocol and the user's is the
  implicit one the decoder checks, so neither needs more. Deliberately neutral steps (listed only up to five): a
  sequence bump, a data entry (its small reserve aside), inflation (a no-op), keeping or restoring contract data (paid
  by the network fee), ending a sponsorship begun in the same transaction (its begin is listed), an issuer's
  trust-line authorization of someone else's holding, a cancelled offer, a setOptions that changes no signer or
  threshold; NEAR account creation. The overflow note (`watchOverflowing`) measures again when the details
  open or close, since a box in closed details measures zero. A message's bytes are also in its details, as hex.
- Address impact: none.
- Amended 2026-11-19 by D886: within the request's own facts a message comes before the blue note about networks
  (headline, a NEP-413 recipient, "The message" and the message, then the note); for a test app's message or raw
  signing that note carries the test-app advice and the page's own test-app note is left out.


Amends: D765
Superseded by: `packages/web/src/auth/render-approval.ts` `message`, `NO_NETWORK_NOTE`, `testAppNoteKind`; `approve-page.ts` `testAppNote`: Headline, "The message" and the message, then "Your signature counts on every network, real-money ones included. Sign only if you agree with what the message says.", a test app's in one box with its advice; typed data's amber line reworded (D886) (was: D35/D813: a message's window: headline, the blue "This signature isn't tied to one network.", then the message; a test app's plain note after it)
