// Sodax rows piece B in the real pages: the vault tells the approval window the user's own addresses (`ownAddresses`
// on hana:approve-request) beside a Sodax swap it reads itself, and only then. Nothing reads them for rows yet (piece
// C), so the window looks exactly as before. The window takes them only from the vault: a partner page that injects
// them gets nothing shown; a vault message whose pair disagrees with the request's address is not shown; an older
// vault's message (none) is shown as today; and a window that predates the field (its parser emulated here at the
// message boundary, with the keys it knew) drops the request, so nothing is approved: fail closed.
//
// The swap is built here as @sodax/sdk 2.2.0 builds it (packages/core/test/mainnet-demo.test.ts `stellarDeposit` and
// `hubCalls`): 1 USDC on Stellar's public network to the user's own Base address, from the user's own hub wallet, ten
// minutes to its deadline. (Stellar, because the partner test app's EVM provider knows only the stack's own chain.)
import { approvalContent } from '@hana-id/core';
import { MAINNET_DEMO, sodaxHubWalletOf } from '@hana-id/core/mainnet-demo';
import { Account, Address, Asset, Networks, Operation, TransactionBuilder, nativeToScVal, xdr } from '@stellar/stellar-base';
import type { BrowserContext, Page } from '@playwright/test';
import { type Hex, encodeAbiParameters, encodeFunctionData, parseAbi, parseAbiParameters } from 'viem';
import { e2eNow } from '../src/clock-offset.ts';
import { PARTNER_ORIGIN, VAULT_ORIGIN } from '../src/stack.ts';
import { approve, clickLauncher, expect, login, newApp, okValue, openPartner, peek, runAction, test } from './fixtures.ts';

// Never retried (D985): security checks of what the window takes, where a pass on a second try is a regression.
test.describe.configure({ retries: 0 });

const STELLAR_USDC = MAINNET_DEMO.stellar.assets['USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN']!;
const STELLAR_USDC_HUB = STELLAR_USDC.sodaxHubAsset as Hex;
const BASE_USDC_HUB = MAINNET_DEMO.evm[8453]!.tokens['0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913']!.sodaxHubAsset as Hex;
const ASSET_MANAGER = MAINNET_DEMO.stellar.sodaxAssetManager;
const OTHER_STELLAR = 'GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57';
const AMOUNT = 10_000_000n; // 1 USDC (7 decimals on Stellar)

const erc20 = parseAbi(['function approve(address,uint256)']);
const intents = parseAbi([
  'function createIntent((uint256 intentId, address creator, address inputToken, address outputToken, uint256 inputAmount, uint256 minOutputAmount, uint256 deadline, bool allowPartialFill, uint256 srcChain, uint256 dstChain, bytes srcAddress, bytes dstAddress, address solver, bytes data) intent)',
]);
const scAddressHex = (g: string) => `0x${new Address(g).toScVal().toXDR('hex')}` as Hex;
const bytesVal = (hex: string) => xdr.ScVal.scvBytes(Buffer.from(hex.replace(/^0x/u, ''), 'hex'));

/** Sodax's swap hub calls for 1 USDC Stellar → Base, delivering to `toEvm`, for the Stellar account `stellar`. */
function hubCalls(stellar: string, toEvm: string): Hex {
  const intent = encodeFunctionData({
    abi: intents,
    functionName: 'createIntent',
    args: [
      {
        intentId: 7n,
        creator: sodaxHubWalletOf('stellar', stellar) as Hex,
        inputToken: STELLAR_USDC_HUB,
        outputToken: BASE_USDC_HUB,
        inputAmount: AMOUNT,
        minOutputAmount: 900_000n,
        deadline: BigInt(Math.floor(e2eNow() / 1000) + 600),
        allowPartialFill: false,
        srcChain: 27n,
        dstChain: 30n,
        srcAddress: scAddressHex(stellar),
        dstAddress: toEvm.toLowerCase() as Hex,
        solver: '0x0000000000000000000000000000000000000000',
        data: '0x',
      },
    ],
  });
  const calls: [Hex, bigint, Hex][] = [
    [STELLAR_USDC_HUB, 0n, encodeFunctionData({ abi: erc20, functionName: 'approve', args: [MAINNET_DEMO.sodaxIntents as Hex, AMOUNT] })],
    [MAINNET_DEMO.sodaxIntents as Hex, 0n, intent],
  ];
  return encodeAbiParameters(parseAbiParameters('(address,uint256,bytes)[]'), [calls]);
}

const invocation = (contract: string, fn: string, args: xdr.ScVal[], subs: xdr.SorobanAuthorizedInvocation[] = []) =>
  new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(new xdr.InvokeContractArgs({ contractAddress: new Address(contract).toScAddress(), functionName: fn, args })),
    subInvocations: subs,
  });
const sorobanData = () =>
  new xdr.SorobanTransactionData({
    ext: new xdr.SorobanTransactionDataExt(0),
    resources: new xdr.SorobanResources({ footprint: new xdr.LedgerFootprint({ readOnly: [], readWrite: [] }), instructions: 1000, diskReadBytes: 0, writeBytes: 0 }),
    resourceFee: xdr.Int64.fromString('5000'),
  });

/** The Sodax deposit of 1 USDC from `stellar` on the public network, its hub calls delivering to `toEvm` (XDR, base64). */
function sodaxSwapXdr(stellar: string, toEvm: string): string {
  const user = new Address(stellar).toScVal();
  const args = [user, new Address(STELLAR_USDC.assetContract).toScVal(), nativeToScVal(AMOUNT, { type: 'u128' }), bytesVal(sodaxHubWalletOf('stellar', stellar)), bytesVal(hubCalls(stellar, toEvm))];
  const root = invocation(ASSET_MANAGER, 'transfer', args, [invocation(STELLAR_USDC.assetContract, 'transfer', [user, new Address(ASSET_MANAGER).toScVal(), nativeToScVal(AMOUNT, { type: 'i128' })])]);
  const auth = new xdr.SorobanAuthorizationEntry({ credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(), rootInvocation: root });
  return new TransactionBuilder(new Account(stellar, '100'), { fee: '100000', networkPassphrase: Networks.PUBLIC })
    .addOperation(Operation.invokeContractFunction({ contract: ASSET_MANAGER, function: 'transfer', args, auth: [auth] }))
    .setSorobanData(sorobanData())
    .setTimeout(300)
    .build()
    .toXDR();
}

/** A plain payment of 1 XLM on the public network (another request the window can show). */
const paymentXdr = (stellar: string) =>
  new TransactionBuilder(new Account(stellar, '100'), { fee: '100', networkPassphrase: Networks.PUBLIC }).addOperation(Operation.payment({ destination: OTHER_STELLAR, asset: Asset.native(), amount: '1' })).setTimeout(300).build().toXDR();

/** The demo window's balance read: never the real network in a test. */
async function routeBalances(context: BrowserContext): Promise<void> {
  await context.route('https://horizon.stellar.org/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ balances: [{ asset_type: 'native', balance: '5.0000000' }] }) }),
  );
  await context.route('https://mainnet.base.org/**', (route) => route.fulfill({ status: 500, body: 'not in this test' }));
}

/** Every hana:approve-request the approval window receives, recorded before its own listener runs (its ownAddresses, or null). */
async function recordRequests(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    if (!location.pathname.startsWith('/approve')) return;
    const seen: { origin: string; own: unknown }[] = [];
    (window as unknown as { __seen: typeof seen }).__seen = seen;
    window.addEventListener('message', (e) => {
      const d = e.data as { t?: unknown; ownAddresses?: unknown } | null;
      if (d && d.t === 'hana:approve-request') seen.push({ origin: e.origin, own: d.ownAddresses ?? null });
    });
  });
}
const seen = (popup: Page) => popup.evaluate(() => (window as unknown as { __seen: { origin: string; own: unknown }[] }).__seen);

/**
 * The approval window as it was before this branch, at the message boundary: its parser took an approve request only
 * with these keys (protocol.ts on `next`, frozen as packages/core/test/sodax-own-addresses.test.ts freezes them) and
 * dropped any other, so a request it can't parse never reaches its screen.
 */
async function emulateOlderWindow(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    if (!location.pathname.startsWith('/approve')) return;
    const keys = ['v', 't', 'id', 'appName', 'parentOrigin', 'kind', 'chain', 'address', 'bytes', 'context', 'position', 'queued', 'autoApprove', 'testApp', 'mainnetDemo', 'logoUrl', 'supportId', 'emailShared', 'demoPrices', 'partnerLabels', 'partnerLabelFacts', 'otherApps', 'otherAppsUnknown', 'frame', 'autoApprovePaused'];
    (window as unknown as { __dropped: number }).__dropped = 0;
    window.addEventListener(
      'message',
      (e) => {
        const d = e.data as Record<string, unknown> | null;
        if (!d || d.t !== 'hana:approve-request' || Object.keys(d).every((k) => keys.includes(k))) return;
        (window as unknown as { __dropped: number }).__dropped += 1;
        e.stopImmediatePropagation();
      },
      true,
    );
  });
}

/**
 * Posts an approve request on the popup's window as `origin` and `source` would (the established injection, as
 * approval-summary.spec.ts does): `vault` is the window's own opener (the vault frame), `partner` the page above it.
 */
async function inject(popup: Page, from: 'vault' | 'partner', m: { address: string; xdr: string; ownAddresses?: unknown }): Promise<void> {
  const { bytes } = approvalContent({ v: 1, id: 'x', method: 'stellar_signTransaction', params: { xdr: m.xdr, networkPassphrase: Networks.PUBLIC } });
  await popup.evaluate(
    ({ bytes, address, ownAddresses, origin, from, parentOrigin, networkPassphrase }) => {
      const id = crypto.randomUUID().replace(/-/gu, '');
      const data = { v: 1, t: 'hana:approve-request', id, appName: 'E2E Partner', parentOrigin, kind: 'stellar_tx', chain: 'stellar', address, bytes: new Uint8Array(bytes), context: { networkPassphrase }, position: 1, queued: 1, testApp: true, mainnetDemo: true, ...(ownAddresses ? { ownAddresses } : {}) };
      const event = new MessageEvent('message', { data, origin });
      const opener = window.opener as Window;
      Object.defineProperty(event, 'source', { value: from === 'vault' ? opener : opener.parent });
      window.dispatchEvent(event);
    },
    { bytes: Array.from(bytes), address: m.address, ownAddresses: m.ownAddresses ?? null, origin: from === 'vault' ? VAULT_ORIGIN : PARTNER_ORIGIN, from, parentOrigin: PARTNER_ORIGIN, networkPassphrase: Networks.PUBLIC },
  );
}

async function approveShown(popup: Page): Promise<void> {
  const anyway = popup.getByRole('button', { name: 'Approve anyway', exact: true });
  await approve(popup, (await anyway.count()) > 0 ? 'Approve anyway' : 'Approve');
}

test('a demo app’s Sodax swap: the window gets the session’s own addresses, looks as before, and the swap is signed', async ({ page }) => {
  await routeBalances(page.context());
  await recordRequests(page.context());
  await openPartner(page, await newApp({ mainnetDemo: true }));
  const me = await login(page);
  await runAction(page, 'swap', 'stellarSignXdr', sodaxSwapXdr(me.stellar, me.evm), Networks.PUBLIC);
  const popup = await clickLauncher(page, 'Review in Journear Passport');
  await expect(popup.locator('p.demo-swap')).toHaveText(`Swaps on Sodax. Receiver on Base: ${me.evm}`);
  expect(await seen(popup)).toEqual([{ origin: VAULT_ORIGIN, own: { evm: me.evm, stellar: me.stellar } }]);
  await approveShown(popup);
  expect(await okValue(page, 'swap')).toEqual({ signerAddress: me.stellar });
});

test('no visible change; an older vault’s request is shown as today; the window takes them only from the vault, only when they agree with the request', async ({ page }) => {
  await routeBalances(page.context());
  await recordRequests(page.context());
  await openPartner(page, await newApp({ mainnetDemo: true }));
  const me = await login(page);
  const swap = sodaxSwapXdr(me.stellar, me.evm);
  await runAction(page, 'swap', 'stellarSignXdr', swap, Networks.PUBLIC);
  const popup = await clickLauncher(page, 'Review in Journear Passport');
  const headline = popup.locator('h2.summary-headline');
  const app = popup.locator('#app');
  await expect(popup.locator('p.demo-swap')).toBeVisible();
  expect((await seen(popup)).map((m) => m.own)).toEqual([{ evm: me.evm, stellar: me.stellar }]);
  const first = await headline.textContent();
  const withField = await app.innerText();

  // No visible change yet: the same swap from an older vault (no field) is the same window, word for word.
  await inject(popup, 'vault', { address: me.stellar, xdr: swap });
  await expect.poll(async () => (await seen(popup)).length).toBe(2);
  await expect(popup.locator('p.demo-swap')).toBeVisible();
  expect(await app.innerText()).toBe(withField);
  // The partner's swap was answered (rejected: the window replaces what is on show), never signed.
  await expect.poll(async () => (await peek(page, 'swap'))?.state).toBe('error');

  // The partner page posting its own request with addresses of its choosing: nothing changes on screen.
  await inject(popup, 'partner', { address: me.stellar, xdr: paymentXdr(me.stellar), ownAddresses: { evm: me.evm, stellar: me.stellar } });
  // As the vault, but with a pair that disagrees with the request's address: refused whole, nothing changes.
  await inject(popup, 'vault', { address: me.stellar, xdr: paymentXdr(me.stellar), ownAddresses: { evm: me.evm, stellar: OTHER_STELLAR } });
  // As the vault, with the EVM address spelled in lowercase: not the canonical form, refused whole.
  await inject(popup, 'vault', { address: me.stellar, xdr: paymentXdr(me.stellar), ownAddresses: { evm: me.evm.toLowerCase(), stellar: me.stellar } });
  await popup.waitForTimeout(300);
  await expect(headline).toHaveText(first ?? '');
  await expect(popup.locator('p.demo-swap')).toBeVisible();

  // An older vault's request of another kind (no field): shown as today, in place of the swap.
  await inject(popup, 'vault', { address: me.stellar, xdr: paymentXdr(me.stellar) });
  await expect(headline).not.toHaveText(first ?? '');
  await expect(popup.locator('p.demo-swap')).toHaveCount(0);
});

test('a new vault with a window that predates the field: the window drops the request, so nothing is approved (fail closed)', async ({ page }) => {
  await routeBalances(page.context());
  await emulateOlderWindow(page.context());
  await openPartner(page, await newApp({ mainnetDemo: true }));
  const me = await login(page);
  await runAction(page, 'swap', 'stellarSignXdr', sodaxSwapXdr(me.stellar, me.evm), Networks.PUBLIC);
  const popup = await clickLauncher(page, 'Review in Journear Passport');
  await expect.poll(() => popup.evaluate(() => (window as unknown as { __dropped: number }).__dropped)).toBeGreaterThan(0);
  await popup.waitForTimeout(1_500);
  await expect(popup.getByRole('button', { name: /^Approve/u })).toHaveCount(0);
  await expect(popup.locator('p.demo-swap')).toHaveCount(0);
  expect((await peek(page, 'swap'))?.state).toBe('pending');
});
