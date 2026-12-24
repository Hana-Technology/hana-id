# Simpler approvals spec (design of 2026-12-10; decided by the Tech Lead the same day; built piece by piece; pieces 1 and 2 live on sandbox-dev since 2026-12-10; pieces 3, 5 and 7 built; 5 and 7 on in sandbox-dev's manifest since 2026-12-15 (D1070), off in every other env; 3 off in every env until piece 6)

Last verified: one note per branch in `docs/verified/`; `pnpm docs:verified <file>` prints the newest.

Status: a spec. It describes what the design round found and proposed, and what was decided. Sections 1 and 2 are a
snapshot of `next` @ `8d8ebc8d` (2026-12-10), read from the code only: no window was run for them. Where a reference
doc (`architecture.md`, `security.md`) and this file disagree, the reference doc and the code win. Each piece records
what it built in its own section at the end. After the snapshot, D1244 (2026-12-23) added logos to rows 4 and 7 below,
"Bridged USDT" and "Wrapped ETH" with "On Journear's list", and row 1's app tile to the other windows,
all behind a switch that is off in every env (`approvalWindow.logos`).

Paths below are relative to the repo root. Two files carry almost everything:

- `packages/core/src/decode/summary.ts` (short: `summary.ts`): the plain sentences and warnings.
- `packages/web/src/auth/render-approval.ts` (short: `render-approval.ts`): the request window's layout.
- `packages/web/src/auth/approve-page.ts` (short: `approve-page.ts`): the window around it (header, buttons, notes).
- `packages/web/src/auth/render-consent.ts` (short: `render-consent.ts`): the automatic-approvals window.

## 0. The short version

1. **Most of the 2026-11-17 decisions are already built for request windows** (D808 to D814, D853, D974), and
   the roadmap says they have been on sandbox-dev since 2026-12-08. Plain title, red and amber boxes always in view,
   a "What changes" card, one fold that always starts closed, "No limit" spend warnings: all there.
2. **One window has none of it: the automatic-approvals window** ("Allow automatic approvals?"). It shows function
   signatures, amounts in wei, network passphrases and "midnight UTC" in plain view, with no fold. It is also the
   highest-stakes window, because one tap there approves many later requests.
3. **The biggest remaining risk is not wording, it is repetition.** Journear knows very few programs (Sodax's
   contracts and the demo check-in) and four tokens (USDC, EURC, XLM, wNEAR). So almost every real action in a partner's app shows the same
   red box, "Journear can't check what this does. … It could take your money or tokens." A user who sees that on
   every ordinary action learns to tap through it, and the one harmful request looks the same as the rest.
4. The fold's label in the code is **"More details" / "Hide details"**, not "Show details" (renamed in D974,
   `render-approval.ts:1453`). The design below keeps the built label.

## 1. What exists today

### 1.1 The frame every request window shares

Order on screen, top to bottom (`render-approval.ts:1862-1887`, `approve-page.ts:830-846`):

| # | Element | Words today | Where |
|---|---|---|---|
| 1 | Who is asking | App tile (logo or first letter), app name in bold, its website; "Sandbox" badge for a test app; "2 of 3" when requests are queued | `approve-page.ts:526-546`, badge `:192` |
| 2 | Shared wallet line (only if other apps use the wallet) | "This wallet is also used on 2 other apps." | `shared-wallet.ts:24-29` |
| 3 | Email line (only if shared) | "Your email is shared with {App}." + "Stop sharing" | `approve-page.ts:164-168` |
| 4 | Account and network rows | "Your account  0x6e5e…f350 (Ethereum-style)" / "Network  Sepolia (test network)" | `render-approval.ts:1843`, `approve-page.ts:58, 70-74` |
| 5 | Title | The headline without "{App} wants to": "Send 0.1 NEAR to bob.testnet" | `summary.ts:2065`, `render-approval.ts:1821` |
| 6 | Red box, then amber box | One box per colour; the worst item in full with its first sentence bold, the rest as bullets | `render-approval.ts:1398-1434` |
| 7 | "What changes" card, or the single amount | Groups "You send", "They get", "You get", "You allow"; rows like "−25", "Up to 100", "No limit / all of it, now or later"; "Real USDC, checked by Journear" or "Unlisted token / Not on Journear's list"; then "To", "Who can spend it", "Program" with the whole address | `render-approval.ts:1456-1481, 1561-1600` |
| 8 | Test run card (EVM transactions only, **switched off in every env**) | "Test run · Estimate. Journear tried this just now without sending it. The real result can differ." | `preview/render-preview.ts:44-60` |
| 9 | Plain lines and the fee | "Network fee  Up to 0.000042 ETH"; NEAR: "A small amount of NEAR, from your account" | `summary.ts:175-176, 2029` |
| 10 | Kind-specific facts and notes | See 1.2 | |
| 11 | Partner's own description (if it registered labels and the request matches) | Box "What {App} says" | `render-labels.ts:122-136` |
| 12 | The fold | "More details" (closed, always; opens to "Hide details") | `render-approval.ts:1453, 1611-1618` |
| 13 | Buttons | "Reject" / "Approve" | `approve-page.ts:552-574` |
| 14 | Hint under the buttons while Approve is held off | "Approve turns on when you move your mouse." / "…after one tap on the screen." / "…is off while this window isn't in front." | `guard-hint.ts:40-56` |
| 15 | Auto-approve line (if on) | "Auto-approving under {label} is on." + "Stop auto-approving" | `approve-page.ts:651-662` |

Timings in the code: the window is blank for up to 0.6 s, then "Review request / Loading the request…"
(`approve-page.ts:108, 942`); Approve is held off for 1 s after the window is drawn and until the user moves the
mouse or taps (`approve-guard.ts:31`); after an answer the window says "Approved" or "Rejected", "Closing in 15 s",
with "Close now" (`approve-page.ts:104, 972-994`).

After the answer: "Approved. You can go back to {App}. If it needs another approval, it'll appear here." or
"Rejected. Nothing was sent or approved." (`approve-page.ts:974-977`).

### 1.2 Every kind of approval a user can meet

"Explains" means the window says in plain words what moves. "Card" means the "What changes" card appears.

**A. Sign-in (not an approval window).** The sign-in popup says "Signing in to {App}" with the app's website, then
"Continue with Google" / "Continue with email" (`login-page.ts:349, 442-443`). The partner page shows "Loading your
wallet…", "Creating your wallet…", "Your wallet is ready" (`vault/signin-card.ts:33-44`). No Web3 words. If the app
asks for the email: "Share your email with {App}?" with "{App} can then email you and recognise your account. You
can stop sharing later; {app} may keep the address it already received." (`share-page.ts:81-87`).

**B. EVM transactions** (`summary.ts:560-738`).

| Request | Title today | Warning today | Card |
|---|---|---|---|
| Send the coin | "Send 0.01 ETH to 0x12ab…cdef" (`:737`) | none | yes |
| Send a listed token (USDC, EURC) | "Send 25 USDC to …" (`:645`) | none | yes |
| Send an unlisted token | "Send 25,000,000 units of an unlisted token to …", with the line "Journear doesn’t know this token (…), so it can’t tell what 25,000,000 units are worth. Check the amount in {App}…" (`:474-491`) | red: "Journear can't check what this does. The title is only what the program says it does. It could take your money or tokens. If you're not sure, reject it." (`:288-293`) | no |
| Token permission, with a limit | "Let someone else spend your USDC" (`:675`) | amber: "0x… (not checked by Journear) can take up to 100 USDC from your account, until they've used it all or you cancel it elsewhere." (`:542`) | yes for listed tokens |
| Token permission, no limit | same title | red: "No limit. 0x… (not checked by Journear) could take all your USDC, now or later. Approve only if you trust them completely." (`:527-534`) | yes ("No limit") |
| All collectibles of a collection | "Let someone else take all your collectibles from …" (`:698`) | red: "No limit. … could take all your collectibles from …, now or later. Approve only if you trust them completely." (`:697`) | no |
| Cancel or lower a permission | "Cancel 0x…'s permission to take your USDC" (`:672, 685`) | none | |
| Any other call on a program Journear knows | "Use the program 0x… (deposit)" (`:728`) | none | no |
| Any call on a program Journear does not know | "Use the program 0x12ab…cdef" (`:632`) or the reading by name | red, as above | only "and maybe more" when coin is attached |
| Create a program | "Create a new program" (`:735`) | amber "can't check" | no |
| Journear's demo check-in | "Check in" + "This is Journear's demo check-in. It doesn't move any money or tokens." (`:583-589`) | none | no |

**C. Sponsored EVM actions (fee paid for the user).** Same reading per call; several calls read "Do 3 things at
once" (`:899`). The fee row is only in the fold: "Free. Sponsored by {App}." (`:759`). First time on a network, amber:
"One-time setup: this also turns on free network fees for your account on Base Sepolia. Your address stays the same
and you still approve every action." (`:775-780`). EIP-7702 is named only inside the fold
(`render-approval.ts:509-510`).

**D. EVM typed data** (`summary.ts:993-1064`). Token permits read like permissions: "Let someone else spend your
USDC" (`:1006`), or "…through a shared permission service (Permit2)" (`:1037`). Everything else: title "Sign
something Journear can't check", red "can't check" box (`:1064`). If it names no network, amber: "This signature
names no network, so it may work on any of them, real-money ones included." (`render-approval.ts:1781`).

**E. Messages** (EVM, Stellar). Title "Sign a message" (`summary.ts:1094`); a sign-in message reads "Sign in to
example.com" (`:1092`), amber if the site differs: "This app is at {host}, but the message signs you in to
{domain}. …" (`:1090`). Then "The message" and its text in a box, then blue: "Your signature counts on every network,
real-money ones included. Sign only if you agree with what the message says." (`render-approval.ts:531, 1042`). A
message that is not text: title "Sign a message Journear can't read", amber "Journear can't read this message, so
it's shown below in its raw form" (`summary.ts:300, 1083`).

**F. Raw signing.** Title "Sign something Journear can't read"; red: "Signing this could hand over your whole
account and everything in it. Reject it unless you know exactly why you're signing." (`summary.ts:2421-2425`). The
bytes are only in the fold.

**G. NEAR transactions** (`summary.ts:1800-1880`; every action type is read):

| Action | Line today | Warning |
|---|---|---|
| Transfer | "Send 0.1 NEAR to bob.testnet" | none; card |
| Call a program | "Use stamps.testnet (collect)" (`:1848`) | amber if the method's name suggests moving value: "This uses X (withdraw). It may move tokens or NEAR you keep with X. Approve only if you expected this from {App}." (`:1780-1785`) |
| Token send (`ft_transfer`) | "Send 5 wNEAR to …" or "N units of the unlisted token …" | amber "may move tokens" on an unknown token program |
| Collectible send / permission | "Send the collectible … from … to …" / "Let X take your collectible …" | amber for the permission (`:1841`) |
| Call with arguments it cannot read | "Use X (method) with information Journear can't read" | red "can't check" |
| Stake | "Lock up 10 NEAR for staking" | none |
| Create account | "Create the account …" | none |
| Add a full-access key | "Give full control of your account to another key, ed25519:…" (`:1862`) | red banner: "Danger: this changes who controls a NEAR account. Whoever gets control can take everything in it, and Journear Passport can't undo it. Approve only if you started this change yourself. An app should almost never need it." (`render-approval.ts:551-552`) |
| Add a limited key | "Let another device or app act for you on X without asking (key …), spending up to 0.25 NEAR on fees" | red banner, as above |
| Remove a key, delete the account, put a program on the account | "Remove the key …", "Delete your account and send all its NEAR to …", "Put a program on your account" | red banner + its own red line (`render-approval.ts:573-594`) |
| Call a program on the user's own account | | red: "This uses a program on your own account. It can do anything your account can, including moving everything in it." (`render-approval.ts:609`) |

Every NEAR transaction also shows "NEAR leaving your account  0.1 NEAR (plus the network fee)"
(`render-approval.ts:813-828`) and a network line "NEAR test network (checked by Journear)" (`:886-890`).

**H. Relayed NEAR actions (fee paid by the app).** Same reading. Amber on every call to another program: "This acts
as you: X can use anything you keep with it." (`summary.ts:1917-1922`). "NEAR leaving your account  None of your
NEAR." (`render-approval.ts:841`). Journear's own reviewed calls (stamps, guestbook) read cleanly: "Collect the …
stamp for you" (`summary.ts:1941-1955`).

**I. NEAR "prove this account is yours" messages.** Title "Sign a message for {recipient}" (`summary.ts:2435`);
amber "This proves to {recipient} that this account is yours. Only sign if you trust {recipient}."
(`render-approval.ts:570`); amber if the recipient is not the app's site (`:990`).

**J. Stellar transactions and authorizations** (`summary.ts:1235-1706`). Every operation type has a plain line
("Send 5 XLM to …", "Let your account hold USDC", "Offer to sell … for at least …"). Account-control changes get the
red banner (`render-approval.ts:197-198`). A look-alike asset: amber "This is not the USDC Journear knows (…). It
may be a copy." (`summary.ts:444-449`). Soroban calls that are not a token transfer or permission are "can't
check".

**K. Several steps at once.** "Do 3 things at once" with up to four grouped lines; steps left out are named in red
(`summary.ts:307-315, 1441`).

**L. Automatic approvals (auto-approve consent)** (`render-consent.ts:157-241`). Covers Stellar and EVM only; no
NEAR request is ever auto-approved. On screen, all in view, no fold:

- "Allow automatic approvals?" / "{App} at {website} wants Journear to approve some requests without asking you
  each time." / the app's own label in quotes (`:160-162`).
- Amber: "Journear Passport will approve requests that match the rules below without asking you. Anything else
  still asks you. You can stop this at any time from any Journear Passport window." (`:167`)
- Red, if any rule allows it: "Some actions below can send your money or tokens to anyone. Allow this only if you
  trust this app completely." (`:169`); red if a program's name imitates a checked one (`:171`).
- Per network: "Network: Stellar (test network): `Test SDF Network ; September 2015`", "Most network fee each time",
  "Most it can send each time, fees included  0.001 ETH (1000000000000000 wei)", "Most it can send a day, fees
  included" (`:181-184, 205-207`).
- Per program: "✓ {checked name}" or "{name} · named by {app}", a short address, "View on Basescan", then "Action
  `transfer(address,uint256)`: only to you or the programs listed here" or "**can send to anyone**"
  (`:34-39, 59-84, 194, 218`).
- "Signatures it may approve: `PermitSingle` for the program 0x…" (`:223`).
- "Limits": "Requests a day  at most 50 (a day starts at midnight UTC; counted on this device)"; "Until  28 Oct
  2026, 21:30 (about 12 h from now), or earlier if you sign out or stop it" (`:231-236`).
- Blue: "Approvals made under these rules go to {app}. Stopping doesn't cancel the ones it already has. Each one
  stays usable until its own end time, which can be later than when you stop." (`:150-151`)
- Buttons "Don't allow" / "Allow".

Later, a request the rules did not cover says: "Auto-approve for {App} didn't cover this one, so check it yourself.
Why: it asks for an action you didn't allow." (`approve-page.ts:126-154, 230`). When paused: "Auto-approve is
paused. Approving this turns it back on." (`:235`).

**M. Other.** A request the window cannot decode at all: "Journear can't read this request, so it can't be
approved." with no Approve button (`approve-page.ts:760-764`). A test app's real-money demo request: red "Real
money, test system: you could lose it." (`:170`).

### 1.3 What the reader can and cannot explain

- **Can, exactly:** coin sends; ERC-20 send, permission, permit, Permit2; collectible sends and permissions; every
  NEAR action type; standard NEAR token and collectible calls; every classic Stellar operation; Soroban token send
  and permission; sign-in messages; Journear's own reviewed calls.
- **Cannot:** what any other program call does (it knows only the program's address and, sometimes, the function's
  name, which is the program's own claim); typed data other than permits; raw bytes; non-text messages; Stellar
  pool deposits; more steps than it lists.
- **Amounts:** only tokens on Journear's list get a name and a normal number. The list is USDC, EURC, XLM, wNEAR
  (`packages/core/src/known-tokens.ts`). Anything else is "N units of an unlisted token".
- **Programs Journear knows:** Sodax's contracts and the demo check-in (`packages/core/src/verified-contracts.ts`).
- **Test run (D976):** would show what an EVM transaction moves, as an estimate that can only add rows and
  warnings. Phases 1 and 2 are in `next`, switched off in every env; phase 3 (permissions) is recorded in the roadmap
  as built on its own branch. Its merge state was not verified.

### 1.4 The 2026-11-17 decisions: built or not

| Decision | Request windows | Automatic-approvals window |
|---|---|---|
| Plain summary on top | Built (D808, D974) | Half: plain heading, then technical rows |
| Technical detail behind a link the user can always open | Built ("More details") | **Not built: no fold** |
| Details always start folded, also for requests that cannot be explained | Built (D810; nothing a partner controls changes it) | n/a |
| Danger warnings always visible | Built (D809; a test over every fixture holds it) | Built (the two red lines) |
| "Lets this app spend your tokens" warnings | Built (D811): amber with the amount, red "No limit" | Partly: "can send to anyone" only |
| No gas, nonce, relayer, EIP numbers outside the fold | Built and held by a test (`packages/web/test/auth/plain-words.ts`) | **Not built**: function signatures, wei, passphrase, "UTC" in view |
| Second-by-second picture agreed first | Not on file for approvals (the instant sign-in spec has one for sign-in) | Not on file |

## 2. Where a non-Web3 person is still lost or misled, ranked

**1. The same red box on almost every real action.** Screen: any call to a partner's own program. Words: "Journear
can't check what this does. The title is only what the program says it does. It could take your money or tokens. If
you're not sure, reject it." True every time, and shown every time, because Journear knows only Sodax's programs.
**Risk: could approve something harmful.** After ten ordinary actions with this box, the eleventh, a real drain,
looks identical. This is the largest safety gap, and it comes from honesty, not from carelessness.

**2. The automatic-approvals window.** Words: "Action `transfer(address,uint256)`: only to you or the programs
listed here", "0.001 ETH (1000000000000000 wei)", "a day starts at midnight UTC; counted on this device",
"`Test SDF Network ; September 2015`". A non-Web3 person cannot tell from this what they are allowing, and one
"Allow" covers many later requests with no window at all. **Risk: could approve something harmful** (a broad
standing permission, not understood).

**3. Unlisted token amounts.** Words: "Unlisted token / Not on Journear's list / −25000000 units". The person
cannot tell whether that is 25 or 25 million of something, or whether it is worth anything. With four listed
tokens this is the normal case for a partner's own token. **Risk: mostly confusion; could mislead** about size (a
large real amount reads the same as a small one).

**4. Titles that are code.** Words: "Use the program 0x12ab…cdef (swapExactTokensForTokens)", "Use stamps.testnet
(collect)". The method's name is chosen by whoever wrote the program; a harmful one can be called `claim_reward`.
**Risk: confusion, and a small chance of being misled** by a friendly name, though the red box says the title is
only the program's claim.

**5. "Sign a message" and its blue note.** Words: "Your signature counts on every network, real-money ones
included. Sign only if you agree with what the message says." A non-Web3 person does not know what a signature is
for, or what "counts on every network" means. **Risk: confusion; could be misled** into signing an agreement they
did not read, since nothing visibly "moves".

**6. "Sign something Journear can't check" on every non-permit typed-data request.** Same habituation problem as
item 1 for apps that use such signatures routinely (orders, intents). **Risk: could approve something harmful**,
by habit.

**7. "This acts as you: X can use anything you keep with it."** on every relayed NEAR call. True, vague, and
repeated. **Risk: confusion, mild habituation.**

**8. The account and network rows come before the title.** Words: "Your account 0x6e5e…f350 (Ethereum-style)",
"Network Sepolia (test network)". The first thing read is a code and the phrase "Ethereum-style". (Their position
was decided on 2026-12-09, D976's "option 2"; the design does not move them, it only notes the words.) **Risk:
confusion only.**

**9. After "Approved".** Words: "You can go back to {App}. If it needs another approval, it'll appear here. Closing
in 15 s". It does not say that the app now finishes the job, so some people will wait in the window. **Risk:
confusion only.**

**10. "NEAR leaving your account  0 NEAR (plus the network fee)"** on a NEAR call that moves tokens held at the
program. Reads as "this costs nothing". The amber line corrects it only when the method's name matches a word list.
**Risk: could mislead** on a call with an unremarkable name.

**11. Rare Stellar words.** "strength 1", "move the account's request counter forward", "pay the minimum balances
of …". **Risk: confusion only**; the dangerous ones carry the red banner.

**12. "2 of 3" with no word on what is coming.** The person does not know why there are three or whether more will
follow. **Risk: confusion only.**

## 3. Proposed design

### 3.1 Principles (all compatible with D808 to D810, D853, D974)

**Standing rule from the Tech Lead (2026-12-10, D1007), for every piece below:** user-facing text is as short as
possible, because users skip long text. Each wording is the shortest version that still states the risk, offered
first; a longer alternative second, if at all. The wordings proposed in 3.2 and 3.3 predate the rule and are to be
shortened when their piece is built.

1. Each window answers four questions, in this order: who is asking, what happens to my things, what could go
   wrong, what do I tap.
2. A red box must be rare enough to be read. Where it cannot be rare (item 1), the window must at least look
   different when something actually leaves.
3. Never a green "safe" mark for a whole request. A check mark may sit beside one fact (a real token, a free fee),
   as today, and nowhere else.
4. Words chosen by the app or by a program (labels, method names) never appear in Journear's title. They may
   appear in an attributed box ("What {App} says") or in the fold.
5. Who is asking, who receives, and what leaves are never folded.

### 3.2 The frame, second by second (applies to every request)

| Time | What the person sees | What can be tapped |
|---|---|---|
| 0.0 s | They tap a button in the app. A small Journear Passport window opens over it, blank. | nothing |
| up to 0.6 s | The request arrives and the whole window is drawn at once: app tile and name, account and network, title, boxes, card, buttons. Nothing above the buttons moves after this. (If it takes longer than 0.6 s: "Loading the request…") | Reject; "More details" |
| 0 to 1 s after drawing | Approve is grey. Under it: "Approve turns on when you move your mouse." (or "…after one tap on the screen.") | Reject; "More details" |
| from about 1 s | Approve is live. | Reject; Approve; "More details" |
| on Approve | Straight away: "Approved" with a check mark; "Go back to {App} to see the result."; "Closing in 15 s"; "Close now". | Close now |
| on Reject | "Rejected. Nothing was sent or approved." | Close now |

Nothing here waits on the network except the first 0.6 s. With the test run switched on (piece 4) one wait exists:
if the estimate on screen is more than 10 s old, a press of Approve re-checks for up to 3 s ("Checking it again
before you approve…"). That was decided in D976 (decision 5). It is the one place the person waits; see decision 6.

**Proposed wording changes in the frame:**

- After Approve. Simplest: "Approved. Go back to {App} to see the result." Alternative: "Approved. {App} will finish
  it from here." (Today: "You can go back to {App}.")
- Account row for EVM. Simplest: "Your account  0x6e5e…f350". Alternative: "Your account  0x6e5e…f350 (on
  Sepolia)". (Today: "(Ethereum-style)". The network row right under it already names the network.)
- Red windows only, the buttons: "Reject" drawn as the main button, and "Approve anyway" as the second. Alternative:
  keep "Approve" but swap which one is the main button. Amber and plain windows stay "Reject" / "Approve".

### 3.3 Per kind

For each: the picture after the frame is drawn, the words, and what stays in the fold.

**(a) Sending money or a known token.** No change to the layout.

- Sees: title "Send 25 USDC"; card "You send  −25 USDC, Real USDC, checked by Journear" then "To" with the whole
  address; "Network fee  Up to 0.0001 ETH".
- Title, simplest: "Send 25 USDC" with the receiver only in the card's "To" row (one place, whole). Alternative:
  today's "Send 25 USDC to 0x12ab…cdef".
- Risk shown: none, unless the app has listed its payment accounts and this is not one ("This isn't one of the
  accounts {App} has listed for payments. …", already built).
- Fold: the fee's parts, the request's counter, the raw data.

**(b) Letting someone spend tokens (permission, permit, Permit2).** Layout as today; words tightened.

- Sees: title "Let someone else spend your USDC"; amber or red box; card "You allow  Up to 100 USDC" or "No limit /
  all of it, now or later", then "Who can spend it" with the whole address.
- Amber, simplest: "They can take up to 100 USDC from you later, without asking again." Alternative (today's):
  "0x… (not checked by Journear) can take up to 100 USDC from your account, until they've used it all or you cancel
  it elsewhere."
- Red, simplest: "No limit. They can take all your USDC, now or later, without asking again. Approve only if you
  trust them completely." Alternative: today's sentence.
- "They" is safe only because the card names who directly underneath; the address stays whole in the card. If the
  Tech Lead prefers the address in the sentence too, keep today's.
- Fold: the token's program, "Permit2", the end time as a raw number.

**(c) Using a program Journear knows** (Sodax's, the demo check-in, later each partner's reviewed programs).

- Sees: title "Use {program's reviewed name}"; one plain line Journear wrote at review ("Swaps one token for
  another on Sodax."); the card when the reader can fill it exactly, otherwise the test run's estimate.
- Risk: no box unless a rule fires (permission, unlisted token, attached coin).
- Fold: the function's name and arguments.

**(d) Using a program Journear does not know.** The common case today.

- Sees: title, simplest: "Use a program Journear doesn't know". Alternative: "Use the program 0x12ab…cdef" (today's,
  without the function's name). The program's whole address in a "Program" row under the red box, as today.
- Red box, simplest: "Journear can't check what this does. It could take your money or tokens. If you're not sure,
  reject it." (The sentence "The title is only what the program says it does" goes away because the title no longer
  repeats the program's claim.)
- Under it, with the test run on: the estimate card, "Test run · Estimate", "You send −25 USDC", "You get +4.9 …".
  This is what makes one red window look different from another: the person sees what would leave. If the test run
  shows more leaving than the request says, its own red line is added (built).
- Buttons: "Reject" (main) / "Approve anyway".
- Fold: the function's name ("The program calls this: swapExactTokensForTokens"), arguments, raw data, "Why
  Journear can't check it".
- When it cannot be explained at all (no name, raw data only): same window, same words. Nothing opens by itself.

**(e) Signing a message.**

- Sees: title "Sign a message"; "The message" and its full text in a box (scrolls; the built "There's more in this
  box … Scroll through all of it before you approve." line stays); one note.
- Note, simplest: "Signing means you agree to this message. Read all of it. Sign only if you agree." Alternative:
  "{App} can show this to others as proof that you agreed. Sign only if you agree with every word." Alternative
  (today's): "Your signature counts on every network, real-money ones included. Sign only if you agree with what the
  message says."
- The design proposes no sentence saying that signing moves no money: it is not always true, and the plain-words test
  already refuses such claims.
- Sign-in messages keep "Sign in to example.com" and the amber site-mismatch line.
- Fold: the message's size and raw form; the "every network" fact, word for word, if the simplest note is chosen.
- Unreadable message: title "Sign something Journear can't read"; amber as today; the raw form stays in view under
  "The message" as today (it is what is being signed). Buttons as a red window: "Reject" / "Approve anyway".

**(f) Signatures Journear cannot read (typed data that is not a permit; raw signing).**

- Sees: title "Sign something Journear can't read"; red box. For raw signing today's words stay: "Signing this
  could hand over your whole account and everything in it. Reject it unless you know exactly why you're signing."
- For typed data, simplest: "Journear can't check what this does. It could take your money or tokens. If you're not
  sure, reject it." (today's). No better plain sentence exists without reading the data.
- Buttons: "Reject" (main) / "Approve anyway". Fold: the whole data tree.

**(g) Anything that changes who controls the account** (NEAR keys, delete, programs on the account; Stellar signers,
merge).

- No wording change proposed: the red banner and the per-action lines are already plain and strong.
- Buttons: "Reject" (main) / "Approve anyway".
- One small change: Stellar "strength" lines get a plainer second half only in the bullet, simplest: "Lets another
  key act for the account". The number stays in the fold and in the full red line.

**(h) NEAR calls.**

- Title, simplest: "Use the program stamps.testnet". Alternative: today's "Use stamps.testnet (collect)". The
  method's name moves to the fold ("It asks for: collect").
- The row "NEAR leaving your account  0 NEAR (plus the network fee)" on a call: simplest: "NEAR sent with this  0
  NEAR", and under it, always on a call to a program Journear doesn't know: "It can also use tokens you keep with
  stamps.testnet." Alternative: keep today's row and show the amber "may move tokens" line on every unknown call,
  not only on the word list.
- Relayed calls, the amber line, simplest: "This is done in your name. stamps.testnet can use anything you keep
  with it." Alternative: today's "This acts as you: …".

**(i) Automatic approvals.** The one real redesign. Second by second:

| Time | Sees | Tappable |
|---|---|---|
| 0 s | The app's tile, name and website, as on request windows. Title: "Let {App} approve some things for you?" | Don't allow |
| same frame | One sentence: "{App} is asking to skip this window for the actions below. Everything else will still ask you." | |
| same frame | Red box if any rule allows it: "Some of these can send your money or tokens to anyone. Allow only if you trust {App} completely." (today's words) | |
| same frame | Card "What it can do without asking": one row per program: its checked name with the check mark, or "{name}, named by {App}" plus "Not checked by Journear"; under it the number of actions ("3 actions") and, per action, "only to you or the programs listed here" or "can send to anyone" in red | "More details" |
| same frame | Card "Limits": "Up to 0.001 ETH each time", "Up to 0.01 ETH a day", "Up to 50 times a day", "Until tomorrow, 21:30" | |
| same frame | One note: "You can stop this at any time. Approvals {App} already has keep working until they run out." | |
| about 1 s | "Allow" turns on (same guard as Approve). | Don't allow; Allow |

- Title, simplest: "Let {App} approve some things for you?" Alternative: "Skip this window for some of {App}'s
  requests?" Alternative: today's "Allow automatic approvals?"
- Buttons: "Don't allow" / "Allow" (today's).
- Fold ("More details"): each action's technical name (`transfer(address,uint256)`), whole program addresses with
  the explorer links, amounts in the smallest unit, the network passphrase, "a day starts at midnight UTC; counted on
  this device", the signature types, the app's own label.
- Where simplicity and safety pull apart here: an action's technical name is the only description Journear has of
  it. Folding it leaves "3 actions" in view, which tells a non-Web3 person nothing. But the name tells them nothing
  either. What protects them is the limits and the "can send to anyone" line, so those stay in view and large. I
  recommend folding the names. A program Journear has not checked keeps its short address and "Not checked by
  Journear" in view.
- This is a redesign of the window that exists; it does not add auto-approved swaps or widen what a policy can
  cover.

**(j) Sign-in and email sharing.** No change proposed. They already use no Web3 words.

### 3.4 How risk is shown without technical data

Three looks, as today, with one addition (the buttons):

| Look | When | What the person reads | Buttons |
|---|---|---|---|
| Plain | Journear reads everything and nothing is open-ended | The card: what leaves, what arrives, who gets it | Reject / **Approve** |
| Amber | Something bounded but lasting (a permission with a limit; a relayed call; a site mismatch) | One sentence saying what the other side can do later, ending "Approve only if you expected this from {App}." | Reject / **Approve** |
| Red | Could lose everything, no limit, or Journear cannot read it | First sentence in bold says the loss in plain words; ends "If you're not sure, reject it." | **Reject** / Approve anyway |

### 3.5 Where simplicity and safety pull apart

1. **Red on every unknown program (ranked item 1).** Simpler would be to soften it to amber when the app registered
   the program, or when the test run looks harmless. The design recommends against both (decided so, decision 1): a registered program is the app's
   own claim, and a test run can be fooled by a program that behaves differently later (D976 already says the test
   run may add warnings, never remove one). The safe way to make red rare is to make the list longer: Journear
   reviews each partner's programs and tokens at onboarding, and they then read as kind (c). Until then the test
   run's card makes red windows differ from each other.
2. **Folding method names (d, h).** Loses the one word that tells two calls apart. Gains a title nobody can be
   fooled by. The design recommends folding (decided so, decision 3), with the test run and "What {App} says" doing the telling-apart.
3. **"They" instead of the address in permission sentences (b).** Shorter, but the sentence alone no longer names
   who. Acceptable only because the card names them whole right below. If in doubt, keep today's.
4. **Unlisted amounts.** Simpler would be to show the token's own name and decimals. They are the token's claim; a
   copy can call itself USDC. The design recommends keeping "units" and "Unlisted token", and adding partners' tokens to the
   list by review.
5. **"Approve anyway".** Adds friction to the commonest window today (item 1). That is the point, but it should
   ship together with, or after, the list growing for the pilot partners, or every button in a partner's app reads
   "Approve anyway".

## 4. Build order

Each piece ships alone. Before each: the second-by-second picture and screenshots go to the Tech Lead for an ok.
None changes what is decoded, signed, or bound by the approval digest; none changes an address.

| # | Piece | What changes for the user | Tests | Reviews |
|---|---|---|---|---|
| 1 | Wording pass on request windows: after-Approve line; account row without "Ethereum-style"; message-signing note; relayed "in your name" line; NEAR "sent with this" row | Fewer puzzling words; nobody waits in the window after approving | Unit tests on each string; the plain-words watch over every fixture; the existing "every warning stays in view" test; refreshed screenshots | Wording table (today / proposed) to the Tech Lead; a standard review |
| 2 | Titles without method names or program addresses for unknown programs and NEAR calls; the name moves into the fold | Titles are plain sentences; a friendly method name can no longer sit in the title | Every fixture: no partner- or program-chosen word in the title; the name is present in the fold; the red box's new text | **Security review** (it changes what is in view on the riskiest window) |
| 3 | Red windows: "Reject" main, "Approve anyway" | A red window feels different at the moment of tapping | Every fixture with a red item gets the label, none without; the Approve guard's tests unchanged and passing; end-to-end tap test | **Security review**; the Tech Lead's ok on timing relative to piece 6 |
| 4 | Switch the test run on for sandbox-dev (built; needs a person to run the provider probe and the Tech Lead's go) | On EVM, unknown-program windows show what would leave and arrive | Already written (D976 phases 1 to 3); the probe's recorded answers as fixtures | The pending re-check of phase 3; the Tech Lead's go |
| 5 | Automatic-approvals window: mockups and picture first, then build (built 2026-12-14, D1058, behind `approvalWindow.simplerConsent`, off in every env at build; on in sandbox-dev's manifest since 2026-12-15, D1070; "Piece 5 as built" below) | The standing permission is readable: what, how much, until when; technical rows folded | Every fact of a policy is in view or in the fold (a test over every policy fixture: nothing dropped); red lines always in view; consent digest and policy id unchanged; the Allow guard unchanged; plain-words watch extended to this window | **Security review** (highest-stakes window); wording and screenshots to the Tech Lead |
| 6 | Reviewed programs and tokens per partner at onboarding (a written review step, then list entries) | The red box becomes rare, so it means something; amounts read as normal numbers | Each entry pinned to its source as today's entries are; the fixture test that a listed program on the wrong network is not trusted | **Security review per entry**; a short written procedure in `docs/` |
| 7 | "More coming" line for queued requests ("2 of 3" gains "1 more after this") | The person knows the sequence | Queue unit tests; end-to-end with three requests | Standard review |

Pieces 1, 2 and 5 are independent. Piece 3 is best after 6 has covered the pilot partners. Piece 4 waits on a
person, not on a build.

The roadmap puts "Sodax swap rows" before "the consent window". The design proposed the consent window (piece 5) first, and the
Tech Lead decided so (decision 2).

## 5. The Tech Lead's decisions (2026-12-10, D1007)

| # | Question | Decision |
|---|---|---|
| 1 | How do we make the red "Journear can't check" box rare? | Journear reviews each pilot partner's programs and tokens at onboarding and adds them to its list. No softening based on the app's own registration or on the test run. |
| 2 | Redesign the automatic-approvals window next, ahead of the Sodax swap rows? | Yes. |
| 3 | Take the program's own method name out of the title and put it in the fold? | Yes, for unknown EVM programs and for NEAR calls. |
| 4 | On red windows, make "Reject" the main button and rename the other "Approve anyway"? | Yes, only after decision 1 is done for the pilot partners. |
| 5 | Unlisted tokens: "N units", or the token's own name and decimals? | Keep "units"; list partners' tokens. |
| 6 | Switch the test run on for sandbox-dev, with its one wait of up to 3 s on Approve? | Yes, after a person has run the provider probe. |
| 7 | Which message-signing note? | "Signing means you agree to this message. Read all of it. Sign only if you agree." The "every network" fact stays, in the fold. (The note's words were replaced the same day by shorter ones: "Piece 1 as built".) |
| 8 | Test with five people who have never used a wallet before building past pieces 1 and 2? | No (not practical). Build in the order of section 4. |

## 6. What the design round did not look at

- No window was run or seen. Everything is read from code and tests' names; no test, build or browser was run. The
  end-to-end screenshots and the CSS were not opened, so it says nothing on sizes, colours or what fits on a phone.
- `docs/architecture.md`, `security.md`, `api.md` and `operations.md` were not read (too large for this round). From
  `docs/decisions.md` it read D808, D809, D810, D853, D974 and the head of D976, and the roadmap's three approval
  rows. Other decisions are cited from code comments.
- In `summary.ts` it read the EVM, NEAR and entry-point parts and the head of the Stellar part. It did not read the
  Soroban paths, the typed-data permit branches or the step-grouping code line by line; their rows in section 1 come
  from headlines and comments.
- Not read: `vault/approvals.ts` (queueing, auto-approve matching), the SDK's window-opening code, the partner
  labels matcher, the test-run engine, Passport Home's own confirmations, the key export window, the email sign-in
  page.
- Whether sandbox-dev really runs what `next` holds, and whether the test run's phase 3 is merged, were not checked.
- No `.env` or `.secrets` file was read; no network call was made beyond `git fetch`.

## Piece 1 as built: the wording pass on request windows

Branch `feat/approvals-wording-pass` (2026-12-10; PR 300, live on sandbox-dev since 2026-12-10's second deploy). Words only: no risk rule, colour, fold rule or button changed;
nothing about what is decoded, signed or bound by the approval digest. Recorded in D1007's dated line.

| # | Where | Before | After |
|---|---|---|---|
| 1 | Under a message Journear reads (blue note), live app | "Your signature counts on every network, real-money ones included. Sign only if you agree with what the message says." | "Read all of this. Sign only if you agree. It counts everywhere, not only in {App}." |
| 2 | The same note, test app | "Test app, but your signature counts on every network, real-money ones included. Sign only if you agree with what the message says, and don't keep real money in this account." | "Read all of this. Sign only if you agree. This is a test app, but your signature counts with real money too. Don't keep real money here." |
| 3 | The same note, test app with the real-money demo on | (the live app's note, row 1) | "Read all of this. Sign only if you agree. This is a test app, but your signature counts with real money too. Keep only small amounts here." |
| 4 | "More details" of a message Journear reads, first line under its heading | (nothing) | "Your signature counts on every network, real-money ones included." |
| 5 | Relayed NEAR call to a program Journear hasn't reviewed (amber) | "This acts as you: {program} can use anything you keep with it." | "This is done in your name. {program} can use anything you keep with it." |
| 6 | The same line as a bullet, when another amber line leads | "Acts as you with {program}" | "Done in your name with {program}" |
| 7 | After Approve | "You can go back to {App}." | "Go back to {App}." |
| 8 | "Your account" row, on an Ethereum-style transaction, sponsored action or typed data that has a "Network" row | "0x6e5e…f350 (Ethereum-style)" | "0x6e5e…f350" |

**Decided by the Tech Lead on 2026-12-10 (PR 300).** Rows 4, 5, 6 and 8 as first built. Rows 1, 2, 3 and 7 are
their shorter wording (the first version read "Signing means you agree to this message. Read all of it. Sign only if
you agree." and "Go back to {App} to see the result."; never merged). Confirmed with it: a test app's note keeps its
caution in view (the security review of PR 232), and row 8's rule.

Row 1's last sentence, "It counts everywhere, not only in {App}.", comes from the security review of PR 300: a live
app's user is told in view that the signature is not tied to this app. {App} is the app's shown name, set as text in
the window's own element for it (bold, its direction isolated). A long name wraps like any text and is shown whole. A
name the window doesn't show (shaped like a wallet address, D970) reads "this app".

Not changed: a message Journear can't read ("… Sign only if you know why you're signing it."), raw signing, the
Signature stamp's reviewed message, the line after an allowed consent ("You can go back to {App}."), the account row
on every window without a Network row and on every Stellar and NEAR window.

Left out of this piece: the design's "NEAR sent with this" row (section 3.3 h). It adds a line to the window, which
is more than wording; it goes with piece 2.

Tests: the jargon watch over every rendered window gains `retiredWording`
(`packages/web/test/auth/plain-words.ts`): no "acts as you" above the fold; none of the superseded forms of the note
or of the line after Approve; a message's note says the signature counts beyond this app; on a message's window no "every network"
above the fold and the fact present in the fold; no "(Ethereum-style)" beside a Network row. Screenshots:
`HANA_SHOTS_DIR=<dir> corepack pnpm exec playwright test --project=chromium tests/approvals-wording-shots.spec.ts`
in `apps/e2e`.

## Piece 2 as built: titles without the program's own words (wording approved by the Tech Lead, 2026-12-10)

Branch `feat/approvals-titles` (2026-12-10), D1011 (PR 312, live on sandbox-dev since 2026-12-10's second deploy). No risk level, colour, fold rule or button changed; nothing about
what is decoded, signed or bound by the approval digest. One behaviour change beyond words: plain calls to one NEAR
program are one line (row 9), with the effects D1011 lists. For each title the built wording is the shortest; the
alternative was the next choice. **Decided by the Tech Lead on 2026-12-10: every "After (built)" row is approved and
no alternative is taken; row 9's grouping is accepted, its three weaker signals known (D1011).**

| # | Where | Before | After (built) | Alternative |
|---|---|---|---|---|
| 1 | Title: one call to a program Journear doesn't know, a function it doesn't know | "Use the program 0x12ab…cdef" | "Use an unknown program" | "Use a program Journear doesn't know" |
| 2 | Title: the same, a function read only by its name | "Use the program 0x12ab…cdef (deposit)" | "Use an unknown program" | as row 1 |
| 3 | Title: the same, with coin sent | "Use the program 0x12ab…cdef (deposit), sending it 0.01 ETH" | "Use an unknown program, sending it 0.01 ETH" | "Send 0.01 ETH to an unknown program" |
| 4 | Red box of row 2 | "Journear can't check what this does. The title is only what the program says it does. It could take your money or tokens. If you're not sure, reject it." | "Journear can't check what this does. It could take your money or tokens. If you're not sure, reject it." (row 1's line, unchanged there) | none: it is the existing line |
| 5 | A line of a sponsored batch: a program Journear doesn't know, a function read by its name | "Use the program 0x12ab…cdef (deposit)" | "Use the program 0x12ab…cdef" | none |
| 6 | Title: a NEAR call | "Use stamps.testnet (collect)" | "Use stamps.testnet" | "Use the program stamps.testnet" |
| 7 | Title: a NEAR call with arguments Journear can't read | "Use stamps.testnet (collect) with information Journear can't read" | "Use stamps.testnet with information Journear can't read" | none |
| 8 | Title: a NEAR standard method with odd arguments | "Use usdc.testnet (ft_transfer) in a non-standard way" | "Use usdc.testnet in a non-standard way" | "Use usdc.testnet in an unusual way" |
| 9 | Lines: several NEAR calls to one program | "Use c.testnet (a), 2 times (attaching 1 NEAR in total)" and "Use c.testnet (b)" | "Use c.testnet, 3 times (attaching 1 NEAR in total)" | none |
| 10 | Title: a NEAR call to a program on the user's own account | "Use your account (m)" | "Use your account" | none |
| 11 | Amber line: a NEAR call that may move value | "This uses tok.testnet (withdraw). It may move tokens or NEAR you keep with tok.testnet. Approve only if you expected this from {App}." | "This may move tokens or NEAR you keep with tok.testnet. Approve only if you expected this from {App}." | "It may move tokens or NEAR you keep with tok.testnet. Approve only if you expected this from {App}." |
| 12 | The same line as a bullet | "May move tokens you keep with tok.testnet (withdraw)" | "May move tokens you keep with tok.testnet" | none |

Unchanged and still in view or in the details: the "Program" row with the whole address (rows 1 to 3: in the place
the title's row had); the details' "Function deposit()", "Unknown function 0x…. Its raw data:", "Why Journear can't
check it: …" and "Calls collect on stamps.testnet"; "Use the program … (deposit)" on a program on Journear's list;
titles that are the program's claim on a program Journear doesn't know ("Send 5 units of an unlisted token to …"),
with "The title is only what the program says it does." in their red box.

Decided with it (2026-12-10): section 3.3 (h)'s row "NEAR sent with this" and its line "It can also use tokens you
keep with stamps.testnet." are dropped (they add a line to every NEAR call); Stellar program calls ("Use the program
C… (swap)") get the same treatment in a follow-up piece; a program on Journear's list keeps its function's name.
Left as built, not asked: the red line of row 8 still names the standard's method; EVM says "Use an unknown program"
while NEAR names the account.

Screenshots: `apps/e2e/tests/approvals-titles-shots.spec.ts` saves the nine windows (`HANA_SHOTS_DIR`).

### The Stellar follow-up (decision 3; branch `feat/approvals-titles-stellar`, 2026-12-10; PR 314, live on sandbox-dev since that day's second deploy)

The approved pattern applied to Stellar program calls; no new wording decision. No risk level changed, and (unlike
NEAR's plain calls) no steps are merged: Journear can't read these calls, so each keeps its own line.

| # | Where | Before | After (built) |
|---|---|---|---|
| 13 | Title: one Stellar call to a program Journear doesn't know | "Use the program CABQ…GCK3 (swap)" | "Use an unknown program" |
| 14 | Title: an authorization for such a call | "Approve using the program CABQ…GCK3 (swap)" | "Approve using an unknown program" |
| 15 | A line among several steps | "Use the program CABQ…GCK3 (swap)" | "Use the program CABQ…GCK3" |
| 16 | A call approved under another | "It also approves using the program CABQ…GCK3 (swap)." | "It also approves using the program CABQ…GCK3." |

Unchanged: the red line ("Journear can't check what this does. …"); the "Program" row with the whole address (rows
13 and 14: where the title's row was); the function's name in the details; "(swap)" in all four for a program on
Journear's list; token calls on a program Journear doesn't know (their reading, and the sentence about the title).

## Piece 3 as built: "Reject" main and "Approve anyway" on red windows (D1049; built, switched off in every env)

> **Note 2026-12-15 (D1070):** this section records the piece as built on 2026-12-14 and is kept as written. Since 2026-12-15 the switch is still off in every env, sandbox-dev included: the Tech Lead kept it off until piece 6 when pieces 5 and 7 went on.

Branch `feat/approvals-reject-first` (2026-12-14). Decision 4 of section 5, with the Tech Lead's answers of
2026-12-14: the automatic-approvals window is in this piece, its approving button reading "Allow anyway"; the amber
"can't read this message" window stays as it is (amber is not red); the switch (`approvalWindow.rejectMainOnRed`) is
off in every env, sandbox-dev included, until piece 6. Reference: `architecture.md` "\"Reject\" first on red
windows", `security.md` (the Approve guard's list), `operations.md` "Reject first on red windows".

| Window | Plain (no red line) | Red line (switch on) |
|---|---|---|
| A request (every chain and kind) | "Reject" outlined, "Approve" filled (as before) | "Reject" filled, "Approve anyway" outlined |
| The automatic-approvals window | "Don’t allow" outlined, "Allow" filled (as before) | "Don’t allow" filled, "Allow anyway" outlined |
| A request the window can't read; a policy it couldn't check | — | "Reject" / "Don’t allow" alone, filled |

The buttons keep their places (Reject first, as today); only the looks and the one word change. A missing or
unreadable red mark gives the red form (fail closed). A red line a test run adds later turns the buttons in place and
never back. The Approve guard, its hint (which names the button by its words), the digest, the answers and the
partner's `4001` on Reject are unchanged; Enter and Escape never approve; the approving button's description names
the red reason. No other wording is new. With the switch off the window is byte for byte as before. Screenshots of
every changed window (420 and 320 px, switch on) were taken for the review; `apps/e2e/tests/approvals-reject-first-shots.spec.ts`
makes them again.

## Piece 5 as built: the automatic-approvals window gets "More details" (D1058; built, switched off in every env)

> **Note 2026-12-15 (D1070):** this section records the piece as built on 2026-12-14 and is kept as written. Since 2026-12-15 the switch is on in sandbox-dev's manifest (live there from its next page deploy) and off in every other env.

Branch `feat/approvals-simpler-consent` (2026-12-14), from the piece 5 design (mockups, second-by-second picture,
wording table) with the Tech Lead's answers of 2026-12-14: all ten recommendations, the wording's recommended column
except the amber line (the shortest alternative). The switch is `approvalWindow.simplerConsent`, off in every env at
merge; the Tech Lead turns it on for sandbox-dev after seeing the screenshots. It is independent of piece 3's switch.
Reference: `architecture.md` "The shorter automatic-approvals window", `security.md` (the auto-approve policy section
and the Approve guard's list), `operations.md` "The shorter automatic-approvals window".

**The window, switch on, top to bottom.** "From {App}" and the website, the shared-wallet line and the test-app or
real-money demo note (all as before); the title "Allow automatic approvals?"; the red lines, word for word, now
**above** the amber one; the amber line; "Limits" (Until, Requests a day) moved to the top; each network with its
amounts, "No limit" for tokens, every extra address whole and every program by name with one line for its actions;
the short note; "More details" (closed at first, always); the buttons and the guard's line.

| Row (today) | Main view | In "More details" |
|---|---|---|
| "{App} at {website} wants Journear to approve some requests without asking you each time." | removed (the header says who) | — |
| The app's label "“Deposits”" | — | "{App} calls this “Deposits”." (first line) |
| Amber: "Journear Passport will approve requests that match the rules below … from any Journear Passport window." | "These won’t ask you again. Anything else still asks you." | "You can stop this at any time from any Journear Passport window." (second line) |
| Red lines (can send to anyone; look-alike names) | word for word, above the amber line | — |
| "Until … (about 12 h from now), or earlier if you sign out or stop it" | "Until … (about 12 h from now)" | today's row |
| "Requests a day at most 50 (a day starts at midnight UTC; counted on this device)" | "Requests a day at most 50" | today's row |
| "Base (real money) network no. 8453" (an unnamed network: "Ethereum-style network no. N") | "Base (real money)" (the unnamed one unchanged) | today's heading |
| "Most it can send each time, fees included 0.001 ETH (… wei)"; the same "a day" | "Most it can send each time 0.001 ETH"; "Most it can send a day 0.01 ETH" | today's rows |
| "Most network fee each time" (EVM) | — | today's row |
| "Most network fee each time" (Stellar) | unchanged | today's row |
| (new) | "Tokens No limit" (Stellar: "XLM and tokens No limit"), plain bold | — |
| "Can also send to" | every address whole, and (EVM) each typed-data verifier that isn't a program, once (they count as listed; security review of PR 388) | today's row |
| Stellar "Network(s) … : passphrase" | the heading names the networks: "Stellar (test network); Stellar (real money)"; a network Journear doesn't know keeps its passphrase in a "Network" row (review of PR 388) | today's rows |
| "May let your account hold `USDC:G…`" | "May let your account hold 1 token" | today's row |
| A program Journear checked | "✓ {name}" | today's line with the short address and explorer link |
| A program the app named | "{name} · named by {App} `0x3fC9…7FAD` · Not checked by Journear" | today's line with the link |
| A look-alike name | its red words, unchanged (no "Not checked by Journear" after them) | today's line |
| "Action `f(…)`: only to you or the programs listed here" / "can send to anyone" (one per action) | one line per program: "2 actions: only to you or the programs listed here", "3 actions: **1 can send to anyone**", "1 action: **can send to anyone**" | today's lines |
| "checked by Journear ({decoder})" (no policy can have one today) | "1 action: checked by Journear" (mixed: "2 actions: 1 checked by Journear, 1 only to you or the programs listed here") | today's line |
| "Signatures it may approve:" with a technical line each | "Signatures it may approve: 1 kind" | today's lines |
| Blue note (three sentences) | "You can stop this any time. Approvals {App} already has still work until they run out." | today's note, word for word |

The fold is the request windows' own (`<details class="request-details">`, "More details" / "Hide details") and the
view's last element, right above the buttons; nothing a partner sends opens it, a red policy neither. Opening it moves
the buttons down, away from the pointer; the toggle never moves (the page has scroll anchoring turned off, so a
browser can't keep the buttons still and move the toggle instead). The guard, the refusal, the header, the notes, the
digest, the policy id check and the answers are unchanged; piece 3's marks (`data-red`, `red-reason`) are as before on
the new view. With the switch off the window's HTML is byte for byte as before (golden HTML from `next` @ `440e7c9b`).
The partner console's preview stays on today's view (its build has no env constants). Not in this piece: token limits
in policies; the test-app note beside a real-money network; the header's tile and badge. Screenshots of every fixture
(420 and 320 px, closed and open, with piece 3 off and on, and the switch off) were taken for the Tech Lead;
`apps/e2e/tests/consent-fold-shots.spec.ts` makes them again.

## Piece 7 as built: the line for queued requests (D1056; built, switched off in every env)

> **Note 2026-12-15 (D1070):** this section records the piece as built on 2026-12-14 and is kept as written. Since 2026-12-15 the switch is on in sandbox-dev's manifest (live there from its next page deploy) and off in every other env.

Branch `feat/approvals-queue-line` (2026-12-14), from the design of that day; the Tech Lead approved its eleven
recommendations as listed (D1056). Reference: `architecture.md` "The line for queued requests", `security.md` (the
Approve guard's list), `operations.md` "The line for queued requests". The switch (`approvalWindow.queueLine`) is off
in every env and doesn't wait on piece 6.

| Where | Shown (switch on) | Today (switch off) |
|---|---|---|
| A request window with more waiting after it (`queued − position` ≥ 1), last row of the "who is asking" box | "{n} more after this." | the "2 of 3" pill only |
| Every request after the first in the same window (`position` ≥ 2), at the line's start | "**New request.**" | the pill only |
| Together | "**New request.** 1 more after this."; the last of a queue: "**New request.**" | |
| The screen after Approve, when more were waiting when it was drawn | "Approved" / "Loading the request…" | "Go back to {App}." / "If it needs another approval, it'll appear here." |
| The screen after Reject, the same | "Rejected" / "Nothing was sent or approved." / "Loading the request…" | without the last line |

Unchanged: the pill and its "Request 2 of 3"; every title, warning, button and hint; a lone request's window; the
last answered screen of a queue; the automatic-approvals window and its answered screens (piece 5's). The count is the
vault's, fixed when the window is drawn, never live. The vault caps `queued` at 1000 (`QUEUED_MAX` in
`packages/web/src/vault/approvals.ts`, and `position` at `queued`), so after about 900 answers in one window the count
reads low, and from the 1000th request on the pill says "1000 of 1000" and the line only "New request." even with more
waiting. Nothing in the vault, the messages, the queue, the guard, the
buttons or what is signed changed; no "Reject all" (a follow-up with its own design and security review) and no
caution for many waiting requests. With the switch off the window is byte for byte as before (golden HTML). The
screenshots (420 and 320 px, switch on with piece 3's on too) were taken for the review;
`apps/e2e/tests/approvals-queue-line-shots.spec.ts` makes them again.

## Piece 6 as built, piece C: Journear's reviewed program calls (D1078; built, switched off in every env, every entry unsigned)

Branch `feat/sodax-reviewed-calls` (2026-12-15), from the Sodax approvals plan the Tech Lead accepted that day (D1078);
choices made while building are D1080 (to confirm). Reference: `architecture.md` "Reviewed program calls",
`security.md` "Reviewed program calls", `operations.md` "Reviewed program calls". Two gates, both closed: the switch
(`approvalWindow.reviewedPrograms`) and each entry's two-person review (`docs/program-review.md`); the two swaps also
wait on S1.

| Request (signed entry, switch on, the user's own addresses from the vault) | Shown | Today |
|---|---|---|
| A Sodax swap from Base to Stellar (or back), no fee | "Swap on Sodax"; "You send −10 USDC", Program "Sodax Asset Manager" and its address; "You get + at least 9.8703 XLM" (the sample's own request), "On Stellar", To "Your account" and the whole account | "Use the program 0x348B…7Bc3" and the red "can't check" box |
| The USDC bridge, Base to Stellar / Stellar to Base | "Move USDC to Stellar" / "Move USDC to Base", the exact amount both sides | the same red box |
| Its deposit to a hub wallet, or an intent creator or source, that isn't the user's (from the bytes) | red: "This pays someone else, not you." | the red box |
| Its payout to another account (the vault sends no `ownAddresses` then) | today's red box (W8 here would need a fact from the vault; kept as is by the Tech Lead, D1080, D1081) | the red box |
| Its payout to a chain Journear can't read | red: "Journear can't check who gets paid." | the red box |
| A partner fee the entry's review doesn't cover, other intent data, another network, no `ownAddresses`, anything else | today's window | |

With piece 3 on, a card has the usual buttons and W7/W8 put "Reject" first. When the card shows, the mainnet demo
banner keeps its warning and drops the lines the card now says. Not in it: "If it can't finish, Sodax sends your
money back." (S1). Screenshots (420 and 320 px, a test-signed list):
`apps/e2e/tests/approval-reviewed-programs.spec.ts` with `HANA_SHOTS_DIR`.

## Piece 6 as built, piece D: the partner fee row (D1089; built, behind piece C's gates, every entry unsigned)

Branch `feat/sodax-fee-row` (2026-12-16). The Tech Lead decided to build it from Journear's own reading of Sodax's
intents contract instead of waiting for S2 (D1089, amending D1078 decision 2). The reading: the implementation behind
Sonic's intents proxy, `0x6695…b512`, runtime code `0xf5b99b66…cdce4dd` (the upgrade watch's record, re-read from both
providers on 2026-12-16), source as verified on Sonicscan. The contract pulls `inputAmount + fee` of the input token
when the intent is created, pays exactly `fee` to the entry's `receiver` on the fill that completes it, and checks
neither. Reference: `architecture.md`, `security.md` and `operations.md` "Reviewed program calls".

| Swap (entry signed, its review covering the fee, switch on, `ownAddresses`) | Shown |
|---|---|
| One fee entry, input plus fee exactly the deposit, fee at most 1% of it | the card, then a "Fee" group: the token, "Part of the 1 USDC", the amount ("0.01", no sign), "To" and the receiver whole |
| The same, fee above 1% | the same, with the amber line "The fee is 12% of what you send." above the card (rounded up to two decimals); piece 3's buttons stay plain |
| An array envelope (one entry or several, equal or not), a hook, a delivery entry, an unknown type, a zero fee or receiver, a byte more or less, sums that don't add up, an input of 0 | today's red window |
| The entry signed without `fees`, or with `fees` naming other code | today's red window (the same swap without a fee keeps its card) |

The vault now sends `ownAddresses` beside a swap with one fee entry (otherwise the row could never show); the mainnet
demo still refuses every fee. The fee row needs the swap entries' own gates too (S1, two people), so nothing shows yet.
`check-reviewed-programs` names "the partner fee row" when the intents contract differs from the record. Draft for the
two people: `docs/program-review-drafts/sodax-intents-fee.md`. Screenshots: the same spec (`card-partner-fee-*`).
