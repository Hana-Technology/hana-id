### D884. A fee the user doesn't pay is only in the folded details: "Free. Sponsored by {App}."
- Date 2026-11-19 · Status: **decided by the Tech Lead 2026-11-19** while hand-testing a relayed NEAR approval: (1) "for
  'network fee' it currently says 'free for you. Someone else pays it.'. Can we word it something like 'Sponsored by
  [XXX]' where [XXX] could be the partner's name?" and (2) "I'm thinking if we should move network fee into 'Show
  details' as regular users might not be interested, unless the network fee is not free."; the table below proposed by
  the coordinator, answered "go"; the details decided while building, to confirm; the free fee's row under "Show
  details" **confirmed by the Tech Lead 2026-11-23** (hand-tested: "yes first row network fee looks as you expected.";
  "confirm the batch"), the split at the end of "To confirm" · Amends D858 and D877 (and D853's
  word list for this one line) · Built: `packages/core/src/decode/summary.ts` (`FREE_FEE`; `SPONSORED_FEE` and
  `RELAYED_FEE` are it), `packages/web/src/auth/render-approval.ts` (`renderApproval`'s fee rows, `sponsorText`,
  `NO_APP_NAME`, `nearDelegate`, `NEAR_DELEGATE_HEADING`, `NEAR_DELEGATE_NOTES.relayer`, `NEAR_SENT_FOR_YOU`,
  `NEAR_DELEGATE_NONE`, `sponsoredDetails`), `auth/css/approval.css` (`dl.fee-facts`); tests
  `packages/web/test/auth/render-approval-fee.test.ts` (new: every kind of request, free or not, and the app's name),
  `render-approval-sponsored.test.ts`, `render-approval-near.test.ts`, `approval-summary.test.ts`,
  `packages/core/test/approval-summary.test.ts` (every summary the tests build: a free fee is `FREE_FEE` exactly on
  the two free kinds, a paid fee never reads as free), `evm-sponsored-approval.test.ts`, `demo-check-in.test.ts`,
  `plain-words.ts`; `apps/e2e/tests/approval-summary.spec.ts` ("D884"), `evm-sponsor.spec.ts`,
  `approval-plain-shots.spec.ts` (the screens).
- Decision:

  | Case | Main view | Under "Show details" |
  |---|---|---|
  | Fee is free for the user (a sponsored EVM action; a relayed NEAR action) | No fee row | First: "Network fee: ✓ **Free.** Sponsored by **{App}**." |
  | The user pays the fee (an EVM transaction, a NEAR transaction, a Stellar transaction) | The fee row, as before | The same as before (no fee row) |

  A fee row in the main view now means "you pay this". {App} is the app's registered name, the value the window's
  header shows ("From **Journear demo**"). Both kinds of free fee read the same (`FREE_FEE`). The Network row stays in
  the main view (which network is a safety fact, D726). The amber one-time setup note of a first sponsored EVM action
  is unchanged. A request that costs no fee at all (a message, typed data, raw signing, a Stellar authorization) has
  no fee row, as before.
- Where in the details: the first row, in a row of its own (`dl.jp-kv.facts.fee-facts`), above the user's account row
  (D876) and the Support ID, before any technical data: the user who opens the details to ask "does it cost me
  anything?" finds the answer first. D877's look is kept there: "Free." in bold after a check mark, words in the text
  face, the app's name bold as in every sentence. The check mark stays: it marks the answer the row gives (free) at a
  glance among technical rows, and it follows D877's colour rule unchanged (the success colour on a calm window, the
  plain text colour on a window with a red box, so it never reads as "safe" beside a danger). It is decorative
  (`aria-hidden`), as before.
- Every other sentence that says who pays for a free action, old → new (each in `render-approval.ts`):
  (1) the relayed NEAR details' heading "NEAR transaction, fee paid by a relayer" → "NEAR transaction, sent for you";
  (2) its note "Someone else (a relayer) sends this for you. They pay the network fee and prepay any NEAR it attaches
  or sends; if an action fails, that NEAR comes back to your account. The actions run as your account." → "Someone
  else sends this for you, sponsored by **{App}**. They pay the network fee and any NEAR it attaches or sends. If an
  action fails, that NEAR comes back to your account. The actions run as your account." (the refund rule kept);
  (3) the main view's row "NEAR it sends, paid by someone else: {amount}" → "NEAR it sends, not from your account: {amount}"
  (the app is named in the details, not here: "sponsored" stays off the main view, D853, and a long name doesn't sit
  in a label); (4) the main view's total "None of your NEAR (someone else pays the fee and any NEAR it sends). Tokens it
  moves are yours." → "None of your NEAR. It can move tokens you hold." when the action holds a contract call, "None of your NEAR." otherwise (who pays is in the details now); (5) the
  sponsored details' heading "EVM action, network fee paid by Journear" → "EVM action, sent for you by Journear", and
  its row "Paid by: Journear’s relayer 0x…" → "Sent by: Journear’s relayer 0x…" (true on the chain, but beside
  "Sponsored by {App}" it read as a second, different payer). Unchanged: the amber setup note ("turns on free network
  fees": what it does, not who pays), the amber acts-as-you line (it says nothing about the fee), the check-in's
  lines, a NEAR transaction's "Relays a meta transaction signed by …: your account pays its network fee." (the user
  pays), a Stellar fee bump's line "The network fee is paid by {account}." (an account the request names, not the
  app; "to confirm" 8). There are no `summary*` files in `packages/web/src`: the summary's strings are
  `packages/core/src/decode/summary.ts`'s. D858's "Cost to you: nothing. Someone else pays the fee." no longer exists
  (removed by D858's own correction).
- What the window can and cannot know: it can't see who pays in the end, or who will relay a NEAR action. What it can
  guarantee is that the user's account pays no fee: a sponsored EVM action is decoded only when its relayer is this
  build's own (`packages/core/src/decode/evm-sponsored.ts:58-62`; any other relayer makes the request unreadable, with
  no Approve: the page's claim of sponsorship is never taken), and the outer transaction of a NEAR delegate action is
  signed and paid by whoever relays it, never the user's account (nearcore). `freeFee` is set by the summary from the
  decoded kind alone (`summary.ts` `sponsoredAction`, `nearActions` with `relayed`), never from anything the page or
  the vault sends. So "Sponsored by {App}" is an attribution, as the Tech Lead asked, not a fact the window checked.
- Why naming the app is fair, case by case (the code today):
  - EVM, Journear's relayer: its wallet pays the gas on the chain; only apps on the sponsorship allowlist get it
    (`apps/api/src/evm/sponsor-config.ts:88-89`); every settled send writes a billing record carrying the app and its
    org (`apps/api/src/evm/sponsor-billing.ts:48-56`, `JOIN apps a ON a.id = s.app_id`), copied to the usage ledger
    (D852). No billing job charges partners yet (D852: records now, billing "in the future"): today Journear pays and
    the cost is recorded against the app. Fair as an attribution: the app asked for the action and turned on free fees
    for its users; it is not "the app's money" until billing is on ("to confirm" 7).
  - EVM, a send lost to a transaction Journear's relayer didn't send (D869, `consumed_elsewhere`): settled at 0, not
    charged to the partner (`apps/api/src/evm/sponsor-settle.ts:343-346`). The user's action didn't run; the user paid
    nothing. The line was a statement about the fee of an action that didn't happen; still not misleading about the
    user's cost.
  - NEAR, Journear's relay: the relay account pays; one billing record per transaction with the app and its org
    (`apps/api/src/near/relay-billing.ts:122-134`, written after the answer, `apps/api/src/near/relay.ts:535`). It
    refuses any delegate action that attaches NEAR (`apps/api/src/near/delegate.ts:233-234`, D732), so NEAR in a
    relayed action is never Journear's. Billing is off here too (D863: records only).
  - NEAR, relayed by the partner itself: the partner pays the gas and any attached NEAR; Journear has no record. "Sponsored
    by {App}" is literally true. Relayed by someone the app handed the signed action to: the app arranged it; the
    attribution is to the party that asked for the action, which is as far as the window can see.
  - Journear's own apps (the hosted demo "Journear demo", the stamps site): Journear pays and records it against its
    own app; "Sponsored by Journear demo" is true.
- The main view still answers "will this cost me anything?" without the fee row? For each free action after the
  change: the sponsored check-in says "It doesn’t move any money or tokens."; a sponsored token move says the amount in
  its headline; a sponsored permission says it in its red or amber line; a sponsored call Journear can't read says "It
  could take your money or tokens." in red; a relayed NEAR action that can take the user's NEAR or tokens keeps "NEAR
  leaving your account" ("None of your NEAR. It can move tokens you hold.", an amount, "All of it", "Unknown", "NEAR
  locked up for staking", tested); NEAR the action attaches reads "NEAR it sends, not from your account". Two kinds
  said nothing about cost once the fee row left; after the review of PR 107 (decided while building, to confirm) each
  gets one line, only where nothing stronger answers cost: a plain relayed NEAR call (`noNearLeaves`; since D885 not
  the stamps' collect and the guestbook on their reviewed accounts, whose own line "… doesn’t move any money or
  tokens." answers it) the row "NEAR leaving your account: None of your NEAR." (nothing about tokens: the summary
  sees none move, and the amber "acts as you" line says the call can use what the user keeps with that contract); a
  sponsored EVM action Journear reads whose calls move nothing it can see (a generic call such as `deposit()`, taking a
  permission back, `withdraw`; alone or batched with the check-in; no warning but the setup note) the line "None of
  your ETH is used." with the chain's coin (`noCoinUsed`; true: the subject decoder refuses any value on a sponsored
  call and only the build's relayer can submit the batch, `contracts/evm-delegate/src/HanaDelegateExecutor.sol`). Never
  "tokens it moves are yours": a contract that already holds a permission from the user can move tokens the window
  can't see. Not on the check-in (its line says it moves no money), an amount in a headline, a grant, a call Journear
  can't read, or a total row. A test holds that every free action's main view says something about cost.
- The app's name: exactly the header's value (`msg.appName`, the same string the "From" box and the headline show; no
  new source). Its rules apply as they do everywhere: stored NFC, trimmed, 1 to 64 characters, one display-safe line,
  not like a web address and never "Hana", "Journear" or "Passport Home" in any case, spacing or look-alike alphabet
  (`packages/console-core/src/names.ts` `normalisePartnerAppName`, `appNameProblem`, D686, D765); the vault's config
  and every popup message take only a display-safe line of 1 to 200 characters (`packages/web/src/vault/config.ts`,
  `packages/core/src/protocol.ts` `isAppName`: no control, format, bidi or invisible character). Shown as every
  sentence shows it: its own `strong.app-name` element, the text exactly as given (no shortening: the "From" box
  doesn't shorten it either), bidi-isolated by the page's CSS (`strong { unicode-bidi: isolate }`), so right-to-left
  letters can't reorder the words around it; a long name wraps (`overflow-wrap: anywhere`). Nothing but the full stop
  follows it in the fee line (tested), so a long name can't push the window's words into a misleading order. A name
  that reads like a sentence would read so in the headline and the header already; here it is folded and in bold.
- No name to show (empty or blank; not reachable today, every popup message carries a registered name): "Free.
  Sponsored by the app." and "… sponsored by the app." in the relayed note (`NO_APP_NAME`): whole and true sentences.
- Address impact: none (display only; nothing that is signed, decoded or derived changed; no guard changed).
- Rejected: "Free for you. {App} pays it." in the main view (the Tech Lead chose the details, and "pays" claims more
  than the window knows); "Sponsored by" alone (says nothing a user can use, and the word list's jargon without a
  name); hiding the Network row too (which network is a safety fact); keeping "Journear pays it for you." for EVM
  (true on the chain, but the two free kinds should read the same and the partner is the sponsor in the business
  model); naming the app in the main view's "NEAR it sends" row (puts "sponsored" above the fold and a long name in a
  label; the details say it); the fee row at the end of the details (after raw data).
- To confirm: (1) the placement, first in the details above "Your account"; (2) the check mark kept there, with
  D877's colour rule; (3) "the app" when there is no name; (4) "NEAR it sends, not from your account", "None of your
  NEAR. It can move tokens you hold." (an action with a contract call) and "None of your NEAR." (without); (5) the
  details' "EVM action, sent for you by Journear", "Sent by" and "NEAR transaction, sent for you", and the relayed
  note's words; (6) the two cost lines built after the review, "NEAR leaving your account: None of your NEAR." (since
  D885 not on Journear's reviewed NEAR calls: the stamps and guestbook on their reviewed accounts) and
  "None of your ETH is used.", and where they show; proposed, not built: after "None of your ETH is used." a short
  true warning "It may still use tokens you've already let this program use."; (7) decided 2026-11-23, see the note
  below; (8) a
  Stellar fee bump paid by another account keeps its main-view line "The network fee is paid by {account}." (a fee the
  user doesn't pay, said in view, but naming an account the request names, not the app); (9) texts outside the window
  left as they are: the hosted demo's card "Journear paid the network fee, so it cost you nothing." (`apps/demo`, not
  this branch), the stamps site's "Fare paid" blurb "Free for you: Journear pays the network fee, so you need no
  NEAR." and "It was free for you." (Journear's own apps, where Journear does pay). The hosted demo's cards (D881)
  say "Journear paid the network fee, so it cost you nothing." for the check-in and the guestbook while the window's
  details say "Sponsored by Journear demo.": both true, the demo being Journear's own app; the card speaks after the
  action ran, the window never claims zero cost (D858). The SDK's default user messages say "Journear's free network
  fees…" (`packages/web/src/client/user-messages.ts`): left for the partner-side terms (D879's open question 4).
  **2026-11-23** ("confirm the batch"): (1) and (2) **confirmed by the Tech Lead** (hand-tested); (7) decided (the note
  below); still open: (3), (4), (5), (6), (8) and (9).
- After the review of PR 107 (2026-11-19):
  - The attribution: "Sponsored by {App}" was built as the Tech Lead asked. The Tech Lead was told on 2026-11-19 that
    partners are not charged yet (an earlier statement in this work that they are billed was wrong: today Journear's
    relayers pay, and the cost is recorded against the app). Keeping it, softening it (for example "Free for you,
    through {App}.") or dropping the name is the Tech Lead's open decision. The reviewer's point: any page can ask for a
    NEAR delegate signature, so any app gets "Sponsored by {App}" on one; it costs the user nothing either way.
  - **Decided by the Tech Lead 2026-11-23** (asked "Sponsored fees: are partners meant to pay eventually?", answered
    "yes"): "Network fee: ✓ Free. Sponsored by {App}." **stays as built**; the softer "Free for you, through {App}." is
    rejected, and the name is not dropped. It names the app that arranged the free fee and that will be charged for it
    once partner billing is switched on; until then Journear's relayer pays and the cost is recorded against the app,
    and the partner guide's sentence "your app isn't charged for it during the pilot" stays. "To confirm" (7) is
    closed. Follow-up, in `docs/operations.md` "NEAR relay billing records" (where billing prerequisites are kept): partner billing for sponsored fees should
    be on before a real partner's users see "Sponsored by {App}" for long, or the partner guide must keep saying who
    pays. Recorded on branch `feat/demo-plain-wording-2` (D889's); nothing in code changed.
  - "A fee row in the main view means you pay it" is not exact in two cases that existed before, both erring toward
    safety, not changed: a Stellar transaction whose source is another account (not a fee bump) shows "Up to X XLM"
    though that account pays (`packages/core/src/decode/summary.ts` `stellarTx`'s fee); and when building the summary
    fails (`UNEXPLAINED_SUMMARY`) the summary has no fee, so a fee the user pays isn't in view, under the red "can't
    read this request" box. Follow-ups.
  - Follow-up for the app-name rules (not built here): registration allows names shaped like "Word. Sentence" and
    "Passport" alone (`packages/console-core/src/names.ts` `appNameProblem`), so "Sponsored by Passport." could read
    as the wallet itself. **Decided by the Tech Lead 2026-11-23** (answer 4 of the Tech Lead's answers of 2026-11-23 to the coordinator's five numbered questions: "1 yes, 2 leave, 3 yes, 4 yes, 5 leave"; recorded on branch `feat/demo-plain-wording-2`): **yes**, refuse "Passport" alone as an app
    name. Decided, not built here: another branch builds it in `packages/console-core` (`names.ts`).
    Built by D891 (2026-11-23, branch `fix/app-name-passport`): "Passport" alone or as the wallet is refused, and a
    claim word beside sentence punctuation; other "Word. Sentence" names stay allowed (real names carry the punctuation).
  - A message Journear can't read (non-text bytes, such as a 32-byte order hash, or text with hidden characters):
    the network note no longer says "Sign only if you agree with what the message says" (the user can't agree with
    hex); it reads "Your signature counts on every network, real-money ones included. Sign only if you know why you’re
    signing it." (a test app's: "This app is a test version, but your signature counts on every network, real-money
    ones included. Sign only if you know why you’re signing it, and don’t keep real money in this account."), in amber
    like the line above it that says the message can't be read (never calmer than it). Tested for `personal_sign`, a
    Stellar message and a NEAR message, test and live apps (D886).
- Note, 2026-11-23 (branch `fix/approval-double-divider`, PR 110, amended after its review the same day; the Tech Lead's
  hand test on `next` @ 0c47747b: "there looks like there's 2 lines between 'Program' and 'Network' rows"): every
  facts list (`dl.jp-kv`, base.css) drew a rule above and below itself, so wherever two lists met (the sponsored
  check-in's "Program" row, D876, then its "Network" row, D877, once this decision took the free fee out of the main
  view) there were two rules 12 px apart; the same happened beside a box (an alert, the note's or message's box, the
  details, an operation's arguments that start with an amber line) and at a group's edge (inside a red box, at the
  bottom of the details, before the first operation's rule), and the free fee's one-off (`dl.fee-facts` with no rule
  under it) left uneven space. Now the rules are drawn by where a list sits, not by its rows (`auth/css/approval.css`
  "the dividers"): one rule where two lists meet (the first one's); none against a box or a group's edge (the details'
  first list keeps the rule under "Hide details"); every operation (and consent contract line) after the first keeps
  its own rule whatever the one before ends with, since where one action ends and the next begins is a safety cue (the
  review found the first version dropped it after an operation ending in a box, which left an unreadable call in a
  sponsored batch with no line under it); the group's gap on both sides of a rule (`--rule-space`); a list with no
  rows is left out (`dom.ts` `withoutEmptyLists`, also on the consent screen). `:has()` is only in rules of its own
  and only removes a rule, so a browser without it draws an extra line, never loses one. A NEAR transaction's actions
  heading and list are spaced like the details' other blocks (`.action-list`), and the consent screen's contract lines
  like a transaction's operations (`ul.contracts`: before, a line's rule sat right under the previous line's text).
  Nothing shown, hidden, reordered or reworded; the guard is unchanged. Tests: `apps/e2e/tests/divider-checks.ts`
  measures the drawn page (no two lines with nothing between them, no ruled block around nothing, the same space above
  and below a rule, a rule between any two operations or contract lines; it fails when it finds no window or no
  lines), run as a gate by `approval-dividers.spec.ts` (every browser: the check-in, an unlimited permission, a
  sponsored batch whose first call Journear can't read, NEAR calls with JSON and non-JSON arguments then a transfer,
  two Stellar operations, a Soroban call with a nested authorization, messages, the consent screen) and softly by the
  screenshot specs; `packages/web/test/auth/approval-dividers.test.ts` checks the structure the stylesheet relies on.
  To confirm: a list between two boxes has no rule at all (for example the "Token" row right under the red box of an
  unlimited permission, 12 px below the box's red border; "NEAR leaving your account" between the amber and blue
  boxes).


Amends: D858, D877
