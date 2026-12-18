// @vitest-environment happy-dom
// hana.solana and hana.addresses.solana (Solana phase 1): the address from the vault's addresses (absent where Solana
// is off), solana_signTransaction (bytes or base64 in, devnet only), the Solana export guard, and tokenSend.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SOLANA_TOKEN_REFUSALS, base64Encode, buildSolanaTokenSend, decodeSolanaTransaction, encodeSolanaTokenSend, solanaTransaction } from '@hana-id/core';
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

  // The staff mainnet demo: the SDK passes mainnet on as it is and is never the gate; the vault decides, and refuses
  // every app outside the demo (mainnet_not_allowed) before any window.
  it('sends mainnet as it is, for any app, and passes the vault’s mainnet_not_allowed through', async () => {
    for (const publishableKey of ['pk_test_1111111111111111111111', 'pk_live_1111111111111111111111']) {
      s = setup({ config: { publishableKey } });
      await s.vault.connect(SOLANA_IN);
      s.vault.handle('solana_signTransaction', () => ({ error: { code: 4100, message: 'no', data: { reason: 'mainnet_not_allowed', chain: 'solana' } } }));
      const e = await rejection(s.client.solana.signTransaction({ network: 'mainnet', transaction: Uint8Array.of(1, 2, 3) }));
      expect(e.code).toBe(4100);
      expect(e.data).toMatchObject({ reason: 'mainnet_not_allowed' });
      expect(s.vault.last('solana_signTransaction').params).toEqual({ network: 'mainnet', transaction: 'AQID' });
      s.client.destroy();
    }
    s = setup();
    await s.vault.connect(SOLANA_IN);
    const result = { signature: base58.encode(new Uint8Array(64).fill(1)), signedTransaction: base64Encode(new Uint8Array(80)) };
    s.vault.handle('solana_signTransaction', () => ({ result }));
    await expect(s.client.solana.signTransaction({ network: 'mainnet', transaction: 'AQID' })).resolves.toEqual(result);
  });

  it('refuses bad shapes with -32602 before sending', async () => {
    s = setup();
    await s.vault.connect(SOLANA_IN);
    for (const p of [
      { network: 'mainnet-beta', transaction: 'AQID' },
      { network: 'testnet', transaction: 'AQID' },
      { transaction: 'AQID' },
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

// Solana phase 3c (D1113 point 9): hana.solana.tokenSend builds the one token-send shape the vault signs, for this
// user, synchronously and without a request; the core builder's own tests check its bytes against @solana/web3.js and
// @solana/spl-token.
describe('hana.solana.tokenSend', () => {
  const USDC = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';
  const TO = base58.encode(new Uint8Array(32).fill(9));
  const BLOCKHASH = base58.encode(new Uint8Array(32).fill(3));
  const args = (o: Record<string, unknown> = {}) => ({ mint: USDC, to: TO, amount: 25_000_000n, decimals: 6, recentBlockhash: BLOCKHASH, ...o }) as never;

  function thrown(run: () => unknown): HanaError {
    let e: unknown = null;
    try {
      run();
    } catch (err) {
      e = err;
    }
    expect(e).toBeInstanceOf(HanaError);
    return e as HanaError;
  }

  // D1184: an optional network, devnet by default; mainnet checks mainnet's listed tokens and rule. The SDK decides
  // nothing about who may sign on mainnet: the vault does (a non-demo app's request is mainnet_not_allowed there).
  describe('network', () => {
    const MAINNET_USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

    it('defaults to devnet: the same bytes as before, with or without `network: \'devnet\'`', async () => {
      s = setup();
      await s.vault.connect(SOLANA_IN);
      const tx = s.client.solana.tokenSend(args());
      const built = buildSolanaTokenSend({ from: SOLANA, to: TO, mint: USDC, amount: 25_000_000n, decimals: 6, recentBlockhash: BLOCKHASH }, 'devnet');
      expect(built.ok && built.transaction).toEqual(tx);
      expect(s.client.solana.tokenSend(args({ network: 'devnet' }))).toEqual(tx);
    });

    it('mainnet: mainnet’s USDC, accepted by mainnet’s rule; each network’s USDC refused on the other', async () => {
      s = setup();
      await s.vault.connect(SOLANA_IN);
      const tx = s.client.solana.tokenSend(args({ mint: MAINNET_USDC, network: 'mainnet' }));
      expect(solanaTransaction(decodeSolanaTransaction(tx).message, SOLANA, 'mainnet')).toMatchObject({ ok: true, send: 'token', tokenSend: { mint: MAINNET_USDC, amount: 25_000_000n } });
      const built = buildSolanaTokenSend({ from: SOLANA, to: TO, mint: MAINNET_USDC, amount: 25_000_000n, decimals: 6, recentBlockhash: BLOCKHASH }, 'mainnet');
      expect(built.ok && built.transaction).toEqual(tx);
      expect(thrown(() => s.client.solana.tokenSend(args({ mint: MAINNET_USDC }))).data).toMatchObject({ reason: 'solana_other_network' });
      expect(thrown(() => s.client.solana.tokenSend(args({ network: 'mainnet' }))).data).toMatchObject({ reason: 'solana_other_network' });
    });

    it('another network: -32602', async () => {
      s = setup();
      await s.vault.connect(SOLANA_IN);
      for (const network of ['testnet', 'mainnet-beta', 1, null]) {
        const e = thrown(() => s.client.solana.tokenSend(args({ network })));
        expect([e.code, e.message]).toEqual([-32602, "network must be 'devnet' or 'mainnet'"]);
      }
    });

    it('a mainnet token send from an app outside the demo: the vault’s mainnet_not_allowed passed through', async () => {
      s = setup({ config: { publishableKey: 'pk_live_1111111111111111111111' } });
      await s.vault.connect(SOLANA_IN);
      s.vault.handle('solana_signTransaction', () => ({ error: { code: 4100, message: 'no', data: { reason: 'mainnet_not_allowed', chain: 'solana' } } }));
      const tx = s.client.solana.tokenSend(args({ mint: MAINNET_USDC, network: 'mainnet' }));
      const e = await rejection(s.client.solana.signTransaction({ network: 'mainnet', transaction: tx }));
      expect(e.data).toMatchObject({ reason: 'mainnet_not_allowed' });
    });
  });

  it('returns an unsigned transaction from this user that the vault’s rule accepts as exactly that send, sending nothing', async () => {
    s = setup();
    await s.vault.connect(SOLANA_IN);
    const before = s.vault.requests.length;
    const tx = s.client.solana.tokenSend(args());
    expect(tx).toBeInstanceOf(Uint8Array);
    const checked = solanaTransaction(decodeSolanaTransaction(tx).message, SOLANA, 'devnet');
    expect(checked).toMatchObject({ ok: true, send: 'token', tokenSend: { from: SOLANA, to: TO, mint: USDC, amount: 25_000_000n, decimals: 6, open: 'create_idempotent', recentBlockhash: BLOCKHASH } });
    const input = { from: SOLANA, to: TO, mint: USDC, amount: 25_000_000n, decimals: 6, recentBlockhash: BLOCKHASH };
    expect(buildSolanaTokenSend(input, 'devnet')).toMatchObject({ ok: true, transaction: tx });
    expect(tx).toEqual(encodeSolanaTokenSend(input));
    expect(s.vault.requests.length).toBe(before);
  });

  it('takes the amount as a bigint, a safe integer or a string of digits, the same bytes each way', async () => {
    s = setup();
    await s.vault.connect(SOLANA_IN);
    const a = s.client.solana.tokenSend(args({ amount: 1_500_000n }));
    expect(s.client.solana.tokenSend(args({ amount: 1_500_000 }))).toEqual(a);
    expect(s.client.solana.tokenSend(args({ amount: '1500000' }))).toEqual(a);
    expect(s.client.solana.tokenSend(args({ amount: '18446744073709551615' }))).toBeInstanceOf(Uint8Array);
  });

  it('its output goes straight into signTransaction (as base64)', async () => {
    s = setup();
    await s.vault.connect(SOLANA_IN);
    s.vault.handle('solana_signTransaction', () => ({ result: { signature: base58.encode(new Uint8Array(64).fill(1)), signedTransaction: 'AQID' } }));
    const tx = s.client.solana.tokenSend(args());
    await s.client.solana.signTransaction({ network: 'devnet', transaction: tx });
    expect(s.vault.last('solana_signTransaction').params).toEqual({ network: 'devnet', transaction: base64Encode(tx) });
  });

  it('refuses arguments of the wrong form with -32602, in the approved words', async () => {
    s = setup();
    await s.vault.connect(SOLANA_IN);
    const shape = 'tokenSend takes { mint, to, amount, decimals, recentBlockhash }';
    const amount = 'amount must be a whole number of units above 0';
    const decimals = 'decimals must be 0 to 255';
    const cases: [unknown, string][] = [
      [null, shape],
      ['x', shape],
      [args({ mint: undefined }), shape],
      [args({ to: 42 }), shape],
      [args({ to: 'not an address' }), shape],
      [args({ recentBlockhash: '0x00' }), shape],
      [args({ amount: 0n }), amount],
      [args({ amount: -1 }), amount],
      [args({ amount: 1.5 }), amount],
      [args({ amount: '1.5' }), amount],
      [args({ amount: '1e6' }), amount],
      [args({ amount: '' }), amount],
      [args({ amount: Number.MAX_SAFE_INTEGER + 1 }), amount],
      [args({ amount: '18446744073709551616' }), amount],
      [args({ amount: undefined }), amount],
      [args({ decimals: -1 }), decimals],
      [args({ decimals: 256 }), decimals],
      [args({ decimals: 6.5 }), decimals],
      [args({ decimals: '6' }), decimals],
    ];
    for (const [p, message] of cases) {
      const e = thrown(() => s.client.solana.tokenSend(p as never));
      expect([e.code, e.message]).toEqual([-32602, message]);
    }
  });

  it('refuses what the vault would refuse with 4100, its reason and words', async () => {
    s = setup();
    await s.vault.connect(SOLANA_IN);
    const cases: [Record<string, unknown>, keyof typeof SOLANA_TOKEN_REFUSALS][] = [
      [{ to: SOLANA }, 'solana_token_send_to_self'],
      [{ decimals: 9 }, 'solana_token_wrong_decimals'],
      [{ to: USDC }, 'solana_token_bad_recipient'],
      [{ mint: 'So11111111111111111111111111111111111111112', decimals: 9 }, 'solana_token_wrapped_sol'],
    ];
    for (const [o, reason] of cases) {
      const e = thrown(() => s.client.solana.tokenSend(args(o)));
      expect([e.code, e.message, e.data]).toEqual([4100, SOLANA_TOKEN_REFUSALS[reason], { reason, chain: 'solana' }]);
    }
  });

  it('is 4100 while logged out or where Solana is off', async () => {
    s = setup();
    expect(thrown(() => s.client.solana.tokenSend(args())).code).toBe(4100);
    await s.vault.connect(NEAR_IN);
    expect(thrown(() => s.client.solana.tokenSend(args())).code).toBe(4100);
  });
});

describe('hana.solana.signMessage', () => {
  const SIG = new Uint8Array(64).fill(1);
  const answerWith = () => s.vault.handle('solana_signMessage', () => ({ result: { address: SOLANA, signature: base58.encode(SIG) } }));

  it('sends the bytes as base64, exactly; text as its UTF-8; resolves Wallet Standard’s shape as bytes', async () => {
    s = setup();
    await s.vault.connect(SOLANA_IN);
    answerWith();
    const bytes = Uint8Array.of(0x48, 0x69);
    const r = await s.client.solana.signMessage({ message: bytes });
    expect(s.vault.last('solana_signMessage').params).toEqual({ message: 'SGk=' });
    expect(r).toEqual({ signature: SIG, signedMessage: bytes, publicKey: SOLANA_KEY });
    // signedMessage is a copy of what was sent: changing the input afterwards changes nothing.
    bytes[0] = 0;
    expect(r.signedMessage).toEqual(Uint8Array.of(0x48, 0x69));
    const t = await s.client.solana.signMessage({ message: 'Héllo' });
    expect(s.vault.last('solana_signMessage').params).toEqual({ message: base64Encode(new TextEncoder().encode('Héllo')) });
    expect(t.signedMessage).toEqual(new TextEncoder().encode('Héllo'));
  });

  it('refuses bad shapes with -32602 and the developer words, before sending', async () => {
    s = setup();
    await s.vault.connect(SOLANA_IN);
    const cases: [unknown, string][] = [
      [null, 'signMessage takes { message }'],
      [{}, 'signMessage takes { message }'],
      [{ message: 42 }, 'message must be bytes or text'],
      [{ message: ['h'] }, 'message must be bytes or text'],
      [{ message: 'bad \ud800 text' }, 'message must be bytes or text'],
      [{ message: '' }, 'message must be 1 to 65535 bytes'],
      [{ message: new Uint8Array(0) }, 'message must be 1 to 65535 bytes'],
      [{ message: new Uint8Array(65_536) }, 'message must be 1 to 65535 bytes'],
      [{ message: 'a'.repeat(65_536) }, 'message must be 1 to 65535 bytes'],
    ];
    for (const [p, words] of cases) {
      const e = await rejection(s.client.solana.signMessage(p as never));
      expect(e.code, words).toBe(-32602);
      expect(e.message).toBe(words);
    }
    expect(s.vault.requests.filter((r) => r.method === 'solana_signMessage')).toEqual([]);
    // 65,535 bytes are sent.
    answerWith();
    await expect(s.client.solana.signMessage({ message: new Uint8Array(65_535).fill(0x61) })).resolves.toMatchObject({ publicKey: SOLANA_KEY });
  });

  it('is refused where Solana is off (4100), and passes the vault’s refusal through with its reason', async () => {
    s = setup();
    await s.vault.connect(NEAR_IN);
    expect((await rejection(s.client.solana.signMessage({ message: 'Hello' }))).code).toBe(4100);
    expect(() => s.client.solana.offchainMessage('Hello')).toThrow(HanaError);
    s.client.destroy();
    s = setup();
    await s.vault.connect(SOLANA_IN);
    s.vault.handle('solana_signMessage', () => ({ error: { code: 4100, message: 'no', data: { reason: 'solana_message_could_be_transaction', chain: 'solana' } } }));
    const e = await rejection(s.client.solana.signMessage({ message: 'Hello' }));
    expect(e.code).toBe(4100);
    expect(e.data).toMatchObject({ reason: 'solana_message_could_be_transaction' });
  });

  it('offchainMessage builds the version 1 off-chain message for this address alone', async () => {
    s = setup();
    await s.vault.connect(SOLANA_IN);
    const bytes = s.client.solana.offchainMessage('Approve login');
    expect(Array.from(bytes)).toEqual([0xff, ...new TextEncoder().encode('solana offchain'), 1, 1, ...SOLANA_KEY, ...new TextEncoder().encode('Approve login')]);
    for (const [text, words] of [
      ['', 'message must be 1 to 65535 bytes'],
      [42, 'message must be bytes or text'],
      ['bad \ud800', 'message must be bytes or text'],
      ['a'.repeat(65_500), 'message must be 1 to 65535 bytes'],
    ] as const) {
      let e: unknown = null;
      try {
        s.client.solana.offchainMessage(text as never);
      } catch (err) {
        e = err;
      }
      expect(e, String(text).slice(0, 10)).toBeInstanceOf(HanaError);
      expect((e as HanaError).message).toBe(words);
    }
  });
});
