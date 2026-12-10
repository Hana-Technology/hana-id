### D907. A matching classic payment's sentence ends with Journear's joining word and the address book's name of the destination: "Stamp Rally says: pay the fare to Coffee Club till"
- Date 2026-11-24 · Status: the direction **decided by the Tech Lead 2026-11-24** ("go with A"); the joining words, the
  forms with and without a phrase, the length rule and the editor's words decided while building, **to confirm** (the
  list at the end) · Amends D896 (after PR 123's review: "No partner 'To' row … the address book's name is not shown
  for a classic payment"), with a row of "Superseded or amended" · Built: `packages/core/src/partner-labels/words.ts`
  (`PAYMENT_DESTINATION_WORDS`, `paymentDestinationWord`), `match.ts` (`destinationParts`, used by `build` for a match
  and by `previewLabelDocument`), `schema.ts` (`sentenceTextFits` for a payment); `packages/web/src/auth/render-labels.ts`
  (`labelBox`'s comment: the window renders the new parts with its existing value styling, no code change);
  `apps/console/web/src/labels/Editor.tsx` (`BOOK_NAME_LABEL`, `BOOK_NAME_HINT`, `PAYMENT_NAME_NOTE`). Tests:
  `packages/core/test/partner-labels-payment-name.test.ts` (new), `partner-labels-match.test.ts`,
  `partner-labels-preview.test.ts`; `packages/web/test/auth/render-labels.test.ts`, `approve-page-labels.test.ts`;
  `apps/console/web/test/labels.test.tsx`; `apps/e2e/tests/partner-labels-window.spec.ts`,
  `partner-labels-console.spec.ts`.
- **Why (found by the Tech Lead in a hand test, 2026-11-24).** The console's "Your accounts" asked for each account's
  "Its name for users", but for a classic payment the name went nowhere: the matcher built `destination`, and the
  window's box, by D896's review decision, has no partner "To" row (one beside Journear's own "To" row could be read as
  Journear's). The editor's preview read "Stamp Rally says: pay" with no name.
- **The Tech Lead's choice (A):** the name goes inside the partner's sentence, in the partner's box, for a matching
  classic payment; "These are {App}'s words, not Journear's." stays under it; Journear's own "To" line with the full
  address stays exactly as it is, above the box; still no partner "To" row.
- **What is built.** For a payment that matches, core appends two parts to the sentence: Journear's joining word for the
  verb (`word`, plain text in the window) and the destination (`value`, path `destination`, source
  `partner_address_book`), so the window sets the name apart as every partner value (its own outlined span, direction
  isolated, `span.partner-value.partner-words`). Only when the destination's base account is an exact address-book
  entry (an M… form of a listed account counts, as before; the destination keeps the request's M… form). Never for the
  amber or red cases (no match carries no parts). The address is never replaced: Journear's "To" row is unchanged, the
  box still holds no account, and the plain form keeps the account whole beside the name.
- **One source.** The window (`labelBox` over `parts`), the console's preview (the window's own `renderApproval`), the
  plain form (`sentencePlainText`, `labelLinePlainText`: "pay the fare to “Coffee Club till” (G…)") and
  `previewLabelDocument` (the API's preview, the staff screen, the partner notice and diff, the console's "Reads:" line
  and Labels tab) all come from `destinationParts`. The preview uses the first listed G… account, as the console's
  example payment does. `partnerAttribution` is unchanged.
- **The joining word, by verb** (as first built; **narrowed after PR 135's review, below**: a payment may now use only
  pay, send, donate, deposit, repay, lend, buy, stake and bid) (`PAYMENT_DESTINATION_WORDS`; the same word with or
  without a phrase): "to" after pay, send, donate, deposit, sell, lend, repay, withdraw, unstake; "from" after buy and
  borrow; "with" after bid, stake and swap. Each says the named account is where the value goes, the seller or lender, or the other side; never that the
  user receives from it. The 17 soft verbs need none: the parser refuses them for a payment (a test holds the table to
  exactly the verbs a payment may use). The exact sentences, with phrase "the fare" and name "Coffee Club till": "pay to
  Coffee Club till" / "pay the fare to Coffee Club till"; likewise "send to", "donate to", "deposit to", "sell to",
  "lend to", "repay to", "withdraw to", "unstake to"; "buy from Coffee Club till" / "buy the fare from Coffee Club
  till", "borrow from …"; "bid with …", "stake with …", "swap with …". The name always ends the sentence, after the
  partner's own parts: "pay the fare for 1042 to Coffee Club till". Rejected: "pay {name}" with no phrase (the proposal
  found it reads wrong; also "buy {name}" would read as buying the account); one "to" for every verb ("buy the ticket to
  Coffee Club till" reads as a ticket to somewhere).
- **The name's rules.** It was already held to every text rule, as the phrase is (`partnerTextProblem`, role
  `addressName`, 32 characters): the Latin allowlist, Journear's names, the reviewed lists' names, claim words, "you" and
  "your", negations, the window's words, number, money, phishing and ownership words, other currency and brand names,
  numbers and address-like runs, jargon; two names equal after folding are refused. No new text rule at first (PR 135's
  review added several, below). **One existing rule
  newly applies:** D892 item 3's 40 partner characters per sentence (the phrase plus its one partner-worded value) now
  counts the longest address-book name for a payment (`sentence_text` at `intent.object`, shown beside the phrase). A
  tightening of the parser: a payment document already over it is refused by the vault and the window (the plain
  window); partner labels are on in no checked-in env.
- **Misleading names, as the rules stood when first built** (tested; PR 135's review tightened them, below): refused: "your own account" and "Your till" (`text_you`), "My
  account", "Own till" (`text_ownership`), "Journear", "Journear fees", "Passport top up", "Hana desk" (`text_brand`),
  "refund", "Refund desk", "Verified till", "Safe account", "Official till" (`text_claim`), "GBX3KQ2MABCDEFGH", "GBX3
  KQ2M", "0xabc" (`text_looks_like_address`), "GD6R...QRSL" (`text_character`), "till 12345" (`text_number`), "USDC
  till" (`text_reviewed_name`), "Coinbase" (`text_other_name`), "Wallet", "Support desk" (`text_phishing`), "Tap here"
  (`text_ui_word`), "Rewards till" (`text_money_word`), "Nobody" (`text_negation`). Allowed, and could still mislead:
  "a friend", "the user", "Escrow", "Return to sender", "GABC" (four characters), the app's own name; another listed
  account's name exactly is refused, but a look-alike spelling ("Coffee Club tiIl" beside "Coffee Club till") passes.
  What bounds them: the name is inside the attributed box, Journear's "To" row shows the real address, and every listed
  account is the partner's own.
- **The editor.** The field is now "Name shown to users", with a hint per kind: payments "Shown at the end of your
  sentence in place of the account’s address, as “pay the fare to Coffee Club till”. Journear’s own To line still shows
  the full address. Up to 32 characters."; NEAR and Soroban "Shown in your sentence in place of the account’s address,
  as “Coffee Club till”. In a row, the full address shows under it. Up to 32 characters." Under a payment's sentence
  parts: "Journear ends the sentence with the name of the account the payment goes to, from your accounts, as “to Coffee
  Club till”."
- **Address impact: none.** Display only: nothing signed, decoded, derived or digested changes; no key or path is
  touched; the approval digest is unchanged.
- **To confirm** (decided while building): (1) the joining word per verb above, the same with or without a phrase, and
  "pay to Coffee Club till" with no phrase; (2) the name counting in the sentence's 40 partner characters (the
  alternative: not counting it, which lets a payment's sentence hold up to 62 partner characters); (3) the plain form
  keeping the account beside the name in the staff screen, the notices and the console's lines ("“Coffee Club till”
  (G…)"); (4) the editor's label, hints and note; (5) borrow, withdraw and unstake with a payment read oddly whatever
  the word ("borrow from Bike Shed till" while paying it): narrowing a payment's verbs is an option, not built; (6)
  whether duplicate names should also be compared on the look-alike skeleton (i/l, rn/m), as app names are: proposed,
  not built.
- Note 2026-11-25 (D917): **confirmed by the Tech Lead**: (2) the name counting in the 40 partner characters; (5)
  the narrowed verbs (pay, send, donate, deposit, repay, lend, buy, stake, bid; sell, borrow, withdraw, unstake and
  swap refused, built after PR 135's review); (6) look-alike names as duplicates (built after the review); the hints
  of (4). Still to confirm: (1) the joining word per verb and "pay to Coffee Club till"; (3) the plain form; the
  field's label and the note of (4).


Amends: D896
