// @vitest-environment happy-dom
// registerStandardWallet on a browser-like page (happy-dom's window and events), with the real `@wallet-standard/app`:
// the page, not a bare EventTarget, delivers the events (wallet-standard.test.ts has the full behaviour).
import { getWallets } from '@wallet-standard/app';
import { HANA_ID_NAME } from '@hana-id/web';
import { describe, expect, it } from 'vitest';
import { STANDARD_WALLET_ICON, type StandardWallet, registerStandardWallet } from '../src/wallet-standard.ts';

describe('registerStandardWallet in a page', () => {
  it('is listed by the page’s app, unstoppably, and leaves on unregister', () => {
    let stopped = 0;
    window.addEventListener('wallet-standard:register-wallet', (e) => {
      stopped += 1;
      e.stopImmediatePropagation();
    });
    const app = getWallets(); // listens after the stopping listener
    const wallet: StandardWallet = { version: '1.0.0', name: HANA_ID_NAME, icon: STANDARD_WALLET_ICON, chains: ['sui:testnet'], features: {}, accounts: [] };
    const unregister = registerStandardWallet(Object.freeze(wallet), window);
    expect(stopped).toBe(1);
    expect(app.get()).toEqual([wallet]);
    unregister();
    expect(app.get()).toEqual([]);
  });
});
