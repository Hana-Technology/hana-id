// The mainnet demo exception to D39 in the vault (D428, D429; docs/mainnet-demo-and-key-export-spec.md): a pk_test_
// app with `mainnetDemo` on, in a dev testnet build, signs on Base, Arbitrum and Stellar's public network through the approval
// popup, under the per-transaction cap; everything else stays refused before any popup. The valuation's own cases
// are in packages/core/test/mainnet-demo.test.ts.
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { STELLAR_MAINNET_PASSPHRASE, TEST_APP_NETWORK_RULE, identityMessage, mainnetDemoEventPayload } from '@hana-id/core';
import { functionSelector } from '@hana-id/core/decode';
import { Address, Asset, Operation, xdr } from '@stellar/stellar-base';
import { sodaxHubWalletOf } from '@hana-id/core/mainnet-demo';
import { invocation, sorobanData, sourceAuth, txBytes } from '../../../core/test/stellar-fixtures.ts';
import { parseSolanaAddress, parseSuiAddress } from '@hana-id/core';
import type { HanaEnv } from '../../src/hana-env.ts';
import { APP_ID, Browser, ENV, type Google, HOUR, SOLANA_RPC, SOLANA_RPC_FALLBACK, SUI_GRAPHQL, SUI_GRAPHQL_FALLBACK, type Tab, answer, answerConsent, google, login, makeConfig, openApproval, readyTab, sleepReal, waitLauncher } from './harness.ts';
import { sdk090TakesMainnetDemoPrices } from '../../../core/test/mainnet-demo-prices-sdk-0.9.ts';
import { EVM_VAULT, OTHER, SODAX_ASSET_MANAGER_BASE, SODAX_USDC, evmTx, evmTxSigner, sodaxBridgeDeposit, sodaxEmptyDeposit, sodaxEvmSwapDeposit, sodaxStellarSwapCallsFor, sodaxSwapDeposit, stellarTx } from './chains.ts';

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

/** Inside the price table's validity (it was reviewed 2026-12-14 and expires 2027-01-28). */
const NOW = Date.UTC(2026, 10, 10);
const BASE = '0x2105';
const USDC_BASE = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const word = (n: bigint | string) => (typeof n === 'string' ? n.toLowerCase().replace(/^0x/u, '').padStart(64, '0') : n.toString(16).padStart(64, '0'));
const usdcTransfer = (to: string, amount: bigint) => `${functionSelector('transfer(address,uint256)')}${word(to)}${word(amount)}`;
/** A plain ETH send on Base worth about $8 at the table's $8,000 (and a fee of 100,000 wei). */
const send = (over: Record<string, string> = {}) => evmTx({ chainId: BASE, to: EVM_VAULT, value: `0x${(10n ** 15n).toString(16)}`, data: '0x', ...over });

/** The demo's two EVM networks: the tests below that hold for both run on each. */
const NETWORKS = [
  ['Base', 8453, BASE, USDC_BASE],
  ['Arbitrum', 42161, '0xa4b1', SODAX_USDC.arbitrum.usdc],
] as const;

async function session(o: { demo?: boolean; env?: HanaEnv; policy?: Record<string, unknown>; sdk?: string } = {}) {
  const browser = new Browser();
  browser.backend.serverNow = () => NOW;
  if (o.demo !== false) browser.backend.app = { ...browser.backend.app, mainnetDemo: true };
  const t = await readyTab(browser, { googleJwk: g.jwk, config: makeConfig({ serverTimeMs: NOW, ...(o.policy ? { settings: { autoApprovePolicy: o.policy } } : {}) }), ...(o.env ? { env: o.env } : {}), ...(o.sdk ? { sdk: o.sdk } : {}) });
  tabs.push(t);
  const { reply } = await login(t, g, { iat: Math.floor(NOW / 1000), exp: Math.floor(NOW / 1000) + 3600 });
  if (!reply.result) throw new Error(`login failed: ${JSON.stringify(reply.error)}`);
  const a = (reply.result as { addresses: { stellar: string; evm: string; solana?: string; sui?: string } }).addresses;
  return { t, ...a };
}

/** A dev testnet build with the Solana and Sui switches on (devnet and testnet): the session has both addresses. */
const SOLSUI_ENV: HanaEnv = Object.freeze({
  ...ENV,
  solana: { network: 'devnet' as const, rpc: SOLANA_RPC, rpcFallback: SOLANA_RPC_FALLBACK },
  sui: { network: 'testnet' as const, graphql: SUI_GRAPHQL, graphqlFallback: SUI_GRAPHQL_FALLBACK },
});
const bytesHex = (b: Uint8Array) => `0x${Buffer.from(b).toString('hex')}`;

const approvePopups = (t: Tab) => t.opened.filter((w) => w.url.endsWith('/approve'));
const demoEvents = (t: Tab) => t.browser.backend.calls.filter((c) => c.path === '/v1/mainnet-demo/events');

describe('the mainnet demo in the vault', () => {
  it.each(NETWORKS)("off: a %s transaction is refused at once, as D39 says (the setting is re-read when older than 10 s)", async (_n, chainId, hex) => {
    const s = await session({ demo: false });
    s.t.browser.timers.advance(11_000);
    const before = s.t.browser.backend.count("/v1/app");
    const reply = await s.t.request('eth_signTransaction', { tx: send({ chainId: hex }) });
    expect(reply.error).toEqual({ code: 4100, message: TEST_APP_NETWORK_RULE, data: { reason: 'mainnet_not_allowed', chain: 'evm', chainId } });
    expect(s.t.browser.backend.count('/v1/app')).toBe(before + 1);
    await sleepReal(20);
    expect(approvePopups(s.t)).toHaveLength(0);
  });

  it('on: a Base send under the cap goes to the approval popup, is signed, and is reported without key material', async () => {
    const s = await session();
    const tx = send();
    const reply = s.t.request('eth_signTransaction', { tx });
    await waitLauncher(s.t, 'Review in Journear Passport');
    const popup = openApproval(s.t);
    const m = await popup.next('hana:approve-request');
    expect(m).toMatchObject({ context: { chainId: 8453 }, testApp: true, mainnetDemo: true });
    answer(s.t, popup, m, true);
    expect(evmTxSigner((await reply).result as string, tx)).toBe(s.evm);
    await s.t.waitUntil(() => demoEvents(s.t).length > 0, 'the demo event'); // posted after the reply (signed first)
    await sleepReal(20); // and no second one
    const events = demoEvents(s.t);
    expect(events).toHaveLength(1);
    // The event, signed by the session key with the session's wallet proof of the address (D428 as reviewed): no key,
    // no signature of the signed transaction, no transaction bytes.
    const b = events[0]!.body as Record<string, unknown>;
    expect(Object.keys(b).sort()).toEqual(['chain', 'issuedAtMs', 'kind', 'network', 'nonce', 'sessionPublicKey', 'signature', 'usdMicros', 'walletProof']);
    expect(b).toMatchObject({ chain: 'evm', network: '8453', kind: 'evm_tx', usdMicros: '8000001', walletProof: { address: s.evm } });
    const signedTx = ((await reply).result as string).toLowerCase();
    expect(JSON.stringify(b).toLowerCase()).not.toContain(signedTx.slice(2, 66));
    // It verifies as the API checks it: the session key over identityMessage(mainnetDemoEventPayload).
    const payload = mainnetDemoEventPayload({ chain: 'evm', network: '8453', kind: 'evm_tx', usdMicros: '8000001', walletProof: { address: s.evm, signature: Uint8Array.from((b.walletProof as { signature: number[] }).signature) } });
    const message = identityMessage({ signer: ENV.signer, appId: APP_ID, sessionPublicKey: Uint8Array.from(b.sessionPublicKey as number[]), issuedAtMs: b.issuedAtMs as number, nonce: Uint8Array.from(b.nonce as number[]), payload });
    const key = await crypto.subtle.importKey('raw', Uint8Array.from(b.sessionPublicKey as number[]), { name: 'Ed25519' }, false, ['verify']);
    expect(await crypto.subtle.verify({ name: 'Ed25519' }, key, Uint8Array.from(b.signature as number[]), message)).toBe(true);
  });

  // PR 565's review: the staff switch is confirmed again after Approve, for every chain's demo request (the popup can
  // stay up for minutes). Base here; Sui and Solana in their own files.
  it('H the staff switch turned off while a Base send’s popup is up: refused after Approve (mainnet_not_allowed), nothing signed, no event', async () => {
    const s = await session();
    const reply = s.t.request('eth_signTransaction', { tx: send() });
    await waitLauncher(s.t, 'Review in Journear Passport');
    const popup = openApproval(s.t);
    const m = await popup.next('hana:approve-request');
    s.t.browser.backend.app = { ...s.t.browser.backend.app, mainnetDemo: false };
    s.t.browser.timers.advance(11_000);
    answer(s.t, popup, m, true);
    expect((await reply).error).toEqual({ code: 4100, message: TEST_APP_NETWORK_RULE, data: { reason: 'mainnet_not_allowed', chain: 'evm', chainId: 8453 } });
    await sleepReal(20);
    expect(demoEvents(s.t)).toHaveLength(0);
  });

  it('H an older, slower GET /v1/app saying "on" lands after a newer "off": the switch stays off, and a Base send is refused', async () => {
    const s = await session();
    const vault = s.t.vault as unknown as { readApp: () => Promise<unknown>; mainnetDemo: boolean };
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let n = 0;
    // The first read (older) waits; the default answer is built when it goes on, from the switch as it is then.
    s.t.browser.backend.overrides.set('/v1/app', async () => {
      if (n++ === 0) await gate;
      return undefined;
    });
    const older = vault.readApp();
    s.t.browser.timers.advance(1_000);
    s.t.browser.backend.app = { ...s.t.browser.backend.app, mainnetDemo: false };
    await vault.readApp();
    expect(vault.mainnetDemo).toBe(false);
    s.t.browser.backend.app = { ...s.t.browser.backend.app, mainnetDemo: true };
    release();
    await older;
    expect(vault.mainnetDemo).toBe(false);
    s.t.browser.backend.overrides.delete('/v1/app');
    s.t.browser.backend.app = { ...s.t.browser.backend.app, mainnetDemo: false };
    const reply = await s.t.request('eth_signTransaction', { tx: send() });
    expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'mainnet_not_allowed' } });
  });

  it('H two reads in the same millisecond, the older one ("on") landing last: the newer-sent "off" stands', async () => {
    const s = await session();
    const vault = s.t.vault as unknown as { readApp: () => Promise<unknown>; mainnetDemo: boolean };
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let n = 0;
    s.t.browser.backend.overrides.set('/v1/app', async () => {
      if (n++ === 0) await gate;
      return undefined;
    });
    // No clock move between the two sends: both reads carry the same time.
    const older = vault.readApp();
    s.t.browser.backend.app = { ...s.t.browser.backend.app, mainnetDemo: false };
    await vault.readApp();
    expect(vault.mainnetDemo).toBe(false);
    s.t.browser.backend.app = { ...s.t.browser.backend.app, mainnetDemo: true };
    release();
    await older;
    expect(vault.mainnetDemo).toBe(false);
  });

  it('the staff switch still on after the popup: the read is fresh, nothing more is asked, and it signs', async () => {
    const s = await session();
    const reply = s.t.request('eth_signTransaction', { tx: send() });
    await waitLauncher(s.t, 'Review in Journear Passport');
    const popup = openApproval(s.t);
    const m = await popup.next('hana:approve-request');
    const reads = s.t.browser.backend.calls.filter((c) => c.path === '/v1/app').length;
    answer(s.t, popup, m, true);
    expect(evmTxSigner((await reply).result as string, send())).toBe(s.evm);
    expect(s.t.browser.backend.calls.filter((c) => c.path === '/v1/app').length).toBe(reads);
  });

  it('on, for a page on sdk-v0.8.0 (its hello says 0.8.0): told Base alone, which its check takes, and a Base send is signed', async () => {
    const s = await session({ sdk: '0.8.0' });
    expect(s.t.events.filter((e) => e.event === 'mainnetDemo').map((e) => (e.data as { evmChains: number[] }).evmChains)).toEqual([[8453]]);
    const tx = send();
    const reply = s.t.request('eth_signTransaction', { tx });
    await waitLauncher(s.t, 'Review in Journear Passport');
    const popup = openApproval(s.t);
    const m = await popup.next('hana:approve-request');
    expect(m).toMatchObject({ context: { chainId: 8453 }, mainnetDemo: true });
    answer(s.t, popup, m, true);
    expect(evmTxSigner((await reply).result as string, tx)).toBe(s.evm);
  });

  it('on: a Stellar public-network payment under the cap is signed through the popup', async () => {
    const s = await session();
    const xdr = stellarTx(s.stellar, [Operation.payment({ destination: OTHER, asset: Asset.native(), amount: '2' })]);
    const reply = s.t.request('stellar_signTransaction', { xdr, networkPassphrase: STELLAR_MAINNET_PASSPHRASE });
    await waitLauncher(s.t, 'Review in Journear Passport');
    const popup = openApproval(s.t);
    const m = await popup.next('hana:approve-request');
    expect(m).toMatchObject({ context: { networkPassphrase: STELLAR_MAINNET_PASSPHRASE }, testApp: true });
    answer(s.t, popup, m, true);
    expect((await reply).error).toBeUndefined();
    await s.t.waitUntil(() => demoEvents(s.t).length > 0, 'the demo event'); // posted after the reply (signed first)
    expect(demoEvents(s.t)[0]!.body).toMatchObject({ chain: 'stellar', network: 'pubnet', kind: 'stellar_tx', walletProof: { address: s.stellar } });
  });

  it.each([
    ['over the cap', () => send({ value: `0x${(2n * 10n ** 15n).toString(16)}` }), 'mainnet_demo_over_cap', 'Refused: over Journear’s $9.99 mainnet demo limit per transaction'],
    ['a token with no price', () => send({ to: '0x4200000000000000000000000000000000000006', value: '0x0', data: usdcTransfer(EVM_VAULT, 1n) }), 'mainnet_demo_unpriced', 'Refused: Journear has no price for an asset this moves (mainnet demo)'],
    ['calldata Hana can’t value', () => send({ value: '0x0', data: '0xdeadbeef' }), 'mainnet_demo_unknown_call', 'Refused: Journear can’t tell how much this mainnet request moves'],
  ] as const)('on: refuses %s before any popup, and says so in the launcher', async (_, make, reason, flash) => {
    const s = await session();
    const reply = await s.t.request('eth_signTransaction', { tx: make() });
    expect(reply.error).toMatchObject({ code: 4100, data: { reason, chain: 'evm', chainId: 8453 } });
    expect((reply.error as { message: string }).message).not.toMatch(/0x[0-9a-f]{64}/u);
    if (reason === 'mainnet_demo_over_cap') expect(reply.error).toMatchObject({ message: 'Journear’s mainnet demo signs at most $9.99 per transaction; this one can move about $16.01', data: { usd: '$16.01' } });
    expect(s.t.launcher.history).toContain(flash);
    await sleepReal(20);
    expect(approvePopups(s.t)).toHaveLength(0);
    expect(demoEvents(s.t)).toHaveLength(0);
  });

  describe('a Sodax USDC bridge (D476)', () => {
    const bridge = (recipient: string, signer: string, hubWallet?: string) => send({ to: SODAX_ASSET_MANAGER_BASE, value: '0x0', data: sodaxBridgeDeposit(recipient, signer, hubWallet) });

    it('to the user’s own Stellar wallet: through the popup, reported at the deposit’s value', async () => {
      const s = await session();
      const reply = s.t.request('eth_signTransaction', { tx: bridge(s.stellar, s.evm) });
      await waitLauncher(s.t, 'Review in Journear Passport');
      const popup = openApproval(s.t);
      answer(s.t, popup, await popup.next('hana:approve-request'), true);
      expect((await reply).error).toBeUndefined();
      await s.t.waitUntil(() => demoEvents(s.t).length > 0, 'the demo event'); // posted after the reply (signed first)
      expect(demoEvents(s.t)[0]!.body).toMatchObject({ chain: 'evm', network: '8453', kind: 'evm_tx', usdMicros: '1050001', walletProof: { address: s.evm } });
    });

    it('to another wallet: refused before any popup (the vault compares it with the session’s own address, encoded)', async () => {
      const s = await session();
      const reply = await s.t.request('eth_signTransaction', { tx: bridge(OTHER, s.evm) });
      expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'mainnet_demo_wrong_destination', chain: 'evm', chainId: 8453 } });
      await sleepReal(20);
      expect(approvePopups(s.t)).toHaveLength(0);
      expect(demoEvents(s.t)).toHaveLength(0);
    });

    it('with another hub wallet as the spoke `to`: refused before any popup, though the recipient is the user’s own (D476)', async () => {
      const s = await session();
      const reply = await s.t.request('eth_signTransaction', { tx: bridge(s.stellar, s.evm, `0x${'22'.repeat(20)}`) });
      expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'mainnet_demo_wrong_destination', chain: 'evm', chainId: 8453 } });
      await sleepReal(20);
      expect(approvePopups(s.t)).toHaveLength(0);
      expect(demoEvents(s.t)).toHaveLength(0);
    });
  });

  describe('a swap whose deadline comes while the popup is up', () => {
    const STELLAR_AM = 'CCGF33A4CO6D3BXFEKPXVCFCZBK76I3AQOZK6KIKRPAWAZR3632WHCJ3';
    const STELLAR_USDC_SAC = 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75';
    const DEADLINE_WORDS = 'a swap with no deadline, a past one, or one more than an hour away';
    type S = { evm: string; stellar: string };
    const base = (s: S, deadline: bigint) => ['eth_signTransaction', { tx: send({ to: SODAX_ASSET_MANAGER_BASE, value: '0x0', data: sodaxEvmSwapDeposit('base', 'base', s.evm, s.evm, deadline) }) }] as const;
    const stellar = (s: S, deadline: bigint) => {
      const u128 = (n: bigint) => xdr.ScVal.scvU128(new xdr.UInt128Parts({ hi: xdr.Uint64.fromString('0'), lo: xdr.Uint64.fromString(n.toString()) }));
      const i128 = (n: bigint) => xdr.ScVal.scvI128(new xdr.Int128Parts({ hi: xdr.Int64.fromString('0'), lo: xdr.Uint64.fromString(n.toString()) }));
      const bytes = (h: string) => xdr.ScVal.scvBytes(Buffer.from(h.replace(/^0x/u, ''), 'hex'));
      const addr = (a: string) => new Address(a).toScVal();
      const args = [addr(s.stellar), addr(STELLAR_USDC_SAC), u128(10_000_000n), bytes(sodaxHubWalletOf('stellar', s.stellar)), bytes(sodaxStellarSwapCallsFor(s.stellar, s.evm, deadline))];
      const auth = sourceAuth(invocation(STELLAR_AM, 'transfer', args, [invocation(STELLAR_USDC_SAC, 'transfer', [addr(s.stellar), addr(STELLAR_AM), i128(10_000_000n)])]));
      const tx = txBytes([Operation.invokeContractFunction({ contract: STELLAR_AM, function: 'transfer', args, auth: [auth] })], { source: s.stellar, soroban: sorobanData(), fee: '100000' });
      return ['stellar_signTransaction', { xdr: Buffer.from(tx).toString('base64'), networkPassphrase: STELLAR_MAINNET_PASSPHRASE }] as const;
    };
    const NOW_S = BigInt(NOW / 1000);

    it.each([
      ['Base', base, { chain: 'evm', chainId: 8453 }],
      ['Stellar', stellar, { chain: 'stellar' }],
    ] as const)('H from %s: refused after Approve (the vault assesses again on its fresh clock), nothing signed, no event', async (_n, make, where) => {
      const s = await session();
      const [method, params] = make(s, NOW_S + 5n);
      const reply = s.t.request(method, params);
      await waitLauncher(s.t, 'Review in Journear Passport');
      const popup = openApproval(s.t);
      const m = await popup.next('hana:approve-request');
      s.t.browser.timers.advance(11_000);
      answer(s.t, popup, m, true);
      const error = (await reply).error as { code: number; message: string; data: Record<string, unknown> };
      expect(error).toMatchObject({ code: 4100, data: { reason: 'mainnet_demo_unknown_call', ...where } });
      expect(error.message).toContain(DEADLINE_WORDS);
      await sleepReal(20);
      expect(demoEvents(s.t)).toHaveLength(0);
    });

    it.each([
      ['Base', base],
      ['Stellar', stellar],
    ] as const)('from %s, a deadline still ahead after the popup: signed', async (_n, make) => {
      const s = await session();
      const [method, params] = make(s, NOW_S + 600n);
      const reply = s.t.request(method, params);
      await waitLauncher(s.t, 'Review in Journear Passport');
      const popup = openApproval(s.t);
      const m = await popup.next('hana:approve-request');
      s.t.browser.timers.advance(11_000);
      answer(s.t, popup, m, true);
      expect((await reply).error).toBeUndefined();
    });
  });

  describe('a Sodax swap or plain deposit (D492)', () => {
    type S = { evm: string; stellar: string };
    const swap = (s: S, hubWallet?: string) => send({ to: SODAX_ASSET_MANAGER_BASE, value: '0x0', data: sodaxSwapDeposit(s.stellar, s.evm, { to: hubWallet }) });
    const empty = (s: S, hubWallet?: string) => send({ to: SODAX_ASSET_MANAGER_BASE, value: '0x0', data: sodaxEmptyDeposit(s.evm, hubWallet) });
    const WRONG_FLASH = 'Refused: this sends funds to a wallet that isn’t yours (mainnet demo)';

    it.each([
      ['a swap', swap],
      ['an empty-data deposit', empty],
    ] as const)('%s to the signing address’s own hub wallet: through the popup', async (_name, make) => {
      const s = await session();
      const reply = s.t.request('eth_signTransaction', { tx: make(s) });
      await waitLauncher(s.t, 'Review in Journear Passport');
      const popup = openApproval(s.t);
      answer(s.t, popup, await popup.next('hana:approve-request'), true);
      expect((await reply).error).toBeUndefined();
    });

    it.each([
      ['a swap', swap],
      ['an empty-data deposit', empty],
    ] as const)('%s to another hub wallet: refused before any popup', async (_name, make) => {
      const s = await session();
      const reply = await s.t.request('eth_signTransaction', { tx: make(s, `0x${'22'.repeat(20)}`) });
      expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'mainnet_demo_wrong_destination', chain: 'evm', chainId: 8453 } });
      expect(s.t.launcher.history).toContain(WRONG_FLASH);
      await sleepReal(20);
      expect(approvePopups(s.t)).toHaveLength(0);
      expect(demoEvents(s.t)).toHaveLength(0);
    });

    it.each([
      ['to another wallet', (s: S) => sodaxSwapDeposit(OTHER, s.evm)],
      ['created for another hub wallet', (s: S) => sodaxSwapDeposit(s.stellar, s.evm, { creator: `0x${'22'.repeat(20)}` })],
    ] as const)('a swap %s: refused before any popup, with the right flash', async (_name, data) => {
      const s = await session();
      const reply = await s.t.request('eth_signTransaction', { tx: send({ to: SODAX_ASSET_MANAGER_BASE, value: '0x0', data: data(s) }) });
      expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'mainnet_demo_wrong_destination', chain: 'evm', chainId: 8453 } });
      expect(s.t.launcher.history).toContain(WRONG_FLASH);
      await sleepReal(20);
      expect(approvePopups(s.t)).toHaveLength(0);
      expect(demoEvents(s.t)).toHaveLength(0);
    });
  });

  // Stage A1 of Solana and Sui mainnet: a swap or bridge from Base or Arbitrum may pay out on Solana or Sui, to the
  // session's own address there. The session has it only in a build with that switch on, for an SDK that takes it.
  describe('a Sodax swap paying out on Solana or Sui', () => {
    const payout = (s: { evm: string }, to: 'solana' | 'sui', recipient: string, from: 'base' | 'arbitrum' = 'base') =>
      send({ ...(from === 'arbitrum' ? { chainId: '0xa4b1' } : {}), to: SODAX_ASSET_MANAGER_BASE, value: '0x0', data: sodaxEvmSwapDeposit(from, to, s.evm, recipient) });
    const own = (s: { solana?: string; sui?: string }, to: 'solana' | 'sui') => bytesHex(to === 'solana' ? parseSolanaAddress(s.solana!) : parseSuiAddress(s.sui!));
    const WRONG_FLASH = 'Refused: this sends funds to a wallet that isn’t yours (mainnet demo)';

    it.each([
      ['Base', 'solana', 'base', 8453],
      ['Base', 'sui', 'base', 8453],
      ['Arbitrum', 'solana', 'arbitrum', 42161],
      ['Arbitrum', 'sui', 'arbitrum', 42161],
    ] as const)('%s USDC to %s, the session’s own address: through the popup, signed and reported', async (_n, to, from, chainId) => {
      const s = await session({ env: SOLSUI_ENV, sdk: '0.9.0' });
      expect(typeof s.solana === 'string' && typeof s.sui === 'string').toBe(true);
      const tx = payout(s, to, own(s, to), from);
      const reply = s.t.request('eth_signTransaction', { tx });
      await waitLauncher(s.t, 'Review in Journear Passport');
      const popup = openApproval(s.t);
      const m = await popup.next('hana:approve-request');
      expect(m).toMatchObject({ context: { chainId }, mainnetDemo: true });
      // A partner app's card has no Solana or Sui entry: the vault sends no own addresses for this one.
      expect(m.ownAddresses).toBeUndefined();
      answer(s.t, popup, m, true);
      expect(evmTxSigner((await reply).result as string, tx)).toBe(s.evm);
      // The event is reported: the vault reads it again with the same addresses the signing check used.
      await s.t.waitUntil(() => demoEvents(s.t).length > 0, 'the demo event');
      expect(demoEvents(s.t)[0]!.body).toMatchObject({ chain: 'evm', network: String(chainId), kind: 'evm_tx' });
    });

    it.each([
      ['another user’s Solana address', 'solana', bytesHex(new Uint8Array(32).fill(3))],
      ['another user’s Sui address', 'sui', bytesHex(new Uint8Array(32).fill(3))],
      ['the user’s Sui address on Solana', 'solana', 'sui'],
      ['the user’s Solana address on Sui', 'sui', 'solana'],
      ['the user’s EVM address on Solana', 'solana', 'evm'],
    ] as const)('to %s: refused before any popup, with the right flash', async (_n, to, recipient) => {
      const s = await session({ env: SOLSUI_ENV, sdk: '0.9.0' });
      const r = recipient === 'evm' ? s.evm : recipient === 'solana' || recipient === 'sui' ? own(s, recipient) : recipient;
      const reply = await s.t.request('eth_signTransaction', { tx: payout(s, to, r) });
      expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'mainnet_demo_wrong_destination', chain: 'evm', chainId: 8453 } });
      expect(s.t.launcher.history).toContain(WRONG_FLASH);
      await sleepReal(20);
      expect(approvePopups(s.t)).toHaveLength(0);
      expect(demoEvents(s.t)).toHaveLength(0);
    });

    it.each([
      ['an SDK older than Solana’s and Sui’s (0.8.0)', { env: SOLSUI_ENV, sdk: '0.8.0' }],
      ['a build with both switches off', { env: ENV, sdk: '0.9.0' }],
    ] as const)('with %s: no such address in the session, so refused before any popup, exactly as before', async (_n, o) => {
      const s = await session(o);
      expect(s.solana).toBeUndefined();
      expect(s.sui).toBeUndefined();
      // The addresses the request names: what a Solana and Sui build gives this user.
      const full = await session({ env: SOLSUI_ENV, sdk: '0.9.0' });
      expect(full.evm).toBe(s.evm);
      for (const to of ['solana', 'sui'] as const) {
        const reply = await s.t.request('eth_signTransaction', { tx: payout(s, to, own(full, to)) });
        expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'mainnet_demo_wrong_destination', chain: 'evm', chainId: 8453 } });
        expect(reply.error?.message).toBe('This sends funds somewhere other than your own wallet (a swap to a chain the demo doesn’t list), so the mainnet demo won’t sign it');
      }
      await sleepReal(20);
      expect(approvePopups(s.t)).toHaveLength(0);
      expect(demoEvents(s.t)).toHaveLength(0);
    });
  });

  it('a Sodax swap with no deadline: refused before any popup, as a call Hana can’t value (D492)', async () => {
    const s = await session();
    const reply = await s.t.request('eth_signTransaction', { tx: send({ to: SODAX_ASSET_MANAGER_BASE, value: '0x0', data: sodaxSwapDeposit(s.stellar, s.evm, { deadline: 0n }) }) });
    expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'mainnet_demo_unknown_call', chain: 'evm', chainId: 8453 } });
    await sleepReal(20);
    expect(approvePopups(s.t)).toHaveLength(0);
    expect(demoEvents(s.t)).toHaveLength(0);
  });

  it('on: a USDC transfer under the cap is allowed; other mainnets and typed data stay refused', async () => {
    const s = await session();
    const usdc = s.t.request('eth_signTransaction', { tx: send({ to: USDC_BASE, value: '0x0', data: usdcTransfer(EVM_VAULT, 5_000_000n) }) });
    await waitLauncher(s.t, 'Review in Journear Passport');
    const popup = openApproval(s.t);
    answer(s.t, popup, await popup.next('hana:approve-request'), true);
    expect((await usdc).error).toBeUndefined();
    for (const chainId of ['0x1', '0x92', '0xa']) {
      expect((await s.t.request('eth_signTransaction', { tx: send({ chainId }) })).error).toMatchObject({ code: 4100, message: TEST_APP_NETWORK_RULE, data: { reason: 'mainnet_not_allowed' } });
    }
    const typed = JSON.stringify({ types: { EIP712Domain: [{ name: 'chainId', type: 'uint256' }], M: [{ name: 'a', type: 'uint256' }] }, primaryType: 'M', domain: { chainId: 8453 }, message: { a: '1' } });
    expect((await s.t.request('eth_signTypedData_v4', [s.evm, typed])).error).toMatchObject({ code: 4100, data: { reason: 'mainnet_demo_unknown_call' } });
  });

  const arbitrum = (over: Record<string, string> = {}) => send({ chainId: '0xa4b1', ...over });
  it.each([
    ['a send on Arbitrum', 42161, () => arbitrum()],
    ['a USDC transfer on Arbitrum', 42161, () => arbitrum({ to: SODAX_USDC.arbitrum.usdc, value: '0x0', data: usdcTransfer(EVM_VAULT, 1_000_000n) })],
    ['a Sodax swap from Arbitrum to Base', 42161, (evm: string) => arbitrum({ to: SODAX_ASSET_MANAGER_BASE, value: '0x0', data: sodaxEvmSwapDeposit('arbitrum', 'base', evm, evm) })],
    ['a Sodax swap from Base to Arbitrum', 8453, (evm: string) => send({ to: SODAX_ASSET_MANAGER_BASE, value: '0x0', data: sodaxEvmSwapDeposit('base', 'arbitrum', evm, evm) })],
  ] as const)('on: Arbitrum signs as Base does (D1143): %s goes through the popup, is signed and reported', async (_n, chainId, make) => {
    const s = await session();
    const tx = make(s.evm);
    const reply = s.t.request('eth_signTransaction', { tx });
    await waitLauncher(s.t, 'Review in Journear Passport');
    const popup = openApproval(s.t);
    const m = await popup.next('hana:approve-request');
    expect(m).toMatchObject({ context: { chainId }, testApp: true, mainnetDemo: true });
    answer(s.t, popup, m, true);
    expect(evmTxSigner((await reply).result as string, tx)).toBe(s.evm);
    await s.t.waitUntil(() => demoEvents(s.t).length > 0, 'the demo event');
    expect(demoEvents(s.t)[0]!.body).toMatchObject({ chain: 'evm', network: String(chainId), kind: 'evm_tx', walletProof: { address: s.evm } });
  });

  it('on: on Arbitrum, over the cap, typed data and a swap paying someone else stay refused before any popup, as on Base', async () => {
    const s = await session();
    expect((await s.t.request('eth_signTransaction', { tx: arbitrum({ value: '0x470de4df820000' }) })).error).toMatchObject({ code: 4100, data: { reason: 'mainnet_demo_over_cap', chain: 'evm', chainId: 42161 } });
    const typed = JSON.stringify({ types: { EIP712Domain: [{ name: 'chainId', type: 'uint256' }], M: [{ name: 'a', type: 'uint256' }] }, primaryType: 'M', domain: { chainId: 42161 }, message: { a: '1' } });
    expect((await s.t.request('eth_signTypedData_v4', [s.evm, typed])).error).toMatchObject({ code: 4100, data: { reason: 'mainnet_demo_unknown_call' } });
    const toOther = arbitrum({ to: SODAX_ASSET_MANAGER_BASE, value: '0x0', data: sodaxEvmSwapDeposit('arbitrum', 'base', s.evm, EVM_VAULT) });
    expect((await s.t.request('eth_signTransaction', { tx: toOther })).error).toMatchObject({ code: 4100, data: { reason: 'mainnet_demo_wrong_destination', chain: 'evm', chainId: 42161 } });
    await sleepReal(20);
    expect(approvePopups(s.t)).toHaveLength(0);
    expect(demoEvents(s.t)).toHaveLength(0);
  });

  it.each(NETWORKS)('%s: fails closed when the setting can’t be confirmed, and stops within 10 s of being turned off', async (_n, chainId, hex) => {
    const s = await session();
    s.t.browser.backend.overrides.set('/v1/app', async () => new Response('{"error":"down","code":"config_unavailable"}', { status: 503 }));
    s.t.browser.timers.advance(11_000);
    expect((await s.t.request('eth_signTransaction', { tx: send({ chainId: hex }) })).error).toMatchObject({ code: "api_unavailable", data: { reason: "mainnet_demo_unconfirmed" } });
    s.t.browser.backend.overrides.delete('/v1/app');
    s.t.browser.backend.app = { ...s.t.browser.backend.app, mainnetDemo: false };
    s.t.browser.timers.advance(11_000);
    expect((await s.t.request('eth_signTransaction', { tx: send({ chainId: hex }) })).error).toMatchObject({ code: 4100, data: { reason: 'mainnet_not_allowed', chainId } });
  });

  it.each(NETWORKS)('a production build never reads or honours the setting: %s', async (_n, chainId, hex) => {
    const s = await session({ env: { ...ENV, name: 'production', devEnv: false } });
    const before = s.t.browser.backend.count('/v1/app');
    expect((await s.t.request('eth_signTransaction', { tx: send({ chainId: hex }) })).error).toMatchObject({ code: 4100, data: { reason: 'mainnet_not_allowed', chainId } });
    expect(s.t.browser.backend.count('/v1/app')).toBe(before);
  });

  // An SDK names Arbitrum only from MAINNET_DEMO_ARBITRUM_SDK_MIN: sdk-v0.8.0's check drops an event naming it (the demo
  // would be off for that page, on Base too). A hello naming no version, a malformed one or a pre-release gets Base alone.
  it.each([
    ['0.9.0', [8453, 42161]],
    ['1.2.3', [8453, 42161]],
    ['0.8.0', [8453]],
    ['0.0.0', [8453]],
    ['0.9.0-rc.1', [8453]],
    ['0.9', [8453]],
    ['garbage', [8453]],
  ] as const)('tells an SDK whose hello says %s its state with the rules (before ready when the page inlined it), and again when GET /v1/app changes it', async (sdk, evmChains) => {
    const browser = new Browser();
    browser.backend.serverNow = () => NOW;
    browser.backend.app = { ...browser.backend.app, mainnetDemo: true };
    const t = await readyTab(browser, { googleJwk: g.jwk, sdk, config: makeConfig({ serverTimeMs: NOW, settings: { mainnetDemo: true } }) });
    tabs.push(t);
    const names = t.events.map((e) => e.event);
    expect(names.indexOf('mainnetDemo')).toBeGreaterThanOrEqual(0);
    expect(names.indexOf('mainnetDemo')).toBeLessThan(names.indexOf('ready'));
    const demoEvents = () => t.events.filter((e) => e.event === 'mainnetDemo').map((e) => e.data);
    expect(demoEvents()).toEqual([{ evmChains, stellarNetworkPassphrase: STELLAR_MAINNET_PASSPHRASE, txCapUsdMicros: '9990000', pricesReviewedAt: '2026-12-14', pricesValidUntilMs: Date.UTC(2027, 0, 28) }]);
    // Turned off: the next GET /v1/app (here the re-read before a mainnet request) tells the SDK null.
    await login(t, g, { iat: Math.floor(NOW / 1000), exp: Math.floor(NOW / 1000) + 3600 });
    t.browser.backend.app = { ...t.browser.backend.app, mainnetDemo: false };
    t.browser.timers.advance(11_000);
    expect((await t.request('eth_signTransaction', { tx: send() })).error).toMatchObject({ code: 4100, data: { reason: 'mainnet_not_allowed' } });
    expect(demoEvents().at(-1)).toBeNull();
    expect(demoEvents()).toHaveLength(2);
  });

  it('a production build never tells the SDK anything about it', async () => {
    const browser = new Browser();
    browser.backend.serverNow = () => NOW;
    browser.backend.app = { ...browser.backend.app, mainnetDemo: true };
    const t = await readyTab(browser, { googleJwk: g.jwk, env: { ...ENV, name: 'production', devEnv: false }, config: makeConfig({ serverTimeMs: NOW, settings: { mainnetDemo: true } }) });
    tabs.push(t);
    expect(t.events.filter((e) => e.event === 'mainnetDemo')).toEqual([]);
  });

  describe('prices from the API (D436)', () => {
    const LIVE_PAGE = {
      atMs: NOW,
      assets: { ETH: { usdMicros: '2251798500', source: 'live' }, XLM: { usdMicros: '155400', source: 'live' }, USDC: { usdMicros: '1048950', source: 'live' }, EURC: { usdMicros: '1165500', source: 'live' } },
    };
    /** What the API answers: the eight-asset book (SOL and SUI since M3a; S and USDT for Sonic). The page is told LIVE_PAGE. */
    const LIVE = { atMs: NOW, assets: { ...LIVE_PAGE.assets, SOL: { usdMicros: '56112000', source: 'live' }, SUI: { usdMicros: '1617000', source: 'live' }, S: { usdMicros: '25935', source: 'live' }, USDT: { usdMicros: '1049790', source: 'live' } } };
    const FIXED_PAGE = { atMs: null, assets: { ETH: { usdMicros: '8000000000', source: 'fixed' }, XLM: { usdMicros: '1000000', source: 'fixed' }, USDC: { usdMicros: '1050000', source: 'fixed' }, EURC: { usdMicros: '1350000', source: 'fixed' } } };
    const FIXED_SUI = { usdMicros: '3000000', source: 'fixed' };
    const FIXED_S = { usdMicros: '150000', source: 'fixed' };
    /** 0.002 ETH: $16 at the fixed table, refused; about $4.50 at the market. */
    const big = () => send({ value: `0x${(2n * 10n ** 15n).toString(16)}` });
    const pricesOf = (t: Tab) => t.events.filter((e) => e.event === 'mainnetDemoPrices').map((e) => e.data);

    async function withPrices(mainnetDemoPrices: unknown) {
      const s = await session();
      s.t.browser.backend.app = { ...s.t.browser.backend.app, mainnetDemoPrices };
      s.t.browser.timers.advance(11_000);
      return s;
    }

    it('values with the book the API sent: what the fixed table refuses goes to the popup, with those prices', async () => {
      const s = await withPrices(LIVE);
      const tx = big();
      const reply = s.t.request('eth_signTransaction', { tx });
      await waitLauncher(s.t, 'Review in Journear Passport');
      const popup = openApproval(s.t);
      const m = await popup.next('hana:approve-request');
      expect(m).toMatchObject({ demoPrices: LIVE });
      answer(s.t, popup, m, true);
      expect(evmTxSigner((await reply).result as string, tx)).toBe(s.evm);
      await s.t.waitUntil(() => demoEvents(s.t).length > 0, 'the demo event'); // posted after the reply (signed first)
      // The report is the value at the prices it was decided with, not the table's.
      expect((demoEvents(s.t)[0]!.body as { usdMicros: string }).usdMicros).toBe('4503598');
    });

    it('still refuses over the cap at the live price, naming the value', async () => {
      const s = await withPrices(LIVE);
      const reply = await s.t.request('eth_signTransaction', { tx: send({ value: `0x${(5n * 10n ** 15n).toString(16)}` }) });
      expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'mainnet_demo_over_cap', usd: '$11.26', capUsd: '$9.99' } });
      await sleepReal(20);
      expect(approvePopups(s.t)).toHaveLength(0);
    });

    // M3f (D1174): a swap's minimum against its deposit, with both prices live. The fixture swaps 1 USDC on Base
    // (USDC live at $1.04895: $1.04895 in) for Stellar USDC (7 decimals); its own minimum, 0.09 USDC, is about 9%.
    describe('a swap’s minimum (M3f)', () => {
      const swapWithMinimum = (s: { evm: string; stellar: string }, minOutput?: bigint) =>
        send({ to: SODAX_ASSET_MANAGER_BASE, value: '0x0', data: sodaxSwapDeposit(s.stellar, s.evm, minOutput === undefined ? {} : { minOutput }) });
      const LOW_FLASH = 'Refused: this swap could return much less than it takes.';

      it('under 80% of the deposit at live prices: refused before any popup, the values in data only', async () => {
        const s = await withPrices(LIVE);
        const reply = await s.t.request('eth_signTransaction', { tx: swapWithMinimum(s) });
        expect(reply.error).toMatchObject({
          code: 4100,
          data: { reason: 'mainnet_demo_low_minimum', chain: 'evm', chainId: 8453, inputUsd: '1.04895', minimumUsd: '0.094405', minimumPercent: '8.99', floorPercent: '80' },
        });
        expect(reply.error?.message).toBe('This swap could return much less than it takes: its minimum is worth under 80% of what goes in, so the mainnet demo won’t sign it');
        expect(s.t.launcher.history).toContain(LOW_FLASH);
        await sleepReal(20);
        expect(approvePopups(s.t)).toHaveLength(0);
        expect(demoEvents(s.t)).toHaveLength(0);
      });

      it('one unit under exactly 80% is refused; exactly 80% goes to the popup and is signed', async () => {
        const under = await withPrices(LIVE);
        // 0.8 USDC at $1.04895 is $0.83916, exactly 80% of $1.04895.
        expect((await under.t.request('eth_signTransaction', { tx: swapWithMinimum(under, 7_999_999n) })).error).toMatchObject({ data: { reason: 'mainnet_demo_low_minimum', minimumPercent: '79.99' } });
        const s = await withPrices(LIVE);
        const tx = swapWithMinimum(s, 8_000_000n);
        const reply = s.t.request('eth_signTransaction', { tx });
        await waitLauncher(s.t, 'Review in Journear Passport');
        const popup = openApproval(s.t);
        answer(s.t, popup, await popup.next('hana:approve-request'), true);
        expect(evmTxSigner((await reply).result as string, tx)).toBe(s.evm);
      });

      it.each<[string, unknown]>([
        ['no prices at all (the fixed table)', undefined],
        ['a book past the age limit (the fixed table)', { ...LIVE, atMs: NOW - 16 * 60_000 }],
        ['USDC’s price fixed', { atMs: NOW, assets: { ...LIVE.assets, USDC: { usdMicros: '1050000', source: 'fixed' } } }],
      ])('no floor with %s: the 9%% minimum goes to the popup, as before', async (_name, book) => {
        const s = await withPrices(book);
        const reply = s.t.request('eth_signTransaction', { tx: swapWithMinimum(s) });
        await waitLauncher(s.t, 'Review in Journear Passport');
        const popup = openApproval(s.t);
        answer(s.t, popup, await popup.next('hana:approve-request'), true);
        expect((await reply).error).toBeUndefined();
      });

      it('never touches a send: a plain ETH send and a USDC transfer at live prices go to the popup', async () => {
        for (const tx of [send(), send({ to: USDC_BASE, value: '0x0', data: usdcTransfer(EVM_VAULT, 1_000_000n) })]) {
          const s = await withPrices(LIVE);
          const reply = s.t.request('eth_signTransaction', { tx });
          await waitLauncher(s.t, 'Review in Journear Passport');
          const popup = openApproval(s.t);
          answer(s.t, popup, await popup.next('hana:approve-request'), true);
          expect((await reply).error).toBeUndefined();
        }
      });
    });

    it.each<[string, unknown]>([
      ['a price under the floor', { atMs: NOW, assets: { ...LIVE.assets, ETH: { usdMicros: '999999999', source: 'live' } } }],
      ['a price over the ceiling', { atMs: NOW, assets: { ...LIVE.assets, ETH: { usdMicros: '8000000001', source: 'live' } } }],
      ['a book past the age limit', { ...LIVE, atMs: NOW - 16 * 60_000 }],
      ['a missing asset', { atMs: NOW, assets: { XLM: LIVE.assets.XLM, USDC: LIVE.assets.USDC, EURC: LIVE.assets.EURC } }],
      ['something else entirely', 'free money'],
      ['no prices at all (an older API)', undefined],
    ])('uses the fixed table for %s: a lying or old answer changes nothing', async (_name, book) => {
      const s = await withPrices(book);
      const reply = await s.t.request('eth_signTransaction', { tx: big() });
      expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'mainnet_demo_over_cap', usd: '$16.01' } });
    });

    /** A request refused at any price in the band (0.05 ETH), so it never waits on a popup. */
    const refusedAnyway = () => send({ value: `0x${(5n * 10n ** 16n).toString(16)}` });

    it('tells the SDK the prices before the demo’s rules, and again only when they change', async () => {
      const s = await withPrices(LIVE);
      await s.t.request('eth_signTransaction', { tx: refusedAnyway() });
      await sleepReal(20);
      const before = pricesOf(s.t).length;
      expect(pricesOf(s.t).at(-1)).toEqual(LIVE_PAGE);
      // The same answer again: nothing new.
      s.t.browser.timers.advance(11_000);
      await s.t.request('eth_signTransaction', { tx: refusedAnyway() });
      await sleepReal(20);
      expect(pricesOf(s.t)).toHaveLength(before);
      // A change is told at once; the page's prices follow the vault's.
      const next = { atMs: NOW + 5_000, assets: { ...LIVE.assets, XLM: { usdMicros: '160000', source: 'live' } } };
      s.t.browser.backend.app = { ...s.t.browser.backend.app, mainnetDemoPrices: next };
      s.t.browser.timers.advance(11_000);
      await s.t.request('eth_signTransaction', { tx: refusedAnyway() });
      await sleepReal(20);
      expect(pricesOf(s.t).at(-1)).toEqual({ atMs: NOW + 5_000, assets: { ...LIVE_PAGE.assets, XLM: { usdMicros: '160000', source: 'live' } } });
      // A change to SOL or SUI alone is no change to the page's view: the vault reads it and tells the page nothing.
      const told = pricesOf(s.t).length;
      const reads = s.t.browser.backend.count('/v1/app');
      s.t.browser.backend.app = { ...s.t.browser.backend.app, mainnetDemoPrices: { ...next, assets: { ...next.assets, SOL: { usdMicros: '60000000', source: 'live' }, SUI: FIXED_SUI } } };
      s.t.browser.timers.advance(5 * 60_000 + 1);
      await s.t.waitUntil(() => s.t.browser.backend.count('/v1/app') > reads, 'the price re-read');
      await sleepReal(20);
      expect(pricesOf(s.t)).toHaveLength(told);
    });

    it('an SDK 0.9.0 page still gets a book it takes: the four-asset view of the vault’s eight, every time', async () => {
      const browser = new Browser();
      browser.backend.serverNow = () => NOW;
      // Only SOL, SUI, S and USDT live: the page's view is the fixed table's four, with no time.
      browser.backend.app = { ...browser.backend.app, mainnetDemo: true, mainnetDemoPrices: { atMs: NOW, assets: { ...FIXED_PAGE.assets, SOL: LIVE.assets.SOL, SUI: LIVE.assets.SUI, S: LIVE.assets.S, USDT: LIVE.assets.USDT } } };
      const t = await readyTab(browser, { googleJwk: g.jwk, sdk: '0.9.0', config: makeConfig({ serverTimeMs: NOW, settings: { mainnetDemo: true } }) });
      tabs.push(t);
      await t.waitUntil(() => t.events.some((e) => e.event === 'mainnetDemo'), 'the demo’s rules');
      browser.backend.app = { ...browser.backend.app, mainnetDemoPrices: LIVE };
      browser.timers.advance(5 * 60_000 + 1);
      await t.waitUntil(() => JSON.stringify(pricesOf(t).at(-1)) === JSON.stringify(LIVE_PAGE), 'the API’s prices');
      const sent = pricesOf(t);
      expect(sent).toEqual([FIXED_PAGE, LIVE_PAGE]);
      for (const book of sent) {
        expect(sdk090TakesMainnetDemoPrices(book)).toBe(true);
        expect(Object.keys((book as { assets: object }).assets)).toEqual(['ETH', 'XLM', 'USDC', 'EURC']);
      }
    });

    // M4 (D1167 point 3): an SDK from 0.10.0 reads the whole book, so it is sent the whole book, SOL and SUI included;
    // a change to SOL or SUI alone is then a change it is told.
    it.each([['0.10.0'], ['0.11.0'], ['1.0.0']])('an SDK %s page gets the whole book, and a change to SOL or SUI alone', async (sdk) => {
      const browser = new Browser();
      browser.backend.serverNow = () => NOW;
      browser.backend.app = { ...browser.backend.app, mainnetDemo: true, mainnetDemoPrices: LIVE };
      const t = await readyTab(browser, { googleJwk: g.jwk, sdk, config: makeConfig({ serverTimeMs: NOW, settings: { mainnetDemo: true } }) });
      tabs.push(t);
      await t.waitUntil(() => JSON.stringify(pricesOf(t).at(-1)) === JSON.stringify(LIVE), 'the API’s prices');
      const fixed = pricesOf(t)[0] as { atMs: unknown; assets: object };
      expect(fixed.atMs).toBeNull();
      expect(Object.keys(fixed.assets)).toEqual(['ETH', 'XLM', 'USDC', 'EURC', 'SOL', 'SUI', 'S', 'USDT']);
      const told = pricesOf(t).length;
      browser.backend.app = { ...browser.backend.app, mainnetDemoPrices: { ...LIVE, assets: { ...LIVE.assets, SUI: FIXED_SUI } } };
      browser.timers.advance(5 * 60_000 + 1);
      await t.waitUntil(() => pricesOf(t).length > told, 'the SUI change');
      expect((pricesOf(t).at(-1) as { assets: { SUI: unknown } }).assets.SUI).toEqual(FIXED_SUI);
      // A change to S alone is told too.
      const toldS = pricesOf(t).length;
      browser.backend.app = { ...browser.backend.app, mainnetDemoPrices: { ...LIVE, assets: { ...LIVE.assets, SUI: FIXED_SUI, S: FIXED_S } } };
      browser.timers.advance(5 * 60_000 + 1);
      await t.waitUntil(() => pricesOf(t).length > toldS, 'the S change');
      expect((pricesOf(t).at(-1) as { assets: { S: unknown } }).assets.S).toEqual(FIXED_S);
    });

    it.each([['0.9.0'], ['0.10.0-rc.1'], ['0.10']])('an SDK %s page still gets the four-asset view', async (sdk) => {
      const browser = new Browser();
      browser.backend.serverNow = () => NOW;
      browser.backend.app = { ...browser.backend.app, mainnetDemo: true, mainnetDemoPrices: LIVE };
      const t = await readyTab(browser, { googleJwk: g.jwk, sdk, config: makeConfig({ serverTimeMs: NOW, settings: { mainnetDemo: true } }) });
      tabs.push(t);
      await t.waitUntil(() => JSON.stringify(pricesOf(t).at(-1)) === JSON.stringify(LIVE_PAGE), 'the API’s prices');
      for (const book of pricesOf(t)) expect(sdk090TakesMainnetDemoPrices(book)).toBe(true);
    });

    it('announces the fixed table before ready, then the API’s prices, without waiting for a sign request', async () => {
      const browser = new Browser();
      browser.backend.serverNow = () => NOW;
      browser.backend.app = { ...browser.backend.app, mainnetDemo: true, mainnetDemoPrices: LIVE };
      const t = await readyTab(browser, { googleJwk: g.jwk, config: makeConfig({ serverTimeMs: NOW, settings: { mainnetDemo: true } }) });
      tabs.push(t);
      // The API's prices come after ready (its GET /v1/app): wait for them, not for a guessed time.
      await t.waitUntil(() => t.events.some((e) => e.event === 'mainnetDemo') && JSON.stringify(pricesOf(t).at(-1)) === JSON.stringify(LIVE_PAGE), 'the API’s prices');
      const names = t.events.map((e) => e.event);
      expect(names.indexOf('mainnetDemoPrices')).toBeLessThan(names.indexOf('mainnetDemo'));
      expect(pricesOf(t)[0]).toEqual(FIXED_PAGE);
      expect(pricesOf(t).at(-1)).toEqual(LIVE_PAGE);
    });

    it('re-reads the prices on its own while the demo is on, and stops when it is off', async () => {
      const s = await withPrices(LIVE);
      await s.t.request('eth_signTransaction', { tx: refusedAnyway() });
      const before = s.t.browser.backend.count('/v1/app');
      s.t.browser.timers.advance(5 * 60_000 + 1);
      await s.t.waitUntil(() => s.t.browser.backend.count('/v1/app') > before, 'the price re-read');
      expect(s.t.browser.backend.count('/v1/app')).toBeGreaterThan(before);
      await sleepReal(20); // its answer applied and the refresh re-armed
      s.t.browser.backend.app = { ...s.t.browser.backend.app, mainnetDemo: false };
      s.t.browser.timers.advance(5 * 60_000 + 1);
      await sleepReal(20);
      // Hidden, so the session's own minute check (its share) pauses: only the price refresh could still read.
      s.t.setVisibility('hidden');
      const off = s.t.browser.backend.count('/v1/app');
      s.t.browser.timers.advance(30 * 60_000);
      await sleepReal(20);
      expect(s.t.browser.backend.count('/v1/app')).toBe(off);
    });

    it('a production build never uses the prices or asks for them', async () => {
      const browser = new Browser();
      browser.backend.serverNow = () => NOW;
      browser.backend.app = { ...browser.backend.app, mainnetDemo: true, mainnetDemoPrices: LIVE };
      const t = await readyTab(browser, { googleJwk: g.jwk, env: { ...ENV, name: 'production', devEnv: false }, config: makeConfig({ serverTimeMs: NOW, settings: { mainnetDemo: true } }) });
      tabs.push(t);
      await sleepReal(20);
      expect(pricesOf(t)).toEqual([]);
    });
  });

  it.each(NETWORKS)('never auto-approves a demo request on %s, even under an accepted policy that covers it', async (_n, chainId, hex, usdc) => {
    const policy = {
      v: 1,
      label: 'Payments',
      maxConsentMs: 6 * HOUR,
      limits: { perDayCount: 5 },
      evm: {
        chains: [
          {
            chainId,
            maxValueWei: '1000000000',
            maxValueWeiPerDay: '5000000000',
            maxFeeWei: '1000000000',
            contracts: [{ address: usdc, name: 'USDC', selectors: [{ selector: functionSelector('transfer(address,uint256)'), signature: 'transfer(address,uint256)', addressArgs: 'self-or-listed' }] }],
            addresses: [EVM_VAULT],
          },
        ],
      },
    };
    const s = await session({ policy });
    const grant = s.t.request("hana_requestAutoApprove");
    // The consent's launcher, or the grant's early answer (then shown, not waited out).
    let early: unknown;
    void grant.then((r) => (early = r));
    await s.t.waitUntil(() => s.t.launcher.label !== null || early !== undefined, 'the consent launcher');
    if (s.t.launcher.label === null) throw new Error(`no consent: ${JSON.stringify(await grant)}`);
    const popup = openApproval(s.t);
    answerConsent(s.t, popup, await popup.next('hana:consent-request'), true);
    expect((await grant).result).toMatchObject({ granted: true });
    const reply = s.t.request('eth_signTransaction', { tx: send({ chainId: hex, to: usdc, value: '0x0', data: usdcTransfer(EVM_VAULT, 1_000_000n) }) });
    const m = await popup.next('hana:approve-request');
    expect(m).toMatchObject({ context: { chainId } });
    answer(s.t, popup, m, true);
    expect((await reply).error).toBeUndefined();
    expect(s.t.events.filter((e) => e.event === 'autoApproved')).toHaveLength(0);
  });
});
