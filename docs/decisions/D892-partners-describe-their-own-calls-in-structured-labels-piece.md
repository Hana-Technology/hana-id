### D892. Partners describe their own calls in structured labels; piece 1 is the format, the text rules and the matcher
- Date 2026-11-23 · Status: the direction **decided by the Tech Lead 2026-11-23**, who adopted all 12 recommendations of
  the partner-labels proposal ("let's go with your recommendations on this"); this piece's schema, rules, limits and
  codes decided while building, **to confirm**; the verb list **to confirm by the Tech Lead**, then **decided by the
  Tech Lead 2026-11-23** ("Keep the jargon verbs"), as was the review step ("go with 1": a staff veto, with no required
  review; the note on "Open, with the Tech Lead" below; built in D894) · Built:
  `packages/core/src/partner-labels/` (`words.ts` `PARTNER_VERBS`, `PARTNER_CONNECTORS`, `partnerAttribution`;
  `text-rules.ts` `partnerTextProblem`, `PARTNER_TEXT_MAX`, `PARTNER_JARGON`; `schema.ts` `parseLabelDocument`,
  `LABEL_LIMITS`, `LABEL_SCHEMA`, `isNearCodeHash`, `isWasmHash`; `match.ts` `labelRequestOf`, `matchLabel`,
  `sentencePlainText`, `labelLinePlainText`, `valuePlainText`); tests `packages/core/test/partner-labels-text.test.ts`,
  `partner-labels-schema.test.ts`, `partner-labels-match.test.ts`, `partner-labels-fixtures.ts`.
- **The 12 recommendations adopted** (the proposal's section 8):
  1. Build step 2 now, the smallest version: NEAR and Stellar first.
  2. A fixed verb list and a short filtered object phrase; the window builds the sentence (no free sentence text).
  3. The headline becomes "{App} says: …", always with "These are {App}'s words. Journear hasn't checked them.", and
     Journear's own line under it.
  4. A partner label never removes, lowers or rewords a warning; only a Journear-reviewed, code-bound entry or an effect
     Journear enforces or fully bounds may.
  5. Labels bind to the contract's code on every chain (NEAR code hash, Stellar Wasm hash, EVM code or implementation
     hash later); a mismatch hides the label and never blocks approval.
  6. Changes take effect after the guarded-change delay (24 h in production) with a notice and a cancel link; removal
     is immediate; an optional "changed on" line for 7 days.
  7. Entries are owned by one org, kept per environment, attached to named apps, never across orgs.
  8. Partner labels live in D1 through guarded changes (option B); Journear-reviewed entries stay in the build; a
     signed list file (option C) later.
  9. The first computed effects: Stellar's footprint and authorization bounds, then NEAR's "what you keep there";
     EVM simulation after; an on-chain guard contract later.
  10. Mismatches are reported to the partner: a daily count per entry, no user data, to the security contact.
  11. The address book is built in step 2; "strict mode" is an opt-in.
  12. ERC-7730 is imported only as staff-reviewed snapshots at a pinned commit; an imported file is the protocol's
      own words until staff review it.
- **The five pieces.** 1 (this): the format, the text rules, the matcher and the sentence's parts, pure. 2: storage in
  D1 and the guarded change (proposal, notice, delay, cancel, audit, drift, kill switches, `GET /v1/app`
  confirmation). 3: the window's rendering ("{App} says: …", the attribution line, slot values set apart, the
  mismatch line). 4: the console's editor and preview (a form, not raw JSON; the parser's messages). 5: computed
  effects (Stellar footprint and auth bounds, the NEAR code hash read and "what you keep there"). EVM (an ERC-7730
  subset) is a later step: not built, and not designed out (the context is one key per chain, field formats and
  constraints are chain-neutral, `deployments` and `eip712` keys are refused as "not in v1", not unknown).

#### The schema, `journear-labels/1`
- Three parts, as ERC-7730's, stricter:
  - `context`, exactly one of: `near` {`network` testnet or mainnet, `account` (a NEAR account id), `codeHash`
    (base58 of 32 bytes, canonical)}; `soroban` {`networkPassphrase` (the test or public network's only),
    `contract` (C…), `wasmHash` (64 lowercase hex)}; `stellar` {`networkPassphrase`} for a classic payment's purpose.
  - `metadata` (optional): `enums` (by name: raw value → the partner's label) and `addressBook` ([{`account`, `name`}]).
  - `display.formats`, by the NEAR method's or Soroban function's exact name, or `payment` (classic): `call` (the
    constraints), `intent` {`verb` from the fixed list, `object` (optional) a checked phrase}, `sentence` (ordered
    parts: `"verb"`, `"object"`, {`field`: path}, {`word`: a joining word}) and `fields` ([{`path`, `label`,
    `format`, `params`}]).
- Constraints. NEAR: `deposit` {`exactly`} or {`atMost`} in yoctoNEAR (absent: exactly 0); `gasAtMost`; `relayed`
  (`relayed`, `direct` or `either`, default either); `args` by name, each `{type, …}`: `string` (`maxLength` ≤ 256,
  `oneOf`), `accountId` (`isSelf`, `inAddressBook`, `oneOf`), `u128` / `u64` (decimal strings, `atLeast`, `atMost`),
  `integer` (a JSON integer, `min`, `max`), `boolean` (`equals`), each `optional` or not; `otherArgs`: only `"refuse"`.
  Soroban: `args` as an ordered list, each with its `name` (as the contract names it) and a type (`address`, `i128`,
  `u128`, `i64`, `u64`, `u32`, `i32`, `bool`, `symbol`, `string`, `timepoint`, `duration`, the same constraints),
  `feeAtMost`, `relayed` (an authorization entry is the relayed form), `otherArgs: "refuse"`. Payment: `memo`
  (`none`, `text` or `id`, required), `assets` (`native` or `CODE:ISSUER`), `amountAtMost`, `feeAtMost`; the
  destination must be in the address book (always, in v1). One action, one operation, nothing nested: always,
  without a key.
- Typed slots, exactly the proposal's table: `enum` (the partner's label for an exact value; an unlisted value is no
  match), `tokenAmount` (`token` or `tokenPath`; symbol and decimals only from Journear's known-token list, D860; an
  unlisted token reads "{n} units of an unlisted token" with the token's id beside it), `nativeAmount` (NEAR's
  deposit or a u128 argument), `account` ("your account" when it is the user's; the address book's name only for an
  account listed exactly; otherwise the bare value in full), `date` and `duration` (`unit` seconds, milliseconds or
  nanoseconds; UTC, from the value alone), `count` (`min` and `max` required), `itemId` and `orderNumber` (the value
  as code, 1 to 32 of `A–Z a–z 0–9 _ -`, starting with a letter or digit).
- The server adds the owning org, the apps, the environment, the version and when it takes effect (piece 2); none of
  them is in the partner's document.

#### Limits (`LABEL_LIMITS`)
- 16 KiB per document (it is sent with the vault's app config on every load), JSON nesting 8, 16 formats, 16
  arguments and 8 fields per format (each field is a row the window shows), 8 sentence parts with at most 4 slots and 3
  joining words, 8 enumerations of at most 32 values (raw value 1–64 printable ASCII characters), 16 address book
  entries, 16 values in a `oneOf` or `assets`, method names 64 characters (Soroban 32), `count` bounds ≤ 1,000,000,
  text: object phrase 30 characters, field label 24, enumeration label 32, address book name 32. At most 20 errors are
  reported per document. Why so small: the window must show all of it, the console must preview all of it, and a
  partner who needs more is describing something v1 shouldn't (a batch, a router).

#### The text rules (`partnerTextProblem`, one function for every place partner text appears)
Each rule, with its reason; the first rule a text breaks is its answer, with a stable code and a plain message:
1. A string, not empty, within the role's length (`text_not_string`, `text_empty`, `text_too_long`): the window's
   line has room for a short phrase; anything longer is prose.
2. NFC, trimmed, one space between words (`text_not_nfc`, `text_spacing`): what is stored is what is shown, byte for
   byte, and there's one way to write it.
3. **A Latin-script allowlist** (`text_character`): A–Z, a–z, 0–9, Latin-1 and Latin Extended-A letters (accents,
   ß, ø, ł, …) except those that pass for another letter or fold into two (ı, ĸ, ŉ, Ŀ, ŀ, ſ, Ĳ, ĳ), and only space,
   hyphen, apostrophe (' and ’), comma and ampersand. This one rule removes, by construction: other scripts and their
   look-alikes (Cyrillic а, Greek ο, Armenian օ), full-width and styled letters, every combining mark (so no run of
   them), bidi controls and isolates, zero-width and other invisible characters, variation selectors, emoji, check
   marks and every symbol (the consent screen strips check marks; here they can't be stored), every quotation mark,
   brackets, markup characters (`<`, `>`, `[`, `]`), `@`, `/`, `:`, `.` (so nothing URL-like or "Word. Sentence"-like,
   D891's concern), `!`, `?`, `;`, dashes and line breaks. Why an allowlist and Latin only in v1: a denylist misses
   what Unicode adds; the look-alike and claim checks below are only sound over an alphabet they know; and v1's
   partners write English. Other scripts are a later decision, each with its own look-alike and claim-word review.
4. Punctuation in its place (`text_punctuation`): starts with a letter or digit, ends with a letter, digit or
   apostrophe; no two marks together; a hyphen only between two letters or digits ("check-in", never a spaced dash);
   a comma right after a word with a space after it; an apostrophe only after a letter ("member’s"), so it can never
   open a quotation. At least one letter (`text_no_letter`).
5. No link words (`text_link`: www, http, https, ftp, mailto).
6. **Not Journear's names** (`text_brand`): "Journear", "Passport" and a word starting with "Hana", compared on the
   folded words (accents, strokes and ligatures, digits for letters, letters split by spaces) and on core's
   `nameSkeleton` (which also reads "rn" as "m"). The window names Journear itself; "Passport" is how users call the
   wallet (D891).
7. **Not a name on Journear's reviewed lists** (`text_reviewed_name`): the verified list's protocols and contract
   names (D44), the reviewed NEAR contracts (D885), the known tokens' symbols and names (D860), and the networks' own
   coins (NEAR, ETH, Ether, XLM, Lumens, BTC, Bitcoin) as whole words (with digits read as letters, "U5DC"); names of
   five letters or more also inside a longer run ("MySodaxPool"). Only Journear's own lines name those, from the
   request; a partner's "the USDC bonus" would sit beside a true amount.
8. **No claim words** (`text_claim`): any word starting with verif, certif, offici, guarant, warrant, insur, approv,
   recommend, endors, authent, genuin, legit, refund, reimburs, secur, protect, trust, safe, harmless, riskless,
   riskfree, feeless, scamfree, reversib, and the words checked, audit(s/ed), free, freely, fee(s), risk(s),
   cost(s), costless; the long stems also inside a run ("superverified"). Folded first: accents, strokes, digits for
   letters (0→o, 1→i, 3→e, 4→a, 5→s, 7→t: "V3rified", "Fr33", "S4FE"), letters split by spaces ("s a f e").
   Inflections are covered by the stems; other languages by the common Latin-script forms (Spanish, Portuguese,
   French, German, Italian, Malay: ofici, segur, garant, aprob, gratis, gratuit, kostenlos, sicher, percuma, selamat,
   disahkan, rasmi, dijamin, jaminan). Why: a statement that something is checked, safe, free, guaranteed or
   refundable is Journear's to make, for a reviewed, code-bound entry only (D858's rule); "risk", "fee" and "cost"
   catch "no risk", "no fees", "zero fees", "costs nothing" (statements about safety or cost) without a phrase list.
9. **No "you" or "your"** (`text_you`): the window writes "your account" itself, only when it is true; a partner's
   "to your wallet" beside a slot that shows someone else's account would read as Journear's.
10. **Numbers and addresses** (`text_number`, `text_looks_like_address`): at most four digits in a row, no number
    with a comma; no run of 8 or more letters and digits mixed, no `0x`, no 12-letter run in mixed case, no 16-letter
    run in capitals, and no two short runs of capitals and digits ("GBX3 KQ2M"). An amount or an account written as
    text could be taken for the true value beside it.
11. **No plain-words jargon** (`text_jargon`): the plain-words list (D853), copied into core (it has no runtime
    dependency on the brand package; a test keeps the two equal), so partner text meets the Tech Lead's plain-wording
    rule too.
- Not a separate rule because the allowlist covers it: markup, line breaks, quotation marks, emoji, check marks,
  combining runs, bidi and zero-width characters, full-width and mixed-script text. Free prose isn't possible: the
  verb and the joining words are Journear's, and the object is one short phrase.

#### The verb list (decided by the Tech Lead 2026-11-23: "Keep the jargon verbs", see the open list below)
- `PARTNER_VERBS` (31, after PR 114's review): add, bid, book, borrow, buy, cancel, check in, collect, create,
  deposit, donate, join, leave, lend, list, pay, redeem, register, remove, renew, repay, sell, send, sign up, stake,
  subscribe, swap, unstake, unsubscribe, vote, withdraw. **Soft verbs** (`SOFT_VERBS`, say no value moves; allowed
  only when the request can move none: a NEAR deposit of exactly 0, no amount field, not a payment): add, book,
  cancel, check in, collect, create, join, leave, list, redeem, register, remove, renew, sign up, subscribe,
  unsubscribe, vote. The others say value moves (pay, send, buy, sell, donate, deposit, bid, stake, unstake, lend,
  borrow, repay, swap, withdraw). **stake, unstake, swap, lend, borrow, repay**: jargon for non-crypto people, kept
  for now, **the Tech Lead to confirm**; **decided by the Tech Lead 2026-11-23**: kept ("Keep the jargon verbs").
- Left out, with the reason: **approve** (the window's own button is "Approve", and token approvals are a warned kind
  of request: "{App} says: approve …" above an Approve button reads as Journear asking), **burn** (on the plain-words
  list), **mint** (crypto jargon; "create" says it), **bridge** (jargon, and its effect is on another network the
  window can't see), **sign** and **verify** (the window's own acts and a claim), **allow**, **authorize** and
  **grant** (permission words, a warned kind), **connect**, **unlock** (account words), **get**, **earn**, **win**,
  **receive** (they promise an incoming value the window can't check), **refund** and **protect** (claims); after
  PR 114's review **claim** (the classic drainer lure "claim your reward"), **update**, and **transfer** (as "send").
- Joining words (`PARTNER_CONNECTORS`): and, for, from, in, of, on, to, until, with. "at least" and "at most" were
  removed after PR 114's review: they assert a bound Journear can't check (a swap's shown minimum while the real one
  is another argument).

#### The matcher (`matchLabel`) and its reason codes
- Input: a parsed document, the request as `labelRequestOf` reads it from `decodeApprovalRequest`'s own output (NEAR
  transaction or delegate action; Stellar transaction or authorization entry; anything else is null), and the chain
  facts a later piece reads (`codeHash`: NEAR base58 or Soroban hex, required equal; optionally the Soroban function's
  parameter names from its `contractspecv0`). `labelRequestOf` is a pure helper beside the decoders; nothing they do
  changed. NEAR arguments are parsed with D885's strict JSON (UTF-8 fatal, a BOM kept so it fails, no duplicate key,
  no lone surrogate, nothing trailing, at most 64 KiB).
- Output: a match (`format`, `verb`, `parts`, `fields`, and a payment's `destination`), each value with its raw form
  and where its meaning came from (`partner_enum`, `journear_known_tokens`, `unlisted_token`, `computed_self`,
  `partner_address_book`, `request`); or a no-match with its code and the part that failed (a path, never a value):
  `wrong_chain`, `wrong_network`, `wrong_account`, `calls_own_account`, `no_code_hash`, `code_hash_mismatch`,
  `spec_mismatch`, `more_than_one_action`, `not_a_function_call`, `nested_call`, `wrong_method`,
  `relayed_not_allowed`, `direct_not_allowed`, `deposit_not_allowed`, `gas_too_high`, `fee_too_high`,
  `args_not_json`, `args_not_object`, `undeclared_arg`, `missing_arg`, `type_mismatch`, `out_of_bounds`,
  `not_one_of`, `not_self`, `not_in_address_book`, `enum_value_not_listed`, `value_not_displayable`,
  `source_not_user`, `wrong_operation`, `token_not_allowed`, `memo_mismatch`.
- It decides nothing about trust, warnings or colours: it only says whether the request is the declared thing and
  hands back true values. A Soroban transaction matches only when every authorization it carries is exactly the call
  with nothing nested; a classic payment only from the user's own account, to an account in the address book.
- Sentence parts are structured (`verb`, `word`, `object`, `value`), never a joined string, so the renderer (piece
  3) sets slot values apart (D885's box decision: partner-chosen words never in the flow of Journear's sentences).
  `sentencePlainText` is a deterministic plain form for tests and the console preview: parts joined by single
  spaces, enumeration labels, ids and address book names in “ ” (partner text can hold no quotation mark and an id is
  plain ASCII, so neither can close the quote), amounts and dates as Journear writes them: "collect the stamp “Fare
  paid”", "pay for order “1042”", "deposit 2.5 USDC from your account".

#### Parser error codes (`LabelErrorCode`)
- `not_json`, `duplicate_key`, `too_large`, `too_deep`, `unknown_key`, `not_in_v1` (with a message saying what v1
  does instead: `visible`, `excluded`, `interpolatedIntent`, `calldata`, `factory`, `deployments`, `eip712`,
  `token`, `constants`, `maps`, `owner`, `unknownValue`, `description`, the formats `raw`, `calldata`, `nftName`,
  `addressName`, nested argument types, `otherArgs` other than refuse, an EVM context, a classic operation other than
  payment), `missing_key`, `wrong_type`, `bad_schema`, `bad_context`, `bad_network`, `bad_account`,
  `bad_code_hash`, `bad_method`, `bad_number`, `too_many`, `bad_verb`, `bad_sentence`, `bad_field`, `bad_params`,
  `unknown_enum`, `duplicate`, and every text rule's code. Each error has the path (`display.formats.collect.fields[0]
  .label`) and a plain message the console will show; a key is echoed at most 40 printable ASCII characters long.

#### Deliberately not in v1
- Nested or batched calls (more than one action or operation, a Soroban authorization with sub-invocations,
  ERC-7730's `calldata`, multicall); Borsh or other non-JSON NEAR arguments; nested argument objects and lists (so the
  stamps' Signature `collect`, whose `proof` is an object, can't be labelled); hiding fields (`visible`,
  `excluded`); free prose (`interpolatedIntent`, `description`); a free-text slot (the postcard's note and the
  guestbook's message show only in the details); EVM and EIP-712; factory or proxy bindings; other scripts than
  Latin; a classic operation other than a payment.

#### Tests and address impact
- Tests at the first build (299; 450 after PR 114's review, below): the text rules 161 (every rule with adversarial inputs: look-alikes, bidi, zero-width, combining runs,
  full-width, mixed scripts, emoji and check marks, quotation marks, markup, claim words with inflections, digits and
  spacing, addresses and amounts as text, Journear's and the reviewed lists' names; one answer for every role; the
  jargon copy equal to the brand list); the parser 115 (the four example documents and the proposal's sketch; a table
  of refusals, each code with its path); the matcher 23 (the stamps' `collect` and the guestbook's `add_message` as
  partner labels and every near-miss of D885's list with its reason; typed slots; a Soroban deposit and payment; a
  classic payment with an address book; (a) every part of every match traced to the verb list, the joining words, the
  validated document or the request; (b) 2,000 single-byte changes to a NEAR request's method, arguments, deposit and
  receiver and 500 changes to a Soroban call's values: a match only ever shows the new request's values; no network,
  clock or randomness in the module; not exported from core yet).
- Address impact: none (display only, and not yet displayed; nothing signed, decoded or derived changes).

#### What "checked by Journear" asserts today (for the Tech Lead to confirm, before partner text sits beside it)
- Where it appears and what it asserts, from the code:
  1. A program's name in the approval window, "{name} ({address}, checked by Journear)" (`decode/summary.ts`
     `spenderOf`), and the consent screen's "✓ {name}" with the title "Checked by Journear" (`render-consent.ts`
     `contractLine`): the address is on Journear's verified list on that chain, from the protocol's own sources (D44).
     Which contract this is; D44 already says not that its functions are safe.
  2. The EVM demo check-in, "It uses Journear demo check-in ({address}, checked by Journear)." (`summary.ts`): which
     contract, and that the address is Journear's own ownerless code at its pinned address (D854); the sentence above
     it ("It doesn’t move any money or tokens.") is Journear's reading of that exact call.
  3. The NEAR network, "NEAR test network (checked by Journear)" (`render-approval.ts` `nearNetworkLine`): the vault
     checked the request's network claim on the env's endpoints (D726, D729); otherwise "Only the app says so". It
     says nothing about the request.
  4. The consent screen's policy rules, "checked by Journear ({decoder})" (`render-consent.ts` `rule`): the function
     is read by a decoder built into Journear, so its address arguments are enforced; not that the function is safe.
  5. The known-token line, "This is the real USDC token ({id})." (`realTokenLine`, D860): the id is on Journear's
     token list from the issuer's own page. It deliberately doesn't say "checked by Journear" (a reviewer read it
     under a red warning as if the request was checked).
  6. Journear's reviewed NEAR calls, "It uses Journear demo stamps ({account}, checked by Journear)." (`summary.ts`
     `reviewedUses`, D885): which contract, deployed from reviewed source and locked; the plain lines above it are
     Journear's reading of that exact call.
- Proposed single definition: **"checked by Journear" means Journear itself confirmed the one fact it is attached to,
  which program, token or network this is, from its own sources and never from the app's word. It never says a
  request is safe or does what anyone says it does. Where Journear also says what a call does, that is a separate
  sentence in Journear's own voice, only for a reviewed, code-bound entry. It is never on, inside or next to a
  partner's words, which always start "{App} says:".** Under it, place 4 is the odd one out (it vouches for Journear's
  decoder, not a fact about the request); "read by Journear ({decoder})" would fit the definition better, a wording
  change for a later branch (not this one).

#### After PR 114's review (2026-11-23)
The review found the parser and matcher tight in what they check (strict JSON, exact-call matching, code hash, the
Soroban and classic rules; 20,000 random request edits and 200,000 random strings found no wrong value and no ReDoS)
and safe to merge as dormant code, and asked for these before any later piece renders anything. Built, each decided
while building, **to confirm**:
1. **Precedence: Journear's own reading always wins; a partner label never replaces it.** The parser refuses a
   context Journear reads itself (`journearReads`: a NEAR token on the known-token list, a reviewed NEAR contract
   recorded for an env, compared by the sha256 the record holds, a Soroban token on the list or a contract on the
   verified list; the EVM demo check-in is EVM, not in v1) and format keys that are a standard's value-moving or
   permission methods on any contract (`reservedMethod`): NEAR every `ft_*` (NEP-141), `nft_*` (NEP-171, 177, 178,
   181), `mt_*` (NEP-245) and `storage_*` (NEP-145) method, the wrapped-NEAR contract's `near_deposit` and
   `near_withdraw`, and the staking pool's distinctive `deposit_and_stake`, `unstake_all`, `withdraw_all` (its
   `deposit`, `stake`, `unstake`, `withdraw` are common names on partners' own contracts and stay); Soroban SEP-41's
   `transfer`, `transfer_from`, `approve`, `burn`, `burn_from`, `mint`, the Stellar asset contract's admin set
   `set_admin`, `clawback`, `set_authorized`, and `upgrade` (the common name for replacing code). Why: these are the
   calls whose meaning a standard (and the window, D723, D860) already gives; a partner's words over them ("collect
   the stamp" over an `ft_transfer` of 10^26 units) are the attack. The matcher also refuses the build's reviewed NEAR
   accounts (`LabelChainFacts.reviewedNear`, for envs the record doesn't hold, such as the local stack's).
2. **Every true value is returned, and every value that matters is shown.** A match carries `values`: each declared
   argument's true value (null when an optional one is absent), NEAR's deposit and gas, a Soroban transaction's fee,
   a payment's amount, asset, destination, memo and fee, each marked `shown` or not, so a renderer can show all of
   them (tested: any two matching requests whose values differ give different `values`). And the parser requires
   every declared argument of a type that can carry an account, an amount or a token (accountId, address, u128,
   i128), and a NEAR deposit that can be above 0, to be a shown field (`field_required`); strings, counts and the like
   may stay in the details.
3. **One short partner phrase per sentence, and meaning-level deny-lists.** At most one value in the sentence may be
   in the partner's words (an enumeration or an account field, which an address book may name); other such fields
   are rows. The object phrase plus that value's longest possible text is at most 40 characters
   (`SENTENCE_PARTNER_CHARS`; `sentence_text`). New deny-lists for every role, each with its code and message:
   negations and harmlessness (`text_negation`: no, not, nothing, none, never, without, zero, cannot, can't, won't,
   don't, isn't, only, just, nor, neither, nobody, no one); the window's own words and instructions (`text_ui_word`:
   approve, reject, details, confirm, continue, ok, sign, signature, cancel, warning, alert, ignore, skip, tap, press,
   click, below, above, red, amber, yellow, green, read, button, proceed, accept, allow, yes, window, popup); amounts
   in words (`text_number_word`: one to twelve, twenty to fifty, hundred, thousand, million, billion, trillion, dozen,
   all, entire, whole, half, double, triple, every, everything, any, max, maximum, minimum, least); money and loss
   (`text_money_word`: cash, money, fund(s), balance(s), loss, lose, lost, win, winner, prize, reward, bonus, airdrop,
   gift, giveaway, jackpot, profit, payout, cashback, earn(ings)); phishing (`text_phishing`: seed, phrase,
   password, passcode, recovery, private key, secret, mnemonic, sync, migrate, restore, upgrade, support, admin,
   wallet, login, unlock); ownership (`text_ownership`: my, mine, own, self, personal, main, primary, savings), which
   reads as the user's own account. Of 51 plausible honest labels, 46 pass. Five are refused, and these are kept:
   "Own fare" (the stamps' own slot title; the fixture now says "Ticket fare"), "Main till", "the reward points",
   "a free coffee", "one ticket". Two refusals were clearly wrong and are now allowed: "coin" and "token" are no
   longer on the names list, because an honest row label is "Token". As partner text, the verbs "cancel" and
   "sign up" hit the window's-words list. That only matters inside an object phrase: as verbs, the window writes
   them itself.
4. **Claim-word evasions.** Words are compared with digits read as letters and i/l and u/v read as one ("1egit",
   "Iegit", "trvsted"); two or three adjacent words are joined ("sa-fe", "sa fe", "fr-ee", "tru sted", "secu re");
   run-together phrases are refused anywhere (nofee, nocost, costfree, feefree, zerofee, norisk, riskfree,
   moneyback); new words and stems: real, authorised/authorized, vetted, validated, reviewed, inspected, tested,
   whitelisted, licensed, regulated, compliant, KYC, FDIC, bank-grade, assured, covered, backed, money back,
   unchecked, auditor.
5. **Names not on Journear's lists** (`names-data.ts` `OTHER_NAMES`, `text_other_name`): common fiat and crypto
   currency names and tickers (USD, USDT, dollars, bnUSD, SODA, Ethereum, Stellar, Lumen, stablecoin, Satoshi, Tether,
   Circle, …), wallets, exchanges, payment brands and big platforms (Coinbase, MetaMask, Google, Apple, Binance,
   PayPal, Visa, Trezor, Stripe, …) and banks. A first filter, not a guarantee; everyday English words that are also
   tickers or brands (sol, dot, link, wise, chase, coin, token, …) are left out on purpose.
6. **A token amount is the partner's description.** `nativeAmount` only on NEAR's own deposit (the request's attached
   value, `binding: 'request'`); every `tokenAmount` carries `binding: 'partner'` (which token a call moves, and that
   this argument is its amount, is the partner's word; only the symbol and decimals are Journear's), and its plain
   form names the app: "2,500,000 units, which Stamp Trail says are 2.5 USDC", "10 units of the unlisted token
   x.testnet, as Stamp Trail describes it" (a proposed structure for piece 3, not final wording). A listed
   collectible reads "item {n} of {symbol}" (no collectible is on the list today).
7. **No "at least" or "at most"** (above).
8. **The no-match `at` is never the request's text**: an undeclared key is named only when it is a plain argument
   name (`^[A-Za-z_][A-Za-z0-9_]{0,63}$`), else `args.*`.
9. **The NEAR network must have been checked by the vault** (`LabelChainFacts.networkChecked`; absent or false is
   `network_not_checked`): an implicit account exists on both networks, and the window says "Only the app says so"
   for an unchecked delegate action.
10. **The code hash input is validated**: malformed (`bad_code_hash_input`: not canonical base58 of 32 bytes, or not
    64 lowercase hex), the all-zero hash of an account with no code (`no_contract_code`), unread (`no_code_hash`),
    and a real difference (`code_hash_mismatch`) are four reasons.
11. **Duplicates are compared folded** (accents, strokes: "Gold" and "Göld" are one label), and field labels are
    unique per format.
12. **The plain form names an unlisted token's id** (two unlisted tokens never read the same).
13. Minor: `-0` is not an integer value; empty NEAR arguments match only a format that declares none (near-sdk
    fails to parse empty input for a method that takes arguments, so `{}` is not what the contract would see);
    `noMatchKind` classifies each reason as `not_described` (wrong chain, network, account, method or operation,
    the user's own account, a contract Journear reads, not a function call), `couldnt_check` (the code hash unread or
    malformed, the network unchecked) or `described_mismatch` (everything else), so the later mismatch line never
    infers it; the dormancy test now checks core's package.json and every source file under `apps/` and
    `packages/`. The folder stays in the SDK build's compiled output (`sdk-build` compiles all of `src`), unexported:
    excluding it would mean changing the build script for a folder no entry reaches; chosen: leave it.
14. **Verbs**: claim, update and transfer dropped; soft verbs only where no value can move (above).
15. **Soroban, a consequence of refusing nested authorizations**: a pool's `deposit` that pulls a token through
    `token.transfer(from = user)` carries that transfer as a sub-invocation the user authorizes, so the most common
    Soroban partner call can't match in v1. Option for a later piece: allow exactly one sub-invocation, a listed
    token's `transfer`, whose arguments equal declared fields (from protocol knowledge, to be confirmed against a
    primary source). Not built.
16. **A word filter can't be complete.** The rules are a first filter: a person can write a misleading phrase from
    words no list holds. See the open decision below.
- **Versioning** (for piece 2): the server stores the document's text and its schema version; the window re-parses
  it with its own parser and falls back to the plain view for a version it doesn't know; the server checks that the
  document's network matches the environment's (testnet documents only on test apps).
- **"checked by Journear", tightened** (proposed, for the Tech Lead): it is attached only to a closed list of facts
  Journear confirmed from its own sources, never the app's word: which contract this is (on Journear's list), which
  token, which network. That covers the ✓ mark, the negative forms "(not checked by Journear)" and the consent
  screen's collision texts ("not the {name} Journear checked", "not a {protocol} program Journear checked"), which
  the first list above missed. It is never in the same sentence, row or box as partner words, and never attached to a
  value inside a partner sentence, even one Journear formatted. The consent screen's "checked by Journear ({decoder})"
  is the one use that contradicts it (it vouches for Journear's decoder); proposed rewording "read by Journear
  ({decoder})", for a later change.
- **Open, with the Tech Lead (not built)**: (a) whether a person at Journear reviews each new or changed object phrase,
  enumeration label and address name during the 24-hour delay, with these rules as a first filter (the reviewer's
  recommendation; it adds a staff step the proposal said wasn't needed), or whether object phrases come from a fixed
  vocabulary instead; (b) the final verb list; (c) whether to plan the single-transfer sub-invocation rule for
  Soroban (item 15). **2026-11-23:** (a) and (b) **decided by the Tech Lead**: (a) "go with 1": a staff veto, with no
  required review; (b) the list above, the jargon verbs kept ("Keep the jargon
  verbs"); the reason given to the Tech Lead for (b): they are the honest words for what those apps do, and dropping
  them would push partners to vaguer verbs. (a) is built in D894, which records the accepted risk. (c) is still open.
- **Follow-up (from PR 112's review, recorded in D891 too)**: the same idea now has three implementations that will
  drift: the merged D891 rules in `packages/console-core/src/names.ts` (its `nameSkeleton` with core's confusables
  merged in and i/l read as one, `canon` for rn/m and vv/w, `wordsIn`, `APP_NAME_CLAIM_STEMS` and
  `APP_NAME_CLAIM_WORDS`, `APP_NAME_BADGES`, `lookalikeLettersIn`), core's `nameSkeleton` (`verified-contracts.ts`, a
  different table) and this module's `foldLetters`, `DIGIT_FOLD` and `cf`, its own word splitter and its `CLAIM`
  stems, with core's `CHECK_MARKS` shared by neither. After this merges, one leaf module (for example a
  `@hana-id/core/text-safety` subpath, as console-core already imports `@hana-id/core/support-id`) should hold the
  merged confusables, skeleton, word splitting, claim stems, brand words and check marks, each rule keeping its own
  policy (app names refuse less than partner labels), with one test tying them together.
- Tests after the review (450): the text rules 263 (adds negations, imperatives, run-togethers, hyphen and space
  splits, look-alike claim spellings, number words, currency and brand names, and 51 honest labels), the parser 115,
  the matcher 23, the review's items 49 (the reviewer's example documents refused: an `ft_transfer` label on
  `wrap.testnet`, `nft_approve` labelled "join the club", a label on the reviewed stamps contract, a withdraw that
  hides the beneficiary, the three-phrase sentence; every reserved method; `values` and their property test; the
  network, code-hash, `at`, `-0`, empty-argument and classification cases; dormancy).

