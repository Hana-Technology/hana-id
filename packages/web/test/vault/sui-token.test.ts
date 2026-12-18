// Sui phase 3b through the whole vault: token sends only in a build whose approval window runs the token-send check
// that holds Approve (the `sui` switch with `sui.preview`). Without it a Sui token send is refused before any popup
// and before any provider is asked, by refuseEarly and again by sign() on its own, in the approved words (no check, no
// token send). With it, a token send reaches the popup (whose window holds Approve until both providers agree it is
// exact) and the answer signs exactly the bytes. The rule's own refusals come first in either build. A plain SUI send
// in the same session still goes through. The vault's testnet check asks for the token's coins in the same query as
// the gas coins, and refuses a coin that isn't there as the user's (`sui_coin_unknown`).
import { ed25519 } from '@noble/curves/ed25519';
import { SUI_REFUSALS, SUI_SDK_MIN, SUI_TOKEN_REFUSALS, base64Decode, base64Encode, suiTransactionSigningDigest } from '@hana-id/core';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { HanaEnv } from '../../src/hana-env.ts';
import { SUI_COIN_UNKNOWN } from '../../src/vault/sui.ts';
import { Vault } from '../../src/vault/vault.ts';
import { Browser, ENV, type Google, SUI_GRAPHQL, SUI_GRAPHQL_FALLBACK, type Tab, answer, google, login, openApproval, readyTab, waitLauncher } from './harness.ts';
import { type SuiCoin, type SuiTokenOver, coin, reservation, suiSend, suiTokenSend } from '../sui-bytes.ts';

let g: Google;
const tabs: Tab[] = [];
beforeAll(async () => {
  g = await google();
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const t of tabs.splice(0)) {
    t.close();
    t.browser.timers.dispose();
  }
});

const SUI_ENV: HanaEnv = Object.freeze({ ...ENV, sui: { network: 'testnet' as const, graphql: SUI_GRAPHQL, graphqlFallback: SUI_GRAPHQL_FALLBACK } });
/** A build with the Sui test run's providers (`sui.preview`): its window runs the token-send check, so token sends. */
const PREVIEW_ENV: HanaEnv = Object.freeze({ ...SUI_ENV, suiPreview: { grpc: 'https://sui-a.example', grpcFallback: 'https://sui-b.example.net' } });
const GAS = coin(0x11);
const COIN_A = coin(0x21);
const COIN_B = coin(0x22);

const knows = (t: Tab, owner: string, coins: SuiCoin[], providers = [SUI_GRAPHQL, SUI_GRAPHQL_FALLBACK]) => {
  for (const p of providers) t.browser.backend.suiObjects.set(p, new Map(coins.map((c) => [`${c.objectId}@${c.version}`, { digest: c.digest, owner }])));
};

async function session(env: HanaEnv = SUI_ENV): Promise<{ t: Tab; sui: string }> {
  const t = await readyTab(new Browser(), { googleJwk: g.jwk, sdk: SUI_SDK_MIN, env });
  tabs.push(t);
  const { reply } = await login(t, g);
  const sui = (reply.result as { addresses: { sui: string } }).addresses.sui;
  knows(t, sui, [GAS, COIN_A, COIN_B]);
  return { t, sui };
}

const send = (s: { t: Tab; sui: string }, over: SuiTokenOver = {}) => s.t.request('sui_signTransaction', { network: 'testnet', transaction: base64Encode(suiTokenSend(s.sui, over)) });
const checkOff = { code: 4100, message: SUI_TOKEN_REFUSALS.sui_token_check_off, data: { reason: 'sui_token_check_off', chain: 'sui' } };

/** The vault's own gate (vault.ts suiTokenRules) for a build's env: it reads nothing else. */
const rulesOf = (env: HanaEnv, network: 'testnet' | 'mainnet' = 'testnet') =>
  (Vault.prototype as unknown as { suiTokenRules: (this: { env: HanaEnv }, r: unknown) => { suiTokenSends?: true } }).suiTokenRules.call({ env }, { method: 'sui_signTransaction', params: { network } });

describe('the gate: token sends only where the window runs the check (vault.ts suiTokenRules)', () => {
  it.each([
    ['no Sui switch', ENV, {}],
    ['the Sui switch without sui.preview', SUI_ENV, {}],
    ['the Sui switch with sui.preview', PREVIEW_ENV, { suiTokenSends: true }],
    ['sui.preview without the Sui switch (the manifest refuses it; the vault too)', { ...ENV, suiPreview: PREVIEW_ENV.suiPreview } as HanaEnv, {}],
  ])('%s', (_, env, rules) => {
    expect(rulesOf(env)).toEqual(rules);
  });

  // M3e: a mainnet request's token send needs the window's mainnet check (`suiMainnetPreview`), never testnet's.
  it.each([
    ['testnet’s sui.preview only: no mainnet token send', PREVIEW_ENV, {}],
    ['suiMainnetPreview: mainnet token sends', { ...SUI_ENV, suiMainnetPreview: PREVIEW_ENV.suiPreview } as HanaEnv, { suiTokenSends: true }],
    ['suiMainnetPreview without the Sui switch', { ...ENV, suiMainnetPreview: PREVIEW_ENV.suiPreview } as HanaEnv, {}],
  ])('M3e, a mainnet request: %s', (_, env, rules) => {
    expect(rulesOf(env, 'mainnet')).toEqual(rules);
  });

  it('M3e: suiMainnetPreview alone gives a testnet request nothing', () => {
    expect(rulesOf({ ...SUI_ENV, suiMainnetPreview: PREVIEW_ENV.suiPreview } as HanaEnv)).toEqual({});
  });
});

describe('sui_signTransaction: a token send in a build without the check (no sui.preview)', () => {
  it('is refused before any popup or provider read (sui_token_check_off)', async () => {
    const s = await session(SUI_ENV);
    expect((await send(s)).error).toEqual(checkOff);
    expect((await send(s, { tokenCoins: [COIN_A, COIN_B], gasCoins: [], validDuring: true })).error).toEqual(checkOff);
    expect(s.t.launcher.label).toBeNull();
    expect(s.t.browser.backend.suiCalls).toHaveLength(0);
  });

  it('sign() refuses it on its own, before any popup or provider read, when the early check is skipped', async () => {
    const s = await session();
    const early = vi.spyOn(Vault.prototype as unknown as { refuseEarly: (r: unknown) => void }, 'refuseEarly').mockImplementation(() => undefined);
    const subjectOf = vi.spyOn(Vault.prototype as unknown as { subjectOf: (...a: unknown[]) => unknown }, 'subjectOf');
    const reply = await send(s);
    expect(early).toHaveBeenCalled();
    expect(subjectOf).toHaveBeenCalledTimes(1);
    expect(subjectOf.mock.results[0]?.type).toBe('throw');
    expect(reply.error).toEqual(checkOff);
    expect(s.t.launcher.label).toBeNull();
    expect(s.t.browser.backend.suiCalls).toHaveLength(0);
  });

  it.each([
    ['the library’s split-and-transfer shape', { libraryShape: true }, 'sui_token_no_type'],
    ['SUI as the token', { coinType: `0x${'00'.repeat(31)}02::sui::SUI` }, 'sui_token_is_sui'],
    ['a coin as the recipient', { to: COIN_A.objectId }, 'sui_token_bad_recipient'],
    ['a send to oneself', 'self', 'sui_token_send_to_self'],
    ['0 units', { amount: 0n }, 'sui_token_zero_amount'],
    ['33 coins', { tokenCoins: Array.from({ length: 33 }, (_, i) => coin(0x40 + i)) }, 'sui_token_too_many_coins'],
    ['a token coin that is a coin reservation (the address balance)', 'reserved', 'sui_token_address_balance'],
  ] as const)('%s gets the rule’s own reason first, also before any popup', async (_, over, reason) => {
    const s = await session(PREVIEW_ENV);
    const reply = await send(s, over === 'self' ? { to: s.sui } : over === 'reserved' ? { tokenCoins: [COIN_A, reservation(s.sui)] } : over);
    expect(reply.error).toEqual({ code: 4100, message: SUI_TOKEN_REFUSALS[reason], data: { reason, chain: 'sui' } });
    expect(s.t.launcher.label).toBeNull();
    expect(s.t.browser.backend.suiCalls).toHaveLength(0);
  });

  it('phase 1’s reasons come before the token reasons: a sponsor, an empty payment with no chain named', async () => {
    const s = await session();
    expect((await send(s, { gasOwner: `0x${'09'.repeat(32)}`, amount: 0n })).error).toMatchObject({ data: { reason: 'sui_sponsored' } });
    expect((await send(s, { gasCoins: [] })).error).toEqual({ code: 4100, message: SUI_REFUSALS.sui_no_gas_payment, data: { reason: 'sui_no_gas_payment', chain: 'sui' } });
    expect((await send(s, { gasCoins: [], validDuring: '4btiuiMPvEENsttpZC7CZ53DruC3MAgfznDbASZ7DR6S' })).error).toMatchObject({ data: { reason: 'sui_other_network' } });
  });

  it('a plain SUI send in the same session still goes through the popup and signs', async () => {
    const s = await session(SUI_ENV);
    expect((await send(s)).error).toEqual(checkOff);
    const bytes = suiSend(s.sui);
    const pending = s.t.request('sui_signTransaction', { network: 'testnet', transaction: base64Encode(bytes) });
    await waitLauncher(s.t, 'Review in Journear Passport');
    const popup = openApproval(s.t);
    answer(s.t, popup, await popup.next('hana:approve-request'), true);
    expect((await pending).result).toMatchObject({ digest: expect.any(String) });
  });
});

describe('sui_signTransaction: a token send in a build with the check (sui.preview)', () => {
  it('reaches the popup, whose window holds Approve; the answer signs exactly the bytes', async () => {
    const s = await session(PREVIEW_ENV);
    const bytes = suiTokenSend(s.sui);
    const pending = s.t.request('sui_signTransaction', { network: 'testnet', transaction: base64Encode(bytes) });
    await waitLauncher(s.t, 'Review in Journear Passport');
    const popup = openApproval(s.t);
    const m = await popup.next('hana:approve-request');
    expect(Uint8Array.from(m.bytes as Uint8Array)).toEqual(bytes);
    answer(s.t, popup, m, true);
    const reply = await pending;
    expect(reply.error).toBeUndefined();
    const sig = base64Decode((reply.result as { signature: string }).signature);
    expect(ed25519.verify(sig.subarray(1, 65), suiTransactionSigningDigest(bytes), sig.subarray(65))).toBe(true);
  });

  it('a decline answers 4001 and signs nothing', async () => {
    const s = await session(PREVIEW_ENV);
    const pending = send(s);
    await waitLauncher(s.t, 'Review in Journear Passport');
    const popup = openApproval(s.t);
    answer(s.t, popup, await popup.next('hana:approve-request'), false);
    expect((await pending).error?.code).toBe(4001);
  });
});

describe('the widened testnet check (a build with the check)', () => {
  it('asks each provider for the gas coins and the token’s coins in one query; the popup shows the bytes; the answer signs them', async () => {
    const s = await session(PREVIEW_ENV);
    const bytes = suiTokenSend(s.sui, { tokenCoins: [COIN_A, COIN_B] });
    const pending = s.t.request('sui_signTransaction', { network: 'testnet', transaction: base64Encode(bytes) });
    await waitLauncher(s.t, 'Review in Journear Passport');
    for (const p of [SUI_GRAPHQL, SUI_GRAPHQL_FALLBACK]) {
      const calls = s.t.browser.backend.suiCalls.filter((c) => c.endpoint === p);
      expect(calls).toHaveLength(1);
      expect(calls[0]!.variables).toEqual({ keys: [GAS, COIN_A, COIN_B].map((c) => ({ address: c.objectId, version: Number(c.version) })) });
    }
    const popup = openApproval(s.t);
    const m = await popup.next('hana:approve-request');
    expect(Uint8Array.from(m.bytes as Uint8Array)).toEqual(bytes);
    answer(s.t, popup, m, true);
    const r = (await pending).result as { signature: string };
    const sig = base64Decode(r.signature);
    expect(ed25519.verify(sig.subarray(1, 65), suiTransactionSigningDigest(bytes), sig.subarray(65))).toBe(true);
  });

  it('with no gas coin (the fee from the address balance), the token’s coins alone prove testnet', async () => {
    const s = await session(PREVIEW_ENV);
    const pending = send(s, { gasCoins: [], validDuring: true });
    await waitLauncher(s.t, 'Review in Journear Passport');
    for (const p of [SUI_GRAPHQL, SUI_GRAPHQL_FALLBACK]) expect(s.t.browser.backend.suiCalls.filter((c) => c.endpoint === p).at(-1)!.variables).toEqual({ keys: [{ address: COIN_A.objectId, version: Number(COIN_A.version) }] });
    const popup = openApproval(s.t);
    answer(s.t, popup, await popup.next('hana:approve-request'), false);
    expect((await pending).error?.code).toBe(4001);
  });

  it('a token coin a provider doesn’t vouch for is refused before any popup (sui_coin_unknown); a gas coin keeps its own reason', async () => {
    const s = await session(PREVIEW_ENV);
    // On one provider only: the other alone can't vouch.
    knows(s.t, s.sui, [GAS], [SUI_GRAPHQL_FALLBACK]);
    expect((await send(s)).error).toEqual({ code: 4100, message: SUI_COIN_UNKNOWN, data: { reason: 'sui_coin_unknown', chain: 'sui' } });
    // Another owner's coin, and a version the provider doesn't have.
    knows(s.t, s.sui, [GAS]);
    for (const p of [SUI_GRAPHQL, SUI_GRAPHQL_FALLBACK]) s.t.browser.backend.suiObjects.get(p)!.set(`${COIN_A.objectId}@${COIN_A.version}`, { digest: COIN_A.digest, owner: `0x${'09'.repeat(32)}` });
    expect((await send(s)).error).toMatchObject({ data: { reason: 'sui_coin_unknown' } });
    knows(s.t, s.sui, [GAS, coin(0x21, 99n)]);
    expect((await send(s)).error).toMatchObject({ data: { reason: 'sui_coin_unknown' } });
    // An unknown gas coin is still sui_gas_unknown, even with every token coin there.
    knows(s.t, s.sui, [COIN_A]);
    expect((await send(s)).error).toMatchObject({ data: { reason: 'sui_gas_unknown' } });
    expect(s.t.launcher.label).toBeNull();
    expect(SUI_COIN_UNKNOWN).toBe('This transaction’s coins aren’t on Sui testnet: build it again from a testnet RPC');
  });

  it('a provider down fails it closed (sui_rpc_unavailable), as for a plain send', async () => {
    const s = await session(PREVIEW_ENV);
    s.t.browser.backend.suiDown.add(SUI_GRAPHQL);
    expect((await send(s)).error).toMatchObject({ code: 'api_unavailable', data: { reason: 'sui_rpc_unavailable' } });
  });
});
