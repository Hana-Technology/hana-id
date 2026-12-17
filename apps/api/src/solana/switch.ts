// The API's Solana switch (D1099, PR 454 review): `SOLANA_WALLETS` is `"on"` only where the env's manifest has its
// `solana` block (gen-wrangler `solanaVars`; only a testnet `local*`/`sandbox*` env may have one). Off, the API takes no
// Solana at all: `GET /v1/app` doesn't list it in `walletChains`, `POST /v1/wallets/record` refuses a body with a
// Solana record (400 `bad_request`, nothing written) and `POST /v1/login` refuses `exportChain: 'solana'`. So a client
// of its own can't put a Solana row in an env whose vault never derives one (whose unique index would then turn the
// honest vault's later record into a 409 once the switch goes on).
import type { Env } from '../env.ts';
import { suiWalletsOn } from '../sui/switch.ts';

export const SOLANA_WALLETS_ON = 'on';
export const solanaWalletsOn = (env: Pick<Env, 'SOLANA_WALLETS'>): boolean => env.SOLANA_WALLETS === SOLANA_WALLETS_ON;

/**
 * `GET /v1/app`'s `walletChains` (D755, D1099): the chains this API takes in the record and in `exportChain`; `solana`
 * and `sui` each only with its own switch (sui/switch.ts).
 */
export const walletChains = (env: Pick<Env, 'SOLANA_WALLETS' | 'SUI_WALLETS'>): readonly string[] => ['stellar', 'evm', 'near', ...(solanaWalletsOn(env) ? ['solana'] : []), ...(suiWalletsOn(env) ? ['sui'] : [])];
