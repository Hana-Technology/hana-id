// @vitest-environment happy-dom
// hana.sui and hana.addresses.sui (Sui phase 1): the address from the vault's addresses (absent where Sui is off),
// sui_signTransaction (bytes or base64 in, testnet only), the Sui export guard, and (phase 2a, D1112)
// signPersonalMessage (bytes or text in, Wallet Standard's { bytes, signature } out).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { base64Encode } from '@hana-id/core';
import { HanaError } from '../../src/client/errors.ts';
import { EVM, LOGGED_IN, STELLAR, type Setup, flush, setup } from './harness.ts';

const NEAR = 'ab'.repeat(32);
const SUI = `0x${'07'.repeat(32)}`;
const SUI_IN: typeof LOGGED_IN = { ...LOGGED_IN, addresses: { stellar: STELLAR, evm: EVM, near: NEAR, sui: SUI } };
const NEAR_IN: typeof LOGGED_IN = { ...LOGGED_IN, addresses: { stellar: STELLAR, evm: EVM, near: NEAR } };

let s: Setup;
afterEach(() => {
  s?.client.destroy();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

async function rejection(p: Promise<unknown>): Promise<HanaError> {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(HanaError);
  return e as HanaError;
}

describe('hana.addresses.sui and hana.sui.address', () => {
  it('come from the vault’s addresses', async () => {
    s = setup();
    await s.vault.connect(SUI_IN);
    expect(s.client.addresses).toEqual({ stellar: STELLAR, evm: EVM, near: NEAR, sui: SUI });
    expect(s.client.sui.address).toBe(SUI);
  });

  it('are absent where Sui is off, and Sui requests are refused before sending (4100)', async () => {
    s = setup();
    await s.vault.connect(NEAR_IN);
    expect(s.client.addresses).toEqual({ stellar: STELLAR, evm: EVM, near: NEAR });
    expect(s.client.sui.address).toBeNull();
    expect((await rejection(s.client.sui.signTransaction({ network: 'testnet', transaction: new Uint8Array(8) }))).code).toBe(4100);
    expect((await rejection(s.client.exportKey('sui'))).code).toBe(4100);
    expect(s.vault.requests.filter((r) => r.method.startsWith('sui_') || r.method === 'hana_export')).toEqual([]);
  });

  it('accountsChanged reports a change of the Sui address alone', async () => {
    s = setup();
    await s.vault.connect(SUI_IN);
    const seen: unknown[] = [];
    s.client.on('accountsChanged', (a) => seen.push(a));
    const other = `0x${'08'.repeat(32)}`;
    s.vault.emit('accountsChanged', { addresses: { stellar: STELLAR, evm: EVM, near: NEAR, sui: other } });
    await flush();
    expect(seen).toEqual([{ stellar: STELLAR, evm: EVM, near: NEAR, sui: other }]);
    expect(s.client.sui.address).toBe(other);
  });
});

describe('hana.sui.signTransaction', () => {
  it('sends base64 (from bytes or base64) and testnet', async () => {
    s = setup();
    await s.vault.connect(SUI_IN);
    const result = { bytes: 'AQID', signature: base64Encode(new Uint8Array(97)), digest: '11111111111111111111111111111111' };
    s.vault.handle('sui_signTransaction', () => ({ result }));
    await expect(s.client.sui.signTransaction({ network: 'testnet', transaction: Uint8Array.of(1, 2, 3) })).resolves.toEqual(result);
    expect(s.vault.last('sui_signTransaction').params).toEqual({ network: 'testnet', transaction: 'AQID' });
    await s.client.sui.signTransaction({ network: 'testnet', transaction: 'AQID' });
    expect(s.vault.last('sui_signTransaction').params).toEqual({ network: 'testnet', transaction: 'AQID' });
  });

  it('refuses bad shapes with -32602 before sending', async () => {
    s = setup();
    await s.vault.connect(SUI_IN);
    for (const p of [
      { network: 'mainnet', transaction: 'AQID' },
      { network: 'devnet', transaction: 'AQID' },
      { network: 'testnet', transaction: 'not base64!' },
      { network: 'testnet', transaction: 42 },
      { network: 'testnet', transaction: new Uint8Array(0) },
      { network: 'testnet', transaction: new Uint8Array(16 * 1024 + 1) },
      null,
    ]) {
      expect((await rejection(s.client.sui.signTransaction(p as never))).code).toBe(-32602);
    }
    expect(s.vault.requests.filter((r) => r.method === 'sui_signTransaction')).toEqual([]);
  });

  it('passes the vault’s refusal through (its reason intact)', async () => {
    s = setup();
    await s.vault.connect(SUI_IN);
    s.vault.handle('sui_signTransaction', () => ({ error: { code: 4100, message: 'no', data: { reason: 'sui_move_call', chain: 'sui' } } }));
    const e = await rejection(s.client.sui.signTransaction({ network: 'testnet', transaction: 'AQID' }));
    expect(e.code).toBe(4100);
    expect(e.data).toMatchObject({ reason: 'sui_move_call' });
  });

  it('exportKey("sui") is sent when the vault reported an address', async () => {
    s = setup();
    await s.vault.connect(SUI_IN);
    s.vault.handle('hana_export', () => ({ result: null }));
    await expect(s.client.exportKey('sui')).resolves.toBeNull();
    expect(s.vault.last('hana_export').params).toEqual({ chain: 'sui' });
  });
});

describe('hana.sui.signPersonalMessage', () => {
  const SIG = base64Encode(Uint8Array.from([0, ...new Uint8Array(64).fill(1), ...new Uint8Array(32).fill(2)]));
  const answerWith = () => s.vault.handle('sui_signPersonalMessage', () => ({ result: { address: SUI, signature: SIG } }));

  it('sends the bytes as base64, exactly; a string as its UTF-8 text (never base64); resolves Wallet Standard’s shape', async () => {
    s = setup();
    await s.vault.connect(SUI_IN);
    answerWith();
    const bytes = Uint8Array.of(0x48, 0x69);
    const r = await s.client.sui.signPersonalMessage({ message: bytes });
    expect(s.vault.last('sui_signPersonalMessage').params).toEqual({ message: 'SGk=' });
    expect(r).toEqual({ bytes: 'SGk=', signature: SIG });
    // `bytes` is what was sent: changing the input afterwards changes nothing.
    bytes[0] = 0;
    expect(r.bytes).toBe('SGk=');
    // A string is text, even one that reads as base64.
    const t = await s.client.sui.signPersonalMessage({ message: 'SGk=' });
    expect(s.vault.last('sui_signPersonalMessage').params).toEqual({ message: base64Encode(new TextEncoder().encode('SGk=')) });
    expect(t.bytes).toBe(base64Encode(new TextEncoder().encode('SGk=')));
    const u = await s.client.sui.signPersonalMessage({ message: 'Héllo வணக்கம்' });
    expect(u.bytes).toBe(base64Encode(new TextEncoder().encode('Héllo வணக்கம்')));
  });

  it('refuses bad shapes with -32602 and the developer words, before sending', async () => {
    s = setup();
    await s.vault.connect(SUI_IN);
    const cases: [unknown, string][] = [
      [null, 'signPersonalMessage takes { message }'],
      [{}, 'signPersonalMessage takes { message }'],
      ['Hello', 'signPersonalMessage takes { message }'],
      [{ message: 42 }, 'message must be bytes or text'],
      [{ message: ['h'] }, 'message must be bytes or text'],
      [{ message: 'bad \ud800 text' }, 'message must be bytes or text'],
      [{ message: '' }, 'message must be 1 to 65535 bytes'],
      [{ message: new Uint8Array(0) }, 'message must be 1 to 65535 bytes'],
      [{ message: new Uint8Array(65_536) }, 'message must be 1 to 65535 bytes'],
      [{ message: 'a'.repeat(65_536) }, 'message must be 1 to 65535 bytes'],
    ];
    for (const [p, words] of cases) {
      const e = await rejection(s.client.sui.signPersonalMessage(p as never));
      expect(e.code, words).toBe(-32602);
      expect(e.message).toBe(words);
    }
    expect(s.vault.requests.filter((r) => r.method === 'sui_signPersonalMessage')).toEqual([]);
    // 65,535 bytes are sent.
    answerWith();
    await expect(s.client.sui.signPersonalMessage({ message: new Uint8Array(65_535).fill(0x61) })).resolves.toMatchObject({ signature: SIG });
  });

  it('is refused where Sui is off (4100) before sending, and passes the vault’s refusal through with its reason', async () => {
    s = setup();
    await s.vault.connect(NEAR_IN);
    expect((await rejection(s.client.sui.signPersonalMessage({ message: 'Hello' }))).code).toBe(4100);
    expect(s.vault.requests.filter((r) => r.method === 'sui_signPersonalMessage')).toEqual([]);
    s.client.destroy();
    s = setup();
    await s.vault.connect(SUI_IN);
    s.vault.handle('sui_signPersonalMessage', () => ({ error: { code: 4100, message: 'Journear signs only readable text on Sui', data: { reason: 'sui_message_not_text', chain: 'sui' } } }));
    const e = await rejection(s.client.sui.signPersonalMessage({ message: 'Hello' }));
    expect(e.code).toBe(4100);
    expect(e.message).toBe('Journear signs only readable text on Sui');
    expect(e.data).toMatchObject({ reason: 'sui_message_not_text' });
  });
});
