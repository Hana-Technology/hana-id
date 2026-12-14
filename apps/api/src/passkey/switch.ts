// The `PASSKEYS` switch, in its own module, importing no code, so IssuerRpc (rpc/issuer.ts, read-only, D434) can
// read it without importing the passkey verifier and its chain reads (scripts/test/issuer-rpc-source.test.ts).
import type { Env } from '../env.ts';

/** `PASSKEYS`: only this value turns passkey sign-in on. */
export const PASSKEYS_ON = 'on';
export const passkeysOn = (env: Pick<Env, 'PASSKEYS'>): boolean => env.PASSKEYS === PASSKEYS_ON;
