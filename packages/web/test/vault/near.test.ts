// NEAR in the vault (D720–D729): the account in the addresses (only for an SDK of 0.4.0 or later, D725), derived again
// at unlock (never stored), near_* signing behind the approval popup, the signer and network checks (D726), the
// delegate-action binding of test apps, and the NEAR key export's context.
import { ed25519 } from '@noble/curves/ed25519';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  type NearAction,
  base64Decode,
  base64Encode,
  decodeNearSignedDelegateAction,
  decodeNearSignedTransaction,
  encodeNearDelegateAction,
  encodeNearTransaction,
  nearDelegateActionHash,
  nearHashString,
  nearImplicitPublicKey,
  nearPublicKeyString,
  nearTransactionHash,
  nearTransactionHashString,
  nep413Hash,
  nearDelegateNonce,
  encodeNep413Message,
  sha256,
  utf8,
  verifyWalletRecord,
  verifyWalletRecordSession,
} from '@hana-id/core';
import { NEAR_RECORD_CONFLICT_DEFER_MS, NEAR_RECORD_DEFER_MS, nearRecordedKey, openRecordStore, recordKey } from '../../src/vault/record.ts';
import { NEAR_DELEGATE_MAX_BLOCKS, NEAR_KEY_SETTLE_MS, NEAR_KEY_SETTLE_PAUSES_MS, NEAR_KEY_SETTLE_READ_MS, nearLocalEnv } from '../../src/vault/vault.ts';
import { NEAR_RELAYED_DELEGATE_RULE } from '../../src/vault/signing.ts';
import { APP_ID, Browser, ENV, type Google, RPC_FALLBACK, SCOPE, type Tab, REJECT_ENDS, answer, endUnapproved, google, login, makeConfig, openApproval, readyTab, waitLauncher } from './harness.ts';

let g: Google;
const tabs: Tab[] = [];
beforeAll(async () => {
  g = await google();
});
afterEach(() => {
  for (const t of tabs.splice(0)) {
    t.close();
    t.browser.timers.dispose();
  }
});

const SDK = '0.4.0';
const ENV2 = Object.freeze({ ...ENV, rpcFallback: RPC_FALLBACK });
const LIVE = 'pk_live_1111111111111111111111';
const BLOCK = sha256(utf8('a testnet block'));
const CALL: NearAction = { type: 'functionCall', methodName: 'add_message', args: utf8('{"text":"gm"}'), gas: 30_000_000_000_000n, deposit: 0n };

interface NearSession {
  t: Tab;
  addresses: { stellar: string; evm: string; near: string };
}

async function session(o: Parameters<typeof readyTab>[1] = {}, browser = new Browser()): Promise<NearSession> {
  const t = await readyTab(browser, { googleJwk: g.jwk, sdk: SDK, env: ENV2, ...o });
  tabs.push(t);
  const { reply } = await login(t, g);
  const addresses = (reply.result as { addresses: NearSession['addresses'] }).addresses;
  t.browser.backend.nearBlocks.add(nearHashString(BLOCK));
  return { t, addresses };
}

const key = (id: string) => ({ type: 'ed25519' as const, bytes: nearImplicitPublicKey(id) });

function txBytes(s: NearSession, over: { signer?: string; block?: Uint8Array; actions?: NearAction[] } = {}): Uint8Array {
  const signer = over.signer ?? s.addresses.near;
  return encodeNearTransaction({ signerId: signer, publicKey: key(s.addresses.near), nonce: 9n, receiverId: 'guestbook.testnet', blockHash: Uint8Array.from(over.block ?? BLOCK), actions: over.actions ?? [CALL] });
}

function delegateBytes(s: NearSession, over: { nonce?: bigint; maxBlockHeight?: bigint } = {}): Uint8Array {
  return encodeNearDelegateAction({
    senderId: s.addresses.near,
    receiverId: 'guestbook.testnet',
    actions: [CALL],
    nonce: over.nonce ?? nearDelegateNonce({ keyNonce: 276_000_000_000_000n, blockHeight: s.t.browser.backend.nearHeight }),
    maxBlockHeight: over.maxBlockHeight ?? BigInt(s.t.browser.backend.nearHeight + 600),
    publicKey: key(s.addresses.near),
  });
}

/** Sends a sign request and answers the approval popup; returns the request the popup was shown. */
async function approved(s: NearSession, method: string, params: unknown, approve = true) {
  const reply = s.t.request(method, params);
  await waitLauncher(s.t, 'Review in Journear Passport');
  const popup = openApproval(s.t);
  const m = await popup.next('hana:approve-request');
  answer(s.t, popup, m, approve);
  return { m, reply: await reply };
}

describe('addresses (D725)', () => {
  it('an SDK of 0.4.0 gets near: the implicit account id of the derived key', async () => {
    const s = await session();
    expect(s.addresses.near).toMatch(/^[0-9a-f]{64}$/u);
    const status = (await s.t.request('hana_status')).result as { addresses: Record<string, string> };
    expect(status.addresses).toEqual(s.addresses);
    const changed = s.t.events.filter((e) => e.event === 'accountsChanged').at(-1)!.data as { addresses: Record<string, string> };
    expect(changed.addresses).toEqual(s.addresses);
  });

  it.each(['0.3.1', '0.3.0', '0.0.0'])('an SDK of %s gets exactly {stellar, evm}, as it was built against', async (sdk) => {
    const t = await readyTab(new Browser(), { googleJwk: g.jwk, sdk });
    tabs.push(t);
    const { reply } = await login(t, g);
    expect(Object.keys((reply.result as { addresses: object }).addresses).sort()).toEqual(['evm', 'stellar']);
    expect(Object.keys(((await t.request('hana_status')).result as { addresses: object }).addresses).sort()).toEqual(['evm', 'stellar']);
    for (const e of t.events.filter((x) => x.event === 'accountsChanged' && (x.data as { addresses: unknown }).addresses !== null)) {
      expect(Object.keys((e.data as { addresses: object }).addresses).sort()).toEqual(['evm', 'stellar']);
    }
  });

  it('the record keeps exactly {stellar, evm}; a reload derives NEAR again at unlock', async () => {
    const browser = new Browser();
    const s = await session({}, browser);
    const record = (await (await openRecordStore(browser.idb)).get(recordKey(ENV.signer, APP_ID, SCOPE, 0))) as { addresses: object };
    expect(record.addresses).toEqual({ stellar: s.addresses.stellar, evm: s.addresses.evm });
    const again = await readyTab(browser, { googleJwk: g.jwk, sdk: SDK });
    tabs.push(again);
    expect((await again.ready()).addresses).toEqual(s.addresses);
    // An older SDK in a reloaded tab still gets the two addresses only.
    const old = await readyTab(browser, { googleJwk: g.jwk, sdk: '0.3.1' });
    tabs.push(old);
    expect((await old.ready()).addresses).toEqual({ stellar: s.addresses.stellar, evm: s.addresses.evm });
  });

  it('the wallet record sent to an API that doesn’t list near in walletChains names Stellar and EVM only', async () => {
    const s = await session();
    const records = () => s.t.browser.backend.calls.filter((x) => x.path === '/v1/wallets/record');
    for (let i = 0; i < 200 && records().length === 0; i++) await new Promise((r) => setTimeout(r, 5));
    expect(records().length).toBeGreaterThan(0);
    for (const c of records()) {
      expect(Object.keys((c.body as { wallets: object }).wallets).sort()).toEqual(['evm', 'stellar']);
    }
  });
});

describe('near_signTransaction', () => {
  it('shows a near_tx request from the NEAR account and signs exactly it', async () => {
    const s = await session();
    const tx = txBytes(s);
    const { m, reply } = await approved(s, 'near_signTransaction', { network: 'testnet', transaction: base64Encode(tx) });
    expect(m).toMatchObject({ kind: 'near_tx', chain: 'near', address: s.addresses.near, context: { nearNetwork: 'testnet' } });
    const r = reply.result as { signature: string; signedTransaction: string; hash: string };
    expect(r.hash).toBe(nearTransactionHashString(tx));
    expect(ed25519.verify(base64Decode(r.signature), nearTransactionHash(tx), nearImplicitPublicKey(s.addresses.near))).toBe(true);
    const signed = decodeNearSignedTransaction(base64Decode(r.signedTransaction));
    expect(signed.transactionLength).toBe(tx.length);
    expect(base64Encode(signed.signature.bytes)).toBe(r.signature);
  });

  it('a rejection signs nothing (4001)', async () => {
    const s = await session();
    expect((await approved(s, 'near_signTransaction', { network: 'testnet', transaction: base64Encode(txBytes(s)) }, false)).reply.error?.code).toBe(4001);
  });

  it('D1156: every unapproved end says why in data.reason, for each NEAR method (an SDK of 0.9.0)', async () => {
    const s = await session({ sdk: '0.9.0' });
    // A delegate action is checked against the account's key on NEAR first.
    s.t.browser.backend.nearKeys.set(`${s.addresses.near}|${nearPublicKeyString(nearImplicitPublicKey(s.addresses.near))}`, 276_000_000_000_000);
    for (const [method, params] of [
      ['near_signTransaction', () => ({ network: 'testnet', transaction: base64Encode(txBytes(s)) })],
      ['near_signDelegateAction', () => ({ network: 'testnet', delegateAction: base64Encode(delegateBytes(s)) })],
      ['near_signMessage', () => ({ message: 'Sign in to Guestbook', recipient: 'guestbook.example', nonce: base64Encode(new Uint8Array(32).fill(7)) })],
    ] as const) {
      for (const [end, reason] of REJECT_ENDS) {
        const reply = s.t.request(method, params());
        await waitLauncher(s.t, 'Review in Journear Passport');
        const popup = openApproval(s.t);
        const m = await popup.next('hana:approve-request');
        endUnapproved(s.t, popup, m, end);
        expect((await reply).error, `${method} ${end}`).toEqual({ code: 4001, message: 'The user rejected the request', data: { reason } });
        popup.closed = true;
      }
    }
  });

  it('refuses a transaction from another account or key before any popup (4100)', async () => {
    const s = await session();
    const other = encodeNearTransaction({ signerId: s.addresses.near, publicKey: { type: 'ed25519', bytes: new Uint8Array(32).fill(7) }, nonce: 1n, receiverId: 'x.testnet', blockHash: BLOCK, actions: [] });
    for (const transaction of [txBytes(s, { signer: 'alice.testnet' }), other]) {
      expect((await s.t.request('near_signTransaction', { network: 'testnet', transaction: base64Encode(transaction) })).error).toMatchObject({ code: 4100, message: 'The request names another address' });
    }
    expect((await s.t.request('near_signTransaction', { network: 'testnet', transaction: base64Encode(Uint8Array.of(1, 2, 3)) })).error).toMatchObject({ code: 4100, data: { reason: 'invalid_request' } });
    expect(s.t.launcher.label).toBeNull();
  });

  it('every app: a testnet claim must name a testnet block (fail closed when the RPC is down)', async () => {
    const s = await session({ config: makeConfig({ publishableKey: LIVE }) });
    const unknown = txBytes(s, { block: sha256(utf8('not a testnet block')) });
    expect((await s.t.request('near_signTransaction', { network: 'testnet', transaction: base64Encode(unknown) })).error).toMatchObject({ code: 4100, data: { reason: 'near_block_unknown', chain: 'near' } });
    s.t.browser.backend.rpcDown.add(ENV.rpc);
    s.t.browser.backend.rpcDown.add(RPC_FALLBACK);
    expect((await s.t.request('near_signTransaction', { network: 'testnet', transaction: base64Encode(txBytes(s)) })).error).toMatchObject({ code: 'api_unavailable', data: { reason: 'near_rpc_unavailable' } });
  });

  it('a live app: a mainnet claim with a testnet block is refused; with another block it goes to the popup as the app’s claim', async () => {
    const s = await session({ config: makeConfig({ publishableKey: LIVE }) });
    expect((await s.t.request('near_signTransaction', { network: 'mainnet', transaction: base64Encode(txBytes(s)) })).error).toMatchObject({ code: 4100, data: { reason: 'near_network_mismatch' } });
    const { m, reply } = await approved(s, 'near_signTransaction', { network: 'mainnet', transaction: base64Encode(txBytes(s, { block: sha256(utf8('a mainnet block')) })) });
    expect(m.context).toEqual({ nearNetwork: 'mainnet' });
    expect(reply.error).toBeUndefined();
  });

  it('refuses a transaction that relays a delegate action (its signer pays the delegate’s deposits), before any popup', async () => {
    const s = await session({ config: makeConfig({ publishableKey: LIVE }) });
    const inner = { senderId: 'bob.testnet', receiverId: 'attacker.testnet', actions: [{ type: 'transfer', deposit: 10n ** 27n }] as NearAction[], nonce: 1n, maxBlockHeight: 5n, publicKey: { type: 'ed25519' as const, bytes: new Uint8Array(32).fill(4) } };
    const relaying = txBytes(s, { actions: [{ type: 'delegate', signedDelegate: { delegateAction: inner, signature: { type: 'ed25519', bytes: new Uint8Array(64) } } }] });
    const reply = await s.t.request('near_signTransaction', { network: 'testnet', transaction: base64Encode(relaying) });
    expect(reply.error).toEqual({ code: 4100, message: NEAR_RELAYED_DELEGATE_RULE, data: { reason: 'near_relayed_delegate' } });
    expect(s.t.launcher.label).toBeNull();
  });

  it('a test app: a block only one provider vouches for is refused', async () => {
    const s = await session({ env: ENV2 });
    s.t.browser.backend.rpcLies.set(RPC_FALLBACK, (b) => (b.method === 'block' ? { error: { name: 'HANDLER_ERROR', cause: { name: 'UNKNOWN_BLOCK' } } } : undefined));
    expect((await s.t.request('near_signTransaction', { network: 'testnet', transaction: base64Encode(txBytes(s)) })).error).toMatchObject({ code: 4100, data: { reason: 'near_block_unknown' } });
  });

  it('a test app: NEAR mainnet is refused at once (mainnet_not_allowed), whatever the block', async () => {
    const s = await session();
    expect((await s.t.request('near_signTransaction', { network: 'mainnet', transaction: base64Encode(txBytes(s, { block: sha256(utf8('m')) })) })).error).toMatchObject({ code: 4100, data: { reason: 'mainnet_not_allowed', chain: 'near', network: 'mainnet' } });
  });
});

describe('near_signDelegateAction', () => {
  const withKey = (s: NearSession, nonce = 276_000_000_000_000) => s.t.browser.backend.nearKeys.set(`${s.addresses.near}|${nearPublicKeyString(nearImplicitPublicKey(s.addresses.near))}`, nonce);

  it('signs a delegate action bound to testnet under NEP-461’s prefix; the relayer’s SignedDelegateAction decodes', async () => {
    const s = await session();
    withKey(s);
    const da = delegateBytes(s);
    const { m, reply } = await approved(s, 'near_signDelegateAction', { network: 'testnet', delegateAction: base64Encode(da) });
    expect(m).toMatchObject({ kind: 'near_delegate', chain: 'near', address: s.addresses.near, context: { nearNetwork: 'testnet' } });
    const r = reply.result as { signature: string; signedDelegateAction: string };
    expect(ed25519.verify(base64Decode(r.signature), nearDelegateActionHash(da), nearImplicitPublicKey(s.addresses.near))).toBe(true);
    expect(decodeNearSignedDelegateAction(base64Decode(r.signedDelegateAction)).delegateAction.senderId).toBe(s.addresses.near);
  });

  it.each([
    ['the key is not on testnet', null, {}, 'near_key_unknown'],
    ['a used nonce', 276_999_950_000_000, { nonce: 276_999_950_000_000n }, 'near_delegate_nonce_used'],
    ['a nonce from an old height (the key’s nonce + 1, as near-api-js picks)', 276_000_000_000_000, { nonce: 276_000_000_000_001n }, 'near_delegate_nonce_stale'],
    ['a nonce just at the floor', 0, { nonce: (277_000_000n - BigInt(NEAR_DELEGATE_MAX_BLOCKS)) * 1_000_000n }, 'near_delegate_nonce_stale'],
    ['a nonce past height × 10^6', 0, { nonce: 277_000_000_000_000_000n }, 'near_delegate_nonce_too_large'],
    ['an expiry already passed', 0, { maxBlockHeight: 277_000_000n }, 'near_delegate_expiry'],
    ['an expiry too far ahead', 0, { maxBlockHeight: BigInt(277_000_000 + NEAR_DELEGATE_MAX_BLOCKS + 1) }, 'near_delegate_expiry'],
  ] as const)('a test app: refuses %s before any popup', async (_, nonce, over, reason) => {
    const s = await session();
    if (nonce !== null) withKey(s, nonce);
    const reply = await s.t.request('near_signDelegateAction', { network: 'testnet', delegateAction: base64Encode(delegateBytes(s, over)) });
    expect(reply.error).toMatchObject({ code: 4100, data: { reason, chain: 'near' } });
    expect(s.t.launcher.label).toBeNull();
  });

  it('a test app: refuses when the testnet RPC can’t answer (fail closed), and mainnet at once', async () => {
    const s = await session();
    withKey(s);
    expect((await s.t.request('near_signDelegateAction', { network: 'mainnet', delegateAction: base64Encode(delegateBytes(s)) })).error).toMatchObject({ code: 4100, data: { reason: 'mainnet_not_allowed' } });
    s.t.browser.backend.rpcDown.add(ENV.rpc);
    s.t.browser.backend.rpcDown.add(RPC_FALLBACK);
    expect((await s.t.request('near_signDelegateAction', { network: 'testnet', delegateAction: base64Encode(delegateBytes(s)) })).error).toMatchObject({ code: 'api_unavailable', data: { reason: 'near_rpc_unavailable' } });
  });

  it('a test app: every provider must agree (one lying provider can’t vouch for a key or a height)', async () => {
    const s = await session({ env: ENV2 });
    withKey(s);
    // The fallback reports a height far ahead: the nonce floor there refuses the action.
    s.t.browser.backend.rpcLies.set(RPC_FALLBACK, (b) => (b.params.request_type === 'view_access_key' ? { result: { nonce: 1, permission: 'FullAccess', block_height: 300_000_000, block_hash: '11111111111111111111111111111111' } } : undefined));
    expect((await s.t.request('near_signDelegateAction', { network: 'testnet', delegateAction: base64Encode(delegateBytes(s)) })).error).toMatchObject({ code: 4100, data: { reason: 'near_delegate_nonce_stale' } });
    // A fallback that doesn't know the key refuses too; one that doesn't answer fails closed.
    s.t.browser.backend.rpcLies.set(RPC_FALLBACK, (b) => (b.params.request_type === 'view_access_key' ? { error: { name: 'HANDLER_ERROR', cause: { name: 'UNKNOWN_ACCESS_KEY' } } } : undefined));
    expect((await s.t.request('near_signDelegateAction', { network: 'testnet', delegateAction: base64Encode(delegateBytes(s)) })).error).toMatchObject({ code: 4100, data: { reason: 'near_key_unknown' } });
    s.t.browser.backend.rpcLies.delete(RPC_FALLBACK);
    s.t.browser.backend.rpcDown.add(RPC_FALLBACK);
    expect((await s.t.request('near_signDelegateAction', { network: 'testnet', delegateAction: base64Encode(delegateBytes(s)) })).error).toMatchObject({ code: 'api_unavailable', data: { reason: 'near_rpc_unavailable' } });
  });

  describe('D941: a key created a moment ago (shows at optimistic finality, not yet final on both providers)', () => {
    const UNKNOWN = { error: { name: 'HANDLER_ERROR', cause: { name: 'UNKNOWN_ACCESS_KEY', info: {} } } };
    /** Each provider's final key read misses the key its first `misses` times (then answers as the chain does). */
    function settling(s: NearSession, misses: Record<string, number>): void {
      for (const [url, n] of Object.entries(misses)) {
        let left = n;
        s.t.browser.backend.rpcLies.set(url, (b) => (b.params.request_type === 'view_access_key' && b.params.finality === 'final' && left-- > 0 ? UNKNOWN : undefined));
      }
    }
    const keyReads = (s: NearSession, finality: 'final' | 'optimistic') => s.t.browser.backend.rpcCalls.filter((c) => c.params.request_type === 'view_access_key' && c.params.finality === finality);

    it('the bound: one 10 s deadline, at most 8 re-reads after growing pauses, each read at most 3 s', () => {
      expect(NEAR_KEY_SETTLE_MS).toBe(10_000);
      expect(NEAR_KEY_SETTLE_READ_MS).toBe(3_000);
      expect(NEAR_KEY_SETTLE_PAUSES_MS).toHaveLength(8);
      expect(NEAR_KEY_SETTLE_PAUSES_MS.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(NEAR_KEY_SETTLE_MS);
      expect([...NEAR_KEY_SETTLE_PAUSES_MS].sort((a, b) => a - b)).toEqual([...NEAR_KEY_SETTLE_PAUSES_MS]);
    });

    it('a slow provider can’t stretch the wait: no read starts past the 10 s deadline (the vault’s monotonic clock)', async () => {
      const s = await session({ fakePerf: true });
      withKey(s);
      // The fallback answers each final read 2.9 s late (on the vault's clock), never with the key: the primary has it.
      const starts: number[] = [];
      s.t.browser.backend.rpcLies.set(RPC_FALLBACK, (b) => {
        if (b.params.request_type !== 'view_access_key' || b.params.finality !== 'final') return undefined;
        starts.push(s.t.browser.timers.perf);
        s.t.browser.timers.perf += 2_900;
        return UNKNOWN;
      });
      const reply = await s.t.request('near_signDelegateAction', { network: 'testnet', delegateAction: base64Encode(delegateBytes(s)) });
      expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'near_key_unknown' } });
      // The wait starts after the first read: every re-read starts before its deadline, so far fewer than 8 of them.
      const waitStart = starts[0]! + 2_900;
      const reReads = starts.slice(1);
      expect(reReads.length).toBeGreaterThan(0);
      expect(reReads.length).toBeLessThan(NEAR_KEY_SETTLE_PAUSES_MS.length);
      for (const t of reReads) expect(t).toBeLessThan(waitStart + NEAR_KEY_SETTLE_MS);
      expect(s.t.launcher.label).toBeNull();
    });

    it('a provider that stops answering with the full 3 s left: that read gets 3 s (not the 8 s default), then api_unavailable', async () => {
      const s = await session();
      withKey(s);
      let n = 0;
      let hungAt = 0;
      s.t.browser.backend.rpcLies.set(RPC_FALLBACK, (b) => {
        if (b.params.request_type !== 'view_access_key' || b.params.finality !== 'final') return undefined;
        n += 1;
        if (n === 1) {
          s.t.browser.backend.rpcHang.add(RPC_FALLBACK);
          hungAt = Date.now();
        }
        return UNKNOWN;
      });
      const reply = await s.t.request('near_signDelegateAction', { network: 'testnet', delegateAction: base64Encode(delegateBytes(s)) });
      expect(reply.error).toMatchObject({ code: 'api_unavailable', data: { reason: 'near_rpc_unavailable' } });
      const waited = Date.now() - hungAt;
      expect(waited).toBeGreaterThanOrEqual(2_500);
      expect(waited).toBeLessThan(4_500);
    }, 15_000);

    it('the optimistic read gets half its budget per provider: a primary that hangs on it, the fallback asked within ~1.5 s', async () => {
      const s = await session();
      withKey(s);
      const started = Date.now();
      let fallbackAskedAt = 0;
      let primaryMisses = 2;
      s.t.browser.backend.rpcLies.set(ENV.rpc, (b) => {
        if (b.params.request_type !== 'view_access_key' || b.params.finality !== 'final') return undefined;
        if (primaryMisses-- <= 0) return undefined;
        // After its first final answer the primary hangs (the optimistic read is the next thing asked of it).
        if (primaryMisses === 1) s.t.browser.backend.rpcHang.add(ENV.rpc);
        return UNKNOWN;
      });
      let fallbackMisses = 2;
      s.t.browser.backend.rpcLies.set(RPC_FALLBACK, (b) => {
        if (b.params.request_type !== 'view_access_key') return undefined;
        if (b.params.finality === 'optimistic') {
          fallbackAskedAt = Date.now();
          s.t.browser.backend.rpcHang.delete(ENV.rpc);
          return undefined;
        }
        return fallbackMisses-- > 0 ? UNKNOWN : undefined;
      });
      const { reply } = await approved(s, 'near_signDelegateAction', { network: 'testnet', delegateAction: base64Encode(delegateBytes(s)) });
      expect(reply.error).toBeUndefined();
      // Half of min(10 s, 3 s) on the primary, then the fallback: not the whole 3 s, nor the 8 s default.
      expect(fallbackAskedAt - started).toBeGreaterThanOrEqual(1_200);
      expect(fallbackAskedAt - started).toBeLessThan(2_400);
    }, 15_000);

    // Its own limit: it waits out the real time left for the read (2 s), so most of vitest’s default 5 s is gone before a slow
    // machine has done any of the work around it. The wait is what is tested; there is nothing to split.
    it('a provider that stops answering when the deadline is near: that read gets only the time left (not the 8 s default), then near_key_unknown (not api_unavailable)', async () => {
      const s = await session({ fakePerf: true });
      withKey(s);
      let n = 0;
      let hungAt = 0;
      s.t.browser.backend.rpcLies.set(RPC_FALLBACK, (b) => {
        if (b.params.request_type !== 'view_access_key' || b.params.finality !== 'final') return undefined;
        n += 1;
        // The second read takes 8 s on the vault's clock: 2 s of the wait are left; the next read never answers.
        if (n === 2) {
          s.t.browser.timers.perf += 8_000;
          s.t.browser.backend.rpcHang.add(RPC_FALLBACK);
          hungAt = Date.now();
        }
        return UNKNOWN;
      });
      const reply = await s.t.request('near_signDelegateAction', { network: 'testnet', delegateAction: base64Encode(delegateBytes(s)) });
      // Cut short by the deadline: the account is still being set up, not "couldn't reach NEAR".
      expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'near_key_unknown' } });
      // The hanging read was aborted after about the 2 s left (real time here), well before the 8 s default.
      const waited = Date.now() - hungAt;
      expect(waited).toBeGreaterThanOrEqual(1_500);
      expect(waited).toBeLessThan(2_900);
      expect(s.t.launcher.label).toBeNull();
    }, 15_000);

    it('the session ending mid-wait stops it: no more reads, the request ends signed out, no popup', async () => {
      const s = await session();
      withKey(s);
      let n = 0;
      let logout: Promise<{ result?: unknown; error?: unknown }> | null = null;
      s.t.browser.backend.rpcLies.set(RPC_FALLBACK, (b) => {
        if (b.params.request_type !== 'view_access_key' || b.params.finality !== 'final') return undefined;
        n += 1;
        if (n === 1) logout = s.t.request('hana_logout');
        return UNKNOWN;
      });
      const reply = await s.t.request('near_signDelegateAction', { network: 'testnet', delegateAction: base64Encode(delegateBytes(s)) });
      expect(reply.error).toMatchObject({ code: 4900 });
      // Fewer than the 9 reads a full wait makes: it stopped once the sign-out landed.
      expect(n).toBeLessThan(1 + NEAR_KEY_SETTLE_PAUSES_MS.length);
      expect(s.t.launcher.label).toBeNull();
      // The sign-out's own reply comes after the request's (it ends the session first, then clears what is stored):
      // awaited here, so its wait never outlives the test (D956's dated line of 2026-12-07).
      expect(logout).not.toBeNull();
      expect(await logout!).toMatchObject({ result: null });
    });

    it('waits until both providers show the key at final, then opens the approval and signs once', async () => {
      const s = await session();
      withKey(s);
      // The primary misses it twice, the fallback (behind it) three times.
      settling(s, { [ENV.rpc]: 2, [RPC_FALLBACK]: 3 });
      const { m, reply } = await approved(s, 'near_signDelegateAction', { network: 'testnet', delegateAction: base64Encode(delegateBytes(s)) });
      expect(m).toMatchObject({ kind: 'near_delegate', context: { nearNetwork: 'testnet' } });
      expect(reply.error).toBeUndefined();
      // The first read and three more, each on both providers; one optimistic read said the key was on its way.
      expect(keyReads(s, 'final').map((c) => c.endpoint).sort()).toEqual([...Array<string>(4).fill(ENV.rpc), ...Array<string>(4).fill(RPC_FALLBACK)].sort());
      expect(keyReads(s, 'optimistic')).toHaveLength(1);
    });

    it('one provider showing the key at final is enough to wait for the other (no optimistic read)', async () => {
      const s = await session();
      withKey(s);
      settling(s, { [RPC_FALLBACK]: 1 });
      const { reply } = await approved(s, 'near_signDelegateAction', { network: 'testnet', delegateAction: base64Encode(delegateBytes(s)) });
      expect(reply.error).toBeUndefined();
      expect(keyReads(s, 'final')).toHaveLength(4);
      expect(keyReads(s, 'optimistic')).toHaveLength(0);
    });

    it('never final within the bound: refused near_key_unknown before any popup, after exactly the bounded re-reads', async () => {
      const s = await session();
      withKey(s);
      settling(s, { [ENV.rpc]: 1_000, [RPC_FALLBACK]: 1_000 });
      const reply = await s.t.request('near_signDelegateAction', { network: 'testnet', delegateAction: base64Encode(delegateBytes(s)) });
      expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'near_key_unknown', chain: 'near' } });
      expect(keyReads(s, 'final')).toHaveLength(2 * (1 + NEAR_KEY_SETTLE_PAUSES_MS.length));
      expect(s.t.launcher.label).toBeNull();
    });

    it('a key that shows nowhere (the account was never activated) is refused at once: no wait', async () => {
      const s = await session();
      const reply = await s.t.request('near_signDelegateAction', { network: 'testnet', delegateAction: base64Encode(delegateBytes(s)) });
      expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'near_key_unknown' } });
      expect(keyReads(s, 'final')).toHaveLength(2);
      expect(keyReads(s, 'optimistic')).toHaveLength(1);
    });

    it('an optimistic read that fails says nothing is on its way: refused at once', async () => {
      const s = await session();
      for (const url of [ENV.rpc, RPC_FALLBACK]) s.t.browser.backend.rpcLies.set(url, (b) => (b.params.request_type !== 'view_access_key' ? undefined : b.params.finality === 'final' ? UNKNOWN : { error: { name: 'INTERNAL_ERROR', cause: { name: 'INTERNAL_ERROR' } } }));
      const reply = await s.t.request('near_signDelegateAction', { network: 'testnet', delegateAction: base64Encode(delegateBytes(s)) });
      expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'near_key_unknown' } });
      expect(keyReads(s, 'final')).toHaveLength(2);
    });

    it('a key already final everywhere: one read per provider, no optimistic read, no wait', async () => {
      const s = await session();
      withKey(s);
      const { reply } = await approved(s, 'near_signDelegateAction', { network: 'testnet', delegateAction: base64Encode(delegateBytes(s)) });
      expect(reply.error).toBeUndefined();
      expect(keyReads(s, 'final')).toHaveLength(2);
      expect(keyReads(s, 'optimistic')).toHaveLength(0);
    });

    it('the checks after the wait run on the final reads made after it (a used nonce is still refused)', async () => {
      const s = await session();
      withKey(s, 276_999_950_000_000);
      settling(s, { [ENV.rpc]: 1, [RPC_FALLBACK]: 1 });
      const reply = await s.t.request('near_signDelegateAction', { network: 'testnet', delegateAction: base64Encode(delegateBytes(s, { nonce: 276_999_950_000_000n })) });
      expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'near_delegate_nonce_used' } });
      expect(keyReads(s, 'final')).toHaveLength(4);
    });
  });

  it('a live app’s delegate action needs no testnet key (its network is the app’s claim, shown as such)', async () => {
    const s = await session({ config: makeConfig({ publishableKey: LIVE }) });
    const { reply } = await approved(s, 'near_signDelegateAction', { network: 'mainnet', delegateAction: base64Encode(delegateBytes(s)) });
    expect(reply.error).toBeUndefined();
  });

  it('a test app: only calls and transfers to *.testnet accounts, refused before any RPC read or popup', async () => {
    const s = await session();
    withKey(s);
    const enc = (actions: NearAction[], receiverId = 'hana-id-guestbook-dev1.testnet') =>
      base64Encode(encodeNearDelegateAction({ senderId: s.addresses.near, receiverId, actions, nonce: nearDelegateNonce({ keyNonce: 0, blockHeight: s.t.browser.backend.nearHeight }), maxBlockHeight: BigInt(s.t.browser.backend.nearHeight + 600), publicKey: key(s.addresses.near) }));
    const reads = s.t.browser.backend.rpcCalls.length;
    const addKey: NearAction = { type: 'addKey', publicKey: { type: 'ed25519', bytes: new Uint8Array(32).fill(9) }, accessKey: { nonce: 0n, permission: { type: 'fullAccess' } } };
    expect((await s.t.request('near_signDelegateAction', { network: 'testnet', delegateAction: enc([CALL, addKey]) })).error).toMatchObject({ code: 4100, data: { reason: 'near_delegate_test_app_action', chain: 'near' } });
    for (const receiver of [s.addresses.near, 'guestbook.near']) {
      expect((await s.t.request('near_signDelegateAction', { network: 'testnet', delegateAction: enc([CALL], receiver) })).error).toMatchObject({ code: 4100, data: { reason: 'near_delegate_test_app_receiver' } });
    }
    expect(s.t.browser.backend.rpcCalls.length).toBe(reads);
    expect(s.t.launcher.label).toBeNull();
    // The hackathon demo's delegate passes.
    const { reply } = await approved(s, 'near_signDelegateAction', { network: 'testnet', delegateAction: enc([CALL]) });
    expect(reply.error).toBeUndefined();
  });

  it('a live app’s delegate action is not restricted to *.testnet calls', async () => {
    const s = await session({ config: makeConfig({ publishableKey: LIVE }) });
    const addKey: NearAction = { type: 'addKey', publicKey: { type: 'ed25519', bytes: new Uint8Array(32).fill(9) }, accessKey: { nonce: 0n, permission: { type: 'fullAccess' } } };
    const da = encodeNearDelegateAction({ senderId: s.addresses.near, receiverId: s.addresses.near, actions: [addKey], nonce: 1n, maxBlockHeight: 2n, publicKey: key(s.addresses.near) });
    const { reply } = await approved(s, 'near_signDelegateAction', { network: 'mainnet', delegateAction: base64Encode(da) });
    expect(reply.error).toBeUndefined();
  });

  it('a local* name alone doesn’t lift the two-provider rule: its vault origin must be loopback too', async () => {
    expect(nearLocalEnv({ name: 'local-dev', vaultOrigin: 'http://localhost:8787' })).toBe(true);
    expect(nearLocalEnv({ name: 'local-dev', vaultOrigin: 'http://127.0.0.1:8787' })).toBe(true);
    expect(nearLocalEnv({ name: 'local-dev', vaultOrigin: 'https://vault.example' })).toBe(false);
    expect(nearLocalEnv({ name: 'sandbox-dev', vaultOrigin: 'http://localhost:8787' })).toBe(false);
    expect(nearLocalEnv({ name: 'local-dev', vaultOrigin: 'not a url' })).toBe(false);
    // A deployed vault whose env is named local*: still fails closed with one provider.
    const s = await session({ env: { ...ENV, name: 'local-test' } });
    withKey(s);
    expect((await s.t.request('near_signDelegateAction', { network: 'testnet', delegateAction: base64Encode(delegateBytes(s)) })).error).toMatchObject({ code: 'api_unavailable', data: { reason: 'near_rpc_single_provider' } });
  });

  it('a test app in an env with one NEAR provider fails closed (near_rpc_single_provider)', async () => {
    const s = await session({ env: ENV });
    withKey(s);
    expect((await s.t.request('near_signDelegateAction', { network: 'testnet', delegateAction: base64Encode(delegateBytes(s)) })).error).toMatchObject({ code: 'api_unavailable', data: { reason: 'near_rpc_single_provider' } });
    expect((await s.t.request('near_signTransaction', { network: 'testnet', transaction: base64Encode(txBytes(s)) })).error).toMatchObject({ code: 'api_unavailable', data: { reason: 'near_rpc_single_provider' } });
  });

  it('refuses a delegate action from another sender (4100)', async () => {
    const s = await session();
    const other = encodeNearDelegateAction({ senderId: 'alice.testnet', receiverId: 'x.testnet', actions: [], nonce: 1n, maxBlockHeight: 1n, publicKey: key(s.addresses.near) });
    expect((await s.t.request('near_signDelegateAction', { network: 'testnet', delegateAction: base64Encode(other) })).error).toMatchObject({ code: 4100, message: 'The request names another address' });
  });
});

describe('near_signMessage (NEP-413)', () => {
  it('names no network (as SEP-53 and EIP-191 messages): a test app may sign it; the signature verifies', async () => {
    const s = await session();
    const nonce = base64Encode(new Uint8Array(32).fill(5));
    const { m, reply } = await approved(s, 'near_signMessage', { message: 'Sign in to Guestbook', recipient: 'guestbook.example', nonce });
    expect(m).toMatchObject({ kind: 'near_message', chain: 'near', context: {} });
    const r = reply.result as { accountId: string; publicKey: string; signature: string };
    expect(r.accountId).toBe(s.addresses.near);
    expect(r.publicKey).toBe(nearPublicKeyString(nearImplicitPublicKey(s.addresses.near)));
    const bytes = encodeNep413Message({ message: 'Sign in to Guestbook', nonce: new Uint8Array(32).fill(5), recipient: 'guestbook.example', callbackUrl: null });
    expect(ed25519.verify(base64Decode(r.signature), nep413Hash(bytes), nearImplicitPublicKey(s.addresses.near))).toBe(true);
  });
});

describe('NEAR key export (vault side)', () => {
  it('hana_export {chain: near} hands the export window the NEAR account', async () => {
    const s = await session();
    const reply = s.t.request('hana_export', { chain: 'near' });
    await waitLauncher(s.t, 'Export key in Journear Passport');
    s.t.launcher.click();
    const w = s.t.opened.at(-1)!;
    s.t.dispatch({ data: { v: 1, t: 'hana:export-hello' }, origin: ENV.authOrigin, source: w });
    expect(await w.next('hana:export-context')).toMatchObject({ chain: 'near', address: s.addresses.near });
    expect((await reply).result).toBeNull();
  });
});

// ---- the NEAR wallet record (D755, D756) ----

describe('the NEAR wallet record', () => {
  type RecordBody = { sessionPublicKey: number[]; issuedAtMs: number; path: string; wallets: Record<string, { address: string; signature: number[] }>; sessionSignature: number[] };
  const recordsOf = (t: Tab) => t.browser.backend.calls.filter((x) => x.path === '/v1/wallets/record').map((c) => c.body as RecordBody);
  const nearApi = (browser: Browser, recorded = true) => {
    browser.backend.app = { ...browser.backend.app, walletChains: ['stellar', 'evm', 'near'] };
    browser.backend.walletRecord = (b) => ({ recorded: true, ...((b.wallets as object) && 'near' in (b.wallets as object) ? (recorded ? { near: true } : { near: false, nearCode: 'no_migration_0019' }) : {}) });
  };
  const waitRecords = async (t: Tab, n: number) => {
    for (let i = 0; i < 400 && recordsOf(t).length < n; i++) await new Promise((r) => setTimeout(r, 5));
    expect(recordsOf(t)).toHaveLength(n);
  };
  const settle = () => new Promise((r) => setTimeout(r, 40));

  it('an SDK of 0.4.0 and an API that takes near: the login records three chains, NEAR signed by its own key, the session over all three', async () => {
    const browser = new Browser();
    nearApi(browser);
    const s = await session({}, browser);
    await waitRecords(s.t, 1);
    const [body] = recordsOf(s.t);
    expect(Object.keys(body!.wallets).sort()).toEqual(['evm', 'near', 'stellar']);
    expect(body!.wallets.near!.address).toBe(s.addresses.near);
    const sessionPk = Uint8Array.from(body!.sessionPublicKey);
    const ctx = { env: ENV.name, signer: ENV.signer, appId: APP_ID, scopeId: SCOPE, path: body!.path, sessionPublicKey: sessionPk, issuedAtMs: body!.issuedAtMs };
    const proof = (c: string) => ({ address: body!.wallets[c]!.address, signature: Uint8Array.from(body!.wallets[c]!.signature) });
    expect(verifyWalletRecord(ctx, 'near', proof('near'))).toBe(s.addresses.near);
    expect(verifyWalletRecordSession(ctx, { stellar: proof('stellar'), evm: proof('evm'), near: proof('near') }, Uint8Array.from(body!.sessionSignature))).toBe(true);
    expect(verifyWalletRecordSession(ctx, { stellar: proof('stellar'), evm: proof('evm') }, Uint8Array.from(body!.sessionSignature))).toBe(false);
    // The API said it recorded NEAR: a reload's unlock sends nothing more.
    const again = await readyTab(browser, { googleJwk: g.jwk, sdk: SDK });
    tabs.push(again);
    await again.ready();
    await settle();
    expect(recordsOf(again)).toHaveLength(1);
  });

  it.each(['0.3.1', '0.0.0'])('an SDK of %s never sends NEAR, at login or at unlock (its partner never sees the account)', async (sdk) => {
    const browser = new Browser();
    nearApi(browser);
    const t = await readyTab(browser, { googleJwk: g.jwk, sdk });
    tabs.push(t);
    await login(t, g);
    await waitRecords(t, 1);
    expect(Object.keys(recordsOf(t)[0]!.wallets).sort()).toEqual(['evm', 'stellar']);
    const again = await readyTab(browser, { googleJwk: g.jwk, sdk });
    tabs.push(again);
    await again.ready();
    await settle();
    expect(recordsOf(again)).toHaveLength(1);
  });

  it('a session from before NEAR records it at the next unlock, once the API takes it, and only until the API says it did', async () => {
    const browser = new Browser();
    // Signed in while the API took Stellar and EVM only.
    const s = await session({}, browser);
    await waitRecords(s.t, 1);
    expect(Object.keys(recordsOf(s.t)[0]!.wallets).sort()).toEqual(['evm', 'stellar']);
    // The API now takes NEAR but can't write it yet (migration 0019 not applied): near: false, a deferral.
    nearApi(browser, false);
    const second = await readyTab(browser, { googleJwk: g.jwk, sdk: SDK });
    tabs.push(second);
    await second.ready();
    await waitRecords(second, 2);
    expect(Object.keys(recordsOf(second)[1]!.wallets).sort()).toEqual(['evm', 'near', 'stellar']);
    await settle();
    const markOf = async () => (await openRecordStore(browser.idb)).get(nearRecordedKey(recordKey(ENV.signer, APP_ID, SCOPE, 0)));
    const sessionPk = Buffer.from(Uint8Array.from(recordsOf(second)[1]!.sessionPublicKey)).toString('hex');
    expect(await markOf()).toEqual({ v: 1, t: 'near-deferred', sessionPk, untilMs: expect.any(Number) });
    const until = ((await markOf()) as { untilMs: number }).untilMs;
    expect(until - browser.timers.now).toBeGreaterThan(NEAR_RECORD_DEFER_MS - 60_000);
    expect(until - browser.timers.now).toBeLessThanOrEqual(NEAR_RECORD_DEFER_MS);
    // D763: within the wait, a reload doesn't resend (an unapplied migration costs one call per wait, not one per load).
    nearApi(browser, true);
    const early = await readyTab(browser, { googleJwk: g.jwk, sdk: SDK });
    tabs.push(early);
    await early.ready();
    await settle();
    expect(recordsOf(early)).toHaveLength(2);
    // After it, the next unlock sends again, is recorded and marked: the one after sends nothing.
    const store = await openRecordStore(browser.idb);
    await store.put(nearRecordedKey(recordKey(ENV.signer, APP_ID, SCOPE, 0)), { v: 1, t: 'near-deferred', sessionPk, untilMs: browser.timers.now - 1 });
    const third = await readyTab(browser, { googleJwk: g.jwk, sdk: SDK });
    tabs.push(third);
    await third.ready();
    await waitRecords(third, 3);
    await settle();
    expect(await markOf()).toEqual({ v: 1, t: 'near-recorded', sessionPk });
    const fourth = await readyTab(browser, { googleJwk: g.jwk, sdk: SDK });
    tabs.push(fourth);
    await fourth.ready();
    await settle();
    expect(recordsOf(fourth)).toHaveLength(3);
  });

  it('a conflict answer (the account listed under another user) defers for a day', async () => {
    const browser = new Browser();
    browser.backend.app = { ...browser.backend.app, walletChains: ['stellar', 'evm', 'near'] };
    browser.backend.walletRecord = () => ({ recorded: true, near: false, nearCode: 'near_account_taken' });
    const s = await session({}, browser);
    await waitRecords(s.t, 1);
    await settle();
    const mark = (await (await openRecordStore(browser.idb)).get(nearRecordedKey(recordKey(ENV.signer, APP_ID, SCOPE, 0)))) as { t: string; untilMs: number };
    expect(mark.t).toBe('near-deferred');
    expect(mark.untilMs - browser.timers.now).toBeGreaterThan(NEAR_RECORD_CONFLICT_DEFER_MS - 60_000);
  });

  it('an older SDK’s reload never backfills NEAR, even with the API taking it', async () => {
    const browser = new Browser();
    const s = await session({}, browser);
    await waitRecords(s.t, 1);
    nearApi(browser);
    const old = await readyTab(browser, { googleJwk: g.jwk, sdk: '0.3.1' });
    tabs.push(old);
    await old.ready();
    await settle();
    expect(recordsOf(old)).toHaveLength(1);
  });
});
