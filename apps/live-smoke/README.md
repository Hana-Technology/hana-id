# @hana-id/live-smoke

The live smoke test's test calls page: local only (`http://localhost:5176`), never deployed. It mounts the real partner
client (`@hana-id/web` `createHana`) against a testnet dev env and has one button per call from a fixed table
(`src/calls.ts`). Every call is signed only, never broadcast. The live smoke test's runner drives it; a person can too.

```sh
HANA_LIVE_SMOKE_PUBLISHABLE_KEY=pk_test_… corepack pnpm --filter @hana-id/live-smoke dev   # envs/sandbox-dev.json
HANA_LIVE_SMOKE_ENV=<env> HANA_LIVE_SMOKE_PUBLISHABLE_KEY=pk_test_… corepack pnpm --filter @hana-id/live-smoke dev
```

The key is the live smoke test app's (public, like every publishable key); its only origin is `http://localhost:5176`.
Both variables come from the shell only: the page reads no `.env` file and no URL parameter.

## The calls

| `data-call` | Request |
|---|---|
| `unknown-call-84532`, `unknown-call-11155111` | Switch chain, then `eth_signTransaction`: `deposit()` with 1 wei to the chain's pinned WETH9 (`@hana-id/core` harmless notes) |
| `plain-send-84532`, `plain-send-11155111` | Switch chain, then `eth_signTransaction`: 0 to yourself, as the demo's test send |
| `personal-sign` | `personal_sign` of a fixed message (no chain, no provider call) |

## What the runner reads

- `body[data-state]`: `loading`, `signed-out`, `signing-in`, `signed-in` or `error`.
- `[data-action="login"]`: the sign-in button (email). `[data-address]`: the signed-in EVM address.
- `button[data-call="<id>"]`: its `data-result` is `idle`, `running`, `signed`, `rejected` (code 4001) or `error`; on
  the last two `data-error-code` holds the code.
- `output[data-output-for="<id>"]`: the signature, or the error's message.

## Refusals

It refuses to serve or build (`vite.config.ts`, `src/config.ts`) for an env that is not testnet `local*`/`sandbox*`,
without a `pk_test_` key, or when a call chain is missing from the manifest's `evm.preview.chains`. It has no wrangler
config, no Worker and no build or deploy script; `test/local-only.test.ts` fails if one appears.

```sh
corepack pnpm --filter @hana-id/live-smoke test
corepack pnpm --filter @hana-id/live-smoke typecheck
```
