// @vitest-environment happy-dom
// D1156: the SDK carries a 4001's `data.reason` (`rejected`, `window_closed`, `timed_out`) from the vault to the
// error the caller gets, on every signing entry point: HanaError for `hana.*`, ProviderRpcError for the EIP-1193
// provider. A 4001 without one (an older vault) stays without one: unknown, never a Reject. A reason the SDK doesn't
// know is dropped (only on a 4001). The code, message and userMessage are the same whatever the reason.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { USER_REJECTED_REASONS, base64Encode } from '@hana-id/core';
import { HanaError, ProviderRpcError, toProviderRpcError, toSwkError } from '../../src/client/errors.ts';
import { HanaIdModule } from '../../src/stellar-wallets-kit.ts';
import { EVM, LOGGED_IN, STELLAR, type Setup, flush, rpcFetch, setup } from './harness.ts';
import { USER_REJECTED_REASONS as FROM_WEB } from '../../src/index.ts';

const NEAR = 'ab'.repeat(32);
const SOLANA = '2B1jZ6b2Ff3yuVF3GJ7xUCjhKSbQgsAsMRvXh8WaCdXh';
const SUI = `0x${'07'.repeat(32)}`;
const ALL_IN: typeof LOGGED_IN = { ...LOGGED_IN, addresses: { stellar: STELLAR, evm: EVM, near: NEAR, solana: SOLANA, sui: SUI } as typeof LOGGED_IN.addresses };
const SEPOLIA = 11155111;
const EVM_CONFIG = { chains: [{ id: SEPOLIA, rpcUrl: 'https://sepolia.rpc.test' }], defaultChainId: SEPOLIA };
const TESTNET = 'Test SDF Network ; September 2015';
const XDR = 'AAAAAgAAAAA=';
const RPC = { eth_getTransactionCount: '0x3', eth_estimateGas: '0x5208', eth_getBlockByNumber: { baseFeePerGas: '0x3b9aca00' }, eth_maxPriorityFeePerGas: '0x59682f00', eth_gasPrice: '0x4a817c800', eth_blockNumber: '0x10' };
const MESSAGE = 'The user rejected the request';

let s: Setup;
afterEach(() => {
  s?.client.destroy();
  vi.useRealTimers();
  document.body.replaceChildren();
});

async function failure(p: Promise<unknown>): Promise<unknown> {
  return p.then(
    () => {
      throw new Error('resolved');
    },
    (e: unknown) => e,
  );
}

/** Every signing entry point, the port method it sends, and the error class it rejects with. */
const ENTRIES: readonly [string, string, (x: Setup) => Promise<unknown>, typeof HanaError | typeof ProviderRpcError][] = [
  ['hana.stellar.signTransaction', 'stellar_signTransaction', (x) => x.client.stellar.signTransaction(XDR), HanaError],
  ['hana.stellar.signAuthEntry', 'stellar_signAuthEntry', (x) => x.client.stellar.signAuthEntry(XDR), HanaError],
  ['hana.stellar.signMessage', 'stellar_signMessage', (x) => x.client.stellar.signMessage('hi'), HanaError],
  ['personal_sign', 'personal_sign', (x) => x.client.ethereum.request({ method: 'personal_sign', params: ['0x68656c6c6f', EVM] }), ProviderRpcError],
  ['eth_signTypedData_v4', 'eth_signTypedData_v4', (x) => x.client.ethereum.request({ method: 'eth_signTypedData_v4', params: [EVM, '{"types":{},"primaryType":"X","domain":{},"message":{}}'] }), ProviderRpcError],
  ['eth_signTransaction', 'eth_signTransaction', (x) => x.client.ethereum.request({ method: 'eth_signTransaction', params: [{ from: EVM, to: EVM, value: '0x1' }] }), ProviderRpcError],
  ['eth_sendTransaction', 'eth_signTransaction', (x) => x.client.ethereum.request({ method: 'eth_sendTransaction', params: [{ from: EVM, to: EVM, value: '0x1' }] }), ProviderRpcError],
  ['hana.signRaw', 'hana_signRaw', (x) => x.client.signRaw({ chain: 'evm', digest: new Uint8Array(32).fill(1) }), HanaError],
  ['hana.near.signTransaction', 'near_signTransaction', (x) => x.client.near.signTransaction({ network: 'testnet', transaction: 'AQID' }), HanaError],
  ['hana.near.signDelegateAction', 'near_signDelegateAction', (x) => x.client.near.signDelegateAction({ network: 'testnet', delegateAction: 'AQID' }), HanaError],
  ['hana.near.signMessage', 'near_signMessage', (x) => x.client.near.signMessage({ message: 'm', recipient: 'r', nonce: new Uint8Array(32) }), HanaError],
  ['hana.solana.signTransaction', 'solana_signTransaction', (x) => x.client.solana.signTransaction({ network: 'devnet', transaction: 'AQID' }), HanaError],
  ['hana.solana.signMessage', 'solana_signMessage', (x) => x.client.solana.signMessage({ message: 'hi' }), HanaError],
  ['hana.sui.signTransaction', 'sui_signTransaction', (x) => x.client.sui.signTransaction({ network: 'testnet', transaction: base64Encode(Uint8Array.of(1, 2, 3)) }), HanaError],
  ['hana.sui.signPersonalMessage', 'sui_signPersonalMessage', (x) => x.client.sui.signPersonalMessage({ message: 'hi' }), HanaError],
];

async function ready(): Promise<Setup> {
  s = setup({ config: { evm: EVM_CONFIG, stellar: { networkPassphrase: TESTNET } }, fetch: rpcFetch(RPC) });
  await s.vault.connect(ALL_IN);
  return s;
}

describe('the reasons', () => {
  it('are exactly rejected, window_closed and timed_out, exported from @hana-id/web', () => {
    expect(USER_REJECTED_REASONS).toEqual(['rejected', 'window_closed', 'timed_out']);
    expect(FROM_WEB).toBe(USER_REJECTED_REASONS);
  });
});

describe('every signing entry point carries the vault’s data.reason to its error', () => {
  for (const [name, method, call, kind] of ENTRIES) {
    it(`${name}: each reason as the vault sent it; none when it sent none`, async () => {
      const x = await ready();
      for (const reason of [...USER_REJECTED_REASONS, undefined]) {
        x.vault.handle(method as never, () => ({ error: { code: 4001, message: MESSAGE, ...(reason ? { data: { reason } } : {}) } }));
        const e = (await failure(call(x))) as HanaError | ProviderRpcError;
        expect(e, `${name} ${reason}`).toBeInstanceOf(kind);
        expect(e.code).toBe(4001);
        expect(e.message).toBe(MESSAGE);
        if (reason) expect(e.data).toEqual({ reason });
        else expect(e.data).toBeUndefined();
        expect(e.userMessage).toBe(reason === 'rejected' ? 'You rejected this in Journear Passport, or closed it. Nothing was approved.' : 'Not signed. Try again.');
      }
      await flush();
    });
  }

});

describe('an older vault, or a value the SDK does not know', () => {
  it('a 4001 without data stays without (unknown), never "rejected"', () => {
    const e = HanaError.from({ code: 4001, message: MESSAGE });
    expect(e.data).toBeUndefined();
    expect((toProviderRpcError(e).data as { reason?: unknown } | undefined)?.reason).toBeUndefined();
  });

  it('a 4001 reason the SDK does not know is dropped; the rest of data stays', () => {
    for (const reason of ['Rejected', 'cancelled', 'timeout', 'popup_closed', 1, null, ['rejected'], { r: 1 }]) {
      expect(HanaError.from({ code: 4001, message: MESSAGE, data: { reason } }).data, String(reason)).toBeUndefined();
      expect(HanaError.from({ code: 4001, message: MESSAGE, data: { reason, requestId: '8d1f2c3a4b5e6f70-SIN' } }).data).toEqual({ requestId: '8d1f2c3a4b5e6f70-SIN' });
    }
    // Another code's reason is its own: kept as it came.
    expect(HanaError.from({ code: 4100, message: 'x', data: { reason: 'cancelled' } }).data).toEqual({ reason: 'cancelled' });
  });

  it('each known reason is kept as it came, with the rest of data', () => {
    for (const reason of USER_REJECTED_REASONS) expect(HanaError.from({ code: 4001, message: MESSAGE, data: { reason, extra: 1 } }).data).toEqual({ reason, extra: 1 });
  });
});

describe('the sign-in and the waiting window', () => {
  it('EIP-1193 connect: a sign-in window the user closed is 4001 window_closed; other unfinished sign-ins carry no reason', () => {
    const closed = toProviderRpcError(new HanaError('login_cancelled', 'cancelled', { reason: 'popup_closed' }));
    expect(closed.code).toBe(4001);
    expect(closed.data).toEqual({ code: 'login_cancelled', reason: 'window_closed', data: { reason: 'popup_closed' } });
    expect(closed.userMessage).toBe('You closed the Journear Passport window, so nothing changed. Sign in again when you’re ready.');
    for (const [code, data] of [
      ['login_cancelled', undefined],
      ['login_cancelled', { reason: 'logout' }],
      ['login_cancelled', { reason: 'link_remove' }],
      ['login_timeout', { stage: 'pending' }],
      ['popup_blocked', undefined],
      ['coop_blocks_popup', undefined],
    ] as const) {
      const e = toProviderRpcError(new HanaError(code, 'x', data));
      expect(e.code, code).toBe(4001);
      expect((e.data as { reason?: unknown }).reason, `${code} ${JSON.stringify(data)}`).toBeUndefined();
    }
    // A string code that isn't a 4001 never gets one.
    expect((toProviderRpcError(new HanaError('api_unavailable', 'x', { reason: 'popup_closed' })).data as { reason?: unknown }).reason).toBeUndefined();
  });

  it('the Stellar Wallets Kit module keeps SWK’s shape: {code: 4001, message}, no reason', async () => {
    const x = await ready();
    x.vault.handle('stellar_signTransaction', () => ({ error: { code: 4001, message: MESSAGE, data: { reason: 'window_closed' } } }));
    const m = new HanaIdModule(x.client);
    const e = await failure(m.signTransaction(XDR));
    expect(e).toEqual({ code: 4001, message: MESSAGE });
    expect(toSwkError(new HanaError(4001, MESSAGE, { reason: 'timed_out' }))).toEqual({ code: 4001, message: MESSAGE });
  });
});
