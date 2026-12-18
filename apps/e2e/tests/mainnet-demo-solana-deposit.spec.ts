// A Sodax deposit from Solana in the staff mainnet demo, in the real pages (piece M6h of the Solana and Sui mainnet
// plan), in SOLSUI_ENV's build (src/stack.ts: Solana's mainnet view, the demo's Solana sends and the window's mainnet
// check on one provider, as the staff demo runs):
// - as built, every Solana entry is unsigned: the session's own bridge with its details is refused before any popup,
//   nothing signed and no event row;
// - the window's held check (gate 2): a deposit posted to the real approval window as the vault posts one (with its
//   details beside the wide ownAddresses) is read and its test run asked of the window's mainnet provider; a run that
//   would fail shows the signed-off line and "Check again", and Approve stays off.
//
// Every provider is a route of this browser context (src/solsui-providers.ts), never the real network.
import { base58 } from '@scure/base';
import type { Page } from '@playwright/test';
import { base64Encode } from '@hana-id/core';
import { SOLANA_WALLETS, USDC_BRIDGE, usdcBridgeFor } from '../../../packages/core/test/solana-sodax-fixtures.ts';
import { USER_ADDRESS } from '../../../packages/core/test/solana-fixtures.ts';
import { routeSolSui } from '../src/browser-routes.ts';
import { SolSuiWorld } from '../src/solsui-providers.ts';
import { API_URL, PARTNER_ORIGIN, SOLSUI_PROVIDERS as P, VAULT_ORIGIN } from '../src/stack.ts';
import { clickLauncher, errorOf, expect, login, newApp, openPartner, runAction, test } from './fixtures.ts';

// Never retried: these are security checks, where a pass on a second try is a regression, not flakiness.
test.describe.configure({ retries: 0 });

const BANNER = 'Real money, test system: you could lose it.';
const WOULD_FAIL = 'This would fail if sent now. Check your balance, then check again.';
const hex = (b: Uint8Array): string => `0x${Buffer.from(b).toString('hex')}`;

interface Signed {
  appId: string;
  solana: string;
  evm: string;
  world: SolSuiWorld;
}

async function demoSession(page: Page): Promise<Signed> {
  const world = new SolSuiWorld();
  await routeSolSui(page.context());
  await world.install(page.context());
  const app = await newApp({ mainnetDemo: true, scopeId: `sd${Math.random().toString(36).slice(2, 12)}` });
  await openPartner(page, app, { rawPort: true });
  await login(page);
  const { solana, evm } = (await page.evaluate(() => (window as unknown as { e2e: { addresses: () => unknown } }).e2e.addresses())) as { solana?: string; evm?: string };
  if (!solana || !evm) throw new Error(`no Solana or EVM address: ${JSON.stringify({ solana, evm })}`);
  world.lamports.set(solana, 50_000_000n);
  return { appId: app.appId, solana, evm, world };
}

async function userEvents(appId: string): Promise<unknown[]> {
  const res = await fetch(`${API_URL}/__e2e/user-events?appId=${encodeURIComponent(appId)}`);
  return (await res.json()) as unknown[];
}

/** A plain SOL send from the session on a blockhash mainnet knows: what opens the real approval window. */
function solanaSend(s: Signed): string {
  const from = base58.decode(s.solana);
  const hash = crypto.getRandomValues(new Uint8Array(32));
  s.world.mainnetBlockhashes.add(base58.encode(hash));
  const amount = new Uint8Array(8);
  new DataView(amount.buffer).setBigUint64(0, 10_000_000n, true);
  const data = [2, 0, 0, 0, ...amount];
  const message = Uint8Array.from([1, 0, 1, 3, ...from, ...crypto.getRandomValues(new Uint8Array(32)), ...new Uint8Array(32), ...hash, 1, 2, 2, 0, 1, data.length, ...data]);
  return base64Encode(Uint8Array.from([1, ...new Uint8Array(64), ...message]));
}

test('as built (every Solana entry unsigned): the session’s own Solana deposit with its details is refused before any popup, nothing signed, no row', async ({ page }) => {
  const s = await demoSession(page);
  const d = usdcBridgeFor(s.solana, s.evm);
  s.world.mainnetBlockhashes.add(base58.encode(d.message.recentBlockhash));
  const transaction = base64Encode(Uint8Array.from([1, ...new Uint8Array(64), ...d.bytes]));
  await runAction(page, 'deposit', 'portRequest', 'solana_signTransaction', { network: 'mainnet', transaction, sodaxData: hex(d.data) });
  expect(await errorOf(page, 'deposit')).toMatchObject({ code: 4100, reason: 'mainnet_demo_unknown_call' });
  // No popup opened: the partner page is the context's only page.
  expect(page.context().pages()).toEqual([page]);
  // Nothing was ever asked about the deposit's programs (gate 1) or run (gate 2).
  expect(s.world.callsTo(P.solanaMainnet).filter((m) => m === 'simulateTransaction')).toEqual([]);
  expect(await userEvents(s.appId)).toEqual([]);
});

test('the real window holds Approve on the deposit’s test run: one that would fail shows the signed-off line and “Check again”, Approve off', async ({ page }) => {
  const s = await demoSession(page);
  await runAction(page, 'sol', 'portRequest', 'solana_signTransaction', { network: 'mainnet', transaction: solanaSend(s) });
  const popup = await clickLauncher(page, 'Review in Journear Passport');
  await expect(popup.getByText(BANNER)).toBeVisible();
  const before = s.world.callsTo(P.solanaMainnet).filter((m) => m === 'simulateTransaction').length;
  // The deposit as the vault posts one to a window that said `own: 3`: its details beside the wide ownAddresses. The
  // world's provider fails its run (its blockhash is none mainnet knows).
  await popup.evaluate(
    ({ bytes, own, sodaxData, address, vaultOrigin, parentOrigin }) => {
      const id = crypto.randomUUID().replace(/-/gu, '');
      const data = { v: 1, t: 'hana:approve-request', id, appName: 'Sodax Sample', parentOrigin, kind: 'solana_tx', chain: 'solana', address, bytes: new Uint8Array(bytes), context: { solanaNetwork: 'mainnet' }, position: 1, queued: 1, testApp: true, mainnetDemo: true, ownAddresses: own, sodaxData };
      const event = new MessageEvent('message', { data, origin: vaultOrigin });
      Object.defineProperty(event, 'source', { value: window.opener });
      window.dispatchEvent(event);
    },
    { bytes: Array.from(USDC_BRIDGE.bytes), own: { ...SOLANA_WALLETS }, sodaxData: hex(USDC_BRIDGE.data), address: USER_ADDRESS, vaultOrigin: VAULT_ORIGIN, parentOrigin: PARTNER_ORIGIN },
  );
  await expect(popup.getByText(WOULD_FAIL)).toBeVisible();
  await expect(popup.getByRole('button', { name: 'Check again', exact: true })).toBeVisible();
  // The window asked its own mainnet provider for the deposit's run.
  expect(s.world.callsTo(P.solanaMainnet).filter((m) => m === 'simulateTransaction').length).toBeGreaterThan(before);
  // Approve stays off however long the pointer moves.
  await popup.waitForTimeout(1_100);
  await popup.mouse.move(5, 5);
  await popup.mouse.move(40, 40, { steps: 3 });
  await expect(popup.getByRole('button', { name: 'Approve', exact: true })).toBeDisabled();
  // "Check again" runs it again: still failing, still off.
  await popup.getByRole('button', { name: 'Check again', exact: true }).click();
  await expect(popup.getByText(WOULD_FAIL)).toBeVisible();
  await expect(popup.getByRole('button', { name: 'Approve', exact: true })).toBeDisabled();
});
