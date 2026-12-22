// @vitest-environment happy-dom
// hana.sui and hana.addresses.sui (Sui phase 1): the address from the vault's addresses (absent where Sui is off),
// sui_signTransaction (bytes or base64 in, testnet only), the Sui export guard, and (phase 2a, D1112)
// signPersonalMessage (bytes or text in, Wallet Standard's { bytes, signature } out), and (phase 3c) tokenSend.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SUI_TRANSACTION_REFUSALS, base64Encode, buildSuiTokenSend, decodeSuiTransactionData, encodeSuiTokenSend, suiAddress, suiTransaction } from '@hana-id/core';
import { base58 } from '@scure/base';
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

describe('hana.sui.publicKey', () => {
  const KEY = Uint8Array.from({ length: 32 }, (_, i) => 100 + i);
  const KEYED = suiAddress(KEY);
  const KEYED_IN: typeof LOGGED_IN = { ...LOGGED_IN, addresses: { stellar: STELLAR, evm: EVM, near: NEAR, sui: KEYED, suiPublicKey: base64Encode(KEY) } as typeof LOGGED_IN.addresses };

  it('is the key the vault reports beside the address (a copy each read), and stays out of hana.addresses and accountsChanged', async () => {
    s = setup();
    const seen: unknown[] = [];
    s.client.on('accountsChanged', (a) => seen.push(a));
    await s.vault.connect(KEYED_IN);
    expect(s.client.sui.publicKey).toEqual(KEY);
    expect(s.client.sui.publicKey).not.toBe(s.client.sui.publicKey);
    s.client.sui.publicKey?.fill(0);
    expect(s.client.sui.publicKey).toEqual(KEY);
    expect(suiAddress(s.client.sui.publicKey as Uint8Array)).toBe(s.client.sui.address);
    expect(s.client.addresses).toEqual({ stellar: STELLAR, evm: EVM, near: NEAR, sui: KEYED });
    expect(seen).toEqual([{ stellar: STELLAR, evm: EVM, near: NEAR, sui: KEYED }]);
  });

  it('is null from a vault that reports no key, where Sui is off, and after sign-out', async () => {
    s = setup();
    await s.vault.connect(SUI_IN);
    expect(s.client.sui.address).toBe(SUI);
    expect(s.client.sui.publicKey).toBeNull();
    s.client.destroy();
    s = setup();
    await s.vault.connect(NEAR_IN);
    expect(s.client.sui.publicKey).toBeNull();
    s.client.destroy();
    s = setup();
    await s.vault.connect(KEYED_IN);
    expect(s.client.sui.publicKey).toEqual(KEY);
    s.vault.emit('accountsChanged', { addresses: null });
    await flush();
    expect(s.client.sui.address).toBeNull();
    expect(s.client.sui.publicKey).toBeNull();
  });

  it('follows another user’s address, and a key that isn’t the address’s is never taken (the vault’s message is dropped)', async () => {
    s = setup();
    await s.vault.connect(KEYED_IN);
    const other = Uint8Array.from({ length: 32 }, (_, i) => 200 + i);
    s.vault.emit('accountsChanged', { addresses: { stellar: STELLAR, evm: EVM, near: NEAR, sui: suiAddress(other), suiPublicKey: base64Encode(other) } });
    await flush();
    expect(s.client.sui.publicKey).toEqual(other);
    s.vault.emit('accountsChanged', { addresses: { stellar: STELLAR, evm: EVM, near: NEAR, sui: KEYED, suiPublicKey: base64Encode(other) } });
    await flush();
    expect(s.client.sui.address).toBe(suiAddress(other));
    expect(s.client.sui.publicKey).toEqual(other);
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

  // The staff mainnet demo: the SDK passes mainnet on as it is and is never the gate; the vault decides, and refuses
  // every app outside the demo (mainnet_not_allowed) before any window.
  it('sends mainnet as it is, for any app, and passes the vault’s mainnet_not_allowed through', async () => {
    for (const publishableKey of ['pk_test_1111111111111111111111', 'pk_live_1111111111111111111111']) {
      s = setup({ config: { publishableKey } });
      await s.vault.connect(SUI_IN);
      s.vault.handle('sui_signTransaction', () => ({ error: { code: 4100, message: 'no', data: { reason: 'mainnet_not_allowed', chain: 'sui' } } }));
      const e = await rejection(s.client.sui.signTransaction({ network: 'mainnet', transaction: Uint8Array.of(1, 2, 3) }));
      expect(e.code).toBe(4100);
      expect(e.data).toMatchObject({ reason: 'mainnet_not_allowed' });
      expect(s.vault.last('sui_signTransaction').params).toEqual({ network: 'mainnet', transaction: 'AQID' });
      s.client.destroy();
    }
  });

  it('refuses bad shapes with -32602 before sending', async () => {
    s = setup();
    await s.vault.connect(SUI_IN);
    for (const p of [
      { network: 'Mainnet', transaction: 'AQID' },
      { network: 'devnet', transaction: 'AQID' },
      { transaction: 'AQID' },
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

// Sui phase 3c: hana.sui.tokenSend builds the one token-send shape the vault signs, for this user, synchronously and
// without a request; the core builder's own tests check its bytes against @mysten/sui's Transaction.
describe('hana.sui.tokenSend', () => {
  const USDC = '0xa1ec7fc00a6f40db9693ad1415d0c193ad3906494428cf252621037bd7117e29::usdc::USDC';
  const TO = `0x${'09'.repeat(32)}`;
  const ref = (seed: number, version: bigint | number | string = 5) => ({ objectId: `0x${seed.toString(16).padStart(2, '0').repeat(32)}`, version, digest: base58.encode(new Uint8Array(32).fill(seed)) });
  const COIN = ref(0x21);
  const GAS = ref(0x11);
  const args = (o: Record<string, unknown> = {}) => ({ coinType: USDC, to: TO, amount: 25_000_000n, coins: [COIN], gasPrice: 1000, gasBudget: '5000000', gasPayment: [GAS], ...o }) as never;
  const core = (o: Record<string, unknown> = {}) => ({
    from: SUI,
    coinType: USDC,
    to: TO,
    amount: 25_000_000n,
    coins: [{ ...COIN, version: 5n }],
    gasPrice: 1000n,
    gasBudget: 5_000_000n,
    gasPayment: [{ ...GAS, version: 5n }],
    ...o,
  });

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

  // D1184: an optional network, testnet by default; mainnet builds the gas-coin form only. The SDK decides nothing
  // about who may sign on mainnet: the vault does (a non-demo app's request is mainnet_not_allowed there).
  describe('network', () => {
    const MAINNET_USDC = '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC';

    it('defaults to testnet: the same bytes as before, with or without `network: \'testnet\'`', async () => {
      s = setup();
      await s.vault.connect(SUI_IN);
      const tx = s.client.sui.tokenSend(args());
      expect(tx).toEqual(encodeSuiTokenSend(core()));
      expect(s.client.sui.tokenSend(args({ network: 'testnet' }))).toEqual(tx);
    });

    it('mainnet: the gas-coin form, the same bytes (gas coins name no network), accepted by mainnet’s rule', async () => {
      s = setup();
      await s.vault.connect(SUI_IN);
      const tx = s.client.sui.tokenSend(args({ coinType: MAINNET_USDC, network: 'mainnet' }));
      expect(tx).toEqual(encodeSuiTokenSend(core({ coinType: MAINNET_USDC })));
      expect(suiTransaction(decodeSuiTransactionData(tx), SUI, 'mainnet')).toMatchObject({ ok: true, send: 'token', tokenSend: { coinType: MAINNET_USDC, feeFromBalance: false } });
      // Each network's listed USDC on the other network: refused as the vault would.
      expect(thrown(() => s.client.sui.tokenSend(args({ network: 'mainnet' }))).data).toMatchObject({ reason: 'sui_other_network' });
      expect(thrown(() => s.client.sui.tokenSend(args({ coinType: MAINNET_USDC }))).data).toMatchObject({ reason: 'sui_other_network' });
    });

    it('mainnet with the fee from the address balance: -32602, nothing built', async () => {
      s = setup();
      await s.vault.connect(SUI_IN);
      const e = thrown(() => s.client.sui.tokenSend(args({ coinType: MAINNET_USDC, network: 'mainnet', gasPayment: [], epoch: 700 })));
      expect([e.code, e.message]).toEqual([-32602, 'gasPayment must list SUI coins on mainnet: the fee from the address balance is for testnet only']);
      expect(() => buildSuiTokenSend(core({ coinType: MAINNET_USDC, gasPayment: [], epoch: 700n }), 'mainnet')).toThrow(/testnet only/u);
      // Testnet keeps it.
      expect(s.client.sui.tokenSend(args({ gasPayment: [], epoch: 700 }))).toBeInstanceOf(Uint8Array);
    });

    it('another network: -32602', async () => {
      s = setup();
      await s.vault.connect(SUI_IN);
      for (const network of ['devnet', 'Mainnet', 1, null]) {
        const e = thrown(() => s.client.sui.tokenSend(args({ network })));
        expect([e.code, e.message]).toEqual([-32602, "network must be 'testnet' or 'mainnet'"]);
      }
    });

    it('a mainnet token send from an app outside the demo: the vault’s mainnet_not_allowed passed through', async () => {
      s = setup({ config: { publishableKey: 'pk_live_1111111111111111111111' } });
      await s.vault.connect(SUI_IN);
      s.vault.handle('sui_signTransaction', () => ({ error: { code: 4100, message: 'no', data: { reason: 'mainnet_not_allowed', chain: 'sui' } } }));
      const tx = s.client.sui.tokenSend(args({ coinType: MAINNET_USDC, network: 'mainnet' }));
      const e = await rejection(s.client.sui.signTransaction({ network: 'mainnet', transaction: tx }));
      expect(e.data).toMatchObject({ reason: 'mainnet_not_allowed' });
    });
  });

  it('returns the bytes of a token send from this user that the vault’s rule accepts as exactly that send, sending nothing', async () => {
    s = setup();
    await s.vault.connect(SUI_IN);
    const before = s.vault.requests.length;
    const tx = s.client.sui.tokenSend(args());
    expect(tx).toBeInstanceOf(Uint8Array);
    const checked = suiTransaction(decodeSuiTransactionData(tx), SUI, 'testnet');
    expect(checked).toMatchObject({ ok: true, send: 'token', tokenSend: { from: SUI, to: TO, coinType: USDC, amount: 25_000_000n, gasBudget: 5_000_000n, gasPrice: 1000n, feeFromBalance: false } });
    expect(tx).toEqual(encodeSuiTokenSend(core()));
    expect(buildSuiTokenSend(core())).toMatchObject({ ok: true, transaction: tx });
    expect(s.vault.requests.length).toBe(before);
  });

  it('takes numbers as a bigint, a safe integer or a string of digits, the same bytes each way', async () => {
    s = setup();
    await s.vault.connect(SUI_IN);
    const a = s.client.sui.tokenSend(args({ amount: 1_500_000n, gasPrice: 1000n, gasBudget: 5_000_000n, coins: [ref(0x21, 5n)] }));
    expect(s.client.sui.tokenSend(args({ amount: 1_500_000, gasPrice: '1000', gasBudget: 5_000_000, coins: [ref(0x21, '5')] }))).toEqual(a);
    expect(s.client.sui.tokenSend(args({ amount: '1500000', coins: [ref(0x21, 5)] }))).toEqual(a);
    expect(s.client.sui.tokenSend(args({ amount: '18446744073709551615', coins: [ref(0x21, '18446744073709551615')] }))).toBeInstanceOf(Uint8Array);
  });

  it('no gas coin: the fee from the SUI address balance, valid this epoch and the next on testnet, a random nonce', async () => {
    s = setup();
    await s.vault.connect(SUI_IN);
    const tx = s.client.sui.tokenSend(args({ coins: [COIN, ref(0x22)], gasPayment: [], epoch: '812' }));
    const data = decodeSuiTransactionData(tx);
    expect(data.gas.payment).toEqual([]);
    expect(data.expiration).toMatchObject({ kind: 'ValidDuring' });
    expect(suiTransaction(data, SUI, 'testnet')).toMatchObject({ ok: true, send: 'token', tokenSend: { feeFromBalance: true, coins: [{ objectId: COIN.objectId }, { objectId: ref(0x22).objectId }] } });
    const nonce = new DataView(tx.buffer, tx.byteOffset + tx.length - 4).getUint32(0, true);
    expect(tx).toEqual(encodeSuiTokenSend(core({ coins: [{ ...COIN, version: 5n }, { ...ref(0x22), version: 5n }], gasPayment: [], epoch: 812n, nonce })));
  });

  it('its output goes straight into signTransaction (as base64)', async () => {
    s = setup();
    await s.vault.connect(SUI_IN);
    s.vault.handle('sui_signTransaction', () => ({ result: { bytes: 'AQID', signature: base64Encode(new Uint8Array(97)), digest: '11111111111111111111111111111111' } }));
    const tx = s.client.sui.tokenSend(args());
    await s.client.sui.signTransaction({ network: 'testnet', transaction: tx });
    expect(s.vault.last('sui_signTransaction').params).toEqual({ network: 'testnet', transaction: base64Encode(tx) });
  });

  it('refuses arguments of the wrong form with -32602, in the approved words', async () => {
    s = setup();
    await s.vault.connect(SUI_IN);
    const shape = 'tokenSend takes { coinType, to, amount, coins, gasPrice, gasBudget, gasPayment, epoch }';
    const amount = 'amount must be a whole number of units above 0';
    const coins = 'coins must be 1 to 32 object references';
    const epoch = 'epoch is needed when gasPayment is empty';
    const cases: [unknown, string][] = [
      [null, shape],
      ['x', shape],
      [args({ coinType: undefined }), shape],
      [args({ coinType: `${USDC}<u8>` }), shape],
      [args({ to: 42 }), shape],
      [args({ to: TO.slice(0, -2) }), shape],
      [args({ to: 'not an address' }), shape],
      [args({ gasPrice: 1.5 }), shape],
      [args({ gasBudget: '-1' }), shape],
      [args({ gasBudget: '18446744073709551616' }), shape],
      [args({ gasPayment: GAS }), shape],
      [args({ gasPayment: [{ ...GAS, digest: 'nope' }] }), shape],
      [args({ gasPayment: [{ ...GAS, version: 1.5 }] }), shape],
      [args({ gasPayment: [], epoch: 'soon' }), shape],
      [args({ amount: 0n }), amount],
      [args({ amount: -1 }), amount],
      [args({ amount: 1.5 }), amount],
      [args({ amount: '1.5' }), amount],
      [args({ amount: '1e6' }), amount],
      [args({ amount: '' }), amount],
      [args({ amount: Number.MAX_SAFE_INTEGER + 1 }), amount],
      [args({ amount: '18446744073709551616' }), amount],
      [args({ amount: undefined }), amount],
      [args({ coins: [] }), coins],
      [args({ coins: COIN }), coins],
      [args({ coins: Array.from({ length: 33 }, (_, i) => ref(0x30 + i)) }), coins],
      [args({ coins: [{ ...COIN, objectId: '0x2' }] }), coins],
      [args({ coins: [{ ...COIN, version: '1.0' }] }), coins],
      [args({ coins: [{ ...COIN, digest: base58.encode(new Uint8Array(31)) }] }), coins],
      [args({ coins: [null] }), coins],
      [args({ gasPayment: [] }), epoch],
      [args({ gasPayment: [], epoch: null }), epoch],
    ];
    for (const [p, message] of cases) {
      const e = thrown(() => s.client.sui.tokenSend(p as never));
      expect([e.code, e.message], JSON.stringify(p, (_, v) => (typeof v === 'bigint' ? String(v) : v))).toEqual([-32602, message]);
    }
  });

  it('refuses what the vault would refuse with 4100, its reason and words', async () => {
    s = setup();
    await s.vault.connect(SUI_IN);
    const cases: [Record<string, unknown>, keyof typeof SUI_TRANSACTION_REFUSALS][] = [
      [{ to: SUI }, 'sui_token_send_to_self'],
      [{ coinType: '0x2::sui::SUI' }, 'sui_token_is_sui'],
      [{ to: COIN.objectId }, 'sui_token_bad_recipient'],
      [{ to: `0x${'0'.repeat(63)}6` }, 'sui_token_bad_recipient'],
      [{ coins: [GAS] }, 'sui_not_a_token_send'],
      [{ coins: [COIN, COIN] }, 'sui_not_a_token_send'],
    ];
    for (const [o, reason] of cases) {
      const e = thrown(() => s.client.sui.tokenSend(args(o)));
      expect([e.code, e.message, e.data]).toEqual([4100, SUI_TRANSACTION_REFUSALS[reason], { reason, chain: 'sui' }]);
    }
  });

  it('a sparse coins list, a hole in the gas payment and a gas coin listed twice: -32602 in the approved words', async () => {
    s = setup();
    await s.vault.connect(SUI_IN);
    const shape = 'tokenSend takes { coinType, to, amount, coins, gasPrice, gasBudget, gasPayment, epoch }';
    const coins = 'coins must be 1 to 32 object references';
    const cases: [unknown, string][] = [
      [args({ coins: [COIN, , ref(0x22)] }), coins],
      [args({ coins: new Array(2) }), coins],
      [args({ gasPayment: [GAS, , ref(0x12)] }), shape],
      [args({ gasPayment: [GAS, GAS] }), shape],
      [args({ gasPayment: [GAS, { ...GAS, version: 9 }] }), shape],
      [args({ coinType: `0x5::points::T${'y'.repeat(128)}` }), shape],
    ];
    for (const [p, message] of cases) {
      const e = thrown(() => s.client.sui.tokenSend(p as never));
      expect([e.code, e.message]).toEqual([-32602, message]);
    }
  });

  it('reads every argument once: a getter can’t show the checks one value and the builder another', async () => {
    s = setup();
    await s.vault.connect(SUI_IN);
    const reads: Record<string, number> = {};
    const plain = args() as unknown as Record<string, unknown>;
    const later: Record<string, unknown> = { to: SUI, amount: 0n, coinType: '0x2::sui::SUI', coins: [], gasPrice: 'x', gasBudget: 'x', gasPayment: [] };
    const p = {} as Record<string, unknown>;
    for (const k of Object.keys(plain)) {
      Object.defineProperty(p, k, {
        enumerable: true,
        get: () => {
          reads[k] = (reads[k] ?? 0) + 1;
          return reads[k] === 1 ? plain[k] : later[k];
        },
      });
    }
    expect(s.client.sui.tokenSend(p as never)).toEqual(s.client.sui.tokenSend(args()));
    expect(Object.values(reads).every((n) => n === 1)).toBe(true);
    expect(Object.keys(reads).sort()).toEqual(Object.keys(plain).sort());
  });

  it('is 4100 while logged out or where Sui is off', async () => {
    s = setup();
    expect(thrown(() => s.client.sui.tokenSend(args())).code).toBe(4100);
    await s.vault.connect(NEAR_IN);
    expect(thrown(() => s.client.sui.tokenSend(args())).code).toBe(4100);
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
