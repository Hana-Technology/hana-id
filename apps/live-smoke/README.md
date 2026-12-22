# @hana-id/live-smoke

The live smoke test's test calls page: local only (`http://localhost:5176`), never deployed. It mounts the real partner
client (`@hana-id/web` `createHana`) against a testnet dev env and has one button per call from a fixed table
(`src/calls.ts`). Every call is signed only, never broadcast. The live smoke test's runner drives it; a person can too.

```sh
HANA_LIVE_SMOKE_PUBLISHABLE_KEY=pk_test_… corepack pnpm --filter @hana-id/live-smoke dev
HANA_LIVE_SMOKE_ENV=<env> HANA_LIVE_SMOKE_PUBLISHABLE_KEY=pk_test_… corepack pnpm --filter @hana-id/live-smoke dev
```

The first is for `envs/sandbox-dev.json`, the second for another env. `dev` takes no arguments: a stray word is refused.

The key is the live smoke test app's (public, like every publishable key); its only origin is `http://localhost:5176`.
Both variables come from the shell only: the page reads no `.env` file and no URL parameter.

## The calls

| `data-call` | Request |
|---|---|
| `unknown-call-84532`, `unknown-call-11155111` | Switch chain, then `eth_signTransaction`: `deposit()` with 1 wei to the chain's pinned WETH9 (`@hana-id/core` harmless notes) |
| `plain-send-84532`, `plain-send-11155111` | Switch chain, then `eth_signTransaction`: 1 wei to the burn address `0x…dEaD` (signed only) |
| `self-send-84532`, `self-send-11155111` | Switch chain, then `eth_signTransaction`: 0 to yourself, as the demo's test send (signed only) |
| `personal-sign` | `personal_sign` of a fixed message (no chain, no provider call) |

## What the runner reads

- `body[data-state]`: `loading`, `signed-out`, `signing-in`, `signed-in` or `error`. It stays `loading` until the client is
  ready (a kept session restored), and is `error` if it never gets ready.
- `[data-action="login"]`: the sign-in button (email). `[data-address]`: the signed-in EVM address.
- `button[data-call="<id>"]`: its `data-result` is `idle`, `running`, `signed`, `rejected` (code 4001) or `error`; on
  the last two `data-error-code` holds the code.
- `output[data-output-for="<id>"]`: the signature, or the error's message.

## The runner

`runner/`: the live smoke test's runner, its own Playwright project. A person starts it; it calls the real env.

```sh
HANA_LIVE_SMOKE_PUBLISHABLE_KEY=pk_test_… corepack pnpm --filter @hana-id/live-smoke smoke:live sandbox-dev [--force] [--check personal-sign] [--headless]
```

- Builds this page (through `vite.config.ts`) into a folder of the run's own under `dist/` and serves it on `localhost:5176` (127.0.0.1
  and ::1). Refuses to start (exit 3) when anything already answers there, such as this page's own `dev`.
- One kept browser profile per env and engine under `.secrets/<env>/live-smoke/profiles/` of the main checkout
  (0700, never a symlink, the current user's); `smoke:live <env> --reset-profiles` removes them after you type
  `reset`. Engines are a list in `runner/engines.ts` (`chromium` only for now).
- Signs in only when the page shows `signed-out`, through `signIn(page, ctx): Promise<SignInResult>`
  (`runner/signin-seam.ts`); the helper is `runner/signin/` (`index.ts` exports `signIn`: the email login into the env's test inbox, `docs/operations.md` "Live smoke test"). A `signed-out`
  must hold for 1.5 s first; sign-in is refused while `DEBUG`, `PWDEBUG`, `DEBUG_FILE` or `NODE_DEBUG` is set. Contexts never record video, HAR,
  traces or screencasts.
- Counts every request by host (`runner/ledger.ts`: no path, query, header or body), caps provider hosts per run
  (`runner/budget.json`), refuses to start within 20 minutes of its last start (one stamp per machine:
  `.secrets/<env>/live-smoke/last-run.json`; `--force` overrides), never retries a 429, 403 or limit error. Caps
  stop the next check or sign-in, not a request in flight.
- Writes `reports/<env>-<time>.md` and `.json` (gitignored) and prints one summary line. Exit codes: 0 passed, 1 ours,
  2 provider, harness, wallet or budget trouble, 3 didn't start (`runner/verdicts.ts` `EXIT`).
- Functions handed to the browser (`addInitScript`, `evaluate`, `waitForFunction`) live in `runner/in-page.ts` only, with
  no named function inside: `tsx` rewrites one so that it throws in the page (`runner/test/in-page.test.ts` checks).
- A check: `{ id, title, engines?, uses?(origins), run(ctx) }` (`runner/checks.ts`), registered in
  `runner/checks/index.ts`. The example is `runner/checks/personal-sign.ts`; the approval window checks (`window-reload`,
  `window-close`, `window-try-again`) are in `runner/checks/window-checks.ts`.

```sh
corepack pnpm --filter @hana-id/live-smoke test
corepack pnpm --filter @hana-id/live-smoke test:runner-e2e
```

The first runs the page's and the runner's unit tests, the second the runner on the local e2e stack with a fake sign-in.

## Refusals

It refuses to serve or build (`vite.config.ts`, `src/config.ts`) for an env that is not testnet `local*`/`sandbox*`,
without a `pk_test_` key, or when a call chain is missing from the manifest's `evm.preview.chains`. It has no wrangler
config, no Worker and no build or deploy script; `test/local-only.test.ts` fails if one appears.

```sh
corepack pnpm --filter @hana-id/live-smoke test
corepack pnpm --filter @hana-id/live-smoke typecheck
```
