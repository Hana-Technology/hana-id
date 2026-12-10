### D900. Partner labels piece 5: NEAR and Soroban labels show only for code Journear tied to the label (NEAR: both of the vault's own providers agree on the code hash at a final block; Soroban: the transaction's own footprint, enforced by the network), with no new trust
- Date 2026-11-23 · Status: the design written before building (this entry), then built on `feat/partner-labels-contracts`
  (from `next` @ 590db716), not merged, not deployed; within D892's adopted recommendations (5: labels bind to the
  contract's code; a mismatch hides the label and never blocks approval) and D896's requirements for piece 5; every
  choice and sentence below decided while designing or building, **to confirm** (the list at the end). No checked-in
  manifest turns `partnerLabels.enabled` on. **Address impact: none** (nothing signed, decoded, derived or digested
  changes: the approval digest covers the request only, as before).
- **Trust: nothing new.** No API change, no new provider, no simulation service, no paid dependency. NEAR: the vault reads
  the code hash from the two NEAR providers it already reads and already requires to agree for a test app's delegate
  action (the manifest's `rpc` and `rpcFallback`, D263, D729), and only decides whether the partner's box may show.
  (After PR 128's review: "two providers" protects only when the two endpoints are independently operated; sandbox-dev's
  are one operator today. **Settled by the Tech Lead 2026-11-24 (D903):** one operator is accepted on testnet, so it is
  no longer a blocker for switching labels on in a testnet env; a production network must name two different
  operators in its manifest, checked by the schema and `deploy-check` once the schema admits another network.)
  Soroban: no read at all; the code comes from the transaction the user signs, and the network refuses to run it on
  other code. The partner console gains one read-only route on its existing NEAR endpoint (a convenience the partner
  confirms; nothing trusts it).

#### Q1. Who reads the code hash, from where, and what happens when it can't
- **NEAR: the vault**, as it reads the other chain facts the window relies on (D726's block check, D729's delegate
  check). Not the window: it would need its own RPC reads and its own two-provider rule after the request is already on
  screen, and it already trusts the vault for the labels' texts, the app's name and the network check. Not the API: a
  compromised API would then decide which code a label is tied to (today it can only serve documents the vault and the
  window re-parse).
- **What is read:** `view_account` at **final** finality (as the delegate check's `view_access_key`), from **each** of
  the env's two providers on its own (no fallback from one to the other: `NearView.reads(…, independent)`), only for a
  request whose receiver is the account of a fresh label document of the app (no read for any other request, so an app
  without NEAR labels costs nothing). In a `local*` env with one provider, that one (as `requireIndependentNear`);
  anywhere else with one provider, no read (no code hash).
- **The agreement rule** (`agreedCodeHash`, pure): every provider asked answered; each answer has a `code_hash` that is
  canonical base58 of 32 bytes; none names a global contract (`global_contract_hash` or `global_contract_account_id`
  present and not null: code shared by another account can change without this account's own action; verified after
  PR 128's review: nearcore's `AccountView` reports such an account's `code_hash` as the all-1s default, which the
  matcher refuses anyway, and a provider that omits the global fields gives that all-1s hash, `no_contract_code`, now
  couldn't check, the plain window); all the hashes equal. Anything else (a provider down,
  late, answering an error, an unknown account, two different hashes, a global contract, a malformed answer) is **no
  code hash**: the matcher's `no_code_hash`, `couldnt_check`, the plain window, silently, exactly as without labels.
  Never an error, never a blocked approval.
- **Latency bound:** the read runs inside the one wait piece 3 already has (`PARTNER_LABELS_WAIT_MS` = 3 s), in parallel
  with the labels' own fresh read when that is due too; each provider's read has the same 3 s timeout. So a request to a
  labelled NEAR contract waits **at most 3 s once**, and only when no fresh answer is kept; after the wait it goes with
  what is known then (a read still running means no code hash: plain).
- **Caching** (`NEAR_CODE_FRESH_MS` = 10 s, equal to `PARTNER_LABELS_FRESH_MS`, a test holds them equal): the outcome
  for an account (the agreed hash, or "couldn't check") is kept in the vault frame's memory for 10 s on both clocks (as
  labels); an older one is read again. A failed read is kept too, so a broken provider costs each request at most one
  wait per 10 s, never more.
- **Staleness:** a contract upgraded at block B: final finality trails the head by about two blocks (a second or two on
  testnet); so a **new** window can still show the old label for at most about 10 s + that lag after the upgrade lands
  (the same 10 s as a staff switch-off, D896), and a window **already open** keeps it until the user decides or the
  request's 5 minutes run out (as D896's switch-off). After that, the hash differs: `code_hash_mismatch`, the amber line
  (D896's to-confirm 7, as specified).
- **Soroban: nobody reads it; the transaction carries it.** A Soroban transaction lists every ledger entry it may read
  or write (its footprint, in `sorobanData`), and the network runs it only within that list: the host's storage refuses
  any key not declared (`soroban-env-host` `storage.rs`: in enforcing mode every `get` and `has` checks the footprint
  first, `Storage/ExceededLimit` otherwise, read 2026-11-23), and to call a Wasm contract the host reads the contract's
  instance, takes the Wasm hash from it and asks storage for that `ContractCode` entry before it runs the code, cached
  module or not (`host/frame.rs` `instantiate_vm`, read 2026-11-23). So when the footprint declares **exactly one**
  `ContractCode` entry, of hash H, any Wasm the transaction runs is H, the labelled contract included, or the
  transaction fails. The window takes that H as the code hash (`sorobanFootprintCode`): none or several distinct is no
  code hash (`couldnt_check`, plain); one other than the document's is `code_hash_mismatch` (amber). This is stronger
  than a read: it is enforced when the transaction runs, so an upgrade after the user approved makes the transaction
  fail instead of running new code. Calls a partner's contract makes to Stellar's built-in token contracts need no
  `ContractCode` and still match; a call into another Wasm contract (a second `ContractCode`) does not (v1's "nothing
  nested", D892).
- **An authorization entry** (`stellar_auth`: the user authorises a call someone else sends) carries no footprint:
  nothing ties it to code, so it never matches (`no_code_hash`, the plain window). Recorded as not covered.

#### Q2. What a match requires (all of it, or nothing)
- **NEAR** (piece 1's matcher, unchanged but for the fact's source): the network the vault checked itself (D726,
  D729: so a live app's delegate action never matches); the receiver exactly the document's account, never the user's
  own, never a reviewed account; **the vault's agreed code hash for that account equal to the document's** (the window
  uses it only when its account is the request's receiver); exactly one action, a function call of a described method
  (a batch never matches); relayed or direct as declared; the deposit exactly or at most as declared (absent: exactly
  0); the gas at most as declared; the arguments strict JSON (D885's rules), every declared argument present unless
  optional, of its type and within its bounds, none undeclared; every field's value showable. The access-key context
  needs no rule of its own: the decoders already refuse a request from any account but the user's, signed with the
  user's own key.
- **Soroban** (piece 1's matcher, the code hash now the footprint's): a transaction (not a fee bump) that calls the
  contract at its top level; the footprint's one `ContractCode` equal to the document's Wasm hash; exactly one
  operation, an `invokeContract`; the transaction's and the operation's source the user's; **every authorization entry
  exactly this call with nothing under it** (so the user authorises no token transfer, no approval and no other call
  beyond the described one); a described function; its arguments in order, of their types, within their bounds, no
  more and no fewer; the fee within `feeAtMost`.
- Outcomes as D896: a match is the box; a described request that doesn't match (a code-hash mismatch included) is the
  amber line; `couldnt_check` (no code hash, a malformed one, an account with no code of its own, the NEAR network
  unchecked) and `not_described` are the plain window, byte for byte. Everything that decides whether the document
  speaks about the request (the account or contract, the source, a call of a described method or function) comes before
  the code (after PR 128's review).

#### Q3. Contracts their owner can upgrade
- Accepted for v1, as the format already says: a label pins one code hash, so an upgrade turns the partner's words off
  on its own. Users see the amber line ("… doesn’t match, so Journear isn’t showing …") until the partner's new labels,
  with the new hash, go live after the guarded wait (24 h in production). That is the safe direction (words never
  outlive the code they were written for) and the cost lands on the partner who upgraded. The vault does **not** read
  the account's access keys: a full-access key means "its owner can redeploy", which every partner contract has, and
  refusing such accounts would leave labels for nobody; the hash read at approval time is what limits it. (Journear's
  own reviewed entries still require a locked account, D885: they lower a warning; a partner label lowers nothing.)
- **The console says so** where a NEAR program or Soroban contract is described (sentences below), and suggests the
  order: propose the labels with the new code first, upgrade soon after they go live.
- **Recommended later, not built:** (a) a document may name two code hashes (the old and the new) to bridge an upgrade
  without an amber stretch; (b) the staff feed's "the code changed since this label was written" (it needs the admin
  Worker's own chain reads); (c) a daily mismatch count to the partner (D892 recommendation 10). None is needed for
  safety.

#### Q4. What value can move, and when a soft verb may be used
- **Journear's own facts already state the amounts**; this piece adds no Journear sentence. NEAR: the request's
  attached deposit is in Journear's rows ("NEAR leaving your account", "NEAR sent for you", D858, D884); the only
  amount a NEAR label may show itself is that deposit (`nativeAmount`, `binding: 'request'`, D892 item 6). Soroban: a
  match has no authorised token call beyond the call itself (above), and Journear's own lines for any token call stay as
  they are. No simulation is needed or run: NEAR has no dry run (the proposal's 6.2), and Soroban's bounds are the
  footprint and the authorization entries, decoded, enforced by the network.
- **The soft-verb rule, now at match time too** (a soft verb says no value moves; piece 1 checked only the document):
  NEAR, a soft verb matches only a request whose deposit is exactly 0 (the parser already requires the document to say
  so; the matcher checks the request again). Soroban, a soft verb matches only a transaction whose footprint lets it
  change **nothing but the labelled contract's own stored data** (every read-write entry a `contractData` of that
  contract: no account, trust line or other contract's data, so no balance in XLM, a classic asset or another
  contract's token can change). Otherwise `value_may_move`, a described mismatch: the amber line, never the soft words.
  An authorization entry has no footprint, so a soft verb never matches one (and it has no code hash anyway).
- **Soroban allowances (residual, after PR 128's review):** under a value verb, the labelled contract can spend a SEP-41
  allowance the user granted it earlier: `transfer_from` needs only the spender's authorization, and the contract
  calling the token directly is authorized implicitly, so no authorization entry of the user's shows it; the
  transaction's footprint then declares the user's balance read-write. Soft verbs are protected (the footprint may
  write only the contract's own data). What the user sees of such a write: Journear's red box for any unknown
  contract call ("Journear can’t check what this does. It could take your money or tokens. If you’re not sure, reject
  it."), above the partner's box; and, only in the folded details, under "Ledger entries it may change": "account G…"
  for XLM, a trust line as its raw XDR, or "contract data (persistent) of C…: {key}" for another contract's token. No
  line in the main view names the balance.
- What that does not cover (residual, the same as today without labels): what the user keeps **with the labelled
  contract itself** (NEAR: the amber "This acts as you" line stays on a relayed call; Soroban: the red "can't tell" line
  stays); NEAR NFT approvals the user gave that contract earlier.

#### Q5. Journear's reviewed NEAR calls (D885)
- Journear's reading wins, and the partner's box is never added under it: the parser refuses a document for a reviewed
  contract (`journear_reads_this`, compared by the record's sha256) and the matcher refuses the build's reviewed accounts
  (`LabelChainFacts.reviewedNear`, for envs the record doesn't hold). Recommended to keep: the reviewed reading is
  complete and in Journear's voice; a second description under it could only contradict it. The vault reads no code
  hash for a reviewed account (no document can describe it).

#### Q6. Threats
| Attacker | Can | Cannot |
|---|---|---|
| A hostile partner with a label in force | What D896 says, now for NEAR and Soroban calls too: its words in the box for exactly the described call to the code it pinned, under its name, after everything Journear says; a soft verb over a call that moves nothing Journear can see (deposit 0; a Soroban call that changes only its contract's own data) while its own code does what it does with what the user keeps there (the amber or red line stays) | Show its words for another contract, another code, a batch, a nested authorization, a deposit or a write outside its contract the document doesn't allow; remove or lower a warning; make the vault read a hash from anywhere but the env's two providers |
| A hijacked partner page | Send forged requests, as today; deploy nothing it doesn't already control | Make a request match a label unless it is exactly the described call to the pinned code; a forged Soroban footprint naming the right hash but running other code fails on the network |
| A compromised API or D1 | Serve any document (D896), so any account, hash and words within the text rules | Choose the code hash the vault reads (it comes from the two providers); show words for code other than what the document pins; block or fail an approval |
| One malicious or compromised NEAR provider | Make the code hash unreadable (a denial: the plain window); **if the env's two endpoints are run by one operator, everything the next row says** | Make a label match: both providers must answer the same hash, **but only when the two endpoints are independently operated. sandbox-dev's are not** (`rpc` test.rpc.fastnear.com and `rpcFallback` rpc.testnet.near.org, both run by FastNear; `independentEndpoints` compares URLs only). This weakens the existing two-provider checks (D263, D729) the same way. Settled 2026-11-24 (D903): accepted on testnet, where these checks rest on one operator; a production network must declare two different operators (`rpcOperator`, `rpcFallbackOperator`) |
| Both NEAR providers colluding (or one operator behind both, or one endpoint in a `local*` env) | Report the document's hash for an account running other code, so the box shows over a call the partner didn't describe | Change what is signed or shown by Journear: the request's own values, every warning and the amber acts-as-you line stay. The same trust a test app's delegate check already puts in them |
| A contract upgraded between the read and the signature (TOCTOU) | NEAR: the user's signature authorises the call to whatever code runs when it executes (a relayed action until its `maxBlockHeight`), as it does today without labels; labels change nothing signed. The old words could be on screen up to ~10 s + finality after the upgrade (new windows) or 5 min (an open window) | Soroban: run the call on other code: the footprint names the hash, so the transaction fails |
| A look-alike account name | Nothing: the document names one exact account (no folding), the matcher compares exactly, and the hash read is for the request's own receiver | Match `stamps.example.testnet.evil.testnet` to a label for `stamps.example.testnet` |
| A hostile partner whose Soroban contract holds the user's allowance (after PR 128's review) | Under a value verb, a call that spends a SEP-41 allowance the user granted the contract earlier (`transfer_from` needs only the spender's authorization; the contract is the direct invoker), the box beside Journear's red box; the balance write is only in the folded details | Do it under a soft verb (the footprint may write only the contract's own data) |
| A Stellar asset contract address labelled (after PR 128's review) | Nothing that changes anything: the code binding is empty for it (it runs built-in code, not a Wasm, so a footprint can declare any `ContractCode` and still run it), and every function of it that changes anything is reserved; what remains are its read-only functions | Label `trust`, `transfer`, `approve`, `mint` or any other of its state-changing functions |

#### What the console gains (built in this branch)
- The NEAR and Soroban forms lose "Not shown to users yet" (the tab's "not switched on here" stays where labels are
  off); the list's badges read "Live" for them like payments. The NEAR form's code hash can be read from the network
  (`GET /api/orgs/:org/near-code/:account`, the console Worker's own `NEAR_RPC`, final finality, any member), shown for the partner
  to confirm, and filled only when they press **Use this code hash**. The Soroban form says where the Wasm hash comes
  from (no Stellar endpoint exists in any manifest: reading it would be a new dependency, not built). Both explain
  upgrades. The preview draws the real window for both: an example call that matches, one that doesn't (another code),
  built and decoded as the window does.

#### To confirm (with the Tech Lead)
1. The design above: NEAR's code hash read by the vault from both of its providers at final finality, agreeing, no
   global contract; Soroban's from the footprint's one `ContractCode`; anything else the plain window, silently.
2. The 3 s bound (the existing wait, shared) and the 10 s cache, failures cached too.
3. An upgrade turns labels to the amber line until new ones go live; no access-key read; the later options (a)–(c).
4. The soft-verb rule at match time, and Soroban's "only its own stored data".
5. Authorization entries never match (no footprint).
6. No new Journear sentence in the window; the console's sentences (the list in the built section below).

#### Built (2026-11-23, on `feat/partner-labels-contracts`)
- **Core** `packages/core/src/partner-labels/`: `code.ts` (`sorobanFootprintCode`, `sorobanWritesOnlyOwn`); `match.ts`
  (`matchSoroban` takes a transaction's code from its footprint and never from `LabelChainFacts.codeHash`; the soft-verb
  check at match time, the new code `value_may_move`, a `described_mismatch`; `exampleCallArgs` and `ExampleArg` for
  the console's preview); `index.ts` exports `code.ts`. `protocol.ts`: `hana:approve-request` takes
  `partnerLabelFacts: {near: {account, codeHash}}` only beside `partnerLabels` (a NEAR account id and a canonical base58
  hash of 32 bytes, exact keys; fits inside the existing 1 KiB margin, tested at the largest request).
- **Vault** `packages/web/src/vault/`: `near.ts` `NearView.contractCode` (each provider on its own, final finality, a
  timeout per call); `partner-labels.ts` `NEAR_CODE_FRESH_MS`, `agreedCodeHash`, `nearLabelAccounts`; `vault.ts`
  `labelsForWindow(subject)`, `labelledNearReceiver`, `refreshLabels(subject)`, `readNearCode` (one read per account at a
  time; outcome kept 10 s, failures too); `approvals.ts` `WindowLabelSet`, `WindowLabels.forRequest` / `refresh(subject)`,
  the message's `partnerLabelFacts`.
- **Window** `packages/web/src/auth/`: `render-labels.ts` `WindowLabelFacts` is `{near?: {account, codeHash}}`, used only
  for a NEAR request to that account; `approve-page.ts` passes the vault's `partnerLabelFacts`. No new sentence; no
  change to what is rendered for any request without a NEAR or Soroban label; `approve-guard.ts` unchanged.
- **Console** (Worker) `apps/console/src/near.ts` `viewContractCode`, `writes.ts` `GET /api/orgs/:org/near-code/:account`
  (viewer, frozen ok, nothing stored or audited); (SPA) `labels/Editor.tsx` (the code-tied callouts, "Read it from the
  network", the hints; "Not shown to users yet" gone), `labels/examples.ts` `contractExample`, `labels/Preview.tsx`
  `ContractPreview` (the real window for both kinds), `pages/app/Labels.tsx` ("Live" for every entry in force, the
  code-tied note).
- **e2e** `apps/e2e/src/server/chain.ts` (`contractCode`, per endpoint), `main.ts` (the fallback endpoint says it is),
  `api.ts` `POST /__e2e/near-code`; `tests/partner-labels-contracts.spec.ts`; `partner-labels-console.spec.ts` step 6.

#### Every new sentence (exact; partner-facing, plain words; the window gains none)
- Editor: "Tied to your program’s code" (the callout's title); NEAR: "Your words show only while the program at this
  account runs exactly the code hash below: Journear checks the code on the NEAR network when a user approves. If you
  change the program’s code, your users see an amber line instead of your words until new labels with the new code hash
  go live, after their wait. So propose the new labels first, and upgrade soon after they go live."; Soroban: "Your
  words show only for a transaction your user signs in full, sent from their own account (not an account you pay from,
  and not wrapped in a fee bump), that runs only this contract’s Wasm code (Stellar’s
  built-in token contracts aside), as the transaction itself declares. A call your user only authorizes for someone
  else to send shows Journear’s plain window. If you change the contract’s code, your users see an amber line instead
  of your words until new labels with the new Wasm hash go live, after their wait. So propose the new labels first, and
  upgrade soon after they go live." and "A verb that says nothing moves (such as join or vote) shows only when the
  transaction can change nothing but your contract’s own stored data."
- The kinds: "Payments to your accounts (Stellar)" / "A user pays one of your Stellar accounts." (was "… Shown to users
  today."); "A NEAR program" / "Calls to your NEAR program’s methods, while it runs the code you name."; "A Soroban
  contract" / "Calls to your Stellar smart contract’s functions, in transactions your users sign in full."
- Hints: "The code deployed at the account now (base58). Read it from the network, check it is the code you deployed,
  then use it."; "64 lowercase hex characters: the hash of the Wasm code your contract runs now, as shown when you
  uploaded it."
- The read: "Read it from the network"; "On the NEAR test network now: {hash}" (live: "the NEAR main network"); "Check it
  is the code you deployed before you use it."; "Use this code hash"; "The code hash above is this one."; "This account
  has no program on the NEAR test network."; "This account runs shared code another account publishes, so its code can
  change without it: Journear doesn’t show labels for it."; "Journear couldn’t read the network just now. Try again, or
  type the code hash."
- Preview: "A call that matches" / "Your words show in their own box, under everything Journear says, while the program
  runs the code your labels name."; "The same call after a code change" / "After a code change Journear doesn’t show
  your words, and adds an amber line: the request doesn’t match your description."; "The approval window as it shows
  your words for {method}, with made-up values, at a phone’s width."; "A relayed NEAR call from a live app names no
  network Journear can check, so it shows the plain window: describe the user’s own transaction to see one."; "Only a
  program or contract description has example calls."; "Describe a request first."
- The list: "Live" and "What users see now" for NEAR and Soroban entries too (replacing "In force", "Not shown to users
  yet", "In force, not shown to users yet"), with "Users see these words only while your program runs the code these
  labels name."
- The console Worker's refusals: "Expected a NEAR account id" (400 `bad_request`), "NEAR RPC is unavailable: try again"
  (503 `near_unavailable`).

#### Tests
- core: `partner-labels-code.test.ts` 12 (the footprint's one code, none or several; writes only the contract's own
  data; a caller's fact never used for a transaction; an authorization entry; the soft-verb rule for Soroban and, past
  the parser, for NEAR; the kinds); `partner-labels-match.test.ts` (Soroban requests now carry their footprint; no code,
  another code, two codes, an authorization entry); `protocol.test.ts` +1 (`partnerLabelFacts`: 12 refusals, beside
  labels only, the largest request).
- web: `vault/partner-labels-code.test.ts` 12 (the agreement rule; both agree; disagree, one down, a global contract, an
  unknown account; a provider that never answers, shown after 3 s; no read for an undescribed account or a Stellar
  request; kept 10 s then read again, a code change then reaching the window; a failure kept; one provider outside
  local envs); `vault/approvals-labels.test.ts` +2 (the facts only beside texts; the read asked for the request's
  subject); `auth/render-labels.test.ts` +27 (the identity cases for NEAR and Soroban: no vault hash, a hash for another
  account, a malformed one, no footprint, a footprint with no or two codes, an authorization entry, a NEAR fact on a
  Soroban request; the box after the amber and red boxes; a relayed and a direct NEAR call; Soroban soft verb with own
  writes, and with a balance or the user's account written (amber); a changed code on both chains (amber); 18 hostile
  texts across both chains refused at delivery, the window plain; NEAR ids reading as Journear's words or amounts,
  amber); `auth/approve-page-labels.test.ts` +1 (the real page with and without the vault's hash).
- console: Worker `labels.test.ts` +3 (the read for any member; unknown, shared code; malformed; RPC down; another org),
  `writes.test.ts` (the route's sample); SPA `labels.test.tsx` (the NEAR form: the callout, the read in its three
  answers, "Use this code hash", the real window's match and code change; a Soroban contract the same; the list's
  "Live").
- e2e `partner-labels-contracts.spec.ts` in Chromium, Firefox and WebKit (2 tests: NEAR match with the soft verb, the
  code changed, the endpoints disagreeing compared byte for byte with the label removed; Soroban match with the soft
  verb, another code, a write outside the contract); `partner-labels-console.spec.ts` step 6 updated. Screens:
  `hana-id-review-files/approval-shots/partner-labels-contracts/` (390 and 1280 px, light and dark).
- Not covered by e2e: a Soroban transaction actually submitted (the local stack has no Stellar network; the window's
  side is all it needs: nothing is read); NEAR global contracts (unit tests only).

#### To confirm (added while building)
7. The console's NEAR code read through its single `NEAR_RPC` (a convenience the partner confirms), and no Soroban read
   (no Stellar endpoint in any manifest; a new dependency would be a decision of its own).
8. "Live" for NEAR and Soroban entries in force, with the code-tied note.
9. The preview's two contract examples, built from the first described request only.
10. A live app's relayed NEAR call stays plain (its network isn't checked, D896), and the preview says so.

#### After PR 128's review (2026-11-23): what changed, each decided while fixing, **to confirm**
The review found the Soroban footprint argument sound ("the only Wasm this transaction can run is H", checked against
soroban-env-host's footprint-enforced storage, `instantiate_vm` and Stellar's authorization docs) and the NEAR logic
sound, and asked for these:
1. **One operator behind both NEAR providers.** The two-provider guarantee holds only when the endpoints are run by
   different operators; sandbox-dev's are not (both FastNear). The threat table, security.md and
   `docs/go-live-after-freeze.md` (question 7) say so; it also weakens D263's and D729's checks. **A must-fix before
   any env turns labels on, and a Tech Lead decision:** (a) a second, independently operated testnet RPC provider
   (recommended); (b) a self-hosted node; (c) accept it for testnet with the wording softened. `envs/` is unchanged.
   **Decided 2026-11-24 (D903): (c) for testnet, enforced on production:** "for 2nd NEAR provider, can we just do 1 on
   testnet? but enforce this only on production." On testnet the checks rest on one operator, said plainly; a
   production manifest must name two different operators.
   The console now says "Journear checks the code on the NEAR network when a user approves." (true whatever the
   providers).
2. **Stellar asset contracts.** A Stellar asset contract runs built-in code with no `ContractCode`, so the footprint
   binding means nothing for such an address (any declared hash passes). It can't be told apart from the request
   robustly (its instance entry's key is every contract's; its address comes from an asset the request doesn't name),
   so it isn't refused by address. Instead every one of its functions that changes anything is reserved
   (`SAC_STATE_CHANGING`, checked against soroban-env-host `main` on 2026-11-23, protocol 26: init_asset, approve,
   transfer, transfer_from, burn, burn_from, clawback, set_authorized, mint, set_admin, and `trust`, CAP-73, which
   needs the address's authorization and creates a trust line); what remains are its read-only functions (allowance,
   balance, authorized, admin, decimals, name, symbol), which change nothing but its own time to live. A test
   enumerates the list. security.md's earlier "few non-token functions (all views)" was wrong about `trust`; corrected.
3. **Allowances** (above: the threat row and the residual).
4. **What the request is, before its code.** `matchSoroban` now checks the source (the transaction's and every call
   here) and that a described function is called before the footprint's code; `matchNear` checks that a described
   method is called before the code. So a request from another source, or of an undescribed function or method, is the
   plain window with either code (it gave amber with another code). Tested in core and in the window, byte for byte.
5. **No-code hashes.** The parser refuses the all-1s NEAR hash ("This is the code hash of an account with no program
   (all 1s): use the code hash of the program you deployed.") and the all-zero Wasm hash ("This is all zeros, which is
   no program’s code: use the Wasm hash of the code your contract runs."); the console's read answers `codeHash: null`
   for the all-1s hash and the editor says "This account has no program on the NEAR test network.", never offering it.
6. **No code read where no label can match:** the vault reads nothing for a request whose network it doesn't check
   (a live app's delegate action, another network). Tested: no RPC call.
7. **Console wording.** NEAR, live apps only, once: "From a live app, a call someone else sends for your user always
   shows Journear’s plain window: your words show only on the user’s own transactions." (the rule: a live app's
   delegate action names no network the vault checks, D726, D729). Soroban: "…signs in full, sent from their own
   account (not an account you pay from, and not wrapped in a fee bump), that runs only…". The preview's note for a
   live app's relayed example: "This example is a call someone else sends for the user, which shows Journear’s plain
   window from a live app (see above). Set “Who sends it” to “Only when the user sends it” to see one."
8. **`no_contract_code` is couldn't check** (the plain window, not amber): an account with no code of its own (or a
   global contract on a node that omits the fields) ties the label to nothing. The vault's and the console's tests now
   use nearcore's real shapes (all-1s with the global field set; the fields omitted).
9. **For the Tech Lead** (added to the list below).
10. The partner-labels module's header no longer counts its importers (core's dormancy test lists them).

#### To confirm (added after PR 128's review)
11. **The NEAR provider decision** (item 1): a second independently operated testnet provider, a self-hosted node, or
    accept one operator for testnet with softened wording. A must-fix before labels are on anywhere. **Answered
    2026-11-24 (D903):** one operator accepted on testnet; two different, declared operators required on production.
12. **NEAR time of check and time of use**, as the reviewer framed it: if the program's deployer key is compromised and
    the code upgraded, new windows keep the old words for about 10 s plus the final block's lag, open windows up to
    5 minutes, and a relayed delegate action the user already approved stays executable until its max block height; a
    soft verb still guarantees a deposit of 0, but what the contract holds for the user, and any approvals the user gave
    it, are exposed to the new code. Recommended: acceptable for testnet; confirm before mainnet.
13. Stellar asset contracts handled by reserving their state-changing functions rather than refused by address.
14. The Soroban allowance residual under value verbs.
- 2026-12-08 (D977): the code-hash read's 3 s limit (`PARTNER_LABELS_WAIT_MS`) was never met by sandbox-dev's second
  provider, `rpc.testnet.near.org` (3.2 to 3.7 s a read), so a NEAR label could not match there (inferred, not
  reproduced). Its second provider is now dRPC (about 0.25 s), once deployed. The two-provider protection still
  depends on the operators being different: unverified for dRPC (D977, "Operators").


Superseded by: `packages/env/src/schema.ts` `nearOperatorProblems`, `scripts/lib/deploy-check.ts`: Accepted on testnet; on a production network the manifest names two different operators (`rpcOperator`, `rpcFallbackOperator`), refused by the schema and `deploy-check` otherwise (D903) (was: D900 item 1: one operator behind both NEAR providers, a must-fix before any env turns labels on)
