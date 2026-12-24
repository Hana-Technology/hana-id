// @vitest-environment happy-dom
// D974 (phase 0, "at a glance"): the approval window's new order and its must-stay-visible facts. The title (the
// headline without "{App} wants to"), the red box right under it and the amber one right after; the "What changes" card
// from the summary's exact movements, each counterparty whole; the facts; the notes; one closed "More details" fold. A
// property over every fixture: every warning of the summary is outside the fold, the red box comes right after the
// title, every movement is a named group outside the fold, and D859's id rules hold. Then one test per kind for what
// must stay in view and what moved into the fold.
import { encodeNep413Message, evmTxSigningPayload, nearImplicitAccountId, parseEvmTxRequest, utf8 } from '@hana-id/core';
import { type DecodedApproval, decodeApprovalRequest, isRealTokenLine, parseFunctionSignature, shortId, summarizeApproval, summaryString } from '@hana-id/core/decode';
import { CIRCLE_STELLAR_ISSUERS } from '@hana-id/core';
import { Asset, Operation, xdr } from '@stellar/stellar-base';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { dom } from '../../src/auth/dom.ts';
import { DETAILS_LABELS, MOVE_TEXT, RED_REASON_ID, WHY_LABEL, movementName, renderApproval } from '../../src/auth/render-approval.ts';
import { NEAR_USER, functionCall, nearTxBytes, transfer } from '../../../core/test/near-fixtures.ts';
import { ATTACKER, OTHER, PASSPHRASE, TOKEN as SOROBAN_UNLISTED, USDC as LOOKALIKE_USDC, USER, addSignerOp, addr, i128, invokeOp, txBytes } from '../../../core/test/stellar-fixtures.ts';
import { CHECK_IN, CHECK_IN_DATA, SPONSOR_CHAINS, SPONSOR_ME, SPONSOR_NOW_MS, TOKEN as SPONSOR_TOKEN, calldata, sponsorSubject, sponsoredApproval, sponsoredCall } from '../../../core/test/evm-sponsored-fixture.ts';
import { idProblems, jargonWatch, shownText } from './plain-words.ts';
import { PARTNER } from './helpers.ts';
import { KNOWN_EVM } from '../../../core/test/known-for-tests.ts';

// D978: card rows only for a contract whose code Journear knows. KNOWN_EVM (verified on Base Sepolia), the sponsored
// fixtures' token (verified on 31337) and nft.testnet (a listed NEAR collection) stand in for such contracts, so the
// rows' rendering stays tested; UNLISTED, usdc.testnet and the Soroban token are contracts Journear doesn't know.
vi.mock('../../../core/src/verified-contracts.ts', async (importOriginal) => (await import('../../../core/test/known-for-tests.ts')).withTestVerified(importOriginal));
vi.mock('../../../core/src/known-tokens.ts', async (importOriginal) => (await import('../../../core/test/known-for-tests.ts')).withTestCollection(importOriginal));

const ME = '0x2c7536E3605D9C16a7a3D7b1898e529396a65c23';
const TO = '0x4444444444444444444444444444444444444444';
const SPENDER = '0x3333333333333333333333333333333333333333';
const UNLISTED = '0x1111111111111111111111111111111111111111';
const USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
const word = (v: bigint | string) => (typeof v === 'string' ? v.slice(2).toLowerCase().padStart(64, '0') : v.toString(16).padStart(64, '0'));
const call = (sig: string, ...args: (bigint | string)[]) => `${parseFunctionSignature(sig).selector}${args.map(word).join('')}`;
const TX = { chainId: '0x14a34', nonce: '0x1', gas: '0x5208', maxFeePerGas: '0x2', maxPriorityFeePerGas: '0x1', to: TO, value: '0x0', data: '0x' };
const evm = (over: Record<string, string>): DecodedApproval =>
  decodeApprovalRequest({ kind: 'evm_tx', chain: 'evm', address: ME, context: { chainId: 84532 }, bytes: evmTxSigningPayload(parseEvmTxRequest({ ...TX, ...over })) });
const near = (actions: Parameters<typeof nearTxBytes>[0], receiver = 'bob.testnet'): DecodedApproval =>
  decodeApprovalRequest({ kind: 'near_tx', chain: 'near', address: NEAR_USER, context: { nearNetwork: 'testnet' }, bytes: nearTxBytes(actions, { receiver }) });
const stellar = (ops: Parameters<typeof txBytes>[0]): DecodedApproval => decodeApprovalRequest({ kind: 'stellar_tx', chain: 'stellar', address: USER, context: { networkPassphrase: PASSPHRASE }, bytes: txBytes(ops) });
const TEST_USDC = new Asset('USDC', CIRCLE_STELLAR_ISSUERS.testnet.USDC);
const IMPLICIT = nearImplicitAccountId(new Uint8Array(32).fill(7));
const TEST_USDC_SAC = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';
const PERMIT2 = '0x000000000022D473030F116dDEE9F6B43aC78BA3';
const DOMAIN = ['name', 'version', 'chainId', 'verifyingContract'].map((name) => ({ name, type: name === 'chainId' ? 'uint256' : name === 'verifyingContract' ? 'address' : 'string' }));
const typed = (json: unknown): DecodedApproval => decodeApprovalRequest({ kind: 'eip712', chain: 'evm', address: ME, context: {}, bytes: utf8(JSON.stringify(json)) });
const permit = (value: string) =>
  typed({
    types: { EIP712Domain: DOMAIN, Permit: ['owner:address', 'spender:address', 'value:uint256', 'nonce:uint256', 'deadline:uint256'].map((f) => ({ name: f.split(':')[0], type: f.split(':')[1] })) },
    primaryType: 'Permit',
    domain: { name: 'USDC', version: '2', chainId: 84532, verifyingContract: USDC },
    message: { owner: ME, spender: SPENDER, value, nonce: '0', deadline: '1900000000' },
  });
const permit2 = (amount: string) =>
  typed({
    types: {
      EIP712Domain: DOMAIN.filter((f) => f.name !== 'version'),
      PermitSingle: ['details:PermitDetails', 'spender:address', 'sigDeadline:uint256'].map((f) => ({ name: f.split(':')[0], type: f.split(':')[1] })),
      PermitDetails: ['token:address', 'amount:uint160', 'expiration:uint48', 'nonce:uint48'].map((f) => ({ name: f.split(':')[0], type: f.split(':')[1] })),
    },
    primaryType: 'PermitSingle',
    domain: { name: 'Permit2', chainId: 84532, verifyingContract: PERMIT2 },
    message: { details: { token: USDC, amount, expiration: '1900000000', nonce: '0' }, spender: SPENDER, sigDeadline: '1900000000' },
  });
const sponsored = (calls: ReturnType<typeof sponsoredCall>[]): DecodedApproval => decodeApprovalRequest(sponsoredApproval(sponsorSubject({ calls })), { sponsorChains: SPONSOR_CHAINS, nowMs: SPONSOR_NOW_MS });

/** Every kind of request the window shows, with the address it is for. */
const FIXTURES: readonly (readonly [string, () => DecodedApproval, string])[] = [
  ['EVM: send the coin', () => evm({ value: '0xde0b6b3a7640000' }), ME],
  ['EVM: send the coin to yourself', () => evm({ to: ME, value: '0x1' }), ME],
  ['EVM: a listed token transfer', () => evm({ to: USDC, data: call('transfer(address,uint256)', TO, 25_000_000n) }), ME],
  ['EVM: an unlisted token transfer', () => evm({ to: UNLISTED, data: call('transfer(address,uint256)', TO, 5n) }), ME],
  ['EVM: a listed approve, bounded', () => evm({ to: USDC, data: call('approve(address,uint256)', SPENDER, 100_000_000n) }), ME],
  ['EVM: a listed approve, no limit', () => evm({ to: USDC, data: call('approve(address,uint256)', SPENDER, 2n ** 256n - 1n) }), ME],
  ['EVM: an unlisted approve, no limit', () => evm({ to: UNLISTED, data: call('approve(address,uint256)', SPENDER, 2n ** 256n - 1n) }), ME],
  ['EVM: approve 0 on an unlisted contract', () => evm({ to: UNLISTED, data: call('approve(address,uint256)', SPENDER, 0n) }), ME],
  ['EVM: an unknown program', () => evm({ data: '0xdeadbeef' }), ME],
  ['EVM: an unknown program, with coin', () => evm({ value: '0x2386f26fc10000', data: '0xdeadbeef' }), ME],
  ['EVM: a message', () => decodeApprovalRequest({ kind: 'personal_sign', chain: 'evm', address: ME, context: {}, bytes: utf8('Sign in to Partner App') }), ME],
  ['EVM: an unreadable message', () => decodeApprovalRequest({ kind: 'personal_sign', chain: 'evm', address: ME, context: {}, bytes: Uint8Array.of(0xff, 0x00, 0x81) }), ME],
  ['raw signing', () => decodeApprovalRequest({ kind: 'raw', chain: 'evm', address: ME, context: {}, bytes: new Uint8Array(32).fill(1) }), ME],
  ['NEAR: a transfer to a named account', () => near([transfer(10n ** 24n)]), NEAR_USER],
  ['NEAR: a transfer to an implicit account', () => near([transfer(10n ** 24n)], IMPLICIT), NEAR_USER],
  ['NEAR: a listed ft_transfer', () => near([functionCall('ft_transfer', { receiver_id: 'carol.testnet', amount: '2500000000000000000000000' }, 30_000_000_000_000n, 1n)], 'wrap.testnet'), NEAR_USER],
  ['NEAR: an unlisted ft_transfer', () => near([functionCall('ft_transfer', { receiver_id: 'carol.testnet', amount: '5' }, 30_000_000_000_000n, 1n)], 'usdc.testnet'), NEAR_USER],
  ['NEAR: a call with NEAR attached', () => near([functionCall('add_message', { text: 'gm' }, 30_000_000_000_000n, 10n ** 23n)]), NEAR_USER],
  ['NEAR: a call that may move tokens', () => near([functionCall('withdraw', { amount: '5' }, 30_000_000_000_000n, 0n)], 'pool.testnet'), NEAR_USER],
  ['NEAR: a non-standard ft_transfer with 1 NEAR', () => near([functionCall('ft_transfer', { receiver_id: 'carol.testnet', amount: '5', extra: 1 }, 30_000_000_000_000n, 10n ** 24n)], 'usdc.testnet'), NEAR_USER],
  // The review's four cases (M1): a card only where it is complete (the second pass reads the NEAR two in full).
  ['NEAR: ft_transfer_call of 1,000 wNEAR with 1 yoctoNEAR', () => near([functionCall('ft_transfer_call', { receiver_id: 'carol.testnet', amount: (1000n * 10n ** 24n).toString(), msg: '' }, 30_000_000_000_000n, 1n)], 'wrap.testnet'), NEAR_USER],
  ['NEAR: nft_transfer with 1 yoctoNEAR', () => near([functionCall('nft_transfer', { receiver_id: 'carol.testnet', token_id: '7' }, 30_000_000_000_000n, 1n)], 'nft.testnet'), NEAR_USER],
  ['EVM: transferFrom of 25 USDC with 1 wei', () => evm({ to: USDC, value: '0x1', data: call('transferFrom(address,address,uint256)', ME, SPENDER, 25_000_000n) }), ME],
  ['EVM: setApprovalForAll with 1 wei', () => evm({ to: UNLISTED, value: '0x1', data: call('setApprovalForAll(address,bool)', SPENDER, 1n) }), ME],
  [
    'NEAR: a signed message',
    () => decodeApprovalRequest({ kind: 'near_message', chain: 'near', address: NEAR_USER, context: {}, bytes: encodeNep413Message({ message: 'hello', recipient: 'bank.example', nonce: new Uint8Array(32).fill(3), callbackUrl: null }) }),
    NEAR_USER,
  ],
  ['Stellar: an XLM payment', () => stellar([Operation.payment({ destination: OTHER, asset: Asset.native(), amount: '1' })]), USER],
  ['Stellar: a listed USDC payment', () => stellar([Operation.payment({ destination: OTHER, asset: TEST_USDC, amount: '5' })]), USER],
  ['Stellar: a look-alike USDC payment', () => stellar([Operation.payment({ destination: OTHER, asset: LOOKALIKE_USDC, amount: '5' })]), USER],
  // D974's second pass: the kinds that gain a card, and their neighbours that don't.
  ['EVM: transferFrom of a listed token from your account', () => evm({ to: USDC, data: call('transferFrom(address,address,uint256)', ME, TO, 25_000_000n) }), ME],
  ['EVM: transferFrom from someone else’s account (no card)', () => evm({ to: USDC, data: call('transferFrom(address,address,uint256)', TO, SPENDER, 25_000_000n) }), ME],
  ['EVM: increaseAllowance of a listed token', () => evm({ to: USDC, data: call('increaseAllowance(address,uint256)', SPENDER, 5_000_000n) }), ME],
  ['EVM: setApprovalForAll', () => evm({ to: UNLISTED, data: call('setApprovalForAll(address,bool)', SPENDER, 1n) }), ME],
  ['EVM: an ERC-721 collectible transfer', () => evm({ to: UNLISTED, data: call('safeTransferFrom(address,address,uint256)', ME, TO, 7n) }), ME],
  ['EVM: an ERC-1155 transfer of 3', () => evm({ to: UNLISTED, data: call('safeTransferFrom(address,address,uint256,uint256,bytes)', ME, TO, 7n, 3n, 160n, 0n) }), ME],
  ['EVM: an ERC-1155 batch', () => evm({ to: UNLISTED, data: call('safeBatchTransferFrom(address,address,uint256[],uint256[],bytes)', ME, TO, 160n, 256n, 352n, 2n, 7n, 8n, 2n, 1n, 2n, 0n) }), ME],
  ['EVM: an EIP-2612 permit of a listed token', () => permit('2500000'), ME],
  ['EVM: an EIP-2612 permit with no limit', () => permit((2n ** 256n - 1n).toString()), ME],
  ['EVM: a Permit2 allowance', () => permit2('2500000'), ME],
  ['EVM: a sponsored transfer and check-in', () => sponsored([sponsoredCall(SPONSOR_TOKEN, calldata('transfer(address,uint256)', TO, 5n)), sponsoredCall(CHECK_IN, CHECK_IN_DATA)]), SPONSOR_ME],
  ['EVM: a sponsored transfer and approve (no card)', () => sponsored([sponsoredCall(SPONSOR_TOKEN, calldata('transfer(address,uint256)', TO, 5n)), sponsoredCall(SPONSOR_TOKEN, calldata('approve(address,uint256)', SPENDER, 5n))]), SPONSOR_ME],
  ['NEAR: nft_approve with storage NEAR', () => near([functionCall('nft_approve', { token_id: '7', account_id: 'market.testnet' }, 30_000_000_000_000n, 10n ** 22n)], 'nft.testnet'), NEAR_USER],
  // The same account as recipient and as grantee (the review of the second pass): both labelled rows.
  ['NEAR: a collectible sent to an account that may also take another one', () => near([functionCall('nft_transfer', { receiver_id: IMPLICIT, token_id: '7' }, 30_000_000_000_000n, 1n), functionCall('nft_approve', { token_id: '8', account_id: IMPLICIT }, 30_000_000_000_000n, 1n)], 'nft.testnet'), NEAR_USER],
  ['NEAR: the same, by name', () => near([functionCall('nft_transfer', { receiver_id: 'carol.testnet', token_id: '7' }, 30_000_000_000_000n, 1n), functionCall('nft_approve', { token_id: '8', account_id: 'carol.testnet' }, 30_000_000_000_000n, 1n)], 'nft.testnet'), NEAR_USER],
  // The review of PR 225 (M1): several recipients, each amount beside its own.
  ['Stellar: 1 XLM to one account, 1,000 USDC to another', () => stellar([Operation.payment({ destination: OTHER, asset: Asset.native(), amount: '1' }), Operation.payment({ destination: ATTACKER, asset: TEST_USDC, amount: '1000' })]), USER],
  ['Stellar: two path payments to two people', () => stellar([Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: '12', destination: OTHER, destAsset: TEST_USDC, destAmount: '5', path: [] }), Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: '30', destination: ATTACKER, destAsset: TEST_USDC, destAmount: '10', path: [] })]), USER],
  ['NEAR: ft_transfer of 5 to carol with 5 NEAR attached', () => near([functionCall('ft_transfer', { receiver_id: 'carol.testnet', amount: '5' }, 30_000_000_000_000n, 5n * 10n ** 24n)], 'usdc.testnet'), NEAR_USER],
  ['EVM: a sponsored batch of two transfers to two people', () => sponsored([sponsoredCall(SPONSOR_TOKEN, calldata('transfer(address,uint256)', TO, 5n)), sponsoredCall(SPONSOR_TOKEN, calldata('transfer(address,uint256)', SPENDER, 1000n))]), SPONSOR_ME],
  ['EVM: a Permit2 one-time transfer with no limit', () => typed({ types: { EIP712Domain: DOMAIN.filter((f) => f.name !== 'version'), PermitTransferFrom: ['permitted:TokenPermissions', 'spender:address', 'nonce:uint256', 'deadline:uint256'].map((f) => ({ name: f.split(':')[0], type: f.split(':')[1] })), TokenPermissions: ['token:address', 'amount:uint256'].map((f) => ({ name: f.split(':')[0], type: f.split(':')[1] })) }, primaryType: 'PermitTransferFrom', domain: { name: 'Permit2', chainId: 84532, verifyingContract: PERMIT2 }, message: { permitted: { token: USDC, amount: (2n ** 256n - 1n).toString() }, spender: SPENDER, nonce: '0', deadline: '1900000000' } }), ME],
  ['NEAR: ft_transfer_call to a program', () => near([functionCall('ft_transfer_call', { receiver_id: 'pool.testnet', amount: '5', msg: '' }, 30_000_000_000_000n, 1n)], 'usdc.testnet'), NEAR_USER],
  ['NEAR: two ft_transfers', () => near([functionCall('ft_transfer', { receiver_id: 'carol.testnet', amount: '5' }, 30_000_000_000_000n, 1n), functionCall('ft_transfer', { receiver_id: 'dave.testnet', amount: '6' }, 30_000_000_000_000n, 1n)], 'usdc.testnet'), NEAR_USER],
  ['NEAR: storage_deposit then ft_transfer (no card)', () => near([functionCall('storage_deposit', {}, 30_000_000_000_000n, 1_250_000_000_000_000_000_000n), functionCall('ft_transfer', { receiver_id: 'carol.testnet', amount: '5' }, 30_000_000_000_000n, 1n)], 'usdc.testnet'), NEAR_USER],
  ['Stellar: an account creation', () => stellar([Operation.createAccount({ destination: OTHER, startingBalance: '2' })]), USER],
  ['Stellar: a Soroban USDC transfer', () => stellar([invokeOp(TEST_USDC_SAC, 'transfer', [addr(USER), addr(OTHER), i128(25_000_000n)])]), USER],
  ['Stellar: a Soroban unlisted transfer of one unit', () => stellar([invokeOp(SOROBAN_UNLISTED, 'transfer', [addr(USER), addr(OTHER), i128(1n)])]), USER],
  ['Stellar: a Soroban USDC approve', () => stellar([invokeOp(TEST_USDC_SAC, 'approve', [addr(USER), addr(OTHER), i128(25_000_000n), xdr.ScVal.scvU32(5000)])]), USER],
  ['Stellar: one unit of an unlisted asset', () => stellar([Operation.payment({ destination: OTHER, asset: new Asset('ODD', ATTACKER), amount: '1' })]), USER],
  ['Stellar: two payments', () => stellar([Operation.payment({ destination: OTHER, asset: Asset.native(), amount: '1' }), Operation.payment({ destination: ATTACKER, asset: TEST_USDC, amount: '2' })]), USER],
  ['Stellar: an offer (no card)', () => stellar([Operation.manageSellOffer({ selling: Asset.native(), buying: TEST_USDC, amount: '10', price: '0.5', offerId: '0' })]), USER],
  ['Stellar: a path payment to someone else', () => stellar([Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: '12', destination: OTHER, destAsset: TEST_USDC, destAmount: '5', path: [] })]), USER],
  ['Stellar: a new signer and a look-alike USDC payment (a red and an amber box)', () => stellar([addSignerOp(), Operation.payment({ destination: OTHER, asset: LOOKALIKE_USDC, amount: '5' })]), USER],
  ['Stellar: a path payment to yourself', () => stellar([Operation.pathPaymentStrictSend({ sendAsset: Asset.native(), sendAmount: '10', destination: USER, destAsset: TEST_USDC, destMin: '4.9', path: [] })]), USER],
  ['Stellar: a new signer', () => stellar([addSignerOp()]), USER],
  ['Stellar: closing the account', () => stellar([Operation.accountMerge({ destination: ATTACKER })]), USER],
];

const plain = jargonWatch();
/** The page's clock in these tests: before the fixtures' deadlines (Permit2 rows need one). */
const NOW_MS = 1_800_000_000_000;
const render = (decoded: DecodedApproval, address: string, logos: { logos?: true } = {}): HTMLElement => {
  const el = renderApproval(dom(document), decoded, 'Partner App', { envNetwork: 'testnet', testApp: false, parentOrigin: PARTNER, address, nowMs: NOW_MS, ...logos });
  document.body.replaceChildren(el);
  plain(el);
  return el;
};
const fold = (el: Element) => el.querySelector<HTMLDetailsElement>('details.request-details')!;
const inFold = (n: Element | null) => n !== null && n.closest('details.request-details') !== null;
/** What a user reads with the fold closed. */
const aboveFold = (el: HTMLElement): string => [...el.children].filter((c) => !c.matches('details')).map((c) => c.textContent ?? '').join('\n');

beforeEach(() => document.body.replaceChildren());

describe('every fixture (D974): what must stay in view stays there', () => {
  for (const [name, decode, address, logos] of FIXTURES.flatMap(([n, d, a]) => [[n, d, a, {}], [`${n} (logos on)`, d, a, { logos: true }]] as const)) {
    it(name, () => {
      const decoded = decode();
      const summary = summarizeApproval(decoded, { address, nowMs: NOW_MS });
      const el = render(decoded, address, logos);
      // D1049: with the reject-first switch's mark, the view says exactly whether a red box is in view (any danger
      // alert outside the fold), and names the box's reason; without it, no mark.
      const marked = renderApproval(dom(document), decoded, 'Partner App', { envNetwork: 'testnet', testApp: false, parentOrigin: PARTNER, address, nowMs: NOW_MS, markRed: true });
      const redShown = [...marked.querySelectorAll('.jp-alert-danger')].some((e) => !e.closest('details'));
      expect(marked.getAttribute('data-red')).toBe(String(redShown));
      expect(marked.querySelector(`#${RED_REASON_ID}`)?.closest('.danger-box') ?? null).toBe(marked.querySelector(':scope > .danger-box'));
      expect(el.hasAttribute('data-red') || el.querySelector(`#${RED_REASON_ID}`) !== null).toBe(false);
      const kids = [...el.children];
      // The account and the network first, in their own block (the Tech Lead's decision of 2026-12-09, D976), when
      // there is one to show; then the title.
      const top = el.querySelector(':scope > dl.account-facts');
      // (the network from the summary, or NEAR's from the request: a NEAR window always names its network).
      if (summary.network || decoded.kind === 'near_tx' || decoded.kind === 'near_delegate') expect(top?.querySelector('dt')?.textContent).toBe('Network');
      if (top) expect(kids[0]).toBe(top);
      const t = top ? 1 : 0;
      expect(kids[t]?.matches('h2.summary-headline')).toBe(true);
      // The red box right after the title; the amber one right after the red one (or the title).
      const red = el.querySelector(':scope > .danger-box');
      const amber = el.querySelector(':scope > .warning-box');
      if (red) expect(kids.indexOf(red)).toBe(t + 1);
      if (amber) expect(kids.indexOf(amber)).toBe(t + (red ? 2 : 1));
      // Every warning of the summary is an item of a box, outside the fold.
      for (const w of summary.warnings) {
        const item = el.querySelector(`.${w.level === 'danger' ? 'danger-box' : 'warning-box'} .summary-warning.${w.code.replace(/_/gu, '-')}`);
        expect(item, `${w.code} in view`).not.toBeNull();
        expect(inFold(item)).toBe(false);
      }
      expect(Boolean(red)).toBe(summary.warnings.some((w) => w.level === 'danger') || el.querySelector('.danger-box .takeover') !== null);
      // Every movement is a named group in the card, outside the fold; its counterparty in view (whole, or "your account").
      const moves = summary.movements ?? [];
      const card = el.querySelector(':scope > section.moves');
      expect(card !== null).toBe(moves.length > 0);
      for (const m of moves) {
        // With the logos on a wrapped coin's row says so ("Wrapped NEAR"); every other row has the summary's own unit.
        const unit = 'logos' in logos && m.token.kind === 'listed' && m.token.symbol === 'wNEAR' ? 'Wrapped NEAR' : m.unit;
        const g = [...el.querySelectorAll(`section.moves .group.${m.direction} > .move`)].find((x) => x.getAttribute('aria-label')?.startsWith(`${movementName(m, unit)}, `));
        expect(g, movementName(m)).toBeDefined();
        expect(g?.getAttribute('role')).toBe('group');
        expect(inFold(g ?? null)).toBe(false);
        if (m.direction !== 'in' && m.counterparty !== address) expect(shownText(card)?.includes(m.counterparty) || aboveFold(el).includes(m.counterparty)).toBe(true);
        // Its counterparty is the one rendered WITH it (review of PR 225, M1): the first who-row after it in its group,
        // and its name for screen readers ends with it. A "They get" row has none only when the card has exactly one
        // "You send" recipient and one "They get" recipient, the same.
        const spoken = m.direction === 'in' || m.counterparty === address ? 'your account' : m.counterparty.length > 16 ? shortId(m.counterparty) : m.counterparty;
        expect(g?.getAttribute('aria-label')?.includes(spoken), `${g?.getAttribute('aria-label')} names ${spoken}`).toBe(true);
        let next = g?.nextElementSibling ?? null;
        while (next && next.matches('.move')) next = next.nextElementSibling;
        const whoRow = next?.matches('dl.move-who') ? next : null;
        const sentTo = new Set(moves.filter((x) => x.direction === 'out').map((x) => x.counterparty.toLowerCase()));
        const arrivedAt = new Set(moves.filter((x) => x.direction === 'arrive').map((x) => x.counterparty.toLowerCase()));
        const silent = m.direction === 'arrive' && sentTo.size === 1 && arrivedAt.size === 1 && sentTo.has(m.counterparty.toLowerCase());
        if (silent) {
          expect(whoRow, 'a "They get" row to the one "You send" recipient').toBeNull();
          continue;
        }
        expect(whoRow, `${movementName(m)} has its own who-row`).not.toBeNull();
        const value = whoRow?.querySelector('dd');
        const shownWho = value?.querySelector('code.short-id')?.textContent ?? value?.textContent ?? '';
        if (m.direction === 'in' || m.counterparty === address) expect(shownWho).toBe(MOVE_TEXT.yourAccount);
        else expect([m.counterparty.toLowerCase(), shortId(m.counterparty).toLowerCase()], `${movementName(m)} is shown with ${shownWho}`).toContain(shownWho.toLowerCase());
      }
      // The network and a fee the user pays are rows in view; the fold is closed, under its new label.
      if (summary.network) expect(el.querySelector(':scope > dl.account-facts')?.textContent).toContain('Network');
      if (summary.fee && !summary.freeFee) expect(el.querySelector(':scope > dl.summary-facts')?.textContent).toContain('Network fee');
      expect(fold(el).open).toBe(false);
      expect(fold(el).querySelector('summary')?.textContent).toBe(DETAILS_LABELS.show);
      expect(DETAILS_LABELS).toEqual({ show: 'More details', hide: 'Hide details' });
      expect(idProblems(el)).toEqual([]);
      // The card is complete (review M1; the second pass adds recipients and amounts): every token, collection, spender,
      // permission or owner the summary names is a row's token or an "allow" row's counterparty; every recipient a row's
      // counterparty; every amount a row's (or a collectible's item); unless the card says "and maybe more" under a
      // "can't check" line. Else there is no card.
      if (card) {
        const texts = [summary.headline, ...summary.lines, ...summary.warnings.flatMap((w) => [w.text, w.short ?? []])];
        const parts = texts.flatMap((t) => t.filter((p) => typeof p !== 'string'));
        const low = (v: string) => v.toLowerCase();
        const tokens = new Set(moves.flatMap((m) => (m.token.kind === 'native' ? [] : [m.token.id])).map(low));
        const grantees = new Set(moves.filter((m) => m.direction === 'allow').map((m) => low(m.counterparty)));
        const receivers = new Set(moves.filter((m) => m.direction !== 'allow').map((m) => low(m.counterparty)));
        const amounts = new Set(
          moves.flatMap((m) => [
            ...(m.amount === null ? [] : [m.amount, `${m.amount} ${m.unit}`, m.amount.replace(/^about /u, ''), `${m.amount.replace(/^about /u, '')} ${m.unit}`]),
            ...(m.token.kind === 'collectible' && m.token.item !== null ? [m.token.item] : []),
          ]),
        );
        // A total the summary states (several rows of one asset leaving: "42 XLM" in all) is the rows' sum.
        for (const dir of ['out', 'arrive'] as const) {
          const byUnit = new Map<string, number>();
          for (const m of moves) if (m.direction === dir && m.amount !== null && m.token.kind !== 'collectible') byUnit.set(m.unit, (byUnit.get(m.unit) ?? 0) + Number(m.amount.replace(/^about /u, '').replace(/,/gu, '')));
          for (const [unit, n] of byUnit) {
            const t = n.toLocaleString('en-US', { maximumFractionDigits: 7 });
            amounts.add(t).add(`${t} ${unit}`);
          }
        }
        const stated = moves.some((m) => m.maybeMore) && summary.warnings.some((w) => w.code === 'cannot_explain');
        if (!stated) {
          for (const p of parts) {
            if (p.kind !== 'code' && p.kind !== 'strong') continue;
            if (p.kind === 'code' && (p.role === 'token' || p.role === 'collection')) expect(tokens.has(low(p.text)), `${p.text} is named but no row's token`).toBe(true);
            if (p.kind === 'code' && (p.role === 'spender' || p.role === 'permission' || p.role === 'owner')) expect(grantees.has(low(p.text)), `${p.text} is named but no row's grantee`).toBe(true);
            if (p.kind === 'code' && p.role === 'to') expect(receivers.has(low(p.text)), `${p.text} is named but no row's recipient`).toBe(true);
            if (p.kind === 'strong' && /\d/u.test(p.text)) expect(amounts.has(p.text), `${p.text} is named but no row's amount`).toBe(true);
          }
        }
        if (/collectible/u.test(summaryString(summary.headline, 'A'))) expect(moves.some((m) => m.token.kind === 'collectible') || stated).toBe(true);
        if (/spend|permission/u.test(summaryString(summary.headline, 'A'))) expect(moves.some((m) => m.direction === 'allow') || stated).toBe(true);
      }
      // Only a listed card token's own "real token" line is folded: every other line stays in view, one paragraph each.
      const listedIds = moves.flatMap((m) => (m.token.kind === 'listed' ? [m.token.id] : []));
      const isFolded = (l: (typeof summary.lines)[number]) => listedIds.some((id) => isRealTokenLine(l, id));
      const plainLines = summary.lines.filter((l) => !l.some((p) => typeof p !== 'string' && p.kind === 'quote'));
      expect(el.querySelectorAll(':scope > p.summary-line').length).toBe(plainLines.filter((l) => !isFolded(l)).length);
      expect(fold(el).querySelectorAll('p.summary-line.folded').length).toBe(summary.lines.filter(isFolded).length);
    });
  }
});

describe('the "What changes" card and the fold, by kind (D974)', () => {
  it('a listed token send: "−25", "Real USDC, checked by Journear", the recipient whole; the contract and the real-token line in the fold', () => {
    const el = render(evm({ to: USDC, data: call('transfer(address,uint256)', TO, 25_000_000n) }), ME);
    expect(shownText(el.querySelector('h2.summary-headline'))).toBe(`Send 25 USDC to ${shortId(TO)}`);
    const move = el.querySelector('section.moves .move')!;
    expect(move.getAttribute('aria-label')).toBe(`You send 25 USDC, to ${shortId(TO)}`);
    expect(move.querySelector('.tok')?.textContent).toBe('U');
    expect(move.querySelector('.tok')?.getAttribute('aria-hidden')).toBe('true');
    expect(move.querySelector('.name')?.textContent).toBe('USDC');
    expect(move.querySelector('.move-sub')?.textContent).toBe('Real USDC, checked by Journear');
    expect(move.querySelector('.amt-main')?.textContent).toBe('−25');
    expect(el.querySelector('section.moves h3')?.textContent).toBe(MOVE_TEXT.out);
    expect(el.querySelector('section.moves dl.id-rows dd')?.textContent).toBe(TO);
    // D974 amends D859: the listed token's contract is in the fold, with its sentence; not above it.
    expect(aboveFold(el)).not.toContain(USDC);
    expect(aboveFold(el)).not.toContain('This is the real USDC token');
    expect(fold(el).querySelector('p.summary-line.folded')?.textContent).toBe(`This is the real USDC token (${USDC}).`);
  });

  it('an unlisted token send: "?" disc, units, its contract and its line stay in view', () => {
    // A contract Journear knows (verified) that isn't on the token list; D978: on one it doesn't know, no card.
    const el = render(evm({ to: KNOWN_EVM, data: call('transfer(address,uint256)', TO, 5n) }), ME);
    const move = el.querySelector('section.moves .move')!;
    expect(move.getAttribute('aria-label')).toBe(`You send 5 units of an unlisted token, to ${shortId(TO)}`);
    expect(move.querySelector('.tok')?.textContent).toBe('?');
    expect(move.querySelector('.name')?.textContent).toBe('Unlisted token');
    expect(move.querySelector('.amt-main')?.textContent).toBe('−5 units');
    expect(aboveFold(el)).toContain('Journear doesn’t know this token');
    expect([...el.querySelectorAll(':scope > dl.id-rows dd')].map((d) => d.textContent)).toContain(KNOWN_EVM);
  });

  it('an unlimited allowance: the red box leads; "You allow", "No limit", the spender whole in the card', () => {
    const el = render(evm({ to: USDC, data: call('approve(address,uint256)', SPENDER, 2n ** 256n - 1n) }), ME);
    expect(el.children[2]?.matches('.danger-box')).toBe(true);
    expect(el.querySelector('.danger-box .risk-lead')?.textContent).toContain('take all your USDC');
    const move = el.querySelector('section.moves .move')!;
    expect(move.getAttribute('aria-label')).toBe(`You allow no limit on USDC, who can spend it ${shortId(SPENDER)}`);
    expect(move.querySelector('.amt-main')?.textContent).toBe('No limit');
    expect(move.querySelector('.amt small')?.textContent).toBe('all of it, now or later');
    expect(el.querySelector('section.moves dl.id-rows dt')?.textContent).toBe('Who can spend it');
    expect(el.querySelector('section.moves dl.id-rows dd')?.textContent).toBe(SPENDER);
  });

  it('a bounded allowance: "up to"', () => {
    const el = render(evm({ to: USDC, data: call('approve(address,uint256)', SPENDER, 100_000_000n) }), ME);
    expect(el.querySelector('section.moves .move')?.getAttribute('aria-label')).toBe(`You allow up to 100 USDC, who can spend it ${shortId(SPENDER)}`);
    expect(el.querySelector('section.moves .amt small')?.textContent).toBe('up to');
  });

  it('an unknown program: the D810 line without its bracket, its first sentence in bold; the reason in the fold', () => {
    const el = render(evm({ value: '0x2386f26fc10000', data: '0xdeadbeef' }), ME);
    const lead = el.querySelector('.danger-box p.risk-lead')!;
    expect(el.querySelector('h2.summary-headline')?.textContent).toBe('Use an unknown program, sending it 0.01 ETH');
    expect(lead.textContent).toBe('Journear can’t check what this does. It could take your money or tokens. If you’re not sure, reject it.');
    expect(lead.querySelector('strong.risk-title')?.textContent).toBe('Journear can’t check what this does.');
    expect(fold(el).querySelector('p.why-unchecked')?.textContent).toBe(`${WHY_LABEL}: it asks for an action Journear doesn’t know`);
    expect(aboveFold(el)).not.toContain('it asks for an action');
    // What it sends with it, "and maybe more".
    expect(el.querySelector('section.moves .move')?.getAttribute('aria-label')).toMatch(/^You send 0\.01 ETH and maybe more, program 0x/u);
    expect(el.querySelector('section.moves dl dt')?.textContent).toBe(MOVE_TEXT.program);
    expect(el.querySelector('section.moves dl dd')?.textContent).toBe(TO);
  });

  it('a message: no card; the message itself in view', () => {
    const el = render(decodeApprovalRequest({ kind: 'personal_sign', chain: 'evm', address: ME, context: {}, bytes: utf8('Sign in to Partner App') }), ME);
    expect(el.querySelector('section.moves')).toBeNull();
    expect(shownText(el.querySelector('h2.summary-headline'))).toBe('Sign a message');
    expect(aboveFold(el)).toContain('Sign in to Partner App');
  });

  it('a NEAR call Journear reads, with NEAR attached: no card; the NEAR leaving the account in view as before', () => {
    const el = render(near([functionCall('add_message', { text: 'gm' }, 30_000_000_000_000n, 10n ** 23n)]), NEAR_USER);
    expect(el.querySelector('section.moves')).toBeNull();
    expect(aboveFold(el)).toContain('NEAR leaving your account');
  });

  it('a NEAR call Journear can’t read, with NEAR attached: "and maybe more" under the red line, to the contract by name', () => {
    const el = render(near([functionCall('ft_transfer', { receiver_id: 'carol.testnet', amount: '5', extra: 1 }, 30_000_000_000_000n, 10n ** 24n)], 'usdc.testnet'), NEAR_USER);
    expect(el.children[2]?.matches('.danger-box')).toBe(true);
    expect(el.querySelector('section.moves .move')?.getAttribute('aria-label')).toBe('You send 1 NEAR and maybe more, program usdc.testnet');
    expect(el.querySelector('section.moves dl.move-who dt')?.textContent).toBe('Program');
    expect(el.querySelector('section.moves dl.move-who dd')?.textContent).toBe('usdc.testnet');
    // A readable name: never an id row (D859), in a sentence and the card alike.
    expect(el.querySelector('section.moves dl.id-rows')).toBeNull();
  });

  it('a Stellar payment and a path payment to yourself: "You send" and "You get at least", to your account', () => {
    const pay = render(stellar([Operation.payment({ destination: OTHER, asset: Asset.native(), amount: '1' })]), USER);
    expect(pay.querySelector('section.moves .move')?.getAttribute('aria-label')).toBe(`You send 1 XLM, to ${shortId(OTHER)}`);
    expect(pay.querySelector('section.moves dl.id-rows dd')?.textContent).toBe(OTHER);
    const path = render(stellar([Operation.pathPaymentStrictSend({ sendAsset: Asset.native(), sendAmount: '10', destination: USER, destAsset: TEST_USDC, destMin: '4.9', path: [] })]), USER);
    expect([...path.querySelectorAll('section.moves .move')].map((m) => m.getAttribute('aria-label'))).toEqual(['You send 10 XLM, to your account', 'You get at least 4.9 USDC, to your account']);
    expect(path.querySelector('section.moves .group.in dd')?.textContent).toBe(MOVE_TEXT.yourAccount);
    expect(path.querySelector('section.moves .group.in .amt-main')?.textContent).toBe('+4.9');
  });

  it('a red and an amber box: red right under the title, amber right under it (never above)', () => {
    const el = render(stellar([addSignerOp(), Operation.payment({ destination: OTHER, asset: LOOKALIKE_USDC, amount: '5' })]), USER);
    expect(el.children[2]?.matches('.danger-box')).toBe(true);
    expect(el.children[3]?.matches('.warning-box')).toBe(true);
  });

  it('a path payment to someone else (the second pass): "You send at most", then "They get", the recipient whole once', () => {
    const el = render(stellar([Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: '12', destination: OTHER, destAsset: TEST_USDC, destAmount: '5', path: [] })]), USER);
    expect([...el.querySelectorAll('section.moves .move')].map((m) => m.getAttribute('aria-label'))).toEqual([`You send at most 12 XLM, to ${shortId(OTHER)}`, `They get 5 USDC, to ${shortId(OTHER)}`]);
    expect([...el.querySelectorAll('section.moves h3')].map((h) => h.textContent)).toEqual([MOVE_TEXT.out, MOVE_TEXT.arrive]);
    expect(el.querySelector('section.moves .group.arrive .amt-main')?.textContent).toBe('5');
    expect([...el.querySelectorAll('section.moves dl.id-rows dd')].map((d) => d.textContent)).toEqual([OTHER]);
  });

  it('collectibles: "Collectible", its item, "−1"; every item of a collection: "No limit", and who can take them', () => {
    const one = render(evm({ to: KNOWN_EVM, data: call('safeTransferFrom(address,address,uint256)', ME, TO, 7n) }), ME);
    const row = one.querySelector('section.moves .move')!;
    expect(row.getAttribute('aria-label')).toBe(`You send collectible 7, to ${shortId(TO)}`);
    expect(row.querySelector('.tok')?.textContent).toBe('#');
    expect(row.querySelector('.name')?.textContent).toBe(MOVE_TEXT.collectible);
    expect(row.querySelector('.move-sub')?.textContent).toBe('Item 7');
    expect(row.querySelector('.amt-main')?.textContent).toBe('−1');
    const all = render(evm({ to: KNOWN_EVM, data: call('setApprovalForAll(address,bool)', SPENDER, 1n) }), ME);
    expect(all.children[2]?.matches('.danger-box')).toBe(true);
    expect(all.querySelector('section.moves .move')?.getAttribute('aria-label')).toBe(`You allow all your collectibles, who can take them ${shortId(SPENDER)}`);
    expect(all.querySelector('section.moves .amt-main')?.textContent).toBe(MOVE_TEXT.noLimit);
    expect(all.querySelector('section.moves .amt small')?.textContent).toBe(MOVE_TEXT.noLimitItemsSub);
    expect(all.querySelector('section.moves dl.id-rows dt')?.textContent).toBe(MOVE_TEXT.takesThem);
    const approve = render(near([functionCall('nft_approve', { token_id: '7', account_id: 'market.testnet' }, 30_000_000_000_000n, 10n ** 22n)], 'nft.testnet'), NEAR_USER);
    expect([...approve.querySelectorAll('section.moves .move')].map((m) => m.getAttribute('aria-label'))).toEqual(['You send 0.01 NEAR, program nft.testnet', 'You allow collectible 7, who can take it market.testnet']);
    // The NEAR a call attaches goes to the program it calls: "Program", not "To".
    expect([...approve.querySelectorAll('section.moves .group.out dt')].map((d) => d.textContent)).toEqual([MOVE_TEXT.program]);
    expect([...approve.querySelectorAll('section.moves .group.allow dt')].map((d) => d.textContent)).toEqual([MOVE_TEXT.takesIt]);
  });

  it('the same address as recipient and grantee: both labelled rows, the whole value once, then its short form "(written out above)"', () => {
    const el = render(near([functionCall('nft_transfer', { receiver_id: IMPLICIT, token_id: '7' }, 30_000_000_000_000n, 1n), functionCall('nft_approve', { token_id: '8', account_id: IMPLICIT }, 30_000_000_000_000n, 1n)], 'nft.testnet'), NEAR_USER);
    const out = el.querySelector('section.moves .group.out dl.move-who')!;
    const allow = el.querySelector('section.moves .group.allow dl.move-who')!;
    expect(out.querySelector('dt')?.textContent).toBe(MOVE_TEXT.to);
    expect(out.querySelector('dd')?.textContent).toBe(IMPLICIT);
    expect(allow.querySelector('dt')?.textContent).toBe(MOVE_TEXT.takesIt);
    expect(allow.querySelector('dd code.short-id')?.textContent).toBe(shortId(IMPLICIT));
    expect(allow.querySelector('dd code.short-id')?.getAttribute('aria-hidden')).toBe('true');
    expect(allow.querySelector('dd .sr-only')?.textContent).toBe(' (written out above)');
    expect(idProblems(el)).toEqual([]);
    const named = render(near([functionCall('nft_transfer', { receiver_id: 'carol.testnet', token_id: '7' }, 30_000_000_000_000n, 1n), functionCall('nft_approve', { token_id: '8', account_id: 'carol.testnet' }, 30_000_000_000_000n, 1n)], 'nft.testnet'), NEAR_USER);
    expect([...named.querySelectorAll('section.moves dl.move-who')].map((x) => [x.querySelector('dt')?.textContent, x.querySelector('dd')?.textContent])).toEqual([
      [MOVE_TEXT.to, 'carol.testnet'],
      [MOVE_TEXT.takesIt, 'carol.testnet'],
    ]);
  });

  it('several recipients (the review of PR 225, M1): each recipient’s rows, then its own "To" row, in the order of the bytes', () => {
    const shape = (el: Element) =>
      [...el.querySelectorAll('section.moves .group')].map((g) => [
        g.querySelector('h3')?.textContent,
        ...[...g.children].filter((c) => !c.matches('h3')).map((c) => (c.matches('.move') ? (c.querySelector('.amt-main')?.textContent ?? '') : `${c.querySelector('dt')?.textContent}: ${c.querySelector('dd code.short-id')?.textContent ?? c.querySelector('dd')?.textContent}`)),
      ]);
    const two = render(stellar([Operation.payment({ destination: OTHER, asset: Asset.native(), amount: '1' }), Operation.payment({ destination: ATTACKER, asset: TEST_USDC, amount: '1000' })]), USER);
    expect(shape(two)).toEqual([[MOVE_TEXT.out, '−1', `To: ${OTHER}`, '−1,000', `To: ${ATTACKER}`]]);
    expect([...two.querySelectorAll('section.moves .move')].map((m) => m.getAttribute('aria-label'))).toEqual([`You send 1 XLM, to ${shortId(OTHER)}`, `You send 1,000 USDC, to ${shortId(ATTACKER)}`]);
    // Two path payments to two people: "They get" names each recipient (by its short form: whole once, above).
    const paths = render(stellar([Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: '12', destination: OTHER, destAsset: TEST_USDC, destAmount: '5', path: [] }), Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: '30', destination: ATTACKER, destAsset: TEST_USDC, destAmount: '10', path: [] })]), USER);
    expect(shape(paths)).toEqual([
      [MOVE_TEXT.out, '−12', `To: ${OTHER}`, '−30', `To: ${ATTACKER}`],
      [MOVE_TEXT.arrive, '5', `To: ${shortId(OTHER)}`, '10', `To: ${shortId(ATTACKER)}`],
    ]);
    expect(idProblems(paths)).toEqual([]);
    // ft_transfer with NEAR attached: the tokens to carol, the NEAR to the token's program, each with its own row.
    const ft = render(near([functionCall('ft_transfer', { receiver_id: 'carol.testnet', amount: (5n * 10n ** 24n).toString() }, 30_000_000_000_000n, 5n * 10n ** 24n)], 'wrap.testnet'), NEAR_USER);
    expect(shape(ft)).toEqual([[MOVE_TEXT.out, '−5', `${MOVE_TEXT.to}: carol.testnet`, '−5', `${MOVE_TEXT.program}: wrap.testnet`]]);
    // A sponsored batch of two transfers.
    const batch = render(sponsored([sponsoredCall(SPONSOR_TOKEN, calldata('transfer(address,uint256)', TO, 5n)), sponsoredCall(SPONSOR_TOKEN, calldata('transfer(address,uint256)', SPENDER, 1000n))]), SPONSOR_ME);
    expect(shape(batch)).toEqual([[MOVE_TEXT.out, '−5 units', `To: ${TO}`, '−1,000 units', `To: ${SPENDER}`]]);
    // One path payment to someone else: "They get" right under its one "You send" recipient, no second row.
    const one = render(stellar([Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: '12', destination: OTHER, destAsset: TEST_USDC, destAmount: '5', path: [] })]), USER);
    expect(shape(one)).toEqual([[MOVE_TEXT.out, '−12', `To: ${OTHER}`], [MOVE_TEXT.arrive, '5']]);
  });

  it('ft_transfer_call: its receiver is a program ("Program"); a one-time Permit2 transfer with no limit: no "now or later"', () => {
    const call = render(near([functionCall('ft_transfer_call', { receiver_id: 'pool.testnet', amount: '5', msg: '' }, 30_000_000_000_000n, 1n)], 'wrap.testnet'), NEAR_USER);
    expect(call.querySelector('section.moves dl.move-who dt')?.textContent).toBe(MOVE_TEXT.program);
    const once = render(typed({ types: { EIP712Domain: DOMAIN.filter((f) => f.name !== 'version'), PermitTransferFrom: ['permitted:TokenPermissions', 'spender:address', 'nonce:uint256', 'deadline:uint256'].map((f) => ({ name: f.split(':')[0], type: f.split(':')[1] })), TokenPermissions: ['token:address', 'amount:uint256'].map((f) => ({ name: f.split(':')[0], type: f.split(':')[1] })) }, primaryType: 'PermitTransferFrom', domain: { name: 'Permit2', chainId: 84532, verifyingContract: PERMIT2 }, message: { permitted: { token: USDC, amount: (2n ** 256n - 1n).toString() }, spender: SPENDER, nonce: '0', deadline: '1900000000' } }), ME);
    expect(once.querySelector('section.moves .amt-main')?.textContent).toBe(MOVE_TEXT.noLimit);
    expect(once.querySelector('section.moves .amt small')).toBeNull();
    expect(shownText(once)).not.toContain('now or later');
    // An expired one: no card.
    const expired = render(typed({ types: { EIP712Domain: DOMAIN.filter((f) => f.name !== 'version'), PermitTransferFrom: ['permitted:TokenPermissions', 'spender:address', 'nonce:uint256', 'deadline:uint256'].map((f) => ({ name: f.split(':')[0], type: f.split(':')[1] })), TokenPermissions: ['token:address', 'amount:uint256'].map((f) => ({ name: f.split(':')[0], type: f.split(':')[1] })) }, primaryType: 'PermitTransferFrom', domain: { name: 'Permit2', chainId: 84532, verifyingContract: PERMIT2 }, message: { permitted: { token: USDC, amount: '5' }, spender: SPENDER, nonce: '0', deadline: '1700000000' } }), ME);
    expect(expired.querySelector('section.moves')).toBeNull();
  });

  it('increaseAllowance: "a further"; one unit of an unlisted asset: "1 unit"', () => {
    const more = render(evm({ to: USDC, data: call('increaseAllowance(address,uint256)', SPENDER, 5_000_000n) }), ME);
    expect(more.querySelector('section.moves .move')?.getAttribute('aria-label')).toBe(`You allow a further 5 USDC, who can spend it ${shortId(SPENDER)}`);
    expect(more.querySelector('section.moves .amt small')?.textContent).toBe(MOVE_TEXT.further);
    const one = render(stellar([Operation.payment({ destination: OTHER, asset: new Asset('ODD', ATTACKER), amount: '1' })]), USER);
    expect(one.querySelector('section.moves .amt-main')?.textContent).toBe('−1 unit');
    expect(one.querySelector('section.moves .move')?.getAttribute('aria-label')).toMatch(/^You send 1 unit of an unlisted token, to /u);
  });

  it('the account row and the network first, in their own block before the title (the Tech Lead’s decision of 2026-12-09, D976); the fee among the facts after the lines', () => {
    const d = dom(document);
    const el = renderApproval(d, evm({ value: '0x1' }), 'Partner App', { envNetwork: 'testnet', testApp: false, address: ME, accountFact: [d.h('span', {}, 'mine')] });
    const top = el.firstElementChild!;
    expect(top.matches('dl.jp-kv.facts.account-facts')).toBe(true);
    expect([...top.querySelectorAll('dt')].map((x) => `${x.textContent}: ${x.nextElementSibling?.textContent}`)).toEqual(['Your account: mine', 'Network: Base Sepolia (test network)']);
    expect(top.nextElementSibling?.matches('h2.summary-headline')).toBe(true);
    const facts = el.querySelector(':scope > dl.summary-facts')!;
    expect([...facts.querySelectorAll('dt')].map((x) => x.textContent)).toEqual(['Network fee']);
  });
});
