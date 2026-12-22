// The USDC bridge from Sonic in the vault, behind the one Sonic switch: the vault reads a `route` on Sodax's wallet
// router with the session's own wallets as the receivers (`{ wallets }`, never the window's 'shown'), so a route that
// delivers to anyone else is refused before any popup, and one that delivers to the user goes to the popup. Sonic's USDC
// is taken off the list awaiting the Tech Lead here, as its checked row now is; while held, every route is
// refused (its USDC is unpriced). The valuation's own cases are in packages/core/test/mainnet-demo-sonic-bridge.test.ts.
import { type Hex, decodeFunctionData, encodeFunctionData, parseAbi } from 'viem';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import FROM_SONIC from '../../../core/test/fixtures/sodax-sonic-bridge-sdk-built.json' with { type: 'json' };
import { sodaxSonicRouterWallet } from '../../../core/src/sodax-sonic.ts';
import type { HanaEnv } from '../../src/hana-env.ts';
import { Browser, ENV, type Google, type Tab, answer, google, login, makeConfig, openApproval, readyTab, sleepReal, waitLauncher } from './harness.ts';
import { evmTx, evmTxSigner } from './chains.ts';

vi.mock('../../../core/src/known-tokens.ts', async (importOriginal) => {
  // The lists as before the Tech Lead's check of 2026-12-22 (the six rows awaiting again), so this file moves its rows itself.
  const original = (await import('../../../core/test/reviewed-rows.ts')).heldKnownTokens(await importOriginal<typeof import('../../../core/src/known-tokens.ts')>());
  // Sonic's USDC off the awaiting list and onto Journear's list, as the Tech Lead's check of its row did (off
  // the awaiting list alone is a deletion, which keeps it refused).
  const address = '0x29219dd400f2Bf60E5a23d13Be72B486D4038894';
  const sonic = { ...original.KNOWN_TOKENS_AWAITING_TECH_LEAD.evm[146] };
  const { owed: _owed, ...row } = sonic[address]!;
  delete sonic[address];
  const listed = { ...original.KNOWN_TOKENS, evm: { ...original.KNOWN_TOKENS.evm, 146: { ...(original.KNOWN_TOKENS.evm[146] ?? {}), [address]: row } } };
  return { ...original, KNOWN_TOKENS: listed, KNOWN_TOKENS_AWAITING_TECH_LEAD: { evm: { ...original.KNOWN_TOKENS_AWAITING_TECH_LEAD.evm, 146: sonic } } };
});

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

const NOW = Date.UTC(2026, 10, 10);
const OTHER = '0x4444444444444444444444444444444444444444';
const USDC = '0x29219dd400f2Bf60E5a23d13Be72B486D4038894';
const WITH_SONIC: HanaEnv = Object.freeze({
  ...ENV,
  evmMainnetPreview: Object.freeze({
    '8453': Object.freeze({ rpc: 'https://base-main-a.example', rpcFallback: 'https://base-main-b.example.net' }),
    '146': Object.freeze({ rpc: 'https://sonic-main-a.example', rpcFallback: 'https://sonic-main-b.example.net' }),
  }),
});

const ROUTE = parseAbi(['function route((address addr, uint256 value, bytes data)[] calls)']);
const CALLS = parseAbi(['function transferFrom(address from, address to, uint256 amount)', 'function transfer(address token, bytes to, uint256 amount, bytes data)']);
/** The SDK's own Sonic → Base bridge of 5 USDC, remade for `user`, delivering to `recipient` on Base. */
function routeFor(user: string, recipient: string): Record<string, string> {
  const b = FROM_SONIC.bridges.find((x) => x.name === 'Sonic USDC → Base USDC')!;
  const calls = [...(decodeFunctionData({ abi: ROUTE, data: b.tx.data as Hex }).args[0] as readonly { addr: Hex; value: bigint; data: Hex }[])].map((c) => ({ ...c }));
  const t = decodeFunctionData({ abi: CALLS, data: calls[4]!.data }).args as readonly [Hex, Hex, bigint, Hex];
  calls[0] = { ...calls[0]!, data: encodeFunctionData({ abi: CALLS, functionName: 'transferFrom', args: [user as Hex, sodaxSonicRouterWallet(user) as Hex, 5_000_000n] }) };
  calls[4] = { ...calls[4]!, data: encodeFunctionData({ abi: CALLS, functionName: 'transfer', args: [t[0], recipient.toLowerCase() as Hex, t[2], t[3]] }) };
  return evmTx({ chainId: '0x92', to: b.tx.to, value: '0x0', gas: '0x7a120', data: encodeFunctionData({ abi: ROUTE, functionName: 'route', args: [calls] }) });
}

async function session() {
  const browser = new Browser();
  browser.backend.serverNow = () => NOW;
  browser.backend.app = { ...browser.backend.app, mainnetDemo: true };
  const t = await readyTab(browser, { googleJwk: g.jwk, config: makeConfig({ serverTimeMs: NOW }), env: WITH_SONIC, sdk: '0.10.0' });
  tabs.push(t);
  const { reply } = await login(t, g, { iat: Math.floor(NOW / 1000), exp: Math.floor(NOW / 1000) + 3600 });
  if (!reply.result) throw new Error(`login failed: ${JSON.stringify(reply.error)}`);
  return { t, evm: (reply.result as { addresses: { evm: string } }).addresses.evm };
}
const popups = (t: Tab) => t.opened.filter((w) => w.url.endsWith('/approve'));

describe('a bridge from Sonic in the vault, the Sonic switch on', () => {
  it('to the user’s own address on Base: to the popup with the Sonic flag, and signed', async () => {
    const s = await session();
    const tx = routeFor(s.evm, s.evm);
    const reply = s.t.request('eth_signTransaction', { tx });
    await waitLauncher(s.t, 'Review in Journear Passport');
    const popup = openApproval(s.t);
    const m = await popup.next('hana:approve-request');
    expect(m).toMatchObject({ context: { chainId: 146 }, mainnetDemo: true, mainnetDemoSonic: true });
    answer(s.t, popup, m, true);
    expect(evmTxSigner((await reply).result as string, tx)).toBe(s.evm);
  });

  it('to anyone else: to the popup, with the user’s own addresses, and signed', async () => {
    const s = await session();
    const tx = routeFor(s.evm, OTHER);
    const reply = s.t.request('eth_signTransaction', { tx });
    await waitLauncher(s.t, 'Review in Journear Passport');
    const popup = openApproval(s.t);
    const m = await popup.next('hana:approve-request');
    expect(m.ownAddresses).toMatchObject({ evm: s.evm });
    answer(s.t, popup, m, true);
    expect(evmTxSigner((await reply).result as string, tx)).toBe(s.evm);
  });


  it('a route that takes nothing from the signer (it pulls from another address): refused before any popup', async () => {
    const s = await session();
    const reply = await s.t.request('eth_signTransaction', { tx: routeFor(OTHER, s.evm) });
    expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'mainnet_demo_unknown_call' } });
    await sleepReal(20);
    expect(popups(s.t)).toHaveLength(0);
  });

  it('the approval to the user’s own router wallet goes to the popup; to a stranger’s, refused at once', async () => {
    const approve = (spender: string) => evmTx({ chainId: '0x92', to: USDC, value: '0x0', gas: '0x186a0', data: encodeFunctionData({ abi: parseAbi(['function approve(address spender, uint256 amount)']), functionName: 'approve', args: [spender as Hex, 5_000_000n] }) });
    const r = await session();
    const refused = await r.t.request('eth_signTransaction', { tx: approve(sodaxSonicRouterWallet(OTHER)) });
    expect(refused.error).toMatchObject({ code: 4100, data: { reason: 'mainnet_demo_unknown_call' } });
    const s = await session();
    const tx = approve(sodaxSonicRouterWallet(s.evm));
    const reply = s.t.request('eth_signTransaction', { tx });
    await waitLauncher(s.t, 'Review in Journear Passport');
    const popup = openApproval(s.t);
    const m = await popup.next('hana:approve-request');
    expect(m).toMatchObject({ context: { chainId: 146 }, mainnetDemoSonic: true });
    answer(s.t, popup, m, true);
    expect(evmTxSigner((await reply).result as string, tx)).toBe(s.evm);
  });
});
