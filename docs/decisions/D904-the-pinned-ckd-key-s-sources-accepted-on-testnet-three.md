### D904. The pinned CKD key's sources: accepted on testnet, three different operators required on production (as D903 for the NEAR providers); the text-safety checks in one shared module
- Date 2026-11-24 · Status: item 1 **decided by the Tech Lead 2026-11-24** ("go": D903's open point treated as D903 treats
  the NEAR providers: accept on testnet, enforce on production); item 2 a refactor with **no behaviour change**; the
  details under "To confirm" decided while building · Amends D100 (the sources' count on a production network) and
  closes D903's open point (item 3, last bullet), with a row of "Superseded or amended" · Built:
  `packages/env/src/schema.ts` (`ckdSourceOperators`, `ckdSourceOperatorProblems`, `MAX_CKD_SOURCE_OPERATORS`),
  `scripts/lib/deploy-check.ts`, `scripts/lib/ckd.ts` (`fetchCkdKey`'s check before reading; `ckdSources` with no
  well-known list); `packages/core/src/display-safe.ts` (escapes only) and its new subpath `@hana-id/core/display-safe`
  (`packages/core/package.json`, both export maps), `packages/console-core/src/names.ts` (`isDisplaySafeName`),
  `apps/email-issuer/src/bytes.ts` (`isDisplaySafeLine`), `packages/env/src/schema.ts` (`operatorName`),
  `packages/env/package.json` (now depends on `@hana-id/core`). Tests: `packages/env/src/index.test.ts`,
  `scripts/test/deploy-check.test.ts`, `scripts/test/ckd.test.ts`, `packages/core/test/display-safe.test.ts`,
  `packages/core/test/index.test.ts` (the export list gains the subpath), `apps/email-issuer/test/mail-html.test.ts`,
  `packages/console-core/test/rpc.test.ts` (after review).
  Docs: `envs/README.md`, `docs/operations.md`, `docs/security.md`, `docs/architecture.md`,
  `docs/mainnet-readiness.md` (2.12), `README.md` (fetch-ckd-key), `packages/core/README.md` (the entry point, marked internal after review).
- **Address impact: none.** No key or path derivation changes: `ckdNetworkKey` keeps its value, nothing that derives
  reads `ckdNetworkKeySource` or the new field (only the manifest's rules, `deploy-check` and `fetch-ckd-key` do), and
  the display-safety refactor changes no accepted or refused text (proven below), and no text enters a derivation.

**1. Who runs the pinned CKD key's sources (the Tech Lead 2026-11-24).**
- **What reads the sources, and the quorum**: `ckdNetworkKeySource` is written and read only by `fetch-ckd-key`
  (`scripts/lib/ckd.ts`) and checked by the schema; no page, Worker or derivation reads it (the vault trusts the pinned
  `ckdNetworkKey` alone). `readCkdKeyAgreed` asks every source at once and needs **all of them**: each must answer,
  report the env's chain, the same block hash at the lowest final height and the same key; one failure or one
  disagreement and nothing is written. So the quorum is unanimity, and a wrong pin needs every source to give the same
  wrong answer. What that costs an attacker is the number of different operators behind the sources: two hosts of one
  operator are one answer (sandbox-dev's three hosts on three domains are two operators: FastNear runs
  `test.rpc.fastnear.com` and `rpc.testnet.near.org`, dRPC `near-testnet.drpc.org`).
- **The rule** (`ckdSourceOperatorProblems`), on any network but testnet: a pinned key (one that isn't the `UNSET`
  placeholder) needs its `ckdNetworkKeySource`; every recorded host needs an operator in `ckdSourceOperators`; and the
  recorded hosts must be run by **at least `MIN_CKD_SOURCES` (3) different operators**, compared by D903's
  `operatorKey` (NFKC, lower case, letters and digits only). Why three and not two: under unanimity two different
  operators already stop one lying operator (the other must agree), but D100 asked for three independent providers so
  that two colluding or compromised providers still can't pin a wrong key, and every login trusts that pin; three keeps
  D100's margin, now counted by who runs the hosts instead of by domain. A further source of an operator already
  counted adds nothing and costs nothing (it must agree too). The registrable-domain rule (≥ 3 domains) stays,
  everywhere. On testnet the map is optional, may name some hosts only, and may name one operator for several hosts;
  sandbox-dev names none and is accepted as it is.
- **The shape**: an object from host to operator name (`{"near-testnet.drpc.org": "dRPC"}`), not D903's parallel
  array. Keys follow `rpcs`' host rule (lower-case host, optional port, no scheme, path or query); values D903's
  operator-name rules (trimmed, 1 to 64 characters, a letter or digit, display-safe); 1 to 20 hosts
  (`MAX_CKD_SOURCE_OPERATORS`). Why a map: `fetch-ckd-key` rewrites `ckdNetworkKeySource` whole on every pin, its hosts
  in the order it read them, so a list inside it would be lost at each re-pin and a list beside it could be silently
  paired with other hosts (a re-pin that swaps one host for another keeps the count, and the old operator's name would
  label the new host and pass); a map can't pair wrongly, stays as it is across a re-pin, and lets a host be declared
  before it is first read. Hosts declared but not recorded are allowed everywhere (that is how one is declared ahead)
  and count for nothing.
- **Checked three times**: the schema (its `superRefine`); `deploy-check` again on a production network, whatever groups
  it reads (as for D903's rule); and `fetch-ckd-key` on a production network **before reading anything**, on the hosts
  it is about to read ("Declare each host's operator in envs/<env>.json ckdSourceOperators (or pass --rpc of another
  operator) first."), so it never writes a manifest the schema would then refuse. Found while building:
  `ckdSources` crashed on a network with no well-known list (`WELL_KNOWN_RPCS` has testnet only); it now tops up from
  none there.
- **Not in force until the schema admits another network**: `network` accepts only `testnet`, so on every manifest
  that loads today the rule returns nothing; it runs in tests on hand-built production manifests (sandbox-dev's, parsed,
  with `network: "mainnet"`, as D903's are). **A declaration checked in review, not proof**: "FastNear" and "FastNear
  Inc", "fastnear.com" or a name with a look-alike letter compare as different operators; a reviewer reading the
  manifest is the check that each name is who really runs the host.

**2. The text-safety checks in one shared module (a refactor, no behaviour change).**
- **Where**: `packages/core/src/display-safe.ts` (`isDisplaySafeLine`, `isDisplaySafeText`), already core's one rule
  (D118), now also served on the subpath `@hana-id/core/display-safe` (it imports nothing, so a Worker or
  `@hana-id/env` uses it without core's root entry, the reason the copies existed). Why core: it is the lowest package
  every caller can depend on; it has no workspace dependencies and is shipped to partners, so it can't depend on a
  private package, and a new package would have to ship as a fifth SDK package for core to use it. `@hana-id/env` had no
  workspace dependencies and now depends on `@hana-id/core` (no cycle: core depends on no workspace package; checked on
  every `package.json`). The source now spells the default-ignorable code points as escapes (it held the invisible
  characters themselves). The shipped SDK gains one entry point (after PR 133's review marked internal in `packages/core/README.md`, not a
  supported export: the Tech Lead's point A below); its declarations
  carry no internal reference (the pack check's rule), and after PR 133's review the shipped file says nothing about
  which workspace packages call it (that is here and in the module's test).
- **Moved onto it** (each was a copy of the same rule): the app-name rule's `isDisplaySafeName`
  (`packages/console-core/src/names.ts`, used by `normaliseAppName` and the console's users screen), the email issuer's `isDisplaySafeLine` (`apps/email-issuer/src/bytes.ts`), and D903's operator names
  (`packages/env/src/schema.ts`, so `ckdSourceOperators` too). Core's own callers already used it.
- **Proof of no change**: every existing test passes unchanged (one test's list of core's export paths gains the new
  subpath). New tests compare the rule as it was against the module on every code point U+0000 to U+10FFFF (lone
  surrogates included), alone and inside text: core's two patterns (`packages/core/test/display-safe.test.ts`) and the
  operator names' own pattern (`packages/env/src/index.test.ts`); these two are what guards the rule now (mutating one
  escape in the module fails 4 tests in each). Console-core's every-code-point test against core became a tautology
  once its rule was core's, so after PR 133's review it checks that `isDisplaySafeName` is core's function itself, as
  the email issuer's test does. A differential run against `next`'s own files (each old module or its
  exact lines, beside the new ones) on 3,392,336 inputs (every code point alone, between letters and between two lines,
  and 50,000 random strings from controls, the invisible set, Latin, CJK, Arabic, emoji with joiners and selectors,
  tags, private use and lone surrogates): **no difference** for core's `isDisplaySafeText` and `isDisplaySafeLine`,
  console-core's `isDisplaySafeName`, `normaliseAppName` and `normalisePartnerAppName` (1,164,112 inputs), the email
  issuer's `isDisplaySafeLine`, the operator character rule, and the whole manifest schema with each string as
  `rpcOperator` (242,621 inputs, issues and messages compared) and in `apiRpcFallbackOperators` (48,525).
- **Left as they are, each a different rule today (not unified; to confirm, below)**: the partner label text rules
  (`packages/core/src/partner-labels/text-rules.ts`) are an allow-list (Latin letters, digits, space and `- ' ’ , &`),
  stricter than any deny-list, and carry no copy; nothing to share. The others refuse a different set:
  - `packages/brand/src/email.ts` `MAIL_INVISIBLE_SOURCE` (strips text for mails; the admin's mails use it too): the
    shared set, controls but tab and LF (**CR stripped**, which multi-line text allows), and the braille blank
    **U+2800** too. Left in brand, which has no dependencies (the design system every page and Worker uses).
  - `scripts/lib/admin-sql.ts` (the admin CLI's app names, before the API's `appNameProblem`): Cc Cf Co Cn Zl Zp. It
    **refuses unassigned code points** (engine-dependent, which the shared rule avoids on purpose) and **accepts the
    default-ignorables the API's rule refuses** (U+034F, the Hangul fillers U+115F U+1160 U+3164 U+FFA0, U+17B4 U+17B5,
    U+180B to U+180F but U+180E, every variation selector): a name the CLI writes can be one the console's rename
    refuses.
  - `packages/env/src/evm-sponsor.ts` and `apps/api/src/evm/sponsor-config.ts` (a sponsored target's staff label): Cc
    Cf Zl Zp: **accept private use and the default-ignorables**.
  - `apps/demo/src/near.ts`, `apps/stamps/src/ui/text.ts` (per character, replacing with U+FFFD): Cc Cf Co **Cs** Zl
    Zp: **refuse lone surrogates** (the shared rule accepts them) and accept the default-ignorables.
  - Hand-written lists: `packages/console-core/src/labels.ts` `labelNote` (a staff note on a label), `evm-relay.ts`
    `isPlainNote`, `apps/admin/src/plain.ts` (`plainString`): narrower ranges (no private use, tags, variation selectors
    or Hangul fillers; `plain.ts` keeps tab, LF and CR and only the bidi controls of Cf).
- **For the Tech Lead**: (A) the subpath `@hana-id/core/display-safe`: **(a)** internal and unlisted, as built (the
  export exists for Journear's own packages; `packages/core/README.md` says it is not part of the supported SDK surface
  and may change without notice; the pack check still loads it), or **(b)** a supported partner export (a row in the
  README's table and in the partner guide). (B) **Three different operators on production, not two**: with unanimity
  two operators already stop one liar; three keep D100's margin against two colluding.
- Note 2026-11-24 (D906): both points **confirmed by the Tech Lead** ("confirm all"): (A) **(a)**, the subpath
  `@hana-id/core/display-safe` stays internal, not a supported partner export (as built); (B) three different operators
  for the pinned CKD key's sources on production, kept at three. The list below stays open.
- **To confirm** (decided while building): (1) the field name `ckdSourceOperators` and its shape, a map from host to
  operator rather than a list beside `rpcs`; (2) a pinned key on production needs its recorded source (else the rule
  had nothing to count), the `UNSET` placeholder exempt so a new env's first pin can load (`fetch-ckd-key` and the rule
  now both read "placeholder" as "contains UNSET", as the build does); (3) declared but unrecorded hosts allowed
  everywhere, and partial maps on testnet; (4) `fetch-ckd-key` refusing before it reads on production, and topping up
  from no list on a network without one; (5) `@hana-id/env` depending on core; (6) whether each rule left as it is
  should take the shared rule: the admin CLI's app names (it accepts what the API refuses, refuses unassigned code
  points), the sponsor labels (private use, fillers), the demo and stamps pages (fillers; lone surrogates refused
  there, accepted by the shared rule), the mails (U+2800 and CR), the staff notes' lists; (7) the shared rule accepting
  a lone surrogate (unchanged: not Cc, Cf, Co, Zl or Zp), which an operator name in a manifest can hold through a JSON
  `\ud800` escape; (8) the two checks built after review, below: one operator per host on every network, and a
  manifest refused for a key twice in one object.
- **Built after PR 133's independent review** (2026-11-24; nothing blocking; address impact none and no behaviour
  change confirmed by the reviewer's own runs), decided while building, **to confirm**:
  1. **One host, one operator** (`operatorConflictProblems`, `packages/env/src/schema.ts`; was open point 6): the
     review showed sandbox-dev on `mainnet` with `apiRpcFallbackOperators: ["FastNear", "dRPC"]` (naming
     rpc.testnet.near.org FastNear) and `ckdSourceOperators["rpc.testnet.near.org"] = "Pagoda"` passing the count with
     three operators where there are two. Now every field that names who runs a host must agree (`operatorKey`) when
     two name the same host: `rpcOperator` (`rpc`'s host), `rpcFallbackOperator`, each `apiRpcFallbackOperators` entry
     (when the count matches) and each `ckdSourceOperators` key; D903's fields are checked against each other too. **On
     every network** (a contradiction is wrong on testnet as well); only names declared on both sides are compared, so
     every committed env (none declares an operator) validates. In the schema and again in `deploy-check`. D903's test
     manifests named rpc.testnet.near.org both "Lava" (`rpcFallbackOperator`) and "FastNear" (the first API fallback,
     the same URL): their fixtures now name it "Lava" in both (`packages/env/src/index.test.ts`,
     `scripts/test/deploy-check.test.ts`), what D903's tests assert unchanged.
  2. **A manifest with a key twice in one object is refused** (`duplicateJsonKey`, `packages/env/src/json-duplicates.ts`;
     `loadEnv` through the new `parseManifest`): `JSON.parse` keeps the last of two equal keys silently, so
     `{"a": "FastNear", "b": "FastNear", "c": "dRPC", "b": "Lava"}` read as three operators while a reader sees FastNear
     twice, and review is the control for these declarations. Any object at any depth; keys compared as JSON reads them
     (`"a"` and `"\u0061"` are one); the error names the path ("envs/sandbox-dev.json has a key twice in one object
     (network): …"). Every committed env has none and parses to exactly what it did (tested). The scripts that edit a
     manifest's text load it through `loadEnv` afterwards, as before.
  3. The tests each fail when their check is removed (run by hand: the schema's and `deploy-check`'s cross-check, its
     comparison, the duplicate refusal and the detector's comparison, console-core's identity, a mutated escape in the
     module, `includes` turned back to `startsWith`).
- **Not verified**: nothing here is in force on any manifest (the schema admits only testnet); `fetch-ckd-key`'s
  production path ran only against fake endpoints; no real mainnet RPC operator list was drawn up; the differential run
  covers the callers above, not the rules left as they are.


Amends: D100, D903
