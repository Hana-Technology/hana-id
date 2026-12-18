// Solana and Sui mainnet sends in the staff mainnet demo, in the real pages: a test app with Hana's demo switch on, in
// a build whose env has both chains' mainnet providers and their `demoSends` flags (SOLSUI_ENV, src/stack.ts: this
// test env only, no manifest sets them), signs one small Solana and one small Sui mainnet send through the approval
// popup, which names the network ("Solana mainnet", "Sui mainnet") beside the red banner and shows the wallet's balance
// read from the window's mainnet providers. Each is signed once and the API writes one `mainnet_signature` row for
// it. A send over the $9.99 cap is refused before any popup; a send whose app loses the staff switch while its popup
// is open is refused after Approve, with nothing signed and no row.
//
// Every provider is a route of this browser context (src/solsui-providers.ts), never the real network. The SDK's own
// Solana and Sui clients send devnet and testnet only, so the partner page posts these requests on its port to the
// vault as raw requests (partner/app.ts `portRequest`), as the vault accepts them from any page.
import { ed25519 } from '@noble/curves/ed25519';
import { base58 } from '@scure/base';
import type { Page } from '@playwright/test';
import { base64Decode, base64Encode, suiAddress, suiTransactionSigningDigest } from '@hana-id/core';
import { coin, suiSend } from '../../../packages/web/test/sui-bytes.ts';
import { POLICY_FRESH_MS as VAULT_POLICY_FRESH_MS } from '../../../packages/web/src/vault/vault.ts';
import { routeSolSui } from '../src/browser-routes.ts';
import { SolSuiWorld } from '../src/solsui-providers.ts';
import { API_URL, SOLSUI_PROVIDERS as P } from '../src/stack.ts';
import { type App, approve, clickLauncher, errorOf, expect, launcher, login, newApp, okValue, openPartner, runAction, test } from './fixtures.ts';

// Never retried, as the other mainnet demo spec: the switch-off and cap refusals are security checks, where a pass on a
// second try is a regression, not flakiness.
test.describe.configure({ retries: 0 });

const BANNER = 'Real money, test system: you could lose it.';
/** The vault's POLICY_FRESH_MS (how old its last read of the staff switch may be), and half a second more. */
const SWITCH_STALE_MS = VAULT_POLICY_FRESH_MS + 500;
const OVER_CAP = 'Refused: over Journear’s $9.99 mainnet demo limit per transaction';

interface Signed {
  appId: string;
  solana: string;
  sui: string;
  world: SolSuiWorld;
}

/** A demo app in SOLSUI_ENV's pages, signed in; its wallet's mainnet holdings set in the providers' world. */
async function demoSession(page: Page, o: { solLamports?: bigint; suiMist?: bigint } = {}): Promise<Signed & { app: App }> {
  const world = new SolSuiWorld();
  await routeSolSui(page.context());
  await world.install(page.context());
  // A scope of its own: the user's wallets there (Solana and Sui among them) are apart from the user's wallets in the
  // shared `e2e` scope, which other specs (wallet-directory.spec.ts) count.
  const app = await newApp({ mainnetDemo: true, scopeId: `ss${Math.random().toString(36).slice(2, 12)}` });
  await openPartner(page, app, { rawPort: true });
  await login(page);
  const { solana, sui } = (await page.evaluate(() => (window as unknown as { e2e: { addresses: () => unknown } }).e2e.addresses())) as { solana?: string; sui?: string };
  if (!solana || !sui) throw new Error(`no Solana or Sui address: ${JSON.stringify({ solana, sui })}`);
  world.lamports.set(solana, o.solLamports ?? 50_000_000n);
  world.suiBalance.set(sui, o.suiMist ?? 2_000_000_000n);
  return { app, appId: app.appId, solana, sui, world };
}

const u64 = (n: bigint) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return b;
};

/** A plain SOL send of `lamports` from `from` (legacy message, one System transfer) on a blockhash mainnet knows. */
function solanaSend(s: Signed, lamports: bigint): { message: Uint8Array; transaction: string } {
  const from = base58.decode(s.solana);
  const hash = crypto.getRandomValues(new Uint8Array(32));
  s.world.mainnetBlockhashes.add(base58.encode(hash));
  const to = crypto.getRandomValues(new Uint8Array(32));
  const data = [2, 0, 0, 0, ...u64(lamports)];
  const message = Uint8Array.from([1, 0, 1, 3, ...from, ...to, ...new Uint8Array(32), ...hash, 1, 2, 2, 0, 1, data.length, ...data]);
  return { message, transaction: base64Encode(Uint8Array.from([1, ...new Uint8Array(64), ...message])) };
}

/** A plain SUI send of `mist` paid from one coin mainnet holds for the user. */
function suiPlainSend(s: Signed, mist: bigint, seed = 0x11): Uint8Array {
  const gas = coin(seed);
  s.world.suiCoins.push({ ...gas, owner: s.sui });
  return suiSend(s.sui, { coins: [gas], mist });
}

async function userEvents(appId: string): Promise<{ kind: string; chain: string; network: string; address: string; usdMicros: number }[]> {
  const res = await fetch(`${API_URL}/__e2e/user-events?appId=${encodeURIComponent(appId)}`);
  return (await res.json()) as never;
}

async function setStaffSwitch(appId: string, on: boolean): Promise<void> {
  const res = await fetch(`${API_URL}/__e2e/mainnet-demo`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ appId, on }) });
  expect(await res.json()).toEqual({ changed: 1 });
}

test('a Solana mainnet send: the popup names Solana mainnet and the balance, signed once, one event row', async ({ page }) => {
  const s = await demoSession(page, { solLamports: 50_000_000n });
  const { message, transaction } = solanaSend(s, 10_000_000n);
  await runAction(page, 'sol', 'portRequest', 'solana_signTransaction', { network: 'mainnet', transaction });
  const popup = await clickLauncher(page, 'Review in Journear Passport');
  await expect(popup.getByText(BANNER)).toBeVisible();
  await expect(popup.getByText('Solana mainnet', { exact: true }).first()).toBeVisible();
  // 0.01 SOL and the 5,000-lamport fee; the wallet's 0.05 SOL, read from the window's mainnet provider.
  await expect(popup.getByText(/^This can move about \$3\.\d\d with fees\. Journear’s limit is \$9\.99 each time\.$/u)).toBeVisible();
  await expect(popup.getByText('This account holds about $15.00. Keep less than $10.00 here and move the rest out.')).toBeVisible();
  // The window's test run of the send, on the same provider (getMultipleAccounts, then simulateTransaction).
  await expect.poll(() => s.world.callsTo(P.solanaMainnet)).toContain('simulateTransaction');
  await approve(popup);
  const { signature } = await okValue<{ signature: string }>(page, 'sol');
  expect(ed25519.verify(base58.decode(signature), message, base58.decode(s.solana))).toBe(true);
  // Mainnet's provider vouched for the blockhash before the popup and again before the key was used (the vault's asks;
  // the window's balance and test run read the same provider); devnet's never asked.
  const asked = s.world.callsTo(P.solanaMainnet);
  expect(asked.filter((m) => m === 'isBlockhashValid')).toHaveLength(2);
  expect(asked).toEqual(expect.arrayContaining(['getGenesisHash', 'getMultipleAccounts']));
  expect(s.world.callsTo(P.solanaDevnet, P.solanaDevnetFallback)).toEqual([]);
  // The API's mainnet demo signature event: one row, Solana mainnet, this wallet, the vault's value.
  await expect.poll(async () => (await userEvents(s.appId)).length).toBe(1);
  const [row] = await userEvents(s.appId);
  expect(row).toMatchObject({ kind: 'mainnet_signature', chain: 'solana', network: 'mainnet', address: s.solana });
  expect(row!.usdMicros).toBeGreaterThan(3_000_000);
  expect(row!.usdMicros).toBeLessThan(3_100_000);
});

test('a Sui mainnet send: the popup names Sui mainnet and the balance, signed once, one event row', async ({ page }) => {
  const s = await demoSession(page, { suiMist: 2_000_000_000n });
  const bytes = suiPlainSend(s, 250_000_000n);
  await runAction(page, 'sui', 'portRequest', 'sui_signTransaction', { network: 'mainnet', transaction: base64Encode(bytes) });
  const popup = await clickLauncher(page, 'Review in Journear Passport');
  await expect(popup.getByText(BANNER)).toBeVisible();
  await expect(popup.getByText('Sui mainnet', { exact: true }).first()).toBeVisible();
  // 0.25 SUI and the 0.005 SUI gas budget; the wallet's 2 SUI, read from the window's mainnet providers.
  await expect(popup.getByText(/^This can move about \$0\.\d\d with fees\. Journear’s limit is \$9\.99 each time\.$/u)).toBeVisible();
  await expect(popup.getByText('This account holds about $6.00.', { exact: true })).toBeVisible();
  await approve(popup);
  const r = await okValue<{ signature: string; bytes: string }>(page, 'sui');
  expect(r.bytes).toBe(base64Encode(bytes));
  const sig = base64Decode(r.signature);
  expect(sig).toHaveLength(97);
  expect(suiAddress(sig.subarray(65))).toBe(s.sui);
  expect(ed25519.verify(sig.subarray(1, 65), suiTransactionSigningDigest(bytes), sig.subarray(65))).toBe(true);
  // Mainnet's pair proved mainnet and vouched for the coin; Sui testnet's providers never asked.
  for (const p of [P.suiMainnet, P.suiMainnetFallback]) expect(s.world.callsTo(p)).toEqual(expect.arrayContaining(['GetServiceInfo', 'BatchGetObjects']));
  expect(s.world.callsTo(P.suiTestnet, P.suiTestnetFallback)).toEqual([]);
  await expect.poll(async () => (await userEvents(s.appId)).length).toBe(1);
  const [row] = await userEvents(s.appId);
  expect(row).toMatchObject({ kind: 'mainnet_signature', chain: 'sui', network: 'mainnet', address: s.sui });
  expect(row!.usdMicros).toBeGreaterThan(700_000);
  expect(row!.usdMicros).toBeLessThan(900_000);
});

test('over the cap: a Solana and a Sui mainnet send refused before any popup, and the launcher says why', async ({ page }) => {
  const s = await demoSession(page);
  // 0.04 SOL and 4 SUI: each over $9.99.
  await runAction(page, 'bigSol', 'portRequest', 'solana_signTransaction', { network: 'mainnet', transaction: solanaSend(s, 40_000_000n).transaction });
  expect(await errorOf(page, 'bigSol')).toMatchObject({ code: 4100, reason: 'mainnet_demo_over_cap' });
  await expect(launcher(page).getByText(OVER_CAP)).toBeVisible();
  await runAction(page, 'bigSui', 'portRequest', 'sui_signTransaction', { network: 'mainnet', transaction: base64Encode(suiPlainSend(s, 4_000_000_000n)) });
  expect(await errorOf(page, 'bigSui')).toMatchObject({ code: 4100, reason: 'mainnet_demo_over_cap' });
  // No popup opened (the sign-in window is closed: the partner page is the context's only page).
  expect(page.context().pages()).toEqual([page]);
  // Refused before any provider was asked about the transaction.
  expect(s.world.callsTo(P.solanaMainnet).filter((m) => m === 'isBlockhashValid')).toEqual([]);
  expect(s.world.callsTo(P.suiMainnet, P.suiMainnetFallback).filter((m) => m === 'BatchGetObjects')).toEqual([]);
  expect(await userEvents(s.appId)).toEqual([]);
});

for (const chain of ['solana', 'sui'] as const) {
  test(`the staff switch turned off while the popup is open: a ${chain === 'solana' ? 'Solana' : 'Sui'} mainnet send refused after Approve, nothing signed, no row`, async ({ page }) => {
    const s = await demoSession(page);
    const [method, transaction] = chain === 'solana' ? ['solana_signTransaction', solanaSend(s, 10_000_000n).transaction] : ['sui_signTransaction', base64Encode(suiPlainSend(s, 250_000_000n))];
    await runAction(page, 'off', 'portRequest', method, { network: 'mainnet', transaction });
    const popup = await clickLauncher(page, 'Review in Journear Passport');
    await expect(popup.getByText(BANNER)).toBeVisible();
    await setStaffSwitch(s.appId, false);
    // The vault reads the switch again after Approve once its last answer is POLICY_FRESH_MS (10 s) old. Real time: the
    // vault's clock follows the API's answers, so a page clock moved on would not make that answer older.
    await popup.waitForTimeout(SWITCH_STALE_MS);
    await approve(popup);
    expect(await errorOf(page, 'off')).toMatchObject({ code: 4100, reason: 'mainnet_not_allowed' });
    expect(await userEvents(s.appId)).toEqual([]);
  });
}
