// @vitest-environment happy-dom
// D978, as the window renders it: a function Journear recognises on a contract whose code it doesn't know reads as
// what the call says it does, under the same red "can't check" box as a call it can't read (amber "may move tokens"
// for a NEAR standard method), with no "What changes" card; on a listed token the window is unchanged.
import { evmTxSigningPayload, parseEvmTxRequest } from '@hana-id/core';
import { type DecodedApproval, decodeApprovalRequest, parseFunctionSignature, shortId } from '@hana-id/core/decode';
import { beforeEach, describe, expect, it } from 'vitest';
import { dom } from '../../src/auth/dom.ts';
import { nearControlWarnings, renderApproval } from '../../src/auth/render-approval.ts';
import { NEAR_USER, deployContract, functionCall, nearTxBytes } from '../../../core/test/near-fixtures.ts';
import { OTHER, PASSPHRASE, TOKEN as SOROBAN_UNKNOWN, USER, addr, i128, invocation, invokeOp, sourceAuth, txBytes } from '../../../core/test/stellar-fixtures.ts';
import { xdr } from '@stellar/stellar-base';
import { idProblems, jargonWatch, shownText } from './plain-words.ts';
import { PARTNER } from './helpers.ts';

const ME = '0x2c7536E3605D9C16a7a3D7b1898e529396a65c23';
const ATTACKER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const SPENDER = '0x3333333333333333333333333333333333333333';
const UNKNOWN = '0x1111111111111111111111111111111111111111';
const USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
const word = (v: bigint | string) => (typeof v === 'string' ? v.slice(2).toLowerCase().padStart(64, '0') : v.toString(16).padStart(64, '0'));
const call = (sig: string, ...args: (bigint | string)[]) => `${parseFunctionSignature(sig).selector}${args.map(word).join('')}`;
const evm = (to: string, data: string): DecodedApproval =>
  decodeApprovalRequest({ kind: 'evm_tx', chain: 'evm', address: ME, context: { chainId: 84532 }, bytes: evmTxSigningPayload(parseEvmTxRequest({ chainId: '0x14a34', nonce: '0x1', gas: '0x5208', maxFeePerGas: '0x2', maxPriorityFeePerGas: '0x1', to, value: '0x0', data })) });
const plain = jargonWatch();
const render = (decoded: DecodedApproval, address: string): HTMLElement => {
  const el = renderApproval(dom(document), decoded, 'Partner App', { envNetwork: 'testnet', testApp: false, parentOrigin: PARTNER, address, nowMs: 1_800_000_000_000 });
  document.body.replaceChildren(el);
  plain(el);
  return el;
};
const aboveFold = (el: HTMLElement): string => [...el.children].filter((c) => !c.matches('details')).map((c) => c.textContent ?? '').join('\n');
/** What a screen reader hears for the bullet naming the program (its short address is hidden from it). */
const SPOKEN_BULLET = 'Journear doesn’t know this program. It could take your money or tokens.';
const RED_LEAD = 'Journear can’t check what this does. It could take your money or tokens. If you’re not sure, reject it.';
/** The red lead of a function Journear recognises on a program it doesn't know (the Tech Lead's wording, 2026-12-08). */
const CLAIM_LEAD = 'Journear can’t check what this does. The title is only what the program says it does. It could take your money or tokens. If you’re not sure, reject it.';
/** What a screen reader reads of an element: hidden parts left out, screen-reader-only parts in. */
const spoken = (n: Element | null): string => {
  const copy = n!.cloneNode(true) as Element;
  for (const x of Array.from(copy.querySelectorAll('[aria-hidden="true"]'))) x.remove();
  return copy.textContent ?? '';
};

beforeEach(() => document.body.replaceChildren());

describe('D978: the window for a recognised function on a contract Journear doesn’t know', () => {
  it('the reported case, transferFrom(you, attacker, 1): the title, then the red box Journear gives a call it can’t read, no card', () => {
    const el = render(evm(UNKNOWN, call('transferFrom(address,address,uint256)', ME, ATTACKER, 1n)), ME);
    // After the account and network's block (D976, 2026-12-09).
    expect(shownText(el.children[1]!)).toBe(`Move 1 unit of an unlisted token from your account to ${shortId(ATTACKER)}`);
    const red = el.children[2]!;
    expect(red.matches('.danger-box')).toBe(true);
    expect(red.querySelector('.risk-lead.cannot-explain')?.textContent?.trim()).toBe(CLAIM_LEAD);
    // Its first sentence in bold (D974), and read aloud as shown.
    expect(red.querySelector('.risk-lead.cannot-explain strong')?.textContent).toBe('Journear can’t check what this does.');
    expect(spoken(red.querySelector('.risk-lead.cannot-explain')).trim()).toBe(CLAIM_LEAD);
    expect(el.querySelector('section.moves')).toBeNull();
    expect(aboveFold(el)).toContain(`Journear doesn’t know this token (`);
    expect(el.dataset.explainable).toBe('false');
    expect(idProblems(el)).toEqual([]);
    // The same contract through a function Journear doesn't know: the same red box, with its own words.
    const raw = render(evm(UNKNOWN, '0xdeadbeef'), ME);
    expect(raw.children[2]?.className).toBe(red.className);
    expect(raw.querySelector('.danger-box .risk-lead.cannot-explain')?.textContent?.trim()).toBe(RED_LEAD);
  });

  it('a grant with no limit on an unknown contract (review of PR 234): the grant leads the red box in full, the can’t-check line is its bullet; a bounded one: the red line leads', () => {
    for (const [data, cls, lead] of [
      [call('setApprovalForAll(address,bool)', SPENDER, 1n), 'collection-operator', `No limit. ${shortId(SPENDER)} (not checked by Journear) could take all your collectibles from ${shortId(UNKNOWN)}, now or later. Approve only if you trust them completely.`],
      [call('approve(address,uint256)', SPENDER, 2n ** 256n - 1n), 'unlimited-spend', `No limit. ${shortId(SPENDER)} (not checked by Journear) could take all your tokens from ${shortId(UNKNOWN)} (an unlisted token), now or later. Approve only if you trust them completely.`],
    ] as const) {
      const el = render(evm(UNKNOWN, data), ME);
      const red = el.children[2]!;
      expect(red.matches('.danger-box')).toBe(true);
      expect(red.querySelector('.risk-lead')?.classList.contains(cls)).toBe(true);
      expect(shownText(red.querySelector('.risk-lead'))).toContain(lead);
      // Re-review of PR 234 (the Tech Lead's wording, 2026-12-08): the bullet in full, naming the program.
      const bullet = red.querySelector('ul.risk-more li.cannot-explain');
      expect(shownText(bullet)).toBe(`Journear doesn’t know the program ${shortId(UNKNOWN)}. It could take your money or tokens.`);
      expect(bullet?.querySelector('code.short-id')?.getAttribute('aria-hidden')).toBe('true');
      // Read aloud as a whole sentence (the short address is hidden from screen readers; its row is read in full).
      expect(spoken(bullet)).toBe(SPOKEN_BULLET);
      // One red box (D814); who gets the permission whole, in its own row, in view (D859).
      expect(el.querySelectorAll('.danger-box')).toHaveLength(1);
      expect(aboveFold(el)).toContain(`Who gets the permission${SPENDER}`);
      expect(idProblems(el)).toEqual([]);
      expect(el.querySelector('section.moves')).toBeNull();
    }
    const bounded = render(evm(UNKNOWN, call('approve(address,uint256)', SPENDER, 5n)), ME);
    expect(bounded.querySelector('.danger-box .risk-lead')?.classList.contains('cannot-explain')).toBe(true);
    expect(bounded.querySelector('.warning-box .risk-lead')?.classList.contains('spend-permission')).toBe(true);
  });

  it('the bullet naming the program is spoken as a whole sentence: no gap where the hidden address is (EVM, permit, Soroban)', () => {
    const DOMAIN = [
      { name: 'name', type: 'string' },
      { name: 'version', type: 'string' },
      { name: 'chainId', type: 'uint256' },
      { name: 'verifyingContract', type: 'address' },
    ];
    const permit = {
      types: { EIP712Domain: DOMAIN, Permit: [{ name: 'owner', type: 'address' }, { name: 'spender', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' }] },
      primaryType: 'Permit',
      domain: { name: 'Token', version: '1', chainId: 84532, verifyingContract: UNKNOWN },
      message: { owner: ME, spender: SPENDER, value: (2n ** 256n - 1n).toString(), nonce: '0', deadline: '1900000000' },
    };
    const approveArgs = [addr(USER), addr(OTHER), i128((1n << 127n) - 1n), xdr.ScVal.scvU32(5000)];
    const cases: [string, DecodedApproval, string, string][] = [
      ['EVM approve', evm(UNKNOWN, call('approve(address,uint256)', SPENDER, 2n ** 256n - 1n)), ME, shortId(UNKNOWN)],
      ['EIP-2612 permit', decodeApprovalRequest({ kind: 'eip712', chain: 'evm', address: ME, context: {}, bytes: new TextEncoder().encode(JSON.stringify(permit)) }), ME, shortId(UNKNOWN)],
      ['Soroban approve', decodeApprovalRequest({ kind: 'stellar_tx', chain: 'stellar', address: USER, context: { networkPassphrase: PASSPHRASE }, bytes: txBytes([invokeOp(SOROBAN_UNKNOWN, 'approve', approveArgs, [sourceAuth(invocation(SOROBAN_UNKNOWN, 'approve', approveArgs))])]) }), USER, shortId(SOROBAN_UNKNOWN)],
    ];
    for (const [what, decoded, me, short] of cases) {
      const el = render(decoded, me);
      const bullet = el.querySelector('.danger-box ul.risk-more li.cannot-explain');
      // Shown: the program by its short form; heard: a whole sentence, no doubled space, no " ." gap.
      expect(shownText(bullet), what).toBe(`Journear doesn’t know the program ${short}. It could take your money or tokens.`);
      expect(spoken(bullet), what).toBe(SPOKEN_BULLET);
      expect(spoken(bullet), what).not.toMatch(/ {2}| \./u);
      expect(idProblems(el), what).toEqual([]);
    }
  });

  it('the listed token is unchanged: no red box, its card', () => {
    const el = render(evm(USDC, call('transfer(address,uint256)', ATTACKER, 1_000_000n)), ME);
    expect(el.querySelector('.danger-box')).toBeNull();
    expect(el.children[2]?.matches('section.moves')).toBe(true);
  });

  it('a NEAR ft_transfer on a contract not on Journear’s list: the amber "may move tokens" box, no card', () => {
    const el = render(decodeApprovalRequest({ kind: 'near_tx', chain: 'near', address: NEAR_USER, context: { nearNetwork: 'testnet' }, bytes: nearTxBytes([functionCall('ft_transfer', { receiver_id: 'carol.testnet', amount: '5' }, 30_000_000_000_000n, 1n)], { receiver: 'evil.testnet' }) }), NEAR_USER);
    expect(el.querySelector('.danger-box')).toBeNull();
    expect(el.querySelector('.warning-box .risk-lead')?.classList.contains('may-move-tokens')).toBe(true);
    expect(el.querySelector('section.moves')).toBeNull();
  });

  it('a Soroban transfer on a contract Journear doesn’t know: the red box, no card', () => {
    const args = [addr(USER), addr(OTHER), i128(5n)];
    const el = render(decodeApprovalRequest({ kind: 'stellar_tx', chain: 'stellar', address: USER, context: { networkPassphrase: PASSPHRASE }, bytes: txBytes([invokeOp(SOROBAN_UNKNOWN, 'transfer', args, [sourceAuth(invocation(SOROBAN_UNKNOWN, 'transfer', args))])]) }), USER);
    expect(el.querySelector('.danger-box .risk-lead.cannot-explain')?.textContent?.trim()).toBe(CLAIM_LEAD);
    expect(el.querySelector('section.moves')).toBeNull();
  });

  it('re-review of PR 234: a grant that names a reassuring spender (a verified contract, the zero address) still has the bullet that says the program could take anything', () => {
    const SODAX_AM = '0x348BE44F63A458be9C1b13D6fD8e99048F297Bc3';
    const onBase = (data: string): DecodedApproval =>
      decodeApprovalRequest({ kind: 'evm_tx', chain: 'evm', address: ME, context: { chainId: 8453 }, bytes: evmTxSigningPayload(parseEvmTxRequest({ chainId: '0x2105', nonce: '0x1', gas: '0x5208', maxFeePerGas: '0x2', maxPriorityFeePerGas: '0x1', to: UNKNOWN, value: '0x0', data })) });
    for (const decoded of [onBase(call('approve(address,uint256)', SODAX_AM, 2n ** 256n - 1n)), evm(UNKNOWN, call('approve(address,uint256)', `0x${'0'.repeat(40)}`, 2n ** 256n - 1n))]) {
      const el = render(decoded, ME);
      const red = el.querySelector('.danger-box')!;
      expect(shownText(red.querySelector('.risk-lead'))).toMatch(/^No limit\. /u);
      expect(shownText(red.querySelector('ul.risk-more li.cannot-explain'))).toBe(`Journear doesn’t know the program ${shortId(UNKNOWN)}. It could take your money or tokens.`);
      expect(idProblems(el)).toEqual([]);
    }
  });
});

// D1011 (simpler approvals, piece 2): no title and no line carries a word the program's author chose (a function's or
// a method's name). The name is in the details; the program is named, whole, in its row.
describe('D1011: titles without the program’s own words', () => {
  const title = (el: Element) => shownText(el.querySelector('h2.summary-headline'));
  const fold = (el: Element) => el.querySelector('details')?.textContent ?? '';
  const nearTx = (calls: readonly [string, object, bigint?][], receiver = 'evil.testnet') =>
    render(decodeApprovalRequest({ kind: 'near_tx', chain: 'near', address: NEAR_USER, context: { nearNetwork: 'testnet' }, bytes: nearTxBytes(calls.map(([m, a, deposit]) => functionCall(m, a, 30_000_000_000_000n, deposit ?? 0n)), { receiver }) }), NEAR_USER);
  /** The row with the program whole: once, above the fold, right after the red box (where the title's row was). */
  const programRow = (el: HTMLElement) => {
    const rows = [...el.querySelectorAll('dl.id-rows')];
    expect(rows).toHaveLength(1);
    expect(rows[0]!.closest('details')).toBeNull();
    expect(rows[0]!.querySelector('dt')?.textContent).toBe('Program');
    expect(rows[0]!.querySelector('code.id-full')?.textContent?.replace(/\s/gu, '')).toBe(UNKNOWN);
    expect(el.querySelectorAll('code.id-full')).toHaveLength(1);
    const at = (n: Element) => [...el.children].findIndex((c) => c === n || c.contains(n));
    expect(at(rows[0]!)).toBeGreaterThan(at(el.querySelector('.danger-box')!));
    expect(at(rows[0]!)).toBeLessThan(at(el.querySelector('details')!));
  };

  it('a function Journear reads only by its name, on a program it doesn’t know: "Use an unknown program"; the name only in the details', () => {
    const el = render(evm(UNKNOWN, call('deposit()')), ME);
    expect(title(el)).toBe('Use an unknown program');
    // The red line an unknown call gets: nothing about the title, which claims nothing.
    const lead = el.querySelector('.danger-box .risk-lead.cannot-explain');
    expect(lead?.textContent).toBe(RED_LEAD);
    expect(lead?.querySelector('strong.risk-title')?.textContent).toBe('Journear can’t check what this does.');
    expect(spoken(lead)).toBe(RED_LEAD);
    programRow(el);
    expect(aboveFold(el)).not.toMatch(/deposit|The title is only/u);
    expect(fold(el)).toContain('Function deposit()');
    expect(el.querySelector('details')?.open).toBe(false);
    expect(el.dataset.explainable).toBe('false');
    expect(idProblems(el)).toEqual([]);
  });

  it('a function Journear doesn’t know: the same title and red line; why it can’t check, and the raw data, in the details', () => {
    const el = render(evm(UNKNOWN, '0xdeadbeef'), ME);
    expect(title(el)).toBe('Use an unknown program');
    expect(el.querySelector('.danger-box .risk-lead.cannot-explain')?.textContent).toBe(RED_LEAD);
    programRow(el);
    expect(aboveFold(el)).not.toContain('it asks for an action');
    expect(fold(el)).toContain('Why Journear can’t check it: it asks for an action Journear doesn’t know');
    expect(fold(el)).toContain('Unknown function 0xdeadbeef');
    expect(idProblems(el)).toEqual([]);
  });

  it('a program on Journear’s list asked for something Journear can’t read: named in the title as before, the plain red line', () => {
    const el = render(evm(USDC, '0xdeadbeef'), ME);
    expect(title(el)).toMatch(/^Use the program /u);
    expect(title(el)).not.toContain('unknown');
    expect(shownText(el.querySelector('.danger-box .risk-lead.cannot-explain'))).toBe(RED_LEAD);
  });

  it('a NEAR call: the program, never the method’s name, however it is worded; the name in the details', () => {
    for (const method of ['collect', 'claim_free_reward', 'safe_refund_to_you', 'withdraw']) {
      const el = nearTx([[method, {}]]);
      expect(title(el), method).toBe('Use evil.testnet');
      expect(aboveFold(el), method).not.toContain(method);
      expect(fold(el), method).toContain(`Calls${method} on evil.testnet`);
      expect(el.dataset.explainable, method).toBe('true');
    }
    // A name that may move value: the amber line, without the name.
    const amber = nearTx([['withdraw', {}]]);
    expect(shownText(amber.querySelector('.warning-box .risk-lead.may-move-tokens'))).toBe('This may move tokens or NEAR you keep with evil.testnet. Approve only if you expected this from Partner App.');
    // Arguments Journear can't read as the standard's: red as before; its title names no method.
    const odd = nearTx([['ft_transfer', { receiver_id: 'carol.testnet', amount: 5 }, 1n]]);
    expect(title(odd)).toBe('Use evil.testnet in a non-standard way');
    expect(odd.querySelector('.danger-box .risk-lead.cannot-explain')).not.toBeNull();
  });

  it('merged plain calls lose no red line: a function call never has a per-step red bullet, and the red lines it does have stay', () => {
    // The page drops a red per-step bullet when its step's line is in view. Only control changes have one.
    for (const receiver of ['evil.testnet', NEAR_USER]) {
      for (const method of ['a', 'withdraw', 'ft_transfer']) expect(nearControlWarnings({ type: 'functionCall', methodName: method, args: new TextEncoder().encode('{}'), gas: 30_000_000_000_000n, deposit: 1n }, receiver, NEAR_USER), `${method} on ${receiver}`).toEqual([]);
    }
    // Calls to a program on the user's own account: merged into one line, all shown, and the red line is still there.
    const own = nearTx([['a', {}], ['b', {}], ['c', {}]], NEAR_USER);
    expect([...own.querySelectorAll('p.summary-line')].map(shownText)).toEqual(['Use your account, 3 times']);
    expect(own.querySelector('.danger-box')?.textContent).toContain('Uses a program on your own account (3 times)');
    // With a control change beside them: the banner stays, and the change is said in its own line (its bullet would
    // only repeat that line, which is why the page drops it); the calls' red bullet stays.
    const withKey = render(decodeApprovalRequest({ kind: 'near_tx', chain: 'near', address: NEAR_USER, context: { nearNetwork: 'testnet' }, bytes: nearTxBytes([functionCall('a', {}, 30_000_000_000_000n, 0n), functionCall('b', {}, 30_000_000_000_000n, 0n), deployContract(Uint8Array.of(0, 1, 2))], { receiver: NEAR_USER }) }), NEAR_USER);
    expect(withKey.querySelector('p.takeover.banner')).not.toBeNull();
    const lines = [...withKey.querySelectorAll('p.summary-line')].map(shownText);
    expect(lines).toHaveLength(2);
    expect(lines).toContain('Use your account, 2 times');
    expect(lines.find((l) => l !== 'Use your account, 2 times')).toMatch(/program/u);
    expect(withKey.querySelector('.danger-box')?.textContent).toContain('Uses a program on your own account');
  });

  it('a Stellar program call (the follow-up): "Use an unknown program", the program whole in its row, the function only in the details', () => {
    const args = [addr(USER)];
    const el = render(decodeApprovalRequest({ kind: 'stellar_tx', chain: 'stellar', address: USER, context: { networkPassphrase: PASSPHRASE }, bytes: txBytes([invokeOp(SOROBAN_UNKNOWN, 'claim_free_reward', args, [sourceAuth(invocation(SOROBAN_UNKNOWN, 'claim_free_reward', args))])]) }), USER);
    expect(title(el)).toBe('Use an unknown program');
    expect(el.querySelector('.danger-box .risk-lead.cannot-explain')?.textContent).toBe(RED_LEAD);
    const rows = [...el.querySelectorAll('dl.id-rows')].filter((r) => r.closest('details') === null);
    expect(rows.map((r) => r.querySelector('dt')?.textContent)).toEqual(['Program']);
    expect(rows[0]!.querySelector('code.id-full')?.textContent?.replace(/\s/gu, '')).toBe(SOROBAN_UNKNOWN);
    expect(aboveFold(el)).not.toContain('claim_free_reward');
    expect(fold(el)).toContain('claim_free_reward');
    expect(el.querySelector('details')?.open).toBe(false);
    expect(el.dataset.explainable).toBe('false');
    expect(idProblems(el)).toEqual([]);
  });

  it('several NEAR calls to one program: one line with their count, whatever their names; each name in the details', () => {
    const el = nearTx([['claim_free_reward', {}], ['safe_refund_to_you', {}, 10n ** 24n], ['claim_free_reward', {}]]);
    expect(title(el)).toBe('Do 3 things with evil.testnet at once');
    expect([...el.querySelectorAll('p.summary-line')].map(shownText)).toEqual(['Use evil.testnet, 3 times (attaching 1 NEAR in total)']);
    expect(aboveFold(el)).not.toMatch(/claim_free_reward|safe_refund_to_you/u);
    expect(fold(el)).toContain('Callsclaim_free_reward on evil.testnet');
    expect(fold(el)).toContain('Callssafe_refund_to_you on evil.testnet');
  });
});
