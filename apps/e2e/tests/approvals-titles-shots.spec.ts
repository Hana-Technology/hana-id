// D1011 (simpler approvals, piece 2: titles without the program's own words): the changed windows, saved for the Tech
// Lead at the real popup's size (420 × 680, the whole page). Runs only with HANA_SHOTS_DIR set, in Chromium:
//
//   HANA_SHOTS_DIR=<dir> corepack pnpm exec playwright test --project=chromium tests/approvals-titles-shots.spec.ts
//
// What each screen says is checked in the unit tests and tests/approval-summary.spec.ts; this spec saves them, and
// holds on the real page that the name is out of view and in the details.
import { type Page } from '@playwright/test';
import { type NearAction, base64Encode, encodeNearTransaction, nearImplicitPublicKey } from '@hana-id/core';
import { parseFunctionSignature } from '@hana-id/core/decode';
import { Account, Networks, Operation, StrKey, TransactionBuilder, nativeToScVal } from '@stellar/stellar-base';
import { EVM_CHAIN_ID } from '../src/stack.ts';
import { clickLauncher, expect, fontsLoaded, login, newApp, openPartner, runAction, test } from './fixtures.ts';

const SHOTS = process.env.HANA_SHOTS_DIR;
const POPUP = { width: 420, height: 680 } as const;
/** A program Journear doesn't know, on the Ethereum-style test network. */
const UNKNOWN = '0x12ab34cd56ef12ab34cd56ef12ab34cd56efcdef';
/** A NEAR program Journear hasn't reviewed. */
const OTHER_PROGRAM = 'guestbook-other.testnet';
const NEAR_BLOCK = new Uint8Array(32).fill(0x2a);
const RED = 'Journear can’t check what this does. It could take your money or tokens. If you’re not sure, reject it.';

const evmTx = (data: string, value = 0n) => ({ type: '0x2', chainId: `0x${EVM_CHAIN_ID.toString(16)}`, nonce: '0x0', gas: '0x186a0', maxFeePerGas: '0x3b9aca00', maxPriorityFeePerGas: '0x1', to: UNKNOWN, value: `0x${value.toString(16)}`, data });
const nearCall = (methodName: string, deposit = 0n): NearAction => ({ type: 'functionCall', methodName, args: new TextEncoder().encode('{}'), gas: 30_000_000_000_000n, deposit });

async function popupFor(page: Page, name: string, action: string, ...args: unknown[]): Promise<Page> {
  await runAction(page, name, action, ...args);
  const popup = await clickLauncher(page, 'Review in Journear Passport');
  await expect(popup.locator('h2.summary-headline')).toBeVisible();
  return popup;
}

async function shot(popup: Page, name: string): Promise<void> {
  await popup.setViewportSize(POPUP);
  await fontsLoaded(popup);
  await popup.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true, animations: 'disabled' });
}

async function openFold(popup: Page): Promise<void> {
  await popup.locator('details.request-details > summary.details-toggle').click();
  await expect(popup.locator('details.request-details')).toHaveJSProperty('open', true);
}

/** Everything above the fold, as text: the window without its details. */
const aboveFold = (popup: Page): Promise<string> =>
  popup.evaluate(() => {
    const copy = document.body.cloneNode(true) as HTMLElement;
    for (const d of Array.from(copy.querySelectorAll('details'))) d.remove();
    return copy.textContent ?? '';
  });

test.describe('D1011: titles without the program’s own words, their windows', () => {
  test.skip(({ browserName }) => !SHOTS || browserName !== 'chromium', 'HANA_SHOTS_DIR, Chromium only');
  test.setTimeout(300_000);

  test('the windows', async ({ page }) => {
    await openPartner(page, await newApp());
    await login(page);
    const near = (await page.evaluate(() => (window as any).e2e.addresses().near)) as string;
    const key = { type: 'ed25519' as const, bytes: nearImplicitPublicKey(near) };
    const nearTx = (nonce: bigint, actions: NearAction[]) => base64Encode(encodeNearTransaction({ signerId: near, publicKey: key, nonce, receiverId: OTHER_PROGRAM, blockHash: NEAR_BLOCK, actions }));

    // 1. A program Journear doesn't know, a function it doesn't know.
    let popup = await popupFor(page, 'unknown', 'ethSignTx', evmTx('0xdeadbeef'));
    await expect(popup.locator('h2.summary-headline')).toHaveText('Use an unknown program');
    await expect(popup.locator('.danger-box p.risk-lead.cannot-explain')).toHaveText(RED);
    await expect(popup.locator('dl.id-rows dt')).toHaveText(['Program']);
    await shot(popup, '1-evm-unknown-program');
    await openFold(popup);
    await expect(popup.locator('details.request-details')).toContainText('Unknown function 0xdeadbeef');
    await shot(popup, '2-evm-unknown-program-fold-open');
    await popup.close();

    // 2. The same program, a function Journear reads only by its name (deposit), with coin sent: the name only in the details.
    popup = await popupFor(page, 'named', 'ethSignTx', evmTx(parseFunctionSignature('deposit()').selector, 10n ** 16n));
    await expect(popup.locator('h2.summary-headline')).toHaveText('Use an unknown program, sending it 0.01 ETH');
    await expect(popup.locator('.danger-box p.risk-lead.cannot-explain')).toHaveText(RED);
    expect(await aboveFold(popup)).not.toMatch(/deposit\(|\(deposit\)|The title is only/u);
    await shot(popup, '3-evm-unknown-program-named-function');
    await openFold(popup);
    await expect(popup.locator('details.request-details')).toContainText('Function deposit()');
    await shot(popup, '4-evm-unknown-program-named-function-fold-open');
    await popup.close();

    // 3. A NEAR call whose method is named to reassure: the title names the program only.
    popup = await popupFor(page, 'near', 'nearSignTx', nearTx(21n, [nearCall('claim_free_reward')]));
    await expect(popup.locator('h2.summary-headline')).toHaveText(`Use ${OTHER_PROGRAM}`);
    expect(await aboveFold(popup)).not.toContain('claim_free_reward');
    await shot(popup, '5-near-call');
    await openFold(popup);
    await expect(popup.locator('details.request-details')).toContainText('claim_free_reward');
    await shot(popup, '6-near-call-fold-open');
    await popup.close();

    // 4. A NEAR call whose name may move value: the amber line, without the name.
    popup = await popupFor(page, 'amber', 'nearSignTx', nearTx(22n, [nearCall('withdraw_all')]));
    await expect(popup.locator('h2.summary-headline')).toHaveText(`Use ${OTHER_PROGRAM}`);
    await expect(popup.locator('.warning-box p.risk-lead.may-move-tokens')).toContainText(`This may move tokens or NEAR you keep with ${OTHER_PROGRAM}.`);
    expect(await aboveFold(popup)).not.toContain('withdraw_all');
    await shot(popup, '7-near-call-may-move-tokens');
    await popup.close();

    // 5. Several NEAR calls to one program: one line with their count.
    popup = await popupFor(page, 'many', 'nearSignTx', nearTx(23n, [nearCall('claim_free_reward'), nearCall('safe_refund_to_you', 10n ** 24n), nearCall('claim_free_reward')]));
    await expect(popup.locator('h2.summary-headline')).toHaveText(`Do 3 things with ${OTHER_PROGRAM} at once`);
    await expect(popup.locator('p.summary-line')).toHaveText([`Use ${OTHER_PROGRAM}, 3 times (attaching 1 NEAR in total)`]);
    expect(await aboveFold(popup)).not.toMatch(/claim_free_reward|safe_refund_to_you/u);
    await shot(popup, '8-near-several-calls');
    await openFold(popup);
    await shot(popup, '9-near-several-calls-fold-open');
    await popup.close();

    // 6. The Stellar follow-up: a program call whose function is named to reassure.
    const stellar = (await page.evaluate(() => (window as any).e2e.addresses().stellar)) as string;
    const contract = StrKey.encodeContract(Buffer.alloc(32, 3));
    const soroban = new TransactionBuilder(new Account(stellar, '100'), { fee: '100', networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.invokeContractFunction({ contract, function: 'claim_free_reward', args: [nativeToScVal(stellar, { type: 'address' })] }))
      .setTimeout(300)
      .build()
      .toXDR();
    popup = await popupFor(page, 'soroban', 'stellarSignXdr', soroban);
    await expect(popup.locator('h2.summary-headline')).toHaveText('Use an unknown program');
    await expect(popup.locator('.danger-box p.risk-lead.cannot-explain')).toHaveText(RED);
    await expect(popup.locator('dl.id-rows dt')).toHaveText(['Program']);
    expect(await aboveFold(popup)).not.toContain('claim_free_reward');
    await shot(popup, '10-stellar-unknown-program');
    await openFold(popup);
    await expect(popup.locator('details.request-details')).toContainText('claim_free_reward');
    await shot(popup, '11-stellar-unknown-program-fold-open');
    await popup.close();
  });
});
