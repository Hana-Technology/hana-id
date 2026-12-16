// The API's Sui switch (Sui phase 1, as Solana's): `SUI_WALLETS` is `"on"` only where the env's manifest has its `sui`
// block (gen-wrangler `suiVars`; only a testnet `local*`/`sandbox*` env may have one). Off, the API takes no Sui at
// all: `GET /v1/app` doesn't list it in `walletChains`, `POST /v1/wallets/record` refuses a body with a Sui record (400
// `bad_request`, nothing written) and `POST /v1/login` refuses `exportChain: 'sui'`. So a client of its own can't put a
// Sui row in an env whose vault never derives one (whose unique index would then turn the honest vault's later record
// into a 409 once the switch goes on).
import type { Env } from '../env.ts';

export const SUI_WALLETS_ON = 'on';
export const suiWalletsOn = (env: Pick<Env, 'SUI_WALLETS'>): boolean => env.SUI_WALLETS === SUI_WALLETS_ON;
