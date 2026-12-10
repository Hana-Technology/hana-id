### D853. Every user-visible text is written in plain, everyday words (standing rule)
- Date 2026-11-18 · Status: **decided by the user 2026-11-18** · Applies to every text a user sees: the approval
  window, Passport Home, the login and email pages, the launcher, errors shown to users, the demo sites, the partner
  SDK's default texts.
- Decision, in the Tech Lead's words: "our audience is not native Web3 users and might be very non-technical savvy so we
  want to keep it as simple and as layman as possible (remember this style for all future wordings)". So: say what
  happens to the user's money, tokens or account in everyday words; no chain jargon above the fold (gas, nonce,
  calldata, selector, contract call, EIP numbers, "upgrade", "smart account"), which may appear only in the folded
  details; short sentences; name the app and what it wants first. Technical precision is kept, one tap away in the
  details, never dropped. A wording that would make a risk sound smaller than it is never counts as plainer (D809).
- Where it lives: `docs/security.md` "Browser" (the approval window's wording rules), and this entry for everything
  else. Reviews of user-visible text check against it.
- Applied to the approval window on 2026-11-18 (branch `feat/plain-approval-wording`, from `next`; decided by the user
  2026-11-18 when they approved rewording everything an end user reads; the texts decided while building, to
  confirm): every string of `summary.ts`, `render-approval.ts`, `approve-page.ts` and `render-consent.ts` (words only
  there) and the display labels of `networks.ts`; D810's texts reworded (above); the result after Reject reads
  "Rejected" and "Nothing was sent or approved."; one request reads "From {App}" ("Request 2 of 3 from {App}" only when
  more wait); the account line "Your Ethereum-style account"; the out-of-policy note "{App} usually signs these without
  asking, but this one is outside what you allowed, so please check it yourself." with "Why: {one plain reason}" (the
  policy's label, which the app chose, is no longer in that sentence; the matcher's reason codes are unchanged); a
  request the window can't read keeps "Journear can’t read this request, so it can’t be approved.", then "Close this
  window and try again in {App}.", the decoder's reason folded as "Error (for support)". Where a plainer word would have
  changed a fact the old fact was kept: a Stellar signer's weight is "strength" (a number the user may need), the NEAR
  network check's details (block hash, key, nonce and expiry) moved to the folded details row, "with no practical
  limit" reads "with no real limit" (not "no limit": the type's maximum and a merely huge amount stay told apart).
  One banned-word list for every surface (after merging PR 78): the approval window's words (chain, unlimited, revoke,
  threshold, weight, burn, verified, authorization, delegate, sponsor, relayed, decimals, smallest units, …) joined
  `@hana-id/brand/plain-words`, which the approval scans now use; bare "block" stays off it (a plain verb on the
  sign-in pages: "settings block the window"; "block hash" and "block height" stay on), and a template's `${…}` names
  are read as "…". "Stop auto-approving" keeps Passport Home's word. An EVM network Journear doesn't know keeps its number in view, "a
  network Journear doesn’t know (no. N)", so two of them never look the same (after the review of PR 80). Checked by tests: every summary the unit tests build, and every
  rendered window's words above the fold, carry none of the brief's jargon words (`packages/core/test/plain-words.ts`,
  `packages/web/test/auth/plain-words.ts`).
- Address impact: none.
- Amended by D879 (2026-11-19): the staff admin portal is not an end user's surface. There, "gas" may be used where it
  is clearer (the feature is "Gas sponsorship"; "gas prices", "gas price limit", "a little ETH for gas"); every other staff text
  stays plain, and nothing an end user reads changes ("free network fees", "no network fee").
- Amended by D884 (2026-11-19): the Tech Lead's own words for a fee the user doesn't pay, "Free. Sponsored by {App}.",
  and the relayed NEAR note's "sponsored by {App}" use "sponsored", which the word list bans; both are only in the
  folded details, where the list doesn't apply. Above the fold "sponsor" and "sponsored" stay banned (the tests still
  check every main view).
- Amended 2026-12-08 by D974's second pass: the out-of-policy note is now "Auto-approve for {App} didn't cover this
  one, so check it yourself." (the paused line's word, D971); "with no real limit" is now "No real limit." at the start
  of the line, the two still told apart.


Amends: D419
Superseded by: `apps/admin/src/evm-relay.ts`, `status.ts`, `public/app.js`, `packages/console-core/src/audit-words.ts`, `packages/playbooks/src/incidents.ts`: Staff read **Gas sponsorship** (the page at `/gas-sponsorship/<chainId>`, no redirect; audit labels "Gas sponsorship tool used/result"), "gas" allowed on staff pages where clearer; users keep "free network fees" (D879) (was: D843: the staff admin portal names EVM gas sponsorship "Free network fees" (tile, page `/free-network-fees/<chainId>`, events, playbooks, audit labels "Network fee relayer tool used/result"); D853's "no gas above the fold" read as covering the staff pages too)
