### D470. zod 3 → 4.6.7, with zod 3's error texts and `.url()` kept in one module
- Date 2026-11-09 · Status: decided while building, confirmed by the user 2026-11-09 · Built on `chore/zod-4` (`packages/env/src/zod.ts`,
  `packages/env/package.json`, `packages/console-core/package.json`, `apps/console/package.json`)
- Decision: `zod` `^4.6.6` (resolves to 4.6.7) in `packages/env`, `packages/console-core` and `apps/console`: the high-severity
  memory-exhaustion advisory GHSA-mrhx-c7xc-m3w5 is fixed only in 4.6.6. Every schema imports `z` from `@hana-id/env/zod`
  (new subpath), one module that keeps behaviour zod 4 would change: `z.config({customError})` maps every default message
  back to zod 3's words ("Required", "Unrecognized key(s) in object: …", "String must contain at least 1 character(s)", …),
  which reach partners through "Bad params for …" and every RPC refusal's `error`; `urlString()` replaces `.url()` (zod 4's
  trims and rewrites the value, and accepts a leading no-break space `new URL` refuses); `issuesAsZod3()` drops the follow-up
  issues zod 4 adds when one list is joined for a person. The `policy`, `params` and `json` keys of `z.unknown()` type are
  `.optional()`: zod 4 otherwise requires the key.
- Differences that remain, kept on purpose: an integer past 2^53 is refused by every `.int()` field (zod 3 let it through
  to whatever came next: those fields hold no value that large, and an unsafe integer is a bug to accept); `Infinity` is refused by `z.number()`
  without `.int()` (`usageRow` p50/p95, a staff audit detail number; `JSON.stringify` would store null). In a joined list
  the "Bad params" text no longer lists a range problem after "Expected integer, received float", and a value past 2^53 on
  a field with a smaller `.max()` names the safe-integer bound first. Neither first-issue text nor acceptance otherwise changes (checked by replaying
  138k generated inputs through every exported schema on both versions).
- Why: partner-visible words and accepted values shouldn't move with a dependency bump; zod's messages are a third party's
  wording, so they are pinned here, once. Rejected: (a) zod 4's new texts (partner-visible, no gain); (b) a message map at each
  safeParse site (six sites and every later one; misses operator CLI errors); (c) reimplementing `.int()` to allow unsafe
  integers (keeping an API bug).
- Out of scope: zod 3.22.4 and 3.25.76 stay in `apps/e2e`'s wallet-kit dev dependencies (`@reown/appkit-wallet` pins 3.22.4;
  `@coinbase/cdp-sdk`/viem peers want ^3), zod 4.6.5 in `@cloudflare/vitest-plugin` (exact, dev): none is in `pnpm audit --prod`.

