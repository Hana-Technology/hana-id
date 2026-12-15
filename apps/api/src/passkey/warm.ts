// The first ES256 check an isolate makes costs 10 to 30 ms of CPU (noble builds its P-256 tables then), more than the
// Workers free plan's 10 ms a request; every later check costs well under 1 ms (docs/passkey-spec.md "To confirm" 25).
// So one known-answer check is made when the Worker starts, in global scope, which has its own budget (1 second) and
// is no request's (the Tech Lead, 2026-12-07, D972).
//
// - Only where passkey sign-in is on (`PASSKEYS = "on"`, read from the Worker's bindings at startup): an env with the
//   switch off (every env but sandbox-dev, whose manifest turns it on, D1068) pays nothing.
// - It can never take the Worker down: a wrong answer or a throw is noted and logged once, and the tables are then
//   built by the first real check, as they were before.
// - Nothing here is secret: the key is a throwaway test key (the secret bytes 01…20, in no wallet), the message a
//   fixed label.
import { verifyEs256 } from '@hana-id/core/passkey';
// The whole module, not the name `env`: a runtime stand-in without that export (the local Node stack, apps/e2e) must
// still load this file; there the switch reads as off.
import * as runtime from 'cloudflare:workers';
import { fromHex } from '../bytes.ts';
import { log } from '../log.ts';
import { PASSKEYS_ON } from './verify.ts';

const KEY = fromHex('02515c3d6eb9e396b904d3feca7f54fdcd0cc1e997bf375dca515ad0a6c3b4035f');
const MESSAGE = new TextEncoder().encode('hana-id/api/passkey-warm/v1');
const SIGNATURE = fromHex('1c95710cb07a7fe3e24b455c1c1707923cc3b2ada1857302e89ac9641641b2ea5abe1f5b3c7ede8c7a8c5b169506c31496a0e954a3b650e567033426f6f7307f');

/** `off`: passkeys are off, nothing was run. `warm`: the check passed. `failed`: it did not (the first real check builds the tables). */
export type PasskeyWarmState = 'off' | 'warm' | 'failed';

/** The known-answer check itself: true only for the right answer; never throws. */
export function passkeyKnownAnswer(verify: typeof verifyEs256 = verifyEs256): boolean {
  try {
    // A wrong signature must also be refused: a verifier that says yes to everything is not warm, it is broken.
    const wrong = Uint8Array.from(SIGNATURE);
    wrong[40] = wrong[40]! ^ 1;
    return verify(KEY, MESSAGE, SIGNATURE) === true && verify(KEY, MESSAGE, wrong) === false;
  } catch {
    return false;
  }
}

/** Runs the check when `passkeys` is the switch's "on"; logs once when it fails. Never throws. */
export function warmPasskeyVerifier(passkeys: string | undefined, verify: typeof verifyEs256 = verifyEs256): PasskeyWarmState {
  if (passkeys !== PASSKEYS_ON) return 'off';
  if (passkeyKnownAnswer(verify)) return 'warm';
  try {
    log({ event: 'passkey_warm_failed', endpoint: '/v1/login' }, 'error');
  } catch {
    // Logging must not take the Worker down either.
  }
  return 'failed';
}

const startupSwitch = (): string | undefined => {
  try {
    return (runtime as { env?: { PASSKEYS?: string } }).env?.PASSKEYS;
  } catch {
    return undefined;
  }
};

/** What happened at this isolate's start. */
export const PASSKEY_WARM: PasskeyWarmState = warmPasskeyVerifier(startupSwitch());
