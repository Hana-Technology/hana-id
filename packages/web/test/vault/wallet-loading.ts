// A page whose sign-in is loading the wallet, for the tests of the approval window opened meanwhile (D1245).
import { identityKey } from '@hana-id/core';
import { expect } from 'vitest';
import type { HanaEnv } from '../../src/hana-env.ts';
import { Browser, type EmailIssuer, type Google, SCOPE, SUB, type Tab, apiError, enableEmail, popupHello, readyTab, tokenClaims } from './harness.ts';

/** A page whose wallet is loading: POST /v1/login is held until `ready` (or `fail`). */
export async function walletLoading({ g, issuer, tabs }: { g: Google; issuer: EmailIssuer; tabs: Tab[] }, env: HanaEnv) {
  const b = new Browser();
  enableEmail(b.backend, issuer);
  b.backend.opened.add(Buffer.from(identityKey(SCOPE, 'google', SUB)).toString('hex'));
  let open!: (r: Response | undefined) => void;
  const gate = new Promise<Response | undefined>((r) => (open = r));
  let seen!: () => void;
  const asked = new Promise<void>((r) => (seen = r));
  b.backend.overrides.set('/v1/login', () => {
    seen();
    return gate;
  });
  const t = await readyTab(b, { googleJwk: g.jwk, env, sdk: '0.10.2', options: { popupWatch: { pollMs: 5, graceMs: 20 } } });
  tabs.push(t);
  const pending = t.request('hana_login', { method: 'google' });
  pending.catch(() => undefined);
  const run = await popupHello(t);
  const token = await g.token(tokenClaims(run.params, {}, b.timers.now));
  await b.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: token, accessToken: 'ya29.test' } as never);
  await asked;
  return {
    t,
    pending,
    ready: async () => {
      open(undefined);
      expect((await pending).error).toBeUndefined();
    },
    fail: async () => {
      open(apiError(500, 'internal'));
      expect((await pending).error).toBeDefined();
    },
  };
}
