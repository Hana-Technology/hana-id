// @vitest-environment happy-dom
// hana.solana.signTransaction's `sodaxData` (the M6 plan, section 2.5): a Sodax deposit's details, sent to the vault
// exactly as given and only when given, in the port's one spelling (`0x` and lowercase hex, at most 8 KiB); anything
// else is -32602 here, with nothing sent. The vault decides what they may travel beside.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SODAX_DATA_MAX_BYTES } from '@hana-id/core';
import { base58 } from '@scure/base';
import { HanaError } from '../../src/client/errors.ts';
import { EVM, LOGGED_IN, STELLAR, type Setup, setup } from './harness.ts';

const SOLANA = base58.encode(new Uint8Array(32).fill(7));
const SOLANA_IN: typeof LOGGED_IN = { ...LOGGED_IN, addresses: { stellar: STELLAR, evm: EVM, near: 'ab'.repeat(32), solana: SOLANA } };
const RESULT = { signature: base58.encode(new Uint8Array(64).fill(1)), signedTransaction: 'AQID' };
const MAX = `0x${'cd'.repeat(SODAX_DATA_MAX_BYTES)}` as const;

let s: Setup;
afterEach(() => {
  s?.client.destroy();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

async function ready(): Promise<Setup> {
  s = setup();
  await s.vault.connect(SOLANA_IN);
  s.vault.handle('solana_signTransaction', () => ({ result: RESULT }));
  return s;
}
const sent = () => s.vault.requests.filter((r) => r.method === 'solana_signTransaction');

describe('hana.solana.signTransaction({ sodaxData })', () => {
  it('sends the details exactly as given, on either network', async () => {
    await ready();
    for (const [network, sodaxData] of [['mainnet', '0xabcd'], ['mainnet', '0x'], ['mainnet', MAX], ['devnet', '0x00']] as const) {
      await expect(s.client.solana.signTransaction({ network, transaction: 'AQID', sodaxData })).resolves.toEqual(RESULT);
      expect(s.vault.last('solana_signTransaction').params).toStrictEqual({ network, transaction: 'AQID', sodaxData });
    }
  });

  it('without them (absent or undefined), the request has no such key: the same as before', async () => {
    await ready();
    await s.client.solana.signTransaction({ network: 'mainnet', transaction: 'AQID' });
    await s.client.solana.signTransaction({ network: 'mainnet', transaction: 'AQID', sodaxData: undefined });
    for (const r of sent()) {
      expect(r.params).toStrictEqual({ network: 'mainnet', transaction: 'AQID' });
      expect(Object.keys(r.params as object)).toEqual(['network', 'transaction']);
    }
    expect(sent()).toHaveLength(2);
  });

  it.each([
    ['one byte over 8 KiB', `${MAX}ab`],
    ['uppercase hex', '0xABCD'],
    ['mixed case', '0xAbcd'],
    ['an uppercase prefix', '0XABCD'],
    ['no prefix', 'abcd'],
    ['an empty string', ''],
    ['an odd length', '0xabc'],
    ['a non-hex letter', '0xzz'],
    ['a trailing newline', '0xab\n'],
    ['bytes', Uint8Array.of(0xab)],
    ['a number', 171],
    ['null', null],
  ])('refuses %s with -32602, sending nothing', async (_, sodaxData) => {
    await ready();
    const e = await s.client.solana.signTransaction({ network: 'mainnet', transaction: 'AQID', sodaxData } as never).then(
      () => null,
      (err: unknown) => err,
    );
    expect(e).toBeInstanceOf(HanaError);
    expect((e as HanaError).code).toBe(-32602);
    expect((e as HanaError).message).toBe(`sodaxData must be 0x and lowercase hex of at most ${SODAX_DATA_MAX_BYTES} bytes`);
    expect(sent()).toEqual([]);
  });

  it('passes the vault’s refusal on as it is (4100, data.reason)', async () => {
    await ready();
    s.vault.handle('solana_signTransaction', () => ({ error: { code: 4100, message: 'no', data: { reason: 'solana_other_program', chain: 'solana' } } }));
    const e = (await s.client.solana.signTransaction({ network: 'mainnet', transaction: 'AQID', sodaxData: '0xab' }).catch((err: unknown) => err)) as HanaError;
    expect(e.code).toBe(4100);
    expect(e.data).toMatchObject({ reason: 'solana_other_program', chain: 'solana' });
  });
});
