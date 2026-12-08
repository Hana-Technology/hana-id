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
import { Asset, Operation } from '@stellar/stellar-base';
import { beforeEach, describe, expect, it } from 'vitest';
import { dom } from '../../src/auth/dom.ts';
import { DETAILS_LABELS, MOVE_TEXT, WHY_LABEL, movementName, renderApproval } from '../../src/auth/render-approval.ts';
import { NEAR_USER, functionCall, nearTxBytes, transfer } from '../../../core/test/near-fixtures.ts';
import { ATTACKER, OTHER, PASSPHRASE, USDC as LOOKALIKE_USDC, USER, addSignerOp, txBytes } from '../../../core/test/stellar-fixtures.ts';
import { idProblems, jargonWatch, shownText } from './plain-words.ts';
import { PARTNER } from './helpers.ts';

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
  // The review's four cases (M1): a call Journear reads that moves something the card doesn't model: no card.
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
  ['Stellar: a path payment to someone else (no card)', () => stellar([Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: '12', destination: OTHER, destAsset: TEST_USDC, destAmount: '5', path: [] })]), USER],
  ['Stellar: a new signer and a look-alike USDC payment (a red and an amber box)', () => stellar([addSignerOp(), Operation.payment({ destination: OTHER, asset: LOOKALIKE_USDC, amount: '5' })]), USER],
  ['Stellar: a path payment to yourself', () => stellar([Operation.pathPaymentStrictSend({ sendAsset: Asset.native(), sendAmount: '10', destination: USER, destAsset: TEST_USDC, destMin: '4.9', path: [] })]), USER],
  ['Stellar: a new signer', () => stellar([addSignerOp()]), USER],
  ['Stellar: closing the account', () => stellar([Operation.accountMerge({ destination: ATTACKER })]), USER],
];

const plain = jargonWatch();
const render = (decoded: DecodedApproval, address: string): HTMLElement => {
  const el = renderApproval(dom(document), decoded, 'Partner App', { envNetwork: 'testnet', testApp: false, parentOrigin: PARTNER, address });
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
  for (const [name, decode, address] of FIXTURES) {
    it(name, () => {
      const decoded = decode();
      const summary = summarizeApproval(decoded, { address });
      const el = render(decoded, address);
      const kids = [...el.children];
      expect(kids[0]?.matches('h2.summary-headline')).toBe(true);
      // The red box right after the title; the amber one right after the red one (or the title).
      const red = el.querySelector(':scope > .danger-box');
      const amber = el.querySelector(':scope > .warning-box');
      if (red) expect(kids.indexOf(red)).toBe(1);
      if (amber) expect(kids.indexOf(amber)).toBe(red ? 2 : 1);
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
        const g = [...el.querySelectorAll('section.moves .move')].find((x) => x.getAttribute('aria-label') === movementName(m));
        expect(g, movementName(m)).toBeDefined();
        expect(g?.getAttribute('role')).toBe('group');
        expect(inFold(g ?? null)).toBe(false);
        if (m.direction !== 'in' && m.counterparty !== address) expect(shownText(card)?.includes(m.counterparty) || aboveFold(el).includes(m.counterparty)).toBe(true);
      }
      // The network and a fee the user pays are rows in view; the fold is closed, under its new label.
      if (summary.network) expect(el.querySelector(':scope > dl.summary-facts')?.textContent).toContain('Network');
      if (summary.fee && !summary.freeFee) expect(el.querySelector(':scope > dl.summary-facts')?.textContent).toContain('Network fee');
      expect(fold(el).open).toBe(false);
      expect(fold(el).querySelector('summary')?.textContent).toBe(DETAILS_LABELS.show);
      expect(DETAILS_LABELS).toEqual({ show: 'More details', hide: 'Hide details' });
      expect(idProblems(el)).toEqual([]);
      // The card is complete (review M1): every token, collectible, spender or permission the summary names is one of its
      // rows' tokens or counterparties, or the card says "and maybe more" under a "can't check" line; else there is none.
      if (card) {
        const named = [summary.headline, ...summary.lines, ...summary.warnings.flatMap((w) => [w.text, w.short ?? []])].flatMap((t) =>
          t.flatMap((p) => (typeof p !== 'string' && p.kind === 'code' && p.role && ['token', 'collection', 'spender', 'permission', 'owner'].includes(p.role) ? [p.text] : [])),
        );
        // A token is named by a row's token; a spender or permission holder by an "allow" row's counterparty.
        const known = new Set(moves.flatMap((m) => [...(m.direction === 'allow' ? [m.counterparty] : []), ...(m.token.kind === 'native' ? [] : [m.token.id])]).map((v) => v.toLowerCase()));
        const stated = moves.some((m) => m.maybeMore) && summary.warnings.some((w) => w.code === 'cannot_explain');
        if (!stated) for (const v of named) expect(known.has(v.toLowerCase()), `${v} is named but not in the card`).toBe(true);
        if (/collectible/u.test(summaryString(summary.headline, 'A'))) expect(stated).toBe(true);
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
    expect(move.getAttribute('aria-label')).toBe('You send 25 USDC');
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
    const el = render(evm({ to: UNLISTED, data: call('transfer(address,uint256)', TO, 5n) }), ME);
    const move = el.querySelector('section.moves .move')!;
    expect(move.getAttribute('aria-label')).toBe('You send 5 units of an unlisted token');
    expect(move.querySelector('.tok')?.textContent).toBe('?');
    expect(move.querySelector('.name')?.textContent).toBe('Unlisted token');
    expect(move.querySelector('.amt-main')?.textContent).toBe('−5 units');
    expect(aboveFold(el)).toContain('Journear doesn’t know this token');
    expect([...el.querySelectorAll(':scope > dl.id-rows dd')].map((d) => d.textContent)).toContain(UNLISTED);
  });

  it('an unlimited allowance: the red box leads; "You allow", "No limit", the spender whole in the card', () => {
    const el = render(evm({ to: USDC, data: call('approve(address,uint256)', SPENDER, 2n ** 256n - 1n) }), ME);
    expect(el.children[1]?.matches('.danger-box')).toBe(true);
    expect(el.querySelector('.danger-box .risk-lead')?.textContent).toContain('take all your USDC');
    const move = el.querySelector('section.moves .move')!;
    expect(move.getAttribute('aria-label')).toBe('You allow no limit on USDC');
    expect(move.querySelector('.amt-main')?.textContent).toBe('No limit');
    expect(move.querySelector('.amt small')?.textContent).toBe('all of it, now or later');
    expect(el.querySelector('section.moves dl.id-rows dt')?.textContent).toBe('Who gets the permission');
    expect(el.querySelector('section.moves dl.id-rows dd')?.textContent).toBe(SPENDER);
  });

  it('a bounded allowance: "up to"', () => {
    const el = render(evm({ to: USDC, data: call('approve(address,uint256)', SPENDER, 100_000_000n) }), ME);
    expect(el.querySelector('section.moves .move')?.getAttribute('aria-label')).toBe('You allow up to 100 USDC');
    expect(el.querySelector('section.moves .amt small')?.textContent).toBe('up to');
  });

  it('an unknown program: the D810 line without its bracket, its first sentence in bold; the reason in the fold', () => {
    const el = render(evm({ value: '0x2386f26fc10000', data: '0xdeadbeef' }), ME);
    const lead = el.querySelector('.danger-box p.risk-lead')!;
    expect(lead.textContent).toBe('Journear can’t check what this does. It could take your money or tokens. If you’re not sure, reject it.');
    expect(lead.querySelector('strong.risk-title')?.textContent).toBe('Journear can’t check what this does.');
    expect(fold(el).querySelector('p.why-unchecked')?.textContent).toBe(`${WHY_LABEL}: it asks for an action Journear doesn’t know`);
    expect(aboveFold(el)).not.toContain('it asks for an action');
    // What it sends with it, "and maybe more".
    expect(el.querySelector('section.moves .move')?.getAttribute('aria-label')).toBe('You send 0.01 ETH and maybe more');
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
    expect(el.children[1]?.matches('.danger-box')).toBe(true);
    expect(el.querySelector('section.moves .move')?.getAttribute('aria-label')).toBe('You send 1 NEAR and maybe more');
    expect(el.querySelector('section.moves dl.move-who dt')?.textContent).toBe('Program');
    expect(el.querySelector('section.moves dl.move-who dd')?.textContent).toBe('usdc.testnet');
    // A readable name: never an id row (D859), in a sentence and the card alike.
    expect(el.querySelector('section.moves dl.id-rows')).toBeNull();
  });

  it('a Stellar payment and a path payment to yourself: "You send" and "You get at least", to your account', () => {
    const pay = render(stellar([Operation.payment({ destination: OTHER, asset: Asset.native(), amount: '1' })]), USER);
    expect(pay.querySelector('section.moves .move')?.getAttribute('aria-label')).toBe('You send 1 XLM');
    expect(pay.querySelector('section.moves dl.id-rows dd')?.textContent).toBe(OTHER);
    const path = render(stellar([Operation.pathPaymentStrictSend({ sendAsset: Asset.native(), sendAmount: '10', destination: USER, destAsset: TEST_USDC, destMin: '4.9', path: [] })]), USER);
    expect([...path.querySelectorAll('section.moves .move')].map((m) => m.getAttribute('aria-label'))).toEqual(['You send 10 XLM', 'You get at least 4.9 USDC']);
    expect(path.querySelector('section.moves .group.in dd')?.textContent).toBe(MOVE_TEXT.yourAccount);
    expect(path.querySelector('section.moves .group.in .amt-main')?.textContent).toBe('+4.9');
  });

  it('a red and an amber box: red right under the title, amber right under it (never above)', () => {
    const el = render(stellar([addSignerOp(), Operation.payment({ destination: OTHER, asset: LOOKALIKE_USDC, amount: '5' })]), USER);
    expect(el.children[1]?.matches('.danger-box')).toBe(true);
    expect(el.children[2]?.matches('.warning-box')).toBe(true);
  });

  it('a path payment to someone else: no card (what they receive isn’t a row); the USDC line stays in view', () => {
    const el = render(stellar([Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: '12', destination: OTHER, destAsset: TEST_USDC, destAmount: '5', path: [] })]), USER);
    expect(el.querySelector('section.moves')).toBeNull();
    expect(aboveFold(el)).toContain('This is the real USDC token');
    expect(fold(el).querySelector('p.summary-line.folded')).toBeNull();
  });

  it('the account row among the facts, when the page gives it', () => {
    const d = dom(document);
    const el = renderApproval(d, evm({ value: '0x1' }), 'Partner App', { envNetwork: 'testnet', testApp: false, address: ME, accountFact: [d.h('span', {}, 'mine')] });
    const facts = el.querySelector(':scope > dl.summary-facts')!;
    expect([...facts.querySelectorAll('dt')].map((x) => x.textContent)).toEqual(['Your account', 'Network', 'Network fee']);
  });
});
