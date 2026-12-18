// Sui in the vault (phase 1): the address and its public key in the addresses (only with the build's `sui` switch and an SDK of
// SUI_SDK_MIN or later), derived again at unlock (never stored), sui_signTransaction behind the approval popup for a
// plain SUI send only, the testnet gas-coin check on every provider (fail closed), sui_signPersonalMessage (phase 2a,
// D1112: readable text only, refused before any popup otherwise, no provider asked), the export's context and the
// wallet record's Sui entry.
import { ed25519 } from '@noble/curves/ed25519';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  SUI_MESSAGE_REFUSALS,
  SUI_REFUSALS,
  SUI_SDK_MIN,
  base64Decode,
  base64Encode,
  isSuiAddress,
  suiAddress,
  suiPersonalMessageSigningDigest,
  suiTransactionDigest,
  suiTransactionSigningDigest,
  utf8,
  verifyWalletRecord,
  verifyWalletRecordSession,
} from '@hana-id/core';
import { chainAddress } from '@hana-id/core/derivation';
import { openRecordStore, recordKey } from '../../src/vault/record.ts';
import { signWalletRecords } from '../../src/vault/wallet-record.ts';
import type { HanaEnv } from '../../src/hana-env.ts';
import { APP_ID, Browser, ENV, type Google, SCOPE, SUI_GRAPHQL, SUI_GRAPHQL_FALLBACK, SUI_MAINNET_GRPC, SUI_MAINNET_GRPC_FALLBACK, type Tab, REJECT_ENDS, answer, endUnapproved, google, login, makeConfig, openApproval, readyTab, waitLauncher } from './harness.ts';
import { SuiGrpcView } from '../../src/vault/sui-grpc.ts';
import { type SuiCoin, type SuiTxOver, coin, reservation, suiSend } from '../sui-bytes.ts';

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

const SDK = SUI_SDK_MIN;
const SUI_ENV: HanaEnv = Object.freeze({ ...ENV, sui: { network: 'testnet' as const, graphql: SUI_GRAPHQL, graphqlFallback: SUI_GRAPHQL_FALLBACK } });
const ONE_PROVIDER: HanaEnv = Object.freeze({ ...ENV, sui: { network: 'testnet' as const, graphql: SUI_GRAPHQL } });
const LIVE = 'pk_live_1111111111111111111111';
const GAS = coin(0x11);

interface SuiSession {
  t: Tab;
  addresses: { stellar: string; evm: string; near: string; sui: string; suiPublicKey: string };
}

/** Each provider knows `coins` as the address's own (GAS by default). */
const knows = (t: Tab, owner: string, coins: SuiCoin[] = [GAS], providers = [SUI_GRAPHQL, SUI_GRAPHQL_FALLBACK]) => {
  for (const p of providers) t.browser.backend.suiObjects.set(p, new Map(coins.map((c) => [`${c.objectId}@${c.version}`, { digest: c.digest, owner }])));
};

async function session(o: Parameters<typeof readyTab>[1] = {}, browser = new Browser()): Promise<SuiSession> {
  const t = await readyTab(browser, { googleJwk: g.jwk, sdk: SDK, env: SUI_ENV, ...o });
  tabs.push(t);
  const { reply } = await login(t, g);
  const addresses = (reply.result as { addresses: SuiSession['addresses'] }).addresses;
  knows(t, addresses.sui);
  return { t, addresses };
}

const tx = (s: SuiSession, over: SuiTxOver = {}) => base64Encode(suiSend(s.addresses.sui, over));

/** Sends a sign request and answers the approval popup; returns the request the popup was shown. */
async function approved(s: SuiSession, params: unknown, approve = true) {
  const reply = s.t.request('sui_signTransaction', params);
  await waitLauncher(s.t, 'Review in Journear Passport');
  const popup = openApproval(s.t);
  const m = await popup.next('hana:approve-request');
  answer(s.t, popup, m, approve);
  return { m, reply: await reply };
}

describe('addresses', () => {
  it(`an SDK of ${SDK} in a build with the switch on gets sui: a canonical address of its own key (not Solana's or NEAR's)`, async () => {
    const s = await session();
    expect(isSuiAddress(s.addresses.sui)).toBe(true);
    expect(s.addresses.sui.slice(2)).not.toBe(s.addresses.near);
    const status = (await s.t.request('hana_status')).result as { addresses: Record<string, string> };
    expect(status.addresses).toEqual(s.addresses);
    const changed = s.t.events.filter((e) => e.event === 'accountsChanged').at(-1)!.data as { addresses: Record<string, string> };
    expect(changed.addresses).toEqual(s.addresses);
  });

  it('sui comes with suiPublicKey: the derivation’s Sui key (base64), whose address it is, in status and accountsChanged too; not Solana’s key', async () => {
    const s = await session();
    const key = base64Decode(s.addresses.suiPublicKey);
    expect(key).toHaveLength(32);
    expect(base64Encode(key)).toBe(s.addresses.suiPublicKey);
    expect(suiAddress(key)).toBe(s.addresses.sui);
    // The key that signs (a signature's last 32 bytes) is this one.
    const { reply } = await approved(s, { network: 'testnet', transaction: tx(s) });
    expect(base64Decode((reply.result as { signature: string }).signature).subarray(65)).toEqual(key);
    const status = (await s.t.request('hana_status')).result as { addresses: Record<string, string> };
    expect(status.addresses.suiPublicKey).toBe(s.addresses.suiPublicKey);
  });

  it('beside Solana in a build with both switches on, each its own address', async () => {
    const env = { ...SUI_ENV, solana: { network: 'devnet' as const, rpc: 'https://solana-rpc.test' } };
    const t = await readyTab(new Browser(), { googleJwk: g.jwk, sdk: SDK, env });
    tabs.push(t);
    const { reply } = await login(t, g);
    const a = (reply.result as { addresses: Record<string, string> }).addresses;
    expect(Object.keys(a).sort()).toEqual(['evm', 'near', 'solana', 'stellar', 'sui', 'suiPublicKey']);
  });

  it.each(['0.8.0', '0.4.0'])('an SDK of %s gets no sui, can’t export it nor sign for it', async (sdk) => {
    const t = await readyTab(new Browser(), { googleJwk: g.jwk, sdk, env: SUI_ENV });
    tabs.push(t);
    const { reply } = await login(t, g);
    expect(Object.keys((reply.result as { addresses: object }).addresses).sort()).toEqual(['evm', 'near', 'stellar']);
    expect((await t.request('hana_status')).result).not.toHaveProperty('addresses.suiPublicKey');
    expect((await t.request('hana_export', { chain: 'sui' })).error).toMatchObject({ code: 4200 });
    const anyTx = base64Encode(suiSend(`0x${'05'.repeat(32)}`));
    expect((await t.request('sui_signTransaction', { network: 'testnet', transaction: anyTx })).error).toMatchObject({ code: 4200, message: 'This session has no Sui address' });
    expect(t.browser.backend.suiCalls).toHaveLength(0);
    expect(t.launcher.label).toBeNull();
  });

  it('a build with the switch off reports no sui to any SDK, refuses Sui signing and export, and asks no provider', async () => {
    const t = await readyTab(new Browser(), { googleJwk: g.jwk, sdk: SDK, env: ENV });
    tabs.push(t);
    const { reply } = await login(t, g);
    expect((reply.result as { addresses: { sui?: string } }).addresses.sui).toBeUndefined();
    expect(reply.result).not.toHaveProperty('addresses.suiPublicKey');
    const anyTx = base64Encode(suiSend(`0x${'05'.repeat(32)}`));
    expect((await t.request('sui_signTransaction', { network: 'testnet', transaction: anyTx })).error).toMatchObject({ code: 4200, message: 'This session has no Sui address' });
    expect((await t.request('hana_export', { chain: 'sui' })).error).toMatchObject({ code: 4200 });
    expect(t.browser.backend.suiCalls).toHaveLength(0);
    expect(t.launcher.label).toBeNull();
  });

  it('the record keeps exactly {stellar, evm}; a reload derives the same Sui address and key again at unlock', async () => {
    const browser = new Browser();
    const s = await session({}, browser);
    const record = (await (await openRecordStore(browser.idb)).get(recordKey(ENV.signer, APP_ID, SCOPE, 0))) as { addresses: object };
    expect(record.addresses).toEqual({ stellar: s.addresses.stellar, evm: s.addresses.evm });
    const again = await readyTab(browser, { googleJwk: g.jwk, sdk: SDK, env: SUI_ENV });
    tabs.push(again);
    expect((await again.ready()).addresses).toEqual(s.addresses);
  });
});

describe('sui_signTransaction', () => {
  it('shows a sui_tx request from the Sui address on testnet and signs exactly its bytes, with Sui’s intent', async () => {
    const s = await session();
    const bytes = suiSend(s.addresses.sui);
    const { m, reply } = await approved(s, { network: 'testnet', transaction: base64Encode(bytes) });
    expect(m).toMatchObject({ kind: 'sui_tx', chain: 'sui', address: s.addresses.sui, context: { suiNetwork: 'testnet' } });
    expect(Buffer.from(m.bytes as Uint8Array).equals(Buffer.from(bytes))).toBe(true);
    const r = reply.result as { bytes: string; signature: string; digest: string };
    expect(Buffer.from(base64Decode(r.bytes)).equals(Buffer.from(bytes))).toBe(true);
    expect(r.digest).toBe(suiTransactionDigest(bytes));
    const serialized = base64Decode(r.signature);
    expect(serialized).toHaveLength(97);
    expect(serialized[0]).toBe(0);
    const pk = serialized.subarray(65);
    expect(suiAddress(pk)).toBe(s.addresses.sui);
    // Over BLAKE2b-256 of the intent [0, 0, 0] and the bytes (core checks it against @mysten/sui's own signer).
    const intentDigest = suiTransactionSigningDigest(bytes);
    expect(ed25519.verify(serialized.subarray(1, 65), intentDigest, pk)).toBe(true);
  });

  it('asks every provider, every time, for the gas coins at their versions; no credentials, no referrer', async () => {
    const s = await session();
    await approved(s, { network: 'testnet', transaction: tx(s) });
    // A second request (refused: the coin is unknown) asks both again.
    expect((await s.t.request('sui_signTransaction', { network: 'testnet', transaction: tx(s, { coins: [coin(0x44)] }) })).error).toMatchObject({ data: { reason: 'sui_gas_unknown' } });
    for (const p of [SUI_GRAPHQL, SUI_GRAPHQL_FALLBACK]) {
      const mine = s.t.browser.backend.suiCalls.filter((c) => c.endpoint === p);
      expect(mine).toHaveLength(2);
      expect(mine[0]!.variables).toEqual({ keys: [{ address: GAS.objectId, version: Number(GAS.version) }] });
      for (const c of mine) expect(c.init).toMatchObject({ method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error' });
    }
  });

  it('a rejection signs nothing (4001)', async () => {
    const s = await session();
    expect((await approved(s, { network: 'testnet', transaction: tx(s) }, false)).reply.error?.code).toBe(4001);
  });

  it('D1156: every unapproved end says why in data.reason, for sui_signTransaction and sui_signPersonalMessage (an SDK of 0.9.0)', async () => {
    const s = await session();
    for (const [method, params] of [
      ['sui_signTransaction', () => ({ network: 'testnet', transaction: tx(s) })],
      ['sui_signPersonalMessage', () => ({ message: base64Encode(utf8('Hello')) })],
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

  it('the same for a live app: testnet only, the same checks', async () => {
    const s = await session({ config: makeConfig({ publishableKey: LIVE }) });
    const { m, reply } = await approved(s, { network: 'testnet', transaction: tx(s) });
    expect(m.context).toEqual({ suiNetwork: 'testnet' });
    expect(reply.error).toBeUndefined();
  });

  it.each([
    ['a Move call', { moveCall: true }, 'sui_move_call'],
    ['sponsored gas', { gasOwner: `0x${'09'.repeat(32)}` }, 'sui_sponsored'],
    ['a zero amount', { mist: 0n }, 'sui_zero_amount'],
  ] as const)('refuses %s before any popup or provider read, in the rule’s words (4100)', async (_, over, reason) => {
    const s = await session();
    const reply = await s.t.request('sui_signTransaction', { network: 'testnet', transaction: tx(s, over) });
    expect(reply.error).toEqual({ code: 4100, message: SUI_REFUSALS[reason], data: { reason, chain: 'sui' } });
    expect(s.t.launcher.label).toBeNull();
    expect(s.t.browser.backend.suiCalls).toHaveLength(0);
  });

  it('refuses a send to oneself, one from another address, and bytes that don’t decode', async () => {
    const s = await session();
    expect((await s.t.request('sui_signTransaction', { network: 'testnet', transaction: tx(s, { to: s.addresses.sui }) })).error).toMatchObject({ code: 4100, data: { reason: 'sui_send_to_self' } });
    const other = `0x${'09'.repeat(32)}`;
    expect((await s.t.request('sui_signTransaction', { network: 'testnet', transaction: base64Encode(suiSend(other)) })).error).toMatchObject({ code: 4100, data: { reason: 'sui_other_sender' } });
    expect((await s.t.request('sui_signTransaction', { network: 'testnet', transaction: base64Encode(Uint8Array.of(1, 2, 3)) })).error).toMatchObject({ code: 4100, data: { reason: 'invalid_request' } });
    expect(s.t.launcher.label).toBeNull();
    expect(s.t.browser.backend.suiCalls).toHaveLength(0);
  });

  it('refuses gas coins a provider doesn’t vouch for (a mainnet or stale coin, or another’s), before any popup', async () => {
    const s = await session();
    expect((await s.t.request('sui_signTransaction', { network: 'testnet', transaction: tx(s, { coins: [coin(0x11, 8n)] }) })).error).toMatchObject({
      code: 4100,
      message: 'This transaction’s gas coins aren’t on Sui testnet: build it again from a testnet RPC',
      data: { reason: 'sui_gas_unknown', chain: 'sui' },
    });
    // One provider alone can't vouch: the fallback doesn't know it.
    s.t.browser.backend.suiObjects.set(SUI_GRAPHQL_FALLBACK, new Map());
    expect((await s.t.request('sui_signTransaction', { network: 'testnet', transaction: tx(s) })).error).toMatchObject({ code: 4100, data: { reason: 'sui_gas_unknown' } });
    // A coin of another owner.
    knows(s.t, `0x${'09'.repeat(32)}`);
    expect((await s.t.request('sui_signTransaction', { network: 'testnet', transaction: tx(s) })).error).toMatchObject({ code: 4100, data: { reason: 'sui_gas_unknown' } });
    expect(s.t.launcher.label).toBeNull();
  });

  it('a fee from the address balance beside a coin: only the coin looked up; signed', async () => {
    const s = await session();
    const both = await approved(s, { network: 'testnet', transaction: tx(s, { coins: [reservation(s.addresses.sui), GAS] }) });
    expect(both.reply.result).toMatchObject({ digest: expect.any(String) });
    for (const p of [SUI_GRAPHQL, SUI_GRAPHQL_FALLBACK]) {
      expect(s.t.browser.backend.suiCalls.filter((c) => c.endpoint === p).at(-1)!.variables).toEqual({ keys: [{ address: GAS.objectId, version: Number(GAS.version) }] });
    }
  });

  it('a fee from the address balance alone: the providers asked the chain only; signed', async () => {
    const s = await session();
    const alone = await approved(s, { network: 'testnet', transaction: tx(s, { coins: [reservation(s.addresses.sui)] }) });
    expect(alone.reply.result).toMatchObject({ digest: expect.any(String) });
    for (const p of [SUI_GRAPHQL, SUI_GRAPHQL_FALLBACK]) expect(s.t.browser.backend.suiCalls.filter((c) => c.endpoint === p).at(-1)!.variables).toBeUndefined();
    // Alone, a provider that isn't testnet still fails it closed.
    s.t.browser.backend.suiChain.set(SUI_GRAPHQL_FALLBACK, '4btiuiMPvEENsttpZC7CZ53DruC3MAgfznDbASZ7DR6S');
    expect((await s.t.request('sui_signTransaction', { network: 'testnet', transaction: tx(s, { coins: [reservation(s.addresses.sui)] }) })).error).toMatchObject({ data: { reason: 'sui_rpc_unavailable' } });
  });

  it('refuses a mainnet reservation, another address’s, an empty one, or no payment, before any provider is asked', async () => {
    const s = await session();
    const before = s.t.browser.backend.suiCalls.length;
    const cases: [SuiCoin[], string][] = [
      [[reservation(s.addresses.sui, 5n, '4btiuiMPvEENsttpZC7CZ53DruC3MAgfznDbASZ7DR6S'), GAS], 'sui_other_network'],
      [[reservation(`0x${'09'.repeat(32)}`), GAS], 'sui_other_inputs'],
      [[reservation(s.addresses.sui, 0n)], 'sui_no_gas_payment'],
      [[], 'sui_no_gas_payment'],
    ];
    for (const [coins, reason] of cases) {
      expect((await s.t.request('sui_signTransaction', { network: 'testnet', transaction: tx(s, { coins }) })).error, reason).toEqual({ code: 4100, message: SUI_REFUSALS[reason as keyof typeof SUI_REFUSALS], data: { reason, chain: 'sui' } });
    }
    expect(s.t.browser.backend.suiCalls.length).toBe(before);
    expect(s.t.launcher.label).toBeNull();
  });

  it('fails closed when any provider is down or is not testnet (its chain identifier)', async () => {
    const s = await session();
    s.t.browser.backend.suiDown.add(SUI_GRAPHQL_FALLBACK);
    expect((await s.t.request('sui_signTransaction', { network: 'testnet', transaction: tx(s) })).error).toMatchObject({
      code: 'api_unavailable',
      message: 'Journear couldn’t check this transaction on Sui testnet, try again',
      data: { reason: 'sui_rpc_unavailable' },
    });
    s.t.browser.backend.suiDown.clear();
    s.t.browser.backend.suiChain.set(SUI_GRAPHQL, '4btiuiMPvEENsttpZC7CZ53DruC3MAgfznDbASZ7DR6S');
    expect((await s.t.request('sui_signTransaction', { network: 'testnet', transaction: tx(s) })).error).toMatchObject({ code: 'api_unavailable', data: { reason: 'sui_rpc_unavailable' } });
    expect(s.t.launcher.label).toBeNull();
  });

  it('an env with one provider: that provider’s answer is the check', async () => {
    const s = await session({ env: ONE_PROVIDER });
    const { reply } = await approved(s, { network: 'testnet', transaction: tx(s) });
    expect(reply.error).toBeUndefined();
    expect(new Set(s.t.browser.backend.suiCalls.map((c) => c.endpoint))).toEqual(new Set([SUI_GRAPHQL]));
  });

  it('is never auto-approved: no policy is read for it', async () => {
    const s = await session();
    const before = s.t.browser.backend.calls.filter((c) => c.path.startsWith('/v1/policy')).length;
    await approved(s, { network: 'testnet', transaction: tx(s) });
    expect(s.t.browser.backend.calls.filter((c) => c.path.startsWith('/v1/policy')).length).toBe(before);
  });
});

describe('sui_signPersonalMessage', () => {
  const m64 = (bytes: Uint8Array) => ({ message: base64Encode(bytes) });
  async function approvedMessage(s: SuiSession, params: unknown, approve = true) {
    const reply = s.t.request('sui_signPersonalMessage', params);
    await waitLauncher(s.t, 'Review in Journear Passport');
    const popup = openApproval(s.t);
    const m = await popup.next('hana:approve-request');
    answer(s.t, popup, m, approve);
    return { m, reply: await reply };
  }
  /** The signature verifies over the personal-message intent digest of `bytes`, by the session's Sui key. */
  const verifies = (r: { address: string; signature: string }, bytes: Uint8Array, address: string) => {
    const serialized = base64Decode(r.signature);
    const pk = serialized.subarray(65);
    return r.address === address && serialized.length === 97 && serialized[0] === 0 && suiAddress(pk) === address && ed25519.verify(serialized.subarray(1, 65), suiPersonalMessageSigningDigest(bytes), pk);
  };

  it('shows a sui_message request with no network and signs the bytes under the personal-message intent; no provider asked', async () => {
    const s = await session();
    // 34 bytes: a 32-byte message would be a blind hash (refused for a test app, D1147).
    const bytes = utf8('Sign in to Partner App\nNonce: 4242');
    const { m, reply } = await approvedMessage(s, m64(bytes));
    expect(m).toMatchObject({ kind: 'sui_message', chain: 'sui', address: s.addresses.sui, context: {} });
    expect(Buffer.from(m.bytes as Uint8Array).equals(Buffer.from(bytes))).toBe(true);
    const r = reply.result as { address: string; signature: string };
    expect(verifies(r, bytes, s.addresses.sui)).toBe(true);
    // Not a transaction signature over the same bytes.
    const serialized = base64Decode(r.signature);
    expect(ed25519.verify(serialized.subarray(1, 65), suiTransactionSigningDigest(bytes), serialized.subarray(65))).toBe(false);
    expect(s.t.browser.backend.suiCalls).toHaveLength(0);
  });

  it.each([
    ['a Sui sign-in for the page’s site (CRLF)', (me: string) => `app.example wants you to sign in with your Sui account:\r\n${me}\r\n\r\nNonce: 1`],
    ['a Sui sign-in for another site (the window warns; the user decides)', (me: string) => `evil.example wants you to sign in with your Sui account:\n${me}`],
    ['Tamil', () => 'வணக்கம், இந்த செய்தியைப் படித்து கையொப்பமிடுங்கள்.'],
    ['Hindi', () => 'नमस्ते दुनिया'],
    ['Hindi with three marks on one letter (D1119)', () => 'ज़िंदगी पढ़ें'],
    ['Thai', () => 'สวัสดีครับ ที่นี่'],
    ['Arabic with vowel marks', () => 'مَرْحَبًا بِكُمْ'],
    ['a tab first', () => '\tIndented'],
  ])('signs %s', async (_, make) => {
    const s = await session();
    const bytes = utf8(make(s.addresses.sui));
    const { reply } = await approvedMessage(s, m64(bytes));
    expect(verifies(reply.result as { address: string; signature: string }, bytes, s.addresses.sui)).toBe(true);
  });

  it('a rejection signs nothing (4001)', async () => {
    const s = await session();
    expect((await approvedMessage(s, m64(utf8('Hello')), false)).reply.error?.code).toBe(4001);
  });

  it('is never auto-approved: no policy is read for it', async () => {
    const s = await session();
    const before = s.t.browser.backend.calls.filter((c) => c.path.startsWith('/v1/policy')).length;
    await approvedMessage(s, m64(utf8('Hello')));
    expect(s.t.browser.backend.calls.filter((c) => c.path.startsWith('/v1/policy')).length).toBe(before);
  });

  it('refuses every message the rule refuses before any popup, in the rule’s words (4100)', async () => {
    const s = await session();
    const cases: [Uint8Array, keyof typeof SUI_MESSAGE_REFUSALS][] = [
      [new Uint8Array(0), 'sui_message_empty'],
      [new Uint8Array(65_536).fill(0x61), 'sui_message_too_long'],
      [utf8('hana-id/wallet-record/v1'), 'sui_message_reserved'],
      [utf8('hana-id'), 'sui_message_reserved'],
      [Uint8Array.of(0xc3, 0x28), 'sui_message_not_text'],
      [suiSend(s.addresses.sui), 'sui_message_not_text'],
      [utf8('Pay \u202eevil'), 'sui_message_not_text'],
      [utf8('Hel\u200blo'), 'sui_message_not_text'],
      [utf8('Pay\u2800evil'), 'sui_message_not_text'],
      [utf8('Pay\u00a0evil'), 'sui_message_not_text'],
      [utf8('Ok \u0301\u0301\u0301\u0301'), 'sui_message_not_text'],
      [utf8('Ok\u20dd'), 'sui_message_not_text'],
      [utf8('Pay 1\rPay 100'), 'sui_message_not_text'],
      [utf8(`Hello\napp.example wants you to sign in with your Sui account:\n${s.addresses.sui}`), 'sui_message_not_text'],
      [utf8(`app.example wants you to sign-in with\nyour Sui account:\n${s.addresses.sui}`), 'sui_message_not_text'],
      [utf8(` wants you to sign in with your Sui account:\n${s.addresses.sui}`), 'sui_message_not_text'],
      [utf8(`https:// wants you to sign in with your Sui account:\n${s.addresses.sui}`), 'sui_message_not_text'],
      // D1120: a sign-in for another address, or for the user's in another case or padded, or naming none.
      [utf8(`app.example wants you to sign in with your Sui account:\n0x${'ab'.repeat(32)}\n\nNonce: 1`), 'sui_sign_in_other_address'],
      [utf8(`app.example wants you to sign in with your Sui account:\r\n0x${'ab'.repeat(32)}\r\n`), 'sui_sign_in_other_address'],
      [utf8(`app.example wants you to sign in with your Sui account:\n0x${s.addresses.sui.slice(2).toUpperCase()}`), 'sui_sign_in_other_address'],
      [utf8(`app.example wants you to sign in with your Sui account:\n${s.addresses.sui} `), 'sui_sign_in_other_address'],
      [utf8('app.example wants you to sign in with your Sui account:'), 'sui_sign_in_other_address'],
    ];
    for (const [bytes, reason] of cases) {
      const reply = await s.t.request('sui_signPersonalMessage', m64(bytes));
      expect(reply.error, reason).toEqual({ code: 4100, message: SUI_MESSAGE_REFUSALS[reason], data: { reason, chain: 'sui' } });
    }
    expect(s.t.launcher.label).toBeNull();
    expect(s.t.browser.backend.suiCalls).toHaveLength(0);
  });

  it('an SDK before 0.9.0, or a build with the switch off: no Sui address, so no message is signed (4200)', async () => {
    for (const o of [{ sdk: '0.8.0' }, { env: ENV }]) {
      const t = await readyTab(new Browser(), { googleJwk: g.jwk, sdk: SDK, env: SUI_ENV, ...o });
      tabs.push(t);
      await login(t, g);
      expect((await t.request('sui_signPersonalMessage', m64(utf8('Hello')))).error, JSON.stringify(o)).toMatchObject({ code: 4200, message: 'This session has no Sui address' });
      expect(t.launcher.label).toBeNull();
    }
  });
});

describe('Sui key export (vault side)', () => {
  it('hana_export {chain: sui} hands the export window the Sui address', async () => {
    const s = await session();
    const reply = s.t.request('hana_export', { chain: 'sui' });
    await waitLauncher(s.t, 'Export key in Journear Passport');
    s.t.launcher.click();
    const w = s.t.opened.at(-1)!;
    s.t.dispatch({ data: { v: 1, t: 'hana:export-hello' }, origin: ENV.authOrigin, source: w });
    expect(await w.next('hana:export-context')).toMatchObject({ chain: 'sui', address: s.addresses.sui });
    expect((await reply).result).toBeNull();
  });
});

describe('the Sui wallet record', () => {
  type RecordBody = { sessionPublicKey: number[]; issuedAtMs: number; path: string; wallets: Record<string, { address: string; signature: number[] }>; sessionSignature: number[] };
  const recordsOf = (t: Tab) => t.browser.backend.calls.filter((x) => x.path === '/v1/wallets/record').map((c) => c.body as RecordBody);
  const api = (browser: Browser, walletChains: unknown) => {
    browser.backend.app = { ...browser.backend.app, walletChains };
    browser.backend.walletRecord = () => ({ recorded: true, near: true });
  };
  const waitRecords = async (t: Tab, n: number) => {
    for (let i = 0; i < 400 && recordsOf(t).length < n; i++) await new Promise((r) => setTimeout(r, 5));
    expect(recordsOf(t)).toHaveLength(n);
  };

  it('with the switch on, an SDK of 0.9.0 and an API that takes sui: four chains, Sui by its own key, the session over all four (v4)', async () => {
    const browser = new Browser();
    api(browser, ['stellar', 'evm', 'near', 'sui']);
    const s = await session({}, browser);
    await waitRecords(s.t, 1);
    const [body] = recordsOf(s.t);
    expect(Object.keys(body!.wallets).sort()).toEqual(['evm', 'near', 'stellar', 'sui']);
    expect(body!.wallets.sui!.address).toBe(s.addresses.sui);
    expect(body!.wallets.sui!.signature).toHaveLength(97);
    const ctx = { env: SUI_ENV.name, signer: SUI_ENV.signer, appId: APP_ID, scopeId: SCOPE, path: body!.path, sessionPublicKey: Uint8Array.from(body!.sessionPublicKey), issuedAtMs: body!.issuedAtMs };
    const proof = (c: string) => ({ address: body!.wallets[c]!.address, signature: Uint8Array.from(body!.wallets[c]!.signature) });
    expect(verifyWalletRecord(ctx, 'sui', proof('sui'))).toBe(s.addresses.sui);
    const sig = Uint8Array.from(body!.sessionSignature);
    expect(verifyWalletRecordSession(ctx, { stellar: proof('stellar'), evm: proof('evm'), near: proof('near'), sui: proof('sui') }, sig)).toBe(true);
    expect(verifyWalletRecordSession(ctx, { stellar: proof('stellar'), evm: proof('evm'), near: proof('near') }, sig)).toBe(false);
  });

  it('beside Solana: five chains in one body', async () => {
    const browser = new Browser();
    api(browser, ['stellar', 'evm', 'near', 'solana', 'sui']);
    const env = { ...SUI_ENV, solana: { network: 'devnet' as const, rpc: 'https://solana-rpc.test' } };
    const s = await session({ env }, browser);
    await waitRecords(s.t, 1);
    expect(Object.keys(recordsOf(s.t)[0]!.wallets).sort()).toEqual(['evm', 'near', 'solana', 'stellar', 'sui']);
  });

  it('an API that doesn’t list sui, an SDK before 0.9.0, or a build with the switch off, never sends Sui', async () => {
    for (const [walletChains, o] of [
      [['stellar', 'evm', 'near'], {}],
      [['stellar', 'evm', 'near', 'Sui'], {}],
      [['stellar', 'evm', 'near', 'sui'], { sdk: '0.8.0' }],
      [['stellar', 'evm', 'near', 'sui'], { env: ENV }],
    ] as const) {
      const browser = new Browser();
      api(browser, walletChains);
      const t = await readyTab(browser, { googleJwk: g.jwk, sdk: SDK, env: SUI_ENV, ...o });
      tabs.push(t);
      await login(t, g);
      await waitRecords(t, 1);
      expect(Object.keys(recordsOf(t)[0]!.wallets).sort(), JSON.stringify([walletChains, o])).toEqual(['evm', 'near', 'stellar']);
    }
  });
});

describe('signWalletRecords with Sui', () => {
  it('refuses a Sui record without the NEAR one (no such body), before any key is used', async () => {
    const kp = (await crypto.subtle.generateKey({ name: 'Ed25519' }, false, ['sign', 'verify'])) as CryptoKeyPair;
    const prk = new Uint8Array(32).fill(3);
    const ctx = { env: ENV.name, signer: ENV.signer, appId: APP_ID, scopeId: SCOPE, path: `${SCOPE}#google#1#0`, sessionPublicKey: new Uint8Array(32).fill(1), issuedAtMs: 1 };
    const a = { stellar: chainAddress(prk, 'stellar'), evm: chainAddress(prk, 'evm'), sui: chainAddress(prk, 'sui') };
    await expect(signWalletRecords(prk, kp.privateKey, ctx, a)).rejects.toThrow(/NEAR/u);
    const four = await signWalletRecords(prk, kp.privateKey, ctx, { ...a, near: chainAddress(prk, 'near') });
    expect(Object.keys(four.body.wallets)).toEqual(['stellar', 'evm', 'near', 'sui']);
  });
});

// M2e (D1166's Sui note): Sui mainnet's gRPC-web provider pair. Its view is built only in a demo build (a test app in a
// dev testnet env) whose env has `sui` and `suiMainnet`; no mainnet request reaches it in M2 (the port takes only
// testnet). M2g: a testnet request in such a build is also asked of it (the test-send check, below). Hostile cases are
// marked H.
describe('Sui mainnet providers (M2e): built only in a demo build, asked by no mainnet request outside the demo’s rule', () => {
  const MAINNET_PAIR = { grpc: SUI_MAINNET_GRPC, grpcFallback: SUI_MAINNET_GRPC_FALLBACK };
  const WITH_MAINNET: HanaEnv = Object.freeze({ ...SUI_ENV, suiMainnet: MAINNET_PAIR });
  const mainnetView = (t: Tab) => (t.vault as unknown as { suiMainnet: unknown }).suiMainnet;

  it('a test app in a dev testnet build with the field: the view is built; a testnet request is checked on testnet and, M2g, asked of mainnet too', async () => {
    const s = await session({ env: WITH_MAINNET });
    expect(mainnetView(s.t)).toBeInstanceOf(SuiGrpcView);
    const { reply } = await approved(s, { network: 'testnet', transaction: tx(s) });
    expect(reply.error).toBeUndefined();
    expect(new Set(s.t.browser.backend.suiMainnetCalls.map((c) => new URL(c.url).origin))).toEqual(new Set([SUI_MAINNET_GRPC, SUI_MAINNET_GRPC_FALLBACK]));
    expect(new Set(s.t.browser.backend.suiCalls.map((c) => c.endpoint))).toEqual(new Set([SUI_GRAPHQL, SUI_GRAPHQL_FALLBACK]));
  });

  it('without the field: no mainnet view', async () => {
    const s = await session();
    expect(mainnetView(s.t)).toBeNull();
  });

  it('H a live app, even in a dev build with the field: no mainnet view, and its testnet request asks no mainnet provider', async () => {
    const s = await session({ env: WITH_MAINNET, config: makeConfig({ publishableKey: LIVE }) });
    expect(mainnetView(s.t)).toBeNull();
    const { reply } = await approved(s, { network: 'testnet', transaction: tx(s) });
    expect(reply.error).toBeUndefined();
    expect(s.t.browser.backend.suiMainnetCalls).toEqual([]);
  });

  it.each<[string, HanaEnv]>([
    ['a production build (not a dev env)', Object.freeze({ ...WITH_MAINNET, devEnv: false })],
    // HanaEnv's type takes only testnet; the vault's demoBuild checks the network anyway.
    ['a mainnet env', Object.freeze({ ...WITH_MAINNET, network: 'mainnet' }) as unknown as HanaEnv],
  ])('H a test app in %s with the field: no mainnet view, no mainnet provider asked', async (_, env) => {
    const t = await readyTab(new Browser(), { googleJwk: g.jwk, sdk: SDK, env });
    tabs.push(t);
    await login(t, g).catch(() => undefined);
    expect(mainnetView(t)).toBeNull();
    expect(t.browser.backend.suiMainnetCalls).toEqual([]);
  });

  it.each<[string, { grpc: string; grpcFallback: string }, string]>([
    ['one host twice', { grpc: SUI_MAINNET_GRPC, grpcFallback: `${SUI_MAINNET_GRPC}/` }, 'Sui mainnet: the two providers must be on two hosts'],
    ['a port', { grpc: SUI_MAINNET_GRPC, grpcFallback: `${SUI_MAINNET_GRPC_FALLBACK}:8443` }, 'Sui mainnet: a provider names a port'],
  ])('H a pair the view refuses (%s): the vault still starts, mainnet stays off (null), a warning; testnet requests fail closed (no popup)', async (_, pair, why) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const s = await session({ env: Object.freeze({ ...SUI_ENV, suiMainnet: pair }) });
      expect(mainnetView(s.t)).toBeNull();
      expect(warn.mock.calls.some((c) => String(c[0]).includes(`Sui mainnet is off: its providers were refused (${why})`))).toBe(true);
      // The manifest asked for the test-send check and it can't run: refused, never let through unchecked.
      const reply = await s.t.request('sui_signTransaction', { network: 'testnet', transaction: tx(s) });
      expect(reply.result).toBeUndefined();
      expect(reply.error).toEqual({ code: 'api_unavailable', message: 'The request could not be signed', data: { reason: 'sui_mainnet_check_unavailable', chain: 'sui' } });
      expect(s.t.launcher.label).toBeNull();
      expect(s.t.browser.backend.suiMainnetCalls).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });

  it('H a field without the sui block: no mainnet view (the sub-block lives inside it)', async () => {
    const t = await readyTab(new Browser(), { googleJwk: g.jwk, sdk: SDK, env: Object.freeze({ ...ENV, suiMainnet: MAINNET_PAIR }) });
    tabs.push(t);
    await login(t, g);
    expect(mainnetView(t)).toBeNull();
  });

  // M3e: `mainnet` itself is a port name now; without the demo's rule it is refused before any fetch
  // (sui-mainnet-demo.test.ts has every gate). Here a build with the view but no `demoSends` flag:
  it('H a port request naming mainnet without the env’s demoSends flag: refused (mainnet_not_allowed), no fetch, no popup', async () => {
    const s = await session({ env: WITH_MAINNET });
    const reply = await s.t.request('sui_signTransaction', { network: 'mainnet', transaction: tx(s) });
    expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'mainnet_not_allowed', chain: 'sui', network: 'mainnet' } });
    expect(s.t.browser.backend.suiCalls).toEqual([]);
    expect(s.t.browser.backend.suiMainnetCalls).toEqual([]);
    expect(s.t.launcher.label).toBeNull();
  });

  it.each(['mainnet-beta', 'Mainnet', 'devnet', 'sui:mainnet'])('H a port request naming %s: dropped as a bad request; no reply, no fetch, no popup, nothing signed', async (network) => {
    const s = await session({ env: WITH_MAINNET });
    expect(mainnetView(s.t)).toBeInstanceOf(SuiGrpcView);
    s.t.port.postMessage({ v: 1, id: 'bad-network', method: 'sui_signTransaction', params: { network, transaction: tx(s) } });
    // A request after it is answered, so the bad one was read (and dropped) first; then a moment more for any late work.
    expect((await s.t.request('hana_status')).error).toBeUndefined();
    await new Promise((r) => setTimeout(r, 50));
    expect(s.t.replies.filter((r) => r.id === 'bad-network')).toEqual([]);
    expect(s.t.browser.backend.suiCalls).toEqual([]);
    expect(s.t.browser.backend.suiMainnetCalls).toEqual([]);
    expect(s.t.launcher.label).toBeNull();
    // The same transaction for testnet is checked (on testnet, and by M2g's test-send check) and goes on to the popup.
    const { reply } = await approved(s, { network: 'testnet', transaction: tx(s) });
    expect(reply.error).toBeUndefined();
  });
});

// M2g: the test-send check. In a demo build with Sui mainnet's pair, a testnet request is also asked of mainnet's
// providers, at the same time as testnet's, and refused before any popup if either holds any of its coins on mainnet
// (`sui_is_mainnet`) or they can't answer (`sui_mainnet_check_unavailable`), in signing.ts's generic line. Hostile
// cases are marked H.
describe('Sui test sends in a demo build: also checked against mainnet (M2g)', () => {
  const WITH_MAINNET: HanaEnv = Object.freeze({ ...SUI_ENV, suiMainnet: { grpc: SUI_MAINNET_GRPC, grpcFallback: SUI_MAINNET_GRPC_FALLBACK } });
  /** `providers` of the mainnet fake hold the coins as `owner`'s. */
  const onMainnet = (s: SuiSession, coins: SuiCoin[] = [GAS], providers = [SUI_MAINNET_GRPC, SUI_MAINNET_GRPC_FALLBACK]) => {
    for (const p of providers) s.t.browser.backend.suiMainnet[p] = { coins: new Map(coins.map((c) => [`${c.objectId}@${c.version}`, { digest: c.digest, owner: s.addresses.sui }])) };
  };
  /** A refusal before any popup: the reply's error, with no popup opened and nothing signed. */
  async function refusedBefore(s: SuiSession) {
    const reply = await s.t.request('sui_signTransaction', { network: 'testnet', transaction: tx(s) });
    expect(s.t.launcher.label).toBeNull();
    expect(reply.result).toBeUndefined();
    return reply.error as { code: number | string; message: string; data?: Record<string, unknown> };
  }

  it('a testnet transaction whose coins aren’t on mainnet: passes, and signs', async () => {
    const s = await session({ env: WITH_MAINNET });
    const { reply } = await approved(s, { network: 'testnet', transaction: tx(s) });
    expect(reply.error).toBeUndefined();
    expect(s.t.browser.backend.suiMainnetCalls.filter((c) => c.url.endsWith('BatchGetObjects'))).toHaveLength(2);
  });

  it('H a real mainnet coin set sent as testnet, both testnet providers lying (vouching for it): refused, sui_is_mainnet, no popup', async () => {
    const s = await session({ env: WITH_MAINNET });
    onMainnet(s);
    const e = await refusedBefore(s);
    expect(e).toMatchObject({ code: 4100, message: 'The request could not be signed', data: { reason: 'sui_is_mainnet', chain: 'sui' } });
  });

  it('H only one mainnet provider holds the coins (the other lying, or behind): refused, never re-asked into a pass', async () => {
    const s = await session({ env: WITH_MAINNET });
    onMainnet(s, [GAS], [SUI_MAINNET_GRPC_FALLBACK]);
    expect((await refusedBefore(s)).data).toEqual({ reason: 'sui_is_mainnet', chain: 'sui' });
  });

  it.each([[[SUI_MAINNET_GRPC]], [[SUI_MAINNET_GRPC, SUI_MAINNET_GRPC_FALLBACK]]])('H mainnet providers down (%j): refused, api_unavailable sui_mainnet_check_unavailable, no popup', async (down) => {
    const s = await session({ env: WITH_MAINNET });
    for (const d of down) s.t.browser.backend.suiMainnetDown.add(d);
    const e = await refusedBefore(s);
    expect(e).toMatchObject({ code: 'api_unavailable', message: 'The request could not be signed', data: { reason: 'sui_mainnet_check_unavailable', chain: 'sui' } });
  });

  it('H a testnet provider down while mainnet says mainnet: testnet’s refusal, its words unchanged', async () => {
    const s = await session({ env: WITH_MAINNET });
    onMainnet(s);
    s.t.browser.backend.suiDown.add(SUI_GRAPHQL);
    expect(await refusedBefore(s)).toMatchObject({ code: 'api_unavailable', message: 'Journear couldn’t check this transaction on Sui testnet, try again', data: { reason: 'sui_rpc_unavailable' } });
  });

  it('a fee from the address balance alone (no coin): nothing to ask mainnet, passes on testnet as before', async () => {
    const s = await session({ env: WITH_MAINNET });
    s.t.browser.backend.suiMainnetDown.add(SUI_MAINNET_GRPC);
    const { reply } = await approved(s, { network: 'testnet', transaction: tx(s, { coins: [reservation(s.addresses.sui)] }) });
    expect(reply.error).toBeUndefined();
    expect(s.t.browser.backend.suiMainnetCalls).toEqual([]);
  });

  it('no mainnet view (no field): mainnet never asked, a lying testnet pair’s vouching stands as today', async () => {
    const s = await session();
    const { reply } = await approved(s, { network: 'testnet', transaction: tx(s) });
    expect(reply.error).toBeUndefined();
    expect(s.t.browser.backend.suiMainnetCalls).toEqual([]);
  });
});
