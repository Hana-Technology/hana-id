// @vitest-environment happy-dom
// D1078 (simpler approvals piece 6, piece C): Journear's reviewed program calls in the approval window, behind the
// build's switch (`HanaEnv.reviewedPrograms`, manifest `approvalWindow.reviewedPrograms`, off in every env). Through the
// real approval page, with the SDK's own Sodax requests (packages/core/test/fixtures/sodax-sdk-requests.json):
// - the window's list is core's own, all four entries unsigned: with the switch on, every window is today's;
// - with a signed list (this test's module mock of reviewed-list.ts, the window's one source), the swap's and the
//   bridge's card (title, rows, no red), W7 and W8 red, the demo banner's two lines moved into the card, and the
//   buttons of piece 3 following the card;
// - the switch off: the same page whatever the list says.
import { newRequestId } from '@hana-id/core';
import { REVIEWED_PROGRAMS, type ProgramReview, type ReviewedProgramCall } from '@hana-id/core/decode';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApprovalSubject } from '@hana-id/core';
import { MAINNET_DEMO_BANNER, startApprovePage } from '../../src/auth/approve-page.ts';
import type { HanaEnv } from '../../src/hana-env.ts';
import { ENV, FakeWindow, type RemoteWindow, asWindow, pageText, remoteWindow, resetDom } from './helpers.ts';
import { EVM_USER, NOW, WALLETS, baseDepositTo, baseSwapWith, bridgeFixture, evmSubject, subjectOf, swapFixture } from '../../../core/test/sodax-subjects.ts';
import { OTHER, USER } from '../../../core/test/stellar-fixtures.ts';

const list = vi.hoisted(() => ({ current: null as readonly unknown[] | null }));
vi.mock('../../src/auth/reviewed-list.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/auth/reviewed-list.ts')>();
  return {
    get WINDOW_REVIEWED_PROGRAMS() {
      return list.current ?? real.WINDOW_REVIEWED_PROGRAMS;
    },
  };
});

const TEST_REVIEW: ProgramReview = { reviewer: 'Ting Tze Chuen', second: 'Mark Jones', date: '2026-12-15', note: 'docs/program-reviews/sodax/2026-12-15-test-only.md', noteSha256: '0'.repeat(64), decision: 'D1' };
const SIGNED: readonly ReviewedProgramCall[] = REVIEWED_PROGRAMS.map((e) => ({ ...e, review: TEST_REVIEW, waitsOn: [] }));
/** One id for every request, so two windows of the same request compare as text. */
const ID = newRequestId();
const ON: HanaEnv = Object.freeze({ ...ENV, reviewedPrograms: true as const });
const RED_FIRST: HanaEnv = Object.freeze({ ...ON, rejectMainOnRed: true as const });

let win: FakeWindow;
let vault: RemoteWindow;
let page: ReturnType<typeof startApprovePage>;

function start(env: HanaEnv): void {
  page?.stop();
  resetDom();
  win = new FakeWindow('/approve');
  vault = remoteWindow();
  win.opener = asWindow(vault);
  page = startApprovePage({ win, env, isGesture: () => true, now: () => NOW, fetch: async () => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x0' }), { status: 200 }) });
  win.dispatch('focus');
}

const request = (s: ApprovalSubject, over: Record<string, unknown> = {}) => ({
  v: 1,
  t: 'hana:approve-request',
  id: ID,
  appName: 'Sodax Sample',
  parentOrigin: 'https://partner.example',
  kind: s.kind,
  chain: s.chain,
  address: s.address,
  bytes: s.bytes,
  context: s.context,
  position: 1,
  queued: 1,
  ...(over.ownAddresses === null ? {} : { ownAddresses: { ...WALLETS } }),
  ...Object.fromEntries(Object.entries(over).filter(([k]) => k !== 'ownAddresses' || over.ownAddresses !== null)),
});
const send = (m: unknown) => win.message(m, ENV.vaultOrigin, vault);
/** The window's whole page for a request, in an env, with a list. */
function shown(env: HanaEnv, s: ApprovalSubject, over: Record<string, unknown> = {}, l: readonly ReviewedProgramCall[] | null = null): string {
  list.current = l;
  start(env);
  send(request(s, over));
  expect(page.state, 'the request is shown').toBe('request');
  return document.body.innerHTML;
}
const title = () => document.querySelector('h2.summary-headline')?.textContent;
const redBox = () => document.querySelector('.risk.danger, .danger.risk-box, [class*="risk"][class*="danger"]');
const view = () => document.querySelector('.request');

beforeEach(() => {
  resetDom();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  page?.stop();
  list.current = null;
  vi.useRealTimers();
});

const BASE_SWAP = subjectOf(swapFixture('Base USDC → Stellar XLM'));
const STELLAR_SWAP = subjectOf(swapFixture('Stellar XLM → Base USDC'));
const BASE_BRIDGE = subjectOf(bridgeFixture('Base USDC → Stellar USDC'));
const STELLAR_BRIDGE = subjectOf(bridgeFixture('Stellar USDC → Base USDC'));
const FOUR = [
  ['the Base swap', BASE_SWAP],
  ['the Stellar swap', STELLAR_SWAP],
  ['the Base bridge', BASE_BRIDGE],
  ['the Stellar bridge', STELLAR_BRIDGE],
] as const;

describe('the window’s list is core’s own, unsigned', () => {
  it('is REVIEWED_PROGRAMS itself', async () => {
    const real = await vi.importActual<typeof import('../../src/auth/reviewed-list.ts')>('../../src/auth/reviewed-list.ts');
    expect(real.WINDOW_REVIEWED_PROGRAMS).toBe(REVIEWED_PROGRAMS);
  });

  it.each(FOUR)('%s: the switch on changes nothing while every entry is unsigned', (_n, s) => {
    expect(shown(ON, s)).toBe(shown(ENV, s));
    expect(title()).not.toBe('Swap on Sodax');
  });

  it.each(FOUR)('%s: the switch off changes nothing whatever the list says', (_n, s) => {
    expect(shown(ENV, s, {}, SIGNED)).toBe(shown(ENV, s));
  });
});

describe('with the entries signed (a test list) and the switch on', () => {
  it('the Base swap: "Swap on Sodax", what leaves to Sodax Asset Manager, what arrives on Stellar at the user’s own account, no red', () => {
    shown(ON, BASE_SWAP, {}, SIGNED);
    expect(title()).toBe('Swap on Sodax');
    const text = pageText();
    expect(document.querySelector('.moves')?.getAttribute('aria-label')).toBe('What changes');
    expect(text).toContain('You send');
    expect(text).toContain('−1');
    expect(text).toContain('Real USDC, checked by Journear');
    expect(text).toContain('Program');
    expect(text).toContain('Sodax Asset Manager');
    expect(text).toContain('You get');
    expect(text).toContain('at least');
    expect(text).toContain('On Stellar');
    expect(text).toContain('Your account');
    expect(document.querySelector('.moves .group.in .own-elsewhere')?.textContent?.replace(/\s+/gu, '')).toContain(USER);
    expect(text).not.toContain('Journear can’t check what this does');
    expect(view()?.getAttribute('data-reviewed')).toBe('true');
    expect(view()?.getAttribute('data-explainable')).toBe('true');
  });

  it('the Stellar swap delivers on Base to the user’s EVM account', () => {
    shown(ON, STELLAR_SWAP, {}, SIGNED);
    expect(title()).toBe('Swap on Sodax');
    expect(pageText()).toContain('On Base');
    expect(document.querySelector('.moves .group.in .own-elsewhere')?.textContent?.replace(/\s+/gu, '')).toContain(EVM_USER);
  });

  it.each([
    [BASE_BRIDGE, 'Move USDC to Stellar', 'On Stellar'],
    [STELLAR_BRIDGE, 'Move USDC to Base', 'On Base'],
  ] as const)('the bridge: "%s" exactly, no "at least"', (s, t, on) => {
    shown(ON, s, {}, SIGNED);
    expect(title()).toBe(t);
    expect(pageText()).toContain(on);
    expect(pageText()).not.toContain('at least');
    expect(pageText()).not.toContain('Journear can’t check what this does');
  });

  it('the details hold the hub wallet, the intent id and the deadline (folded)', () => {
    shown(ON, BASE_SWAP, {}, SIGNED);
    const facts = document.querySelector('details .reviewed-call-facts');
    expect(facts?.textContent).toContain('Your Sodax hub wallet');
    expect(facts?.textContent).toContain('Intent ID');
    expect(facts?.textContent).toContain('Deadline');
  });

  it('with piece 3 on: the card is plain (Approve first); W8 turns the buttons', () => {
    shown(RED_FIRST, BASE_SWAP, {}, SIGNED);
    expect(view()?.getAttribute('data-red')).toBe('false');
    expect(pageText()).not.toContain('Approve anyway');
    shown(RED_FIRST, evmSubject(baseDepositTo(swapFixture('Base USDC → Stellar XLM'), '0xe72338645575223efA8c6063246e07D952F2514C')), {}, SIGNED);
    expect(view()?.getAttribute('data-red')).toBe('true');
    expect(pageText()).toContain('Approve anyway');
  });

  it('without the vault’s ownAddresses: no card, today’s window', () => {
    const without = { ownAddresses: null };
    expect(shown(ON, BASE_SWAP, without, SIGNED)).toBe(shown(ENV, BASE_SWAP, without));
  });

  it('W8: the receiver isn’t the user’s: "This pays someone else, not you." with the receiver, and no card', () => {
    shown(ON, BASE_SWAP, { ownAddresses: { evm: EVM_USER, stellar: OTHER } }, SIGNED);
    const text = pageText();
    expect(text).toContain('This pays someone else, not you.');
    expect(text.replace(/\s+/gu, '')).toContain(USER);
    expect(text).not.toContain('Journear can’t check what this does');
    expect(document.querySelector('.moves')).toBeNull();
    expect(redBox()).not.toBeNull();
  });

  it('W7: what it pays out arrives on a chain Journear has no reading for: "Journear can’t check who gets paid."', () => {
    const s = evmSubject(baseSwapWith(swapFixture('Base USDC → Stellar XLM'), (i) => ({ ...i, dstChain: 23n, dstAddress: EVM_USER.toLowerCase() as `0x${string}` })));
    shown(ON, s, {}, SIGNED);
    expect(pageText()).toContain('Journear can’t check who gets paid.');
    expect(document.querySelector('.moves')).toBeNull();
  });

  it('the same payload on another network: today’s window (the entry is keyed to Base)', () => {
    const op = subjectOf(swapFixture('Base USDC → Stellar XLM'), { chainId: 10 });
    expect(shown(ON, op, {}, SIGNED)).toBe(shown(ENV, op));
    const testnet = subjectOf(swapFixture('Stellar XLM → Base USDC'), { passphrase: 'Test SDF Network ; September 2015' });
    expect(shown(ON, testnet, {}, SIGNED)).toBe(shown(ENV, testnet));
  });
});

describe('the mainnet demo’s banner (D1078: its two lines move into the card)', () => {
  const demo = { testApp: true, mainnetDemo: true };

  it('keeps its warning and drops "Swaps on Sodax. Receiver on …" and "Minimum you receive: …" when the card shows them', () => {
    shown(ON, BASE_SWAP, demo, SIGNED);
    expect(pageText()).toContain(MAINNET_DEMO_BANNER);
    expect(document.querySelector('.demo-swap')).toBeNull();
    expect(document.querySelector('.demo-swap-minimum')).toBeNull();
    expect(title()).toBe('Swap on Sodax');
  });

  it('keeps them when there is no card: the switch off, or the entries unsigned', () => {
    shown(ENV, BASE_SWAP, demo, SIGNED);
    expect(document.querySelector('.demo-swap')).not.toBeNull();
    expect(document.querySelector('.demo-swap-minimum')).not.toBeNull();
    shown(ON, BASE_SWAP, demo);
    expect(document.querySelector('.demo-swap')).not.toBeNull();
  });

  it('drops the bridge’s line the same way', () => {
    shown(ON, BASE_BRIDGE, demo, SIGNED);
    expect(document.querySelector('.demo-bridge')).toBeNull();
    shown(ENV, BASE_BRIDGE, demo, SIGNED);
    expect(document.querySelector('.demo-bridge')).not.toBeNull();
  });
});

