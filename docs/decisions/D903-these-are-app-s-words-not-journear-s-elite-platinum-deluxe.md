### D903. "These are {App}'s words, not Journear's."; Elite, Platinum, Deluxe and version numbers refused beside "Passport"; one NEAR operator accepted on testnet, two different ones required on production
- Date 2026-11-24 · Status: items 1 to 4 **decided by the Tech Lead 2026-11-24**; the details listed under "To confirm"
  decided while building · Amends D896 and D899 (the line), D891 as narrowed (the edition words, the version forms)
  and D900 (item 1, "To confirm" 11), with rows of "Superseded or amended" · Built: `packages/core/src/partner-labels/words.ts`
  (`partnerAttribution`), `packages/web/src/auth/render-labels.ts` (`labelBox`), `apps/console/web/src/pages/app/Labels.tsx`
  (`LABELS_INTRO`), `apps/console/web/src/pages/Action.tsx` (the review's first line);
  `packages/console-core/src/names.ts` (`APP_NAME_PASSPORT_TIER_WORDS`, `APP_NAME_PASSPORT_TIER_WORDS_BEFORE_AT_END`,
  `VERSION_RE`, `passportProblemIn` kind `version`, `passportSpan`); `packages/env/src/schema.ts` (`rpcOperator`,
  `rpcFallbackOperator`, `apiRpcFallbackOperators`, `nearOperatorProblems`, `operatorKey`), `scripts/lib/deploy-check.ts`.
  Tests: `packages/core/test/partner-labels-text.test.ts`, `packages/web/test/auth/render-labels.test.ts`,
  `apps/console/web/test/labels.test.tsx`, `apps/e2e/tests/partner-labels-{window,contracts,console}.spec.ts`,
  `packages/console-core/test/names.test.ts`, `apps/email-issuer/test/mail-html.test.ts`, `scripts/test/sql.test.ts`,
  `packages/env/src/index.test.ts`, `scripts/test/deploy-check.test.ts`.
- **Address impact: none.** Nothing signed, decoded, derived or digested changes: the line is display text, app names
  enter no path, and the operator fields are read only by the manifest's rules and `deploy-check`.

**1. The line under a partner's words (the Tech Lead 2026-11-24).** In the approval window's partner box, and so in the
console's preview of it (the same renderer), the attribution is now:

> These are {App}’s words, not Journear’s.

(was "These are {App}’s words. Journear hasn’t checked them.", D896, D899). The app's name is handled as before: text
only, in the window's bold, direction-isolated `strong.app-name`, never markup, at most 64 characters (the app-name
rule), the window's typographic apostrophe. Decided while building: "’s" after every name, one ending in "s" too
("These are Coffee Beans’s words"), as the window's amber line already writes "{App}’s description" (one app, a
singular name); with no name the box says "The app says:" and the line "These are the app’s words" (lower case
mid-sentence; it said "The app’s" before). The console's intro on the Request labels tab and the review's first line
quote the new sentence. Tested: markup, quotes, a right-to-left name, 64 characters, an "s" ending, a name ending in
"’s" ("Ben & Jerry’s’s", left as written: see To confirm), each only ever text.

**2. App names: more edition words, and version numbers (the Tech Lead 2026-11-24).** D891's edition rule (as narrowed) gains
**Elite, Platinum and Deluxe**:
- after "Passport", as the other edition words: "Passport Elite", "My Passport Platinum", "Passport Deluxe™",
  "PassportElite" refused; "Acme Passport Elite", "Passport Elite Travel", "Passport Platinum Club" allowed;
- before "Passport" only when the name ends there (decided while building): "Elite Passport", "My Deluxe Passport",
  "PlatinumPassport" refused; "Elite Passport Travel", "Deluxe Passport Covers", "Platinum Passport Club" allowed (the
  six older before-words keep their rule, words after or not). Why: passport-holder shops and passport services use
  these words before "Passport" with words of their own;
- plurals ("Passport Elites") and longer words ("Passport Elitist") pass, as before.

**Version numbers**, the pattern (`VERSION_RE`, on the NFKC text, any letter case, any script's decimal digits):
`(v | ver | version)` then up to three spaces or dots and a number with optional `.number` parts ("V2", "v2.0", "V 2",
"V.2", "v  2", "Version 2", "ver. 3"), **or** a number with at least one `.number` part ("2.0", "3.1.4"); a whole word
(no letter or digit right before or after it, a trade mark after it allowed: "2.0™"), in brackets or not; glued to a
word that reads "Passport" on the folded form too ("PassportV2", "Passport2.0", "Pa55portV2", "Pass portV2": the split
is made per word on the compared key, after PR 129's review). The rule takes every such number out of the name and checks what is left: if that is
"Passport" alone (the alone rule: with at most two of the/a/an/my/your/our/near/wallet/official before it), the name
is refused as a version of the wallet; if what is left breaks another rule, that rule's message is given ("Passport Pro
2.0" names "Pro"; "Passport V2 Wallet" names "Wallet", a name that passed before). A plain number is not a version:
"Passport 2" stays the alone rule's (one digit), and "Passport 10", "Passport 24", "Passport 360", "Passport 2026"
stay allowed. So refused: "Passport 2.0", "Passport V2", "Passport v2.1", "My Passport V2", "Passports 2.0", "V2
Passport", "2.0 Passport", "Passport Version 2"; allowed: "Acme Passport 2.0", "Gitcoin Passport 2.0", "WD My Passport
V2", "Passport V2 Travel", "Web 3.0 Passport", "Passport 4x4", "Passport 3D", "Passport 1.5L", "Passport MV2", "v2.0
Wallet". The message: 'The name must not have a version number such as "2.0" with "Passport": it reads as a version
of the wallet, as "Passport 2.0" would. Users call Journear Passport "Passport". Your brand first, as in "Acme
Passport", or "Passport" with words of your own, as in "Passport Photos Co", is fine'.
- Trade marks (found while building; the first fix was incomplete, PR 129's review found the rest): NFKC spells "™" as
  the letters "TM", which hid the word beside "Passport" ("Passport™ Wallet", "Passport™Wallet", "Passport ™ Pro",
  "Passport TM Wallet", "Passport (TM) Wallet", "Passport™V2" all passed on `next`). Now: the signs ™ ℠ ® © Ⓡ and
  "(TM)", "(SM)", "(R)", "(C)" are read as a space (after the name as written is read, so what the written name alone
  refuses stays refused: "Passport (TM) Acme" starts with "Passport" and a bracket); "TM" or "SM" written as its own
  word right after "Passport" is skipped; "TM" or "SM" typed between "Passport" and a joined word is read past
  ("PassportTMWallet"). Letters "tm" or "sm" inside a word, and a brand "SM", are untouched ("Passport Tmall",
  "Passport Smart", "PassportSmart", "SM Passport", "SM Entertainment Passport", "Passport SMS", "Passport TM Travel"
  pass, as on `next`). "Acme Passport™", "Gitcoin Passport™" and "Passport™ Travel" still pass.
- "Passport Home" (D765) with a number or trade mark between (after PR 129's review): version numbers, whole numbers
  standing alone and trade-mark signs are taken out before that rule too, so "Passport 2.0 Home", "Passport v2 Home",
  "Passport 2 Home", "Passport 365 Home" and "Passport™ Home" are refused as "Passport Home" ("Passport 24 Homes"
  passes, as "Passport Homes" does).
- Kept: every allowance D891's narrowing recorded ("WD My Passport Ultra", "Acme Passport Plus", "Capital One
  Passport", only "Pros" as a plural, the ordinary business words), and its tests pass unchanged. Stored names are not
  rewritten: a stored app whose name the rule now refuses keeps working, a rename must pass, and its code mails say "an
  app" (tested for the new forms). Speed: adversarial 64-character version and edition names are each under 20 ms;
  the version and trade-mark steps on 2,000-character inputs stay under 200 ms (the glued split's pattern is bounded).
- The differential check (after PR 129's review): about 370,000 names (every one, two and three-word combination of
  63 tokens: "Passport" spellings, determiners, brands, wallet, edition and own words, trade marks in each form,
  version and plain numbers; four-word names after "Passport"; every name the tests quote) against `next`'s rule:
  **none refused on `next` passes now**; 29,718 are newly refused, each by a rule above. The newly refused with a word
  of the partner's own fall in two groups, both the older rules' own shapes: "Passport" and a number or trade mark
  and "Home" ("Passport 10 Home", "Passport™ Home Covers", as "Passport Home Rentals" is refused) and a before-word
  with a version number or trade mark beside "Passport" ("Pro PassportV2 Travel", "Pro v 2 Passport Co", as "Pro
  Passport Co" is refused).
- What it still misses: Roman numerals ("Passport II", "Passport III"), Ultimate, Enterprise, Uno, Gold (still
  allowed, D891's open list); a look-alike "v" from another alphabet ("Passport ν2", Greek nu); a plain number as a
  version ("Passport 10"); a comma or a space as the version's dot ("Passport 2,0", "Passport 2 0": a comma would
  also refuse "Passport 1,000", and "2 0" can't be told from the plain "20").

**3. NEAR providers: one operator accepted on testnet, two different ones required on production (the Tech Lead
2026-11-24).** The Tech Lead's words: "for 2nd NEAR provider, can we just do 1 on testnet? but enforce this only on
production." So (D900 item 1, option (c), enforced on production):
- **Testnet**: accepted as it is. sandbox-dev's `rpc` (test.rpc.fastnear.com) and `rpcFallback` (rpc.testnet.near.org)
  are both run by FastNear; there the "both providers agree" checks (a member's path, D263; a test app's delegate
  action, D729; a NEAR label's code hash, D900) rest on one operator, and the docs say so. It is no longer a blocker for
  switching labels on in a testnet env (that switch is still its own step). `envs/sandbox-dev.json` is unchanged.
- **Not in force yet (after PR 129's review):** the manifest's `network` admits only `testnet` today
  (`z.enum(['testnet'])`), so any other network is refused before this rule runs, and `deploy-check` loads manifests
  through that schema; the rule is reached only in tests that build a production manifest by hand. It takes effect
  when the schema admits another network. **The names are a declaration, checked in review, not proof:** "FastNear"
  and "FastNear Inc", "fastnear.com" or a name with a look-alike letter compare as different operators; nothing but a
  reviewer reading the manifest catches that (no suffix stripping, on purpose: the reviewer's call).
- **Production** (any network but testnet; the schema admits only testnet today, mainnet is parked): the manifest must
  say who runs each endpoint, since a different domain is no proof (near.org's endpoint is FastNear's). New fields:
  `rpcOperator` and `rpcFallbackOperator` (strings, trimmed, 1 to 64 characters with a letter or digit, no control,
  bidi, zero-width or other invisible character: after PR 129's review), and
  `apiRpcFallbackOperators` (one name per `apiRpcFallbacks` URL, in order). The rule (`nearOperatorProblems`):
  everywhere, `rpcFallbackOperator` needs `rpcFallback`, and `apiRpcFallbackOperators` needs `apiRpcFallbacks` and
  the same count; on a production network, `rpcFallback`, `rpcOperator` and `rpcFallbackOperator` are required, and
  the two operators must differ, compared after NFKC, lower-casing and dropping everything but letters and digits
  (`operatorKey`: "FastNear", " FASTNEAR ", "Fast Near", "Fast-NEAR" are one operator); with `apiRpcFallbacks`,
  `apiRpcFallbackOperators` is required, and they may share an operator with `rpc` (the API only fails over to them,
  D435, and never compares two answers). The schema refuses a manifest that breaks it, and `deploy-check` fails on it
  again for a production network, whatever groups it reads (as it does for `hanaOrgId`). On testnet the fields are
  optional and may name one operator for both. Proven on a synthetic production manifest (sandbox-dev's, parsed, with
  `network: "mainnet"`, as the dashboard rules are tested) and in `deploy-check`; every committed env validates.
- **EVM sponsor chains and Stellar** (considered, not built): `evm.sponsor` is refused on any network but testnet
  (D834), so a production rule for its `rpc`/`rpcFallback` could never run today; the same declaration belongs there
  when sponsorship is decided for a production network (D855's two-provider account read has the same weakness).
  Stellar's endpoints are not in the manifest: a partner's page gives its own to the SDK, and nothing of Journear's
  compares two Stellar providers (a Soroban label's code is the transaction's own footprint, D900). Also open: the
  pinned CKD key's sources (`ckdNetworkKeySource.rpcs`, ≥ 3 "providers") are counted by registrable domain, so two of
  them can be one operator in the same way; a production re-pin should count operators (mainnet-readiness 2.12).

**4. Confirmed as built (the Tech Lead 2026-11-24), no change:**
- the red line stays when users of an app with a payment description pay other people (D896, "To confirm" 13: kept;
  no "my users also pay other people" option);
- a staff Block stays final, with no Unblock (D894);
- Journear's note on a blocked change is shown to every member of the partner's organisation, viewers included (D899,
  "To confirm" 2);
- "Move wallet" keeps its name (D895 (b)); the other Passport Home answers are recorded in D901.

- **To confirm** (decided while building): (1) the field names `rpcOperator`, `rpcFallbackOperator`,
  `apiRpcFallbackOperators`, and the comparison ignoring case, spaces and punctuation; (2) that the API's fallbacks need
  a name on production but may share an operator; (3) the version pattern above, a plain number not counting, and a
  version number before "Passport" ("V2 Passport") refused too; (4) Elite, Platinum and Deluxe before "Passport" only
  when the name ends there; (5) "’s" after every app name, also after one ending in "s" or already in "’s" ("Ben &
  Jerry’s’s words"); (6) reading trade marks past "Passport" (signs, bracketed forms, "TM"/"SM" as a word right after
  it); (7) "These are the app’s words" when an app has no name; (8) real product names now refused as versions:
  "Passport V8", "Passport V60", "Passport 24.7", "Passport 1.1.1.1" (each with "Passport" alone; with a brand or own
  words they pass); (9) a name can still word the line awkwardly: an app named "Your wallet’s words, not Acme" would
  read "These are Your wallet’s words, not Acme’s words, not Journear’s." A name with "Journear" is refused, and the
  name stays bold and isolated, so it can't pass as Journear's own words; not a regression (the old line had the same
  shape); (10) "Passport Home" refused with a number or trade mark between the words.
- Note 2026-11-24 (D906): two points **confirmed by the Tech Lead** ("confirm all"): (8) the real product names refused as
  versions ("Passport V8", "Passport V60", "Passport 24.7", "Passport 1.1.1.1") are kept refused; and "Passport 2,0" and
  "Passport 2 0" (a comma or a space as the version's dot, in "What it still misses" above) still pass, left as is. The
  other points of this list stay open.
- 2026-12-08 (D977): sandbox-dev's `rpcFallback` is now dRPC (`near-testnet.drpc.org`) instead of FastNear's
  `rpc.testnet.near.org`. The manifest still names no operator: dRPC routes each request to one of several node
  providers, and its independence from FastNear is what the repo's notes assume, not verified. The production rule
  is unchanged.


Amends: D891, D896, D899, D900
Superseded by: `packages/env/src/schema.ts` `ckdSourceOperatorProblems`, `scripts/lib/deploy-check.ts`, `scripts/lib/ckd.ts`: On a production network also by declared operator: every recorded host named in `ckdSourceOperators`, ≥ 3 different operators (D904, the Tech Lead 2026-11-24); testnet as before (was: D100 (and D903's open point): the pinned CKD key's sources counted only by registrable domain (≥ 3), so two of them can be one operator)
