// @vitest-environment happy-dom
// D1078 (simpler approvals piece 6, piece C): Journear's reviewed program calls in the approval window, behind the
// build's switch (`HanaEnv.reviewedPrograms`, manifest `approvalWindow.reviewedPrograms`, off in every env). Through the
// real approval page, with the SDK's own Sodax requests (packages/core/test/fixtures/sodax-sdk-requests.json):
// - the window's list is core's own, all four entries unsigned: with the switch on, every window is today's;
// - with a signed list (this test's module mock of reviewed-list.ts, the window's one source), the swap's and the
//   bridge's card (title, rows, no red), W7 and W8 red where the bytes alone prove them, a receiver that isn't the
//   user's as the vault sends it (no ownAddresses: today's red), the demo banner's two lines moved into the card,
//   and the buttons of piece 3 following the card;
// - the switch off: the same page whatever the list says;
// - the shipped reviewed-list.ts is exactly core's list and notes, and no package source reaches the e2e fixture.
import { newRequestId } from '@hana-id/core';
import { PROGRAM_REVIEW_NOTES, REVIEWED_PROGRAMS, type ReviewedProgramCall, SODAX_FEE_READING, reviewNotePath } from '@hana-id/core/decode';
import { readFileSync, readdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApprovalSubject } from '@hana-id/core';
import { MAINNET_DEMO_BANNER, startApprovePage } from '../../src/auth/approve-page.ts';
import type { HanaEnv } from '../../src/hana-env.ts';
import { ENV, FakeWindow, type RemoteWindow, asWindow, pageText, remoteWindow, resetDom } from './helpers.ts';
import { EVM_USER, FIXTURE_FEE_RECEIVER, NOW, WALLETS, baseDepositTo, baseSwapWith, bridgeFixture, evmSubject, feeEntry, subjectOf, swapFixture } from '../../../core/test/sodax-subjects.ts';
import { OTHER, USER } from '../../../core/test/stellar-fixtures.ts';

const list = vi.hoisted(() => ({ current: null as readonly unknown[] | null, notes: null as Readonly<Record<string, string>> | null }));
vi.mock('../../src/auth/reviewed-list.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/auth/reviewed-list.ts')>();
  return {
    get WINDOW_REVIEWED_PROGRAMS() {
      return list.current ?? real.WINDOW_REVIEWED_PROGRAMS;
    },
    get WINDOW_REVIEW_NOTES() {
      return list.notes ?? real.WINDOW_REVIEW_NOTES;
    },
  };
});

const TEST_DATE = '2026-12-15';
const TEST_HASH = 'ab'.repeat(32);
/** Every entry with a test-only record of itself, and the test notes table holding each record's note. */
const SIGNED: readonly ReviewedProgramCall[] = REVIEWED_PROGRAMS.map((e) => ({ ...e, waitsOn: [], review: { signer: 'Ting Tze Chuen', date: TEST_DATE, note: reviewNotePath(e, TEST_DATE), noteSha256: TEST_HASH, decision: 'D1', entry: e.id, program: e.program, code: e.code } }));
const TEST_NOTES: Readonly<Record<string, string>> = Object.fromEntries(SIGNED.map((e) => [e.review!.note, TEST_HASH]));
/** The same, the swap entries' reviews also covering the partner fee (piece D): what the "Fee" row needs. */
const SIGNED_FEES: readonly ReviewedProgramCall[] = SIGNED.map((e) => ({ ...e, review: { ...e.review!, fees: { implementation: SODAX_FEE_READING.implementation, implementationCodeHash: SODAX_FEE_READING.implementationCodeHash } } }));
/** One id for every request, so two windows of the same request compare as text. */
const ID = newRequestId();
const ON: HanaEnv = Object.freeze({ ...ENV, reviewedPrograms: true as const });
const RED_FIRST: HanaEnv = Object.freeze({ ...ON, rejectMainOnRed: true as const });

let win: FakeWindow;
let vault: RemoteWindow;
let page: ReturnType<typeof startApprovePage>;
/** The window's clock, when a test gives one; NOW otherwise. */
let clock: (() => number) | null = null;

function start(env: HanaEnv): void {
  page?.stop();
  resetDom();
  win = new FakeWindow('/approve');
  vault = remoteWindow();
  win.opener = asWindow(vault);
  page = startApprovePage({ win, env, isGesture: () => true, now: clock ?? (() => NOW), fetch: async () => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x0' }), { status: 200 }) });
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
  list.notes = l === null ? null : TEST_NOTES;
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
  clock = null;
  list.current = null;
  list.notes = null;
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

  it('a receiver that isn’t the user’s, as the vault sends it (no ownAddresses): today’s red window, no card', () => {
    // The vault sends ownAddresses only when the receiver is the user's own (core sodax-own-addresses.ts).
    expect(shown(ON, BASE_SWAP, { ownAddresses: null }, SIGNED)).toBe(shown(ENV, BASE_SWAP, { ownAddresses: null }));
    expect(pageText()).toContain('Journear can’t check what this does');
    expect(pageText()).not.toContain('This pays someone else, not you.');
  });

  it('W8 for a receiver, only if ownAddresses came with it (the vault never sends them so): "This pays someone else, not you." with the receiver', () => {
    shown(ON, BASE_SWAP, { ownAddresses: { evm: EVM_USER, stellar: OTHER } }, SIGNED);
    const text = pageText();
    expect(text).toContain('This pays someone else, not you.');
    expect(text.replace(/\s+/gu, '')).toContain(USER);
    expect(text).not.toContain('Journear can’t check what this does');
    expect(document.querySelector('.moves')).toBeNull();
    expect(redBox()).not.toBeNull();
  });

  it('W8 for another hub wallet comes from the bytes alone: it shows as the vault sends it (no ownAddresses)', () => {
    shown(ON, evmSubject(baseDepositTo(swapFixture('Base USDC → Stellar XLM'), '0xe72338645575223efA8c6063246e07D952F2514C')), { ownAddresses: null }, SIGNED);
    expect(pageText()).toContain('This pays someone else, not you.');
    expect(document.querySelector('.moves')).toBeNull();
  });

  // Relay 146 is Sonic, the hub: no Sodax network of Journear's (23, once a chain nobody listed, is Arbitrum's since piece F2).
  it('W7: what it pays out arrives on a chain Journear has no reading for: "Journear can’t check who gets paid." (from the bytes alone)', () => {
    const s = evmSubject(baseSwapWith(swapFixture('Base USDC → Stellar XLM'), (i) => ({ ...i, dstChain: 146n, dstAddress: EVM_USER.toLowerCase() as `0x${string}` })));
    shown(ON, s, { ownAddresses: null }, SIGNED);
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

describe('piece D: the partner fee’s "Fee" row (D1089)', () => {
  const FEE_SWAP = subjectOf(swapFixture('Base USDC → Stellar XLM', 'percentage'));
  const STELLAR_FEE_SWAP = subjectOf(swapFixture('Stellar XLM → Base USDC', 'amount'));
  /** The Base fee swap with its fee at `fee` of its 1 USDC, the input the rest. */
  const feeOf = (fee: bigint) => evmSubject(baseSwapWith(swapFixture('Base USDC → Stellar XLM', 'percentage'), (i) => ({ ...i, inputAmount: 1_000_000n - fee, data: feeEntry(fee, FIXTURE_FEE_RECEIVER) })));
  const feeGroup = () => document.querySelector('.moves .group.fee');
  const amber = () => document.querySelector('.risk.warning, .warning.risk-box, [class*="risk"][class*="warning"]');

  it('as built (unsigned), or signed without a review of the fee: today’s red window', () => {
    expect(shown(ON, FEE_SWAP)).toBe(shown(ENV, FEE_SWAP));
    expect(shown(ON, FEE_SWAP, {}, SIGNED)).toBe(shown(ENV, FEE_SWAP));
    expect(pageText()).toContain('Journear can’t check what this does');
    expect(feeGroup()).toBeNull();
  });

  it('the switch off: today’s window whatever the list says', () => {
    expect(shown(ENV, FEE_SWAP, {}, SIGNED_FEES)).toBe(shown(ENV, FEE_SWAP));
  });

  it('with the fee reviewed: the card with a "Fee" group after "You get": the amount, "Part of the 1 USDC", and the receiver whole', () => {
    shown(ON, FEE_SWAP, {}, SIGNED_FEES);
    expect(title()).toBe('Swap on Sodax');
    const groups = [...document.querySelectorAll('.moves .group')].map((g) => g.querySelector('.group-title')?.textContent);
    expect(groups).toEqual(['You send', 'You get', 'Fee']);
    const fee = feeGroup()!;
    expect(fee.querySelector('.amt-main')?.textContent).toBe('0.01');
    expect(fee.querySelector('.move-sub')?.textContent).toBe('Part of the 1 USDC');
    expect(fee.querySelector('.name')?.textContent).toBe('USDC');
    expect(fee.querySelector('.move-who')?.textContent).toContain('To');
    expect(fee.querySelector('.move-who')?.textContent?.replace(/\s+/gu, '')).toContain(FIXTURE_FEE_RECEIVER);
    expect(fee.querySelector('.move')?.getAttribute('aria-label')).toMatch(/^Fee 0\.01 USDC, to /u);
    // No sign on the fee: it is inside the "−1" above, not on top of it.
    expect(fee.querySelector('.amt-main')?.textContent).not.toMatch(/^[−+]/u);
    expect(pageText()).not.toContain('Journear can’t check what this does');
    expect(pageText()).not.toContain('The fee is');
    expect(amber()).toBeNull();
    expect(view()?.getAttribute('data-explainable')).toBe('true');
  });

  it('the Stellar swap’s fee in XLM, to its receiver on Sodax’s hub', () => {
    shown(ON, STELLAR_FEE_SWAP, {}, SIGNED_FEES);
    const fee = feeGroup()!;
    expect(fee.querySelector('.amt-main')?.textContent).toBe('0.0001');
    expect(fee.querySelector('.move-sub')?.textContent).toBe('Part of the 1 XLM');
  });

  it('W9, amber, above 1% of what is sent: "The fee is 12% of what you send." with the card; piece 3’s buttons stay Approve-first', () => {
    shown(RED_FIRST, feeOf(120_000n), {}, SIGNED_FEES);
    expect(pageText()).toContain('The fee is 12% of what you send.');
    expect(amber()).not.toBeNull();
    expect(redBox()).toBeNull();
    expect(feeGroup()).not.toBeNull();
    expect(view()?.getAttribute('data-red')).toBe('false');
    expect(pageText()).not.toContain('Approve anyway');
    shown(ON, feeOf(10_000n), {}, SIGNED_FEES);
    expect(pageText()).not.toContain('The fee is');
  });

  it('a fee receiver that is the user’s own address is still shown whole, never "Your account"', () => {
    const s = evmSubject(baseSwapWith(swapFixture('Base USDC → Stellar XLM', 'percentage'), (i) => ({ ...i, data: feeEntry(10_000n, EVM_USER) })));
    shown(ON, s, {}, SIGNED_FEES);
    const who = feeGroup()!.querySelector('.move-who')!;
    expect(who.textContent?.replace(/\s+/gu, '')).toContain(EVM_USER);
    expect(who.textContent).not.toContain('Your account');
  });

  it('a fee receiver equal to the program above (Base’s Sodax Asset Manager) is still whole, never "(written out above)"', () => {
    const program = REVIEWED_PROGRAMS.find((e) => e.id === 'sodax-base-swap')!.program;
    const s = evmSubject(baseSwapWith(swapFixture('Base USDC → Stellar XLM', 'percentage'), (i) => ({ ...i, data: feeEntry(10_000n, program) })));
    shown(ON, s, {}, SIGNED_FEES);
    expect(title()).toBe('Swap on Sodax');
    // The program's row names it and writes it whole; the fee's row writes it whole again, with no short form.
    expect(document.querySelector('.moves .group.out .program-named')?.textContent).toContain('Sodax Asset Manager');
    const who = feeGroup()!.querySelector('.move-who')!;
    expect(who.textContent?.replace(/\s+/gu, '').toLowerCase()).toContain(program.toLowerCase());
    expect(who.textContent).not.toContain('written out above');
    expect(who.querySelector('.short-id')).toBeNull();
    expect(who.textContent).not.toContain('Sodax Asset Manager');
  });

  it('intent data that isn’t exactly one fee entry: today’s red window', () => {
    const s = evmSubject(baseSwapWith(swapFixture('Base USDC → Stellar XLM', 'percentage'), (i) => ({ ...i, data: `0x02${feeEntry(10_000n, FIXTURE_FEE_RECEIVER).slice(4)}` as `0x${string}` })));
    expect(shown(ON, s, {}, SIGNED_FEES)).toBe(shown(ENV, s));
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

  it('reads the clock once for the card and the view: the lines go only with the card, whenever the deadline comes', () => {
    // A clock a second later at every read, started at each second before the swap's deadline (the fixtures' NOW + 10
    // minutes): if the card check and the view read it apart, the deadline could come between them.
    const deadlineMs = NOW + 600_000;
    const seen = new Set<boolean>();
    for (let before = 1; before <= 40; before++) {
      let t = deadlineMs - before * 1000;
      clock = () => (t += 1000) - 1000;
      shown(ON, BASE_SWAP, demo, SIGNED);
      const card = title() === 'Swap on Sodax';
      seen.add(card);
      expect(document.querySelector('.demo-swap') === null, `${before} s before`).toBe(card);
    }
    expect([...seen].sort()).toEqual([false, true]);
  });

  it('drops the bridge’s line the same way', () => {
    shown(ON, BASE_BRIDGE, demo, SIGNED);
    expect(document.querySelector('.demo-bridge')).toBeNull();
    shown(ENV, BASE_BRIDGE, demo, SIGNED);
    expect(document.querySelector('.demo-bridge')).not.toBeNull();
  });
});


describe('the shipped list and the e2e fixture', () => {
  // happy-dom's import.meta.url isn't a file URL: the package's folder is vitest's working directory.
  const src = pathToFileURL(`${process.cwd()}/src/`);
  it('reviewed-list.ts re-exports core’s own list and notes, and nothing else', async () => {
    const real = await vi.importActual<typeof import('../../src/auth/reviewed-list.ts')>('../../src/auth/reviewed-list.ts');
    expect(real.WINDOW_REVIEWED_PROGRAMS).toBe(REVIEWED_PROGRAMS);
    expect(real.WINDOW_REVIEW_NOTES).toBe(PROGRAM_REVIEW_NOTES);
    const code = readFileSync(new URL('auth/reviewed-list.ts', src), 'utf8')
      .split('\n')
      .filter((l) => l.trim() !== '' && !l.startsWith('//'));
    expect(code).toEqual([
      "import { PROGRAM_REVIEW_NOTES, REVIEWED_PROGRAMS, type ReviewedProgramCall } from '@hana-id/core/decode';",
      'export const WINDOW_REVIEWED_PROGRAMS: readonly ReviewedProgramCall[] = REVIEWED_PROGRAMS;',
      'export const WINDOW_REVIEW_NOTES: Readonly<Record<string, string>> = PROGRAM_REVIEW_NOTES;',
    ]);
  });

  it('no source of @hana-id/web or @hana-id/core imports the e2e suite (its signed fixture can’t reach a deployed build)', () => {
    const files = (dir: URL): URL[] => readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? files(new URL(`${d.name}/`, dir)) : /\.(ts|tsx|mjs|js)$/u.test(d.name) ? [new URL(d.name, dir)] : []));
    for (const root of [src, pathToFileURL(`${process.cwd()}/../core/src/`)]) {
      for (const f of files(root)) expect(readFileSync(f, 'utf8'), f.pathname).not.toMatch(/from\s+['"][^'"]*(apps\/e2e|reviewed-calls-fixture)/u);
    }
  });
});
