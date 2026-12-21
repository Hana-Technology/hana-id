// Sonic mainnet (146) in the staff mainnet demo, in the vault (piece C1): built and off. The one Sonic switch is the
// build's `evmMainnetPreview` block naming 146 AND the page's SDK at 0.10.0 or later, on top of everything the demo
// already needs (a pk_test_ app with the staff switch on, in a dev testnet build). Each part alone refuses a 146
// request before any popup, and Base and Arbitrum read as before. The valuation's own cases are in
// packages/core/test/mainnet-demo-sonic.test.ts.
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { HanaEnv } from '../../src/hana-env.ts';
import { Browser, ENV, type Google, type Tab, answer, google, login, makeConfig, openApproval, readyTab, sleepReal, waitLauncher } from './harness.ts';
import { EVM_VAULT, evmTx, evmTxSigner } from './chains.ts';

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
const SONIC = '0x92';
const SONIC_BLOCK = Object.freeze({ '146': Object.freeze({ rpc: 'https://sonic-main-a.example', rpcFallback: 'https://sonic-main-b.example.net' }) });
const BASE_BLOCK = Object.freeze({ '8453': Object.freeze({ rpc: 'https://base-main-a.example', rpcFallback: 'https://base-main-b.example.net' }) });
/** A dev testnet build whose block names 146 (the Sonic switch's build half). */
const WITH_SONIC: HanaEnv = Object.freeze({ ...ENV, evmMainnetPreview: Object.freeze({ ...BASE_BLOCK, ...SONIC_BLOCK }) });
const BASE_ONLY: HanaEnv = Object.freeze({ ...ENV, evmMainnetPreview: BASE_BLOCK });
/** 1 S to someone (about $0.15 at S's ceiling). */
const sonicSend = (over: Record<string, string> = {}) => evmTx({ chainId: SONIC, to: EVM_VAULT, value: `0x${(10n ** 18n).toString(16)}`, data: '0x', ...over });
const baseSend = (chainId = '0x2105') => evmTx({ chainId, to: EVM_VAULT, value: `0x${(10n ** 14n).toString(16)}`, data: '0x' });

async function session(o: { demo?: boolean; env?: HanaEnv; sdk?: string } = {}) {
  const browser = new Browser();
  browser.backend.serverNow = () => NOW;
  if (o.demo !== false) browser.backend.app = { ...browser.backend.app, mainnetDemo: true };
  const t = await readyTab(browser, { googleJwk: g.jwk, config: makeConfig({ serverTimeMs: NOW }), ...(o.env ? { env: o.env } : {}), sdk: o.sdk ?? '0.10.0' });
  tabs.push(t);
  const { reply } = await login(t, g, { iat: Math.floor(NOW / 1000), exp: Math.floor(NOW / 1000) + 3600 });
  if (!reply.result) throw new Error(`login failed: ${JSON.stringify(reply.error)}`);
  return { t, evm: (reply.result as { addresses: { evm: string } }).addresses.evm };
}
const popups = (t: Tab) => t.opened.filter((w) => w.url.endsWith('/approve'));
const demoEvents = (t: Tab) => t.browser.backend.calls.filter((c) => c.path === '/v1/mainnet-demo/events');
const evmChains = (t: Tab) => t.events.filter((e) => e.event === 'mainnetDemo').map((e) => (e.data as { evmChains: number[] }).evmChains);

async function refusedAtOnce(s: { t: Tab }) {
  const reply = await s.t.request('eth_signTransaction', { tx: sonicSend() });
  expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'mainnet_not_allowed', chain: 'evm', chainId: 146 } });
  await sleepReal(20);
  expect(popups(s.t)).toHaveLength(0);
  expect(demoEvents(s.t)).toHaveLength(0);
}

describe('Sonic (146) in the vault: only with every part of the switch', () => {
  it('all on: a plain S send goes to the popup with the Sonic flag, is signed, and is reported as 146', async () => {
    const s = await session({ env: WITH_SONIC });
    expect(evmChains(s.t)).toEqual([[146, 8453, 42161]]);
    const tx = sonicSend();
    const reply = s.t.request('eth_signTransaction', { tx });
    await waitLauncher(s.t, 'Review in Journear Passport');
    const popup = openApproval(s.t);
    const m = await popup.next('hana:approve-request');
    expect(m).toMatchObject({ context: { chainId: 146 }, testApp: true, mainnetDemo: true, mainnetDemoSonic: true });
    answer(s.t, popup, m, true);
    expect(evmTxSigner((await reply).result as string, tx)).toBe(s.evm);
    await s.t.waitUntil(() => demoEvents(s.t).length > 0, 'the demo event');
    expect(demoEvents(s.t)[0]!.body).toMatchObject({ chain: 'evm', network: '146', kind: 'evm_tx' });
  });

  it('over the cap on 146: refused before any popup', async () => {
    const s = await session({ env: WITH_SONIC });
    const reply = await s.t.request('eth_signTransaction', { tx: sonicSend({ value: `0x${(100n * 10n ** 18n).toString(16)}` }) });
    expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'mainnet_demo_over_cap' } });
    await sleepReal(20);
    expect(popups(s.t)).toHaveLength(0);
  });

  it('the demo off: refused, as D39 says', async () => {
    const s = await session({ env: WITH_SONIC, demo: false });
    await refusedAtOnce(s);
  });

  it('an SDK below 0.10.0: refused, and the state never names 146', async () => {
    for (const sdk of ['0.9.0', '0.0.0']) {
      const s = await session({ env: WITH_SONIC, sdk });
      expect(evmChains(s.t).flat(), sdk).not.toContain(146);
      await refusedAtOnce(s);
    }
  });

  it('a build without the 146 block (Base’s block alone, or none, as every manifest today): refused', async () => {
    for (const env of [BASE_ONLY, ENV]) {
      const s = await session({ env });
      expect(evmChains(s.t)).toEqual([[8453, 42161]]);
      await refusedAtOnce(s);
    }
  });

  it('an env that isn’t a dev testnet, block and all: nothing told, 146 refused', async () => {
    for (const env of [{ ...WITH_SONIC, name: 'production', devEnv: false }, { ...WITH_SONIC, name: 'staging', devEnv: false }] as HanaEnv[]) {
      const s = await session({ env });
      expect(evmChains(s.t)).toEqual([]);
      await refusedAtOnce(s);
    }
  });

  it('Base and Arbitrum unchanged: to the popup with or without the switch, the Sonic flag only under it', async () => {
    for (const [env, flag] of [[WITH_SONIC, true], [BASE_ONLY, undefined], [ENV, undefined]] as const) {
      for (const chainId of ['0x2105', '0xa4b1']) {
        const s = await session({ env });
        const tx = baseSend(chainId);
        const reply = s.t.request('eth_signTransaction', { tx });
        await waitLauncher(s.t, 'Review in Journear Passport');
        const popup = openApproval(s.t);
        const m = (await popup.next('hana:approve-request')) as Record<string, unknown>;
        expect(m).toMatchObject({ testApp: true, mainnetDemo: true });
        expect(m.mainnetDemoSonic, `${env === WITH_SONIC} ${chainId}`).toBe(flag);
        answer(s.t, popup, m, true);
        expect(evmTxSigner((await reply).result as string, tx)).toBe(s.evm);
      }
    }
  });
});
