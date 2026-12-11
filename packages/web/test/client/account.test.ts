// @vitest-environment happy-dom
// hana.account() (SDK 0.8.0, passkey piece 6-3): the wallet's sign-in methods, and `passkeyRemoval` for a wallet made
// with a passkey. The vault sends the key only to an SDK that takes it; this SDK always answers with it (null when the
// vault sent none), and refuses an answer whose removal has another shape (the port's own check).
import { afterEach, describe, expect, it } from 'vitest';
import { HanaError } from '../../src/client/errors.ts';
import { LOGGED_IN, type Setup, flush, setup } from './harness.ts';

let s: Setup;
afterEach(() => s?.client.destroy());

const methods = [
  { provider: 'passkey', status: 'active', effectiveAtMs: null, root: true },
  { provider: 'email', status: 'active', effectiveAtMs: 1_800_000_000_000, root: false },
];
const removal = { effectiveAtMs: 1_900_000_000_000, requestedByKind: 'email', inForce: false, final: false };

async function answer(result: unknown): Promise<unknown> {
  s = setup();
  s.vault.handle('hana_account', () => ({ result }));
  await s.vault.connect(LOGGED_IN);
  const p = s.client.account();
  await flush();
  return p;
}

describe('hana.account()', () => {
  it('a waiting removal of the passkey the wallet was made with, as the vault read it', async () => {
    await expect(answer({ methods, passkeyRemoval: removal })).resolves.toEqual({ methods, passkeyRemoval: removal });
  });

  it('in force, and recorded on chain (final)', async () => {
    const done = { ...removal, inForce: true, final: true, requestedByKind: 'passkey' };
    await expect(answer({ methods, passkeyRemoval: done })).resolves.toEqual({ methods, passkeyRemoval: done });
  });

  it('none: null, whether the vault said null or said nothing (an answer without the key)', async () => {
    const google = [{ provider: 'google', status: 'active', effectiveAtMs: null, root: true }];
    await expect(answer({ methods: google, passkeyRemoval: null })).resolves.toEqual({ methods: google, passkeyRemoval: null });
    s.client.destroy();
    await expect(answer({ methods: google })).resolves.toEqual({ methods: google, passkeyRemoval: null });
  });

  it('the asker no longer in the wallet: requestedByKind null', async () => {
    const gone = { ...removal, requestedByKind: null };
    await expect(answer({ methods, passkeyRemoval: gone })).resolves.toEqual({ methods, passkeyRemoval: gone });
  });

  it('refuses a removal of another shape (a recorded one not in force, an identifier, an unknown kind)', async () => {
    for (const bad of [{ ...removal, final: true }, { ...removal, requestedBy: 'ab'.repeat(32) }, { ...removal, requestedByKind: 'apple' }]) {
      const e = await (answer({ methods, passkeyRemoval: bad }) as Promise<unknown>).then(
        () => null,
        (x: unknown) => x,
      );
      expect(e, JSON.stringify(bad)).toBeInstanceOf(HanaError);
      s.client.destroy();
    }
  });
});
