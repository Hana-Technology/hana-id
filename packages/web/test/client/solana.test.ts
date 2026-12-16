// @vitest-environment happy-dom
// hana.solana and hana.addresses.solana (Solana phase 1): the address from the vault's addresses (absent where Solana
// is off), solana_signTransaction (bytes or base64 in, devnet only), and the Solana export guard.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { base64Encode } from '@hana-id/core';
import { base58 } from '@scure/base';
import { HanaError } from '../../src/client/errors.ts';
import { EVM, LOGGED_IN, STELLAR, type Setup, flush, setup } from './harness.ts';

const NEAR = 'ab'.repeat(32);
const SOLANA_KEY = new Uint8Array(32).fill(7);
const SOLANA = base58.encode(SOLANA_KEY);
const SOLANA_IN: typeof LOGGED_IN = { ...LOGGED_IN, addresses: { stellar: STELLAR, evm: EVM, near: NEAR, solana: SOLANA } };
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

describe('hana.addresses.solana and hana.solana.address', () => {
  it('come from the vault’s addresses; publicKey is the address’s 32 bytes', async () => {
    s = setup();
    await s.vault.connect(SOLANA_IN);
    expect(s.client.addresses).toEqual({ stellar: STELLAR, evm: EVM, near: NEAR, solana: SOLANA });
    expect(s.client.solana.address).toBe(SOLANA);
    expect(s.client.solana.publicKey).toEqual(SOLANA_KEY);
  });

  it('are absent where Solana is off, and Solana requests are refused before sending (4100)', async () => {
    s = setup();
    await s.vault.connect(NEAR_IN);
    expect(s.client.addresses).toEqual({ stellar: STELLAR, evm: EVM, near: NEAR });
    expect(s.client.solana.address).toBeNull();
    expect(s.client.solana.publicKey).toBeNull();
    expect((await rejection(s.client.solana.signTransaction({ network: 'devnet', transaction: new Uint8Array(8) }))).code).toBe(4100);
    expect((await rejection(s.client.exportKey('solana'))).code).toBe(4100);
    expect(s.vault.requests.filter((r) => r.method.startsWith('solana_') || r.method === 'hana_export')).toEqual([]);
  });

  it('accountsChanged reports a change of the Solana address alone', async () => {
    s = setup();
    await s.vault.connect(SOLANA_IN);
    const seen: unknown[] = [];
    s.client.on('accountsChanged', (a) => seen.push(a));
    const other = base58.encode(new Uint8Array(32).fill(8));
    s.vault.emit('accountsChanged', { addresses: { stellar: STELLAR, evm: EVM, near: NEAR, solana: other } });
    await flush();
    expect(seen).toEqual([{ stellar: STELLAR, evm: EVM, near: NEAR, solana: other }]);
    expect(s.client.solana.address).toBe(other);
  });
});

describe('hana.solana.signTransaction', () => {
  it('sends base64 (from bytes or base64) and devnet', async () => {
    s = setup();
    await s.vault.connect(SOLANA_IN);
    const result = { signature: base58.encode(new Uint8Array(64).fill(1)), signedTransaction: base64Encode(new Uint8Array(80)) };
    s.vault.handle('solana_signTransaction', () => ({ result }));
    await expect(s.client.solana.signTransaction({ network: 'devnet', transaction: Uint8Array.of(1, 2, 3) })).resolves.toEqual(result);
    expect(s.vault.last('solana_signTransaction').params).toEqual({ network: 'devnet', transaction: 'AQID' });
    await s.client.solana.signTransaction({ network: 'devnet', transaction: 'AQID' });
    expect(s.vault.last('solana_signTransaction').params).toEqual({ network: 'devnet', transaction: 'AQID' });
  });

  it('refuses bad shapes with -32602 before sending', async () => {
    s = setup();
    await s.vault.connect(SOLANA_IN);
    for (const p of [
      { network: 'mainnet-beta', transaction: 'AQID' },
      { network: 'testnet', transaction: 'AQID' },
      { network: 'devnet', transaction: 'not base64!' },
      { network: 'devnet', transaction: 42 },
      { network: 'devnet', transaction: new Uint8Array(0) },
      { network: 'devnet', transaction: new Uint8Array(1233) },
      null,
    ]) {
      expect((await rejection(s.client.solana.signTransaction(p as never))).code).toBe(-32602);
    }
    expect(s.vault.requests.filter((r) => r.method === 'solana_signTransaction')).toEqual([]);
  });

  it('passes the vault’s refusal through (its reason intact)', async () => {
    s = setup();
    await s.vault.connect(SOLANA_IN);
    s.vault.handle('solana_signTransaction', () => ({ error: { code: 4100, message: 'no', data: { reason: 'solana_other_program', chain: 'solana' } } }));
    const e = await rejection(s.client.solana.signTransaction({ network: 'devnet', transaction: 'AQID' }));
    expect(e.code).toBe(4100);
    expect(e.data).toMatchObject({ reason: 'solana_other_program' });
  });

  it('exportKey("solana") is sent when the vault reported an address', async () => {
    s = setup();
    await s.vault.connect(SOLANA_IN);
    s.vault.handle('hana_export', () => ({ result: null }));
    await expect(s.client.exportKey('solana')).resolves.toBeNull();
    expect(s.vault.last('hana_export').params).toEqual({ chain: 'solana' });
  });
});
