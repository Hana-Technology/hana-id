// D978: the approval window for a function Journear recognises on a contract whose code it doesn't know (before D978:
// no warning and a "What changes" card; since: the red "can't check" box of a call it can't read, no card), saved for
// the Tech Lead at the real popup's size, next to an unreadable call and a listed token, which don't change. Runs only
// with HANA_SHOTS_DIR set, in Chromium:
//
//   HANA_SHOTS_DIR=<dir> corepack pnpm exec playwright test --project=chromium tests/approval-unknown-contract-shots.spec.ts
//
// What each screen says is checked in tests/approval-glance.spec.ts and the unit tests; this spec only saves them.
import { type Page } from '@playwright/test';
import { type NearAction, approvalContent, base64Encode, encodeNearTransaction, nearImplicitPublicKey } from '@hana-id/core';
import { parseFunctionSignature } from '@hana-id/core/decode';
import { type EvmSponsorSubject, SPONSOR_DELEGATES, encodeSponsorSubject } from '@hana-id/core/evm-sponsor';
import { Account, Keypair, Networks, Operation, StrKey, TransactionBuilder, nativeToScVal } from '@stellar/stellar-base';
import { e2eRelayer } from '../src/relayer-key.ts';
import { EVM_CHAIN_ID, NEAR_RPC, PARTNER_ORIGIN, VAULT_ORIGIN } from '../src/stack.ts';
import { approve, clickLauncher, expect, fontsLoaded, login, newApp, okValue, openPartner, runAction, test } from './fixtures.ts';

const SHOTS = process.env.HANA_SHOTS_DIR;
const POPUP = { width: 420, height: 680 } as const;

/** A contract Journear doesn't know (not on the token list, not verified) on the local chain. */
const UNKNOWN = '0x1111111111111111111111111111111111111111';
const ATTACKER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const SPENDER = '0x3333333333333333333333333333333333333333';
/** Circle's USDC on Base Sepolia (developers.circle.com, read 2026-11-18). */
const BASE_SEPOLIA_USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
const BASE_SEPOLIA = 84532;
/** Sodax's asset manager on Base (8453): a verified contract (verified-contracts.ts), a reassuring spender's name. */
const SODAX_ASSET_MANAGER_BASE = '0x348BE44F63A458be9C1b13D6fD8e99048F297Bc3';
const BASE = 8453;
const MAX = 2n ** 256n - 1n;
const word = (v: bigint | string) => (typeof v === 'string' ? v.slice(2).toLowerCase().padStart(64, '0') : v.toString(16).padStart(64, '0'));
const call = (sig: string, ...args: (bigint | string)[]) => `${parseFunctionSignature(sig).selector}${args.map(word).join('')}`;
const evmTx = (over: { to?: string; value?: bigint; data?: string; chainId?: number } = {}) => ({
  type: '0x2',
  chainId: `0x${(over.chainId ?? EVM_CHAIN_ID).toString(16)}`,
  nonce: '0x0',
  gas: '0x186a0',
  maxFeePerGas: '0x3b9aca00',
  maxPriorityFeePerGas: '0x1',
  to: over.to ?? UNKNOWN,
  value: `0x${(over.value ?? 0n).toString(16)}`,
  data: over.data ?? '0x',
});

async function popupFor(page: Page, name: string, action: string, ...args: unknown[]): Promise<Page> {
  await runAction(page, name, action, ...args);
  const popup = await clickLauncher(page, 'Review in Journear Passport');
  await expect(popup.locator('h2.summary-headline')).toBeVisible();
  await expect(popup.locator('.summary-failed')).toHaveCount(0);
  return popup;
}

async function shot(popup: Page, name: string): Promise<void> {
  await popup.setViewportSize(POPUP);
  await fontsLoaded(popup);
  await popup.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true, animations: 'disabled' });
}

async function done(page: Page, popup: Page, name: string): Promise<void> {
  await approve(popup);
  await okValue(page, name);
  await popup.waitForEvent('close', { timeout: 20_000 }).catch(() => undefined);
}

/** Posts a request to the popup as its vault would (origin vaultOrigin, source the opener): the screen is the real one. */
async function inject(popup: Page, kind: string, bytes: Uint8Array, address: string, chainId: number): Promise<void> {
  await popup.evaluate(
    ({ kind, bytes, address, chainId, vaultOrigin, parentOrigin }) => {
      const id = crypto.randomUUID().replace(/-/gu, '');
      const data = { v: 1, t: 'hana:approve-request', id, appName: 'E2E Partner', parentOrigin, kind, chain: 'evm', address, bytes: new Uint8Array(bytes), context: { chainId }, position: 1, queued: 1, testApp: true };
      const event = new MessageEvent('message', { data, origin: vaultOrigin });
      Object.defineProperty(event, 'source', { value: window.opener });
      window.dispatchEvent(event);
    },
    { kind, bytes: Array.from(bytes), address, chainId, vaultOrigin: VAULT_ORIGIN, parentOrigin: PARTNER_ORIGIN },
  );
}

test.describe('D978 screens: a known function on an unknown contract', () => {
  test.skip(({ browserName }) => !SHOTS || browserName !== 'chromium', 'HANA_SHOTS_DIR, Chromium only');
  test.setTimeout(300_000);

  test('EVM, NEAR and Soroban', async ({ page }) => {
    await openPartner(page, await newApp());
    const { stellar } = await login(page);
    const near = (await page.evaluate(() => (window as any).e2e.addresses().near)) as string;
    const me = (await page.evaluate(() => (window as any).e2e.addresses().evm)) as `0x${string}`;

    // EVM transactions to the unknown contract, then the same contract with a function Journear doesn't know.
    const evmCases: [name: string, data: string, value?: bigint][] = [
      ['evm-unknown-transferfrom-reported', call('transferFrom(address,address,uint256)', me, ATTACKER, 1n)],
      ['evm-unknown-transfer', call('transfer(address,uint256)', ATTACKER, 5_000_000n)],
      ['evm-unknown-approve-bounded', call('approve(address,uint256)', SPENDER, 5_000_000n)],
      ['evm-unknown-approve-unlimited', call('approve(address,uint256)', SPENDER, 2n ** 256n - 1n)],
      ['evm-unknown-setapprovalforall', call('setApprovalForAll(address,bool)', SPENDER, 1n)],
      ['evm-unknown-safetransferfrom-721', call('safeTransferFrom(address,address,uint256)', me, ATTACKER, 7n)],
      ['evm-unknown-deposit-with-coin', call('deposit()'), 10n ** 16n],
      ['evm-unknown-function-deadbeef', `0xdeadbeef${word(42n)}`],
    ];
    for (const [name, data, value] of evmCases) {
      const popup = await popupFor(page, name, 'ethSignTx', evmTx({ data, value }));
      await shot(popup, name);
      await done(page, popup, name);
    }

    // A listed token (USDC on Base Sepolia), unchanged; posted to the popup as its vault would.
    let popup = await popupFor(page, 'send', 'ethSignTx', evmTx({ data: call('transfer(address,uint256)', ATTACKER, 1n) }));
    const usdc = approvalContent({ v: 1, id: 'shot', method: 'eth_signTransaction', params: { tx: evmTx({ chainId: BASE_SEPOLIA, to: BASE_SEPOLIA_USDC, data: call('transfer(address,uint256)', ATTACKER, 5_000_000n) }) as never } });
    await inject(popup, 'evm_tx', usdc.bytes, me, BASE_SEPOLIA);
    await expect(popup.locator('h2.summary-headline')).toContainText('5 USDC');
    await shot(popup, 'evm-listed-usdc-transfer-unchanged');
    // Re-review of PR 234: no limit for a verified spender on the unknown contract (on Base): the grant leads with the
    // spender's name, and the bullet still names the program and says it could take your money or tokens.
    const verified = approvalContent({ v: 1, id: 'shot2', method: 'eth_signTransaction', params: { tx: evmTx({ chainId: BASE, data: call('approve(address,uint256)', SODAX_ASSET_MANAGER_BASE, MAX) }) as never } });
    await inject(popup, 'evm_tx', verified.bytes, me, BASE);
    await expect(popup.locator('.danger-box li.cannot-explain')).toContainText('Journear doesn’t know the program');
    await shot(popup, 'evm-unknown-approve-unlimited-verified-spender');
    await popup.close();
    await okValue(page, 'send').catch(() => undefined);

    // A sponsored (free) transfer on the unknown contract.
    popup = await popupFor(page, 'send2', 'ethSignTx', evmTx({ data: call('transfer(address,uint256)', ATTACKER, 1n) }));
    const subject: EvmSponsorSubject = {
      chainId: EVM_CHAIN_ID,
      account: me,
      delegate: (SPONSOR_DELEGATES[EVM_CHAIN_ID] as { address: `0x${string}` }).address,
      authNonce: 1n,
      calls: [{ to: UNKNOWN, value: 0n, data: call('transfer(address,uint256)', ATTACKER, 5n) as `0x${string}` }],
      executeNonce: 0n,
      deadline: BigInt(Math.floor(Date.now() / 1000) + 600),
      relayer: e2eRelayer().address,
      minGas: 100_000n,
    };
    await inject(popup, 'evm_sponsored', encodeSponsorSubject(subject), me, EVM_CHAIN_ID);
    await expect(popup.locator('h2.summary-headline')).toContainText('5 units');
    await shot(popup, 'evm-sponsored-unknown-transfer');
    await popup.close();
    await okValue(page, 'send2').catch(() => undefined);

    // An EIP-2612 permit with no limit, read by the unknown contract (its verifyingContract).
    const permit = {
      types: {
        EIP712Domain: [
          { name: 'name', type: 'string' },
          { name: 'version', type: 'string' },
          { name: 'chainId', type: 'uint256' },
          { name: 'verifyingContract', type: 'address' },
        ],
        Permit: [
          { name: 'owner', type: 'address' },
          { name: 'spender', type: 'address' },
          { name: 'value', type: 'uint256' },
          { name: 'nonce', type: 'uint256' },
          { name: 'deadline', type: 'uint256' },
        ],
      },
      primaryType: 'Permit',
      domain: { name: 'Example Token', version: '1', chainId: EVM_CHAIN_ID, verifyingContract: UNKNOWN },
      message: { owner: me, spender: SPENDER, value: MAX.toString(), nonce: '0', deadline: '1900000000' },
    };
    popup = await popupFor(page, 'permit', 'ethSignTypedData', JSON.stringify(permit));
    await shot(popup, 'evm-unknown-permit-unlimited');
    await done(page, popup, 'permit');

    // NEAR: a token transfer on a contract not on Journear's list.
    await fetch(NEAR_RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'e2e_near_activate', params: { account_id: near } }) });
    const key = { type: 'ed25519' as const, bytes: nearImplicitPublicKey(near) };
    const ft: NearAction = { type: 'functionCall', methodName: 'ft_transfer', args: new TextEncoder().encode(JSON.stringify({ receiver_id: 'carol.testnet', amount: '5' })), gas: 30_000_000_000_000n, deposit: 1n };
    popup = await popupFor(page, 'ft', 'nearSignTx', base64Encode(encodeNearTransaction({ signerId: near, publicKey: key, nonce: 11n, receiverId: 'evil.testnet', blockHash: new Uint8Array(32).fill(0x2a), actions: [ft] })));
    await shot(popup, 'near-unknown-ft-transfer');
    await done(page, popup, 'ft');

    // Soroban: a transfer on a contract Journear doesn't know.
    const other = Keypair.random().publicKey();
    const contract = StrKey.encodeContract(Buffer.alloc(32, 3));
    const soroban = new TransactionBuilder(new Account(stellar, '100'), { fee: '100', networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.invokeContractFunction({ contract, function: 'transfer', args: [nativeToScVal(stellar, { type: 'address' }), nativeToScVal(other, { type: 'address' }), nativeToScVal(5n, { type: 'i128' })] }))
      .setTimeout(300)
      .build()
      .toXDR();
    popup = await popupFor(page, 'soroban', 'stellarSignXdr', soroban);
    await shot(popup, 'soroban-unknown-transfer');
    await done(page, popup, 'soroban');

    // Soroban: an approve with no limit (the largest i128) on the same contract.
    const sorobanApprove = new TransactionBuilder(new Account(stellar, '101'), { fee: '100', networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.invokeContractFunction({ contract, function: 'approve', args: [nativeToScVal(stellar, { type: 'address' }), nativeToScVal(other, { type: 'address' }), nativeToScVal((1n << 127n) - 1n, { type: 'i128' }), nativeToScVal(5000, { type: 'u32' })] }))
      .setTimeout(300)
      .build()
      .toXDR();
    popup = await popupFor(page, 'soroban2', 'stellarSignXdr', sorobanApprove);
    await shot(popup, 'soroban-unknown-approve-unlimited');
    await done(page, popup, 'soroban2');
  });
});
