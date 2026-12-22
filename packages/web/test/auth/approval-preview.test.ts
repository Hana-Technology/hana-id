// @vitest-environment happy-dom
// D976 phase 2: the EVM transaction preview on the approval window, behind the manifest's `evm.preview` switch (off by
// default). With the switch off nothing changes: no slot, no request to any provider, the same CSP. With it on: the
// slot's states (loading, the card, the quiet line), the 8 s limit, the Approve guard restarted when the slot gains
// something to read, Approve's re-check (decision 5), and the safety rules of the design (R1 additive only, R2 never
// softer, R3 estimate and exact never mixed, R8 the digest untouched, R12 bounded and private), each over a scripted
// source or a recording fetch. Nothing here touches a network. D976 phase 3: "You allow" rows (permissions the run gives),
// the red "more_allowed" line, and the re-check's rule for them.
import { type ApprovalDigestInput, approvalDigest, evmTxSigningPayload, KNOWN_TOKENS, type KnownTokenList, newRequestId, parseEvmTxRequest, utf8 } from '@hana-id/core';
import { type ApprovalSummary, type DecodedApproval, decodeApprovalRequest, parseFunctionSignature, summarizeApproval } from '@hana-id/core/decode';
import { MAINNET_DEMO_BALANCE_ORIGINS } from '@hana-id/core/demo-config';
import { type CountChange, type ItemChange, type PermissionChange, type PreviewRun, type PreviewSource, previewView } from '@hana-id/core/evm-preview';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GUARD_DELAY_MS } from '../../src/auth/approve-guard.ts';
import { startApprovePage } from '../../src/auth/approve-page.ts';
import { dom } from '../../src/auth/dom.ts';
import { authPageMetaCsp, connectSources, demoBalanceBuild, previewOrigins } from '../../src/auth/pages.ts';
import { renderApproval } from '../../src/auth/render-approval.ts';
import { FOLD_VARIANT, PREVIEW_TEXT, previewSlot, splitInflows, splitPermissions } from '../../src/auth/preview/render-preview.ts';
import { PREVIEW_TIMEOUT_MS, RECHECK_AFTER_MS, RECHECK_TIMEOUT_MS, recheckVerdict, windowPreview, windowPreviewSource } from '../../src/auth/preview/window-preview.ts';
import type { HanaEnv } from '../../src/hana-env.ts';
import { ENV, FakeWindow, PARTNER, type RemoteWindow, asWindow, flush, pageText, remoteWindow, resetDom } from './helpers.ts';
import { jargonWatch } from './plain-words.ts';

const ME = '0x2c7536E3605D9C16a7a3D7b1898e529396a65c23';
const UNKNOWN = '0x3fC91A3afd70395Cd496C647d5a6CC9D4B2b7FAD';
const OTHER = '0x4444444444444444444444444444444444444444';
const SPENDER = '0x3333333333333333333333333333333333333333';
const UNLISTED_TOKEN = '0x7a3b000000000000000000000000000000000001';
/** Circle's USDC on Base Sepolia (core known-tokens.ts). */
const USDC = '0x036cbd53842c5426634e7929541ec2318f3dcf7e';
const RPC_A = 'https://preview-a.example';
const RPC_B = 'https://preview-b.example.net';
const PREVIEW_ENV: HanaEnv = Object.freeze({ ...ENV, evmPreview: Object.freeze({ '84532': Object.freeze({ rpc: RPC_A, rpcFallback: RPC_B }), '11155111': Object.freeze({ rpc: `${RPC_A}/sepolia`, rpcFallback: `${RPC_B}/sepolia` }) }) });
const T0 = 1_800_000_000_000;

const word = (v: bigint | string) => (typeof v === 'string' ? v.slice(2).toLowerCase().padStart(64, '0') : v.toString(16).padStart(64, '0'));
const call = (sig: string, ...args: (bigint | string)[]) => `${parseFunctionSignature(sig).selector}${args.map(word).join('')}`;
const txOf = (over: Record<string, string> = {}, chainId = 84532) => ({ chainId: `0x${chainId.toString(16)}`, nonce: '0x1', gas: '0x30d40', maxFeePerGas: '0x3b9aca00', maxPriorityFeePerGas: '0x1', to: UNKNOWN, value: '0x0', data: '0xdeadbeef', ...over });
const bytesOf = (over: Record<string, string> = {}, chainId = 84532) => evmTxSigningPayload(parseEvmTxRequest(txOf(over, chainId)));
const decode = (over: Record<string, string> = {}, chainId = 84532): DecodedApproval => decodeApprovalRequest({ kind: 'evm_tx', chain: 'evm', address: ME, context: { chainId }, bytes: bytesOf(over, chainId) });

type Req = Record<string, unknown> & { id: string };
const evmRequest = (over: Record<string, string> = {}, chainId = 84532, extra: Record<string, unknown> = {}): Req => ({
  v: 1,
  t: 'hana:approve-request',
  id: newRequestId(),
  appName: 'SwapDemo',
  parentOrigin: PARTNER,
  kind: 'evm_tx',
  chain: 'evm',
  address: ME,
  bytes: bytesOf(over, chainId),
  context: { chainId },
  position: 1,
  queued: 1,
  ...extra,
});

// ---- scripted runs ----
const FEE = 42_000_000_000_000n;
const ok = (deltas: [string, bigint][], kind: 'ok' | 'partial' = 'ok', permissions: PermissionChange[] = [], items: ItemChange[] = [], counts: CountChange[] = []): PreviewRun => ({
  kind,
  permissions,
  items,
  counts,
  baseBlock: 1000n,
  gasUsed: 42_000n,
  feePaidWei: FEE,
  deltas: [
    // The coin: its change plus the fee the run charged (the view takes the fee off).
    { asset: { kind: 'native' }, before: 10n ** 18n, after: 10n ** 18n - FEE + (deltas.find(([a]) => a === 'native')?.[1] ?? 0n) },
    ...deltas.filter(([a]) => a !== 'native').map(([token, change]) => ({ asset: { kind: 'erc20' as const, token }, before: 10n ** 12n, after: 10n ** 12n + change })),
  ],
});
/** The most rows a run gives: the two listed tokens leaving, the coin leaving, and 18 unlisted tokens arriving (20 tokens). */
const MAX_ROWS = ok([
  ['native', -(10n ** 16n)],
  [USDC, -1_000_000n],
  ['0x808456652fdb597867f38412077a9182bf77359f', -2_000_000n],
  ...Array.from({ length: 18 }, (_, i): [string, bigint] => [`0x7a3c${(i + 1).toString(16).padStart(36, '0')}`, BigInt(i + 3)]),
]);
/** Window A of the design: 25 USDC out, 1,234,500,000 units of an unlisted token in. */
const SWAP = ok([
  [USDC, -25_000_000n],
  [UNLISTED_TOKEN, 1_234_500_000n],
]);
const NOTHING = ok([]);
// ---- D976 phase 3: permissions the run reads (the engine's ids are lowercase) ----
const MAX = 2n ** 256n - 1n;
const MAX160 = 2n ** 160n - 1n;
const COLLECTION = '0x5555555555555555555555555555555555555555';
const SPENDER_LC = SPENDER.toLowerCase();
const allowUsdc = (after: bigint, before = 0n): PermissionChange => ({ kind: 'erc20_allowance', token: USDC, spender: SPENDER_LC, before, after });
const PERMIT2_UNLISTED: PermissionChange = { kind: 'permit2_allowance', token: UNLISTED_TOKEN, spender: SPENDER_LC, before: { amount: 0n, expiration: 0n }, after: { amount: 5_000n, expiration: 1_900_000_000n } };
const OPERATOR: PermissionChange = { kind: 'operator', collection: COLLECTION, operator: SPENDER_LC, before: false, after: true };
/** A swap that also gives three permissions to one spender: no limit on USDC, 5,000 units of an unlisted token through Permit2, a collection. */
const ALLOW = ok([[USDC, -25_000_000n]], 'ok', [allowUsdc(MAX), PERMIT2_UNLISTED, OPERATOR]);
// ---- D976 phase 4: collectibles the run reads (D1076) ----
const NFT = '0x6666666666666666666666666666666666666666';
const MULTI = '0x7777777777777777777777777777777777777777';
const NFT_B = '0x8888888888888888888888888888888888888888';
const ME_LC = ME.toLowerCase();
const nftOut = (id: bigint, collection = NFT): ItemChange => ({ kind: 'erc721', collection, id, before: ME_LC, after: OTHER, mineBefore: true, mineAfter: false });
const nftIn = (id: bigint, collection = NFT): ItemChange => ({ kind: 'erc721', collection, id, before: OTHER, after: ME_LC, mineBefore: false, mineAfter: true });
const multi = (id: bigint, before: bigint, after: bigint): ItemChange => ({ kind: 'erc1155', collection: MULTI, id, before, after });
const itemApproval = (id: bigint, after: string | null = SPENDER_LC, collection = NFT): PermissionChange => ({ kind: 'item_approval', collection, id, before: null, after });
/** The largest item number there is: 78 digits. */
const LONG_ID = 2n ** 256n - 1n;
const withItems = (items: ItemChange[], deltas: [string, bigint][] = [], permissions: PermissionChange[] = []) => ok(deltas, 'ok', permissions, items);
const ITEM_OUT = withItems([nftOut(42n)]);
const BUY = withItems([nftIn(42n)], [['native', -(10n ** 16n)]]);
const ITEMS_IN = withItems(Array.from({ length: 20 }, (_, i) => nftIn(BigInt(i + 1))));
const ITEMS_OUT = withItems(Array.from({ length: 20 }, (_, i) => nftOut(BigInt(i + 1))));
const ITEM_LONG = withItems([nftOut(LONG_ID), nftIn(LONG_ID - 1n, NFT_B)]);
const ITEM_ALLOW = ok([], 'ok', [itemApproval(42n)]);
const MULTI_IN = withItems([multi(7n, 0n, 3n)]);
const RUNS: Readonly<Record<string, PreviewRun>> = {
  swap: SWAP,
  nothing: NOTHING,
  partial: ok([[USDC, -1_000_000n]], 'partial'),
  coinOut: ok([['native', -(10n ** 17n)]]),
  reverted: { kind: 'reverted', baseBlock: 1000n, why: 'revert', reason: 'Too late: deadline passed' },
  funds: { kind: 'reverted', baseBlock: 1000n, why: 'insufficient_funds' },
  disagree: { kind: 'disagree' },
  tooMany: { kind: 'too_many', baseBlock: 1000n },
  timeout: { kind: 'unavailable', why: 'timeout' },
  refused: { kind: 'unavailable', why: 'refused' },
  allow: ALLOW,
  allowOnly: ok([], 'ok', [allowUsdc(100_000_000n)]),
  itemOut: ITEM_OUT,
  buy: BUY,
  itemsIn: ITEMS_IN,
  itemsOut: ITEMS_OUT,
  itemLong: ITEM_LONG,
  itemAllow: ITEM_ALLOW,
  multiIn: MULTI_IN,
  itemsPartial: ok([[UNKNOWN.toLowerCase(), -1n]], 'partial', [], [nftOut(42n), multi(7n, 5n, 3n)]),
};

/** A source answering `runs` in turn (the last one again after that), counting its calls and seeing their signals. */
function scripted(...runs: (PreviewRun | 'never')[]): PreviewSource & { calls: number; signals: AbortSignal[]; requests: unknown[] } {
  const s = {
    name: 'scripted',
    calls: 0,
    signals: [] as AbortSignal[],
    requests: [] as unknown[],
    run(req: unknown, signal: AbortSignal): Promise<PreviewRun> {
      const r = runs[Math.min(s.calls, runs.length - 1)] as PreviewRun | 'never';
      s.calls++;
      s.signals.push(signal);
      s.requests.push(req);
      return r === 'never' ? new Promise(() => undefined) : Promise.resolve(r);
    },
  };
  return s;
}

// ---- the page ----
let win: FakeWindow;
let vault: RemoteWindow;
let page: ReturnType<typeof startApprovePage>;
let fetches: { url: string; init: RequestInit }[];

const primary = () => document.querySelector<HTMLButtonElement>('button.primary');
const secondary = () => document.querySelector<HTMLButtonElement>('button.secondary');
const click = (b: Element | null) => {
  if (!b) return;
  win.dispatch('pointerdown', { pointerType: 'mouse' });
  b.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
};
const arm = () => {
  vi.advanceTimersByTime(GUARD_DELAY_MS);
  win.dispatch('pointermove', { pointerType: 'mouse', movementX: 3, movementY: 1 });
};
const send = (m: unknown) => win.message(m, ENV.vaultOrigin, vault);
const results = () => vault.postMessage.mock.calls.map((c) => c[0] as Record<string, unknown>).filter((m) => m.t === 'hana:approve-result');
const slot = () => document.querySelector<HTMLElement>('.preview-slot');
const recording = () => vi.fn(async (url: string, init: RequestInit) => {
  fetches.push({ url, init });
  return new Response('{}', { status: 500 });
});

function start(env: HanaEnv, source?: PreviewSource): void {
  win = new FakeWindow('/approve');
  vault = remoteWindow();
  win.opener = asWindow(vault);
  page = startApprovePage({ win, env, isGesture: () => true, fetch: recording(), ...(source ? { previewSource: () => source } : {}) });
  win.dispatch('focus');
}

const digestInput = (r: Req): ApprovalDigestInput => ({ id: r.id, kind: r.kind as never, chain: r.chain as never, address: r.address as string, parentOrigin: r.parentOrigin as string, context: r.context as never, bytes: r.bytes as Uint8Array });

beforeEach(() => {
  resetDom();
  fetches = [];
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});
afterEach(() => {
  page?.stop();
  vi.useRealTimers();
});

const watch = jargonWatch();

describe('switched off (no `evm.preview`: every env today)', () => {
  const requests = () => [
    evmRequest(),
    evmRequest({ value: '0x2386f26fc10000' }),
    evmRequest({}, 11155111),
    evmRequest({ to: USDC, data: call('transfer(address,uint256)', OTHER, 25_000_000n) }),
    evmRequest({ data: call('multicall(bytes[])', 32n, 0n) }),
  ];

  it('no slot, no line, no request to any provider, however long the window stays open', async () => {
    const source = scripted(SWAP);
    start(ENV, source);
    for (const r of requests()) {
      send(r);
      expect(slot()).toBeNull();
      expect(document.querySelector('.preview-card, .preview-fold, .preview-status')).toBeNull();
      expect(pageText()).not.toContain(PREVIEW_TEXT.loading);
      await vi.advanceTimersByTimeAsync(PREVIEW_TIMEOUT_MS + RECHECK_AFTER_MS);
    }
    expect(source.calls).toBe(0);
    // The page's own fetch is never called for it either (the mainnet demo's balance read is for demo networks only).
    expect(fetches).toEqual([]);
  });

  it('Approve answers at once, after any wait: no re-check', async () => {
    const source = scripted(SWAP);
    start(ENV, source);
    const r = evmRequest();
    send(r);
    await vi.advanceTimersByTimeAsync(RECHECK_AFTER_MS * 2);
    arm();
    click(primary());
    expect(results()).toEqual([{ v: 1, t: 'hana:approve-result', id: r.id, approved: true, digest: approvalDigest(digestInput(r)) }]);
    expect(source.calls).toBe(0);
  });

  it('the window is today’s: the renderer without the preview is the renderer of an env without the switch, element for element', () => {
    const d = dom(document);
    for (const decoded of [decode(), decode({ value: '0x1' }), decode({}, 11155111)]) {
      const a = renderApproval(d, decoded, 'SwapDemo', { envNetwork: 'testnet', testApp: false, address: ME });
      const b = renderApproval(d, decoded, 'SwapDemo', { envNetwork: 'testnet', testApp: false, address: ME, preview: () => null });
      expect(b.outerHTML).toBe(a.outerHTML);
      expect(a.querySelector('.preview-slot')).toBeNull();
    }
  });

  it('the same CSP as before: `/approve` connects only to the demo balance origins in a dev build, nothing otherwise', () => {
    for (const env of [ENV, { ...ENV, devEnv: false }]) {
      expect(previewOrigins(env)).toEqual([]);
      expect(connectSources(env, 'approve')).toEqual(demoBalanceBuild(env) ? [...MAINNET_DEMO_BALANCE_ORIGINS] : []);
    }
    expect(authPageMetaCsp({ ...ENV, devEnv: false }, 'approve')).not.toContain('connect-src');
  });
});

describe('switched on: the CSP names exactly the providers', () => {
  it('both policies’ list: the demo origins (dev builds), then every provider origin, sorted, once', () => {
    expect(previewOrigins(PREVIEW_ENV)).toEqual([RPC_A, RPC_B]);
    expect(connectSources(PREVIEW_ENV, 'approve')).toEqual([...MAINNET_DEMO_BALANCE_ORIGINS, RPC_A, RPC_B]);
    expect(connectSources({ ...PREVIEW_ENV, devEnv: false }, 'approve')).toEqual([RPC_A, RPC_B]);
    expect(authPageMetaCsp({ ...PREVIEW_ENV, devEnv: false }, 'approve')).toContain(`connect-src ${RPC_A} ${RPC_B}`);
    // No other page gains them.
    for (const p of ['login', 'email', 'callback', 'export', 'share', 'home', 'home-callback', 'unlock', 'confirm'] as const) expect(connectSources(PREVIEW_ENV, p), p).toEqual(connectSources(ENV, p));
  });
});

describe('switched on: where the slot appears', () => {
  it('only an EVM transaction on a chain the switch names: the loading line where its exact card is absent or says “and maybe more”; since phase 5 an empty, hidden slot where the card says exactly what moves', () => {
    const source = scripted(SWAP);
    start(PREVIEW_ENV, source);
    const shown = [evmRequest(), evmRequest({ value: '0x2386f26fc10000' }), evmRequest({}, 11155111), evmRequest({ data: call('multicall(bytes[])', 32n, 0n) })];
    for (const r of shown) {
      send(r);
      expect(slot(), JSON.stringify(r.context)).not.toBeNull();
      expect(slot()?.textContent).toBe(PREVIEW_TEXT.loading);
      expect(slot()?.querySelector('[role=status]')).not.toBeNull();
    }
    // D976 phase 5: an exact card that says everything (a listed token's transfer, a coin send, an approval): the
    // double-check's slot, empty and hidden from the first frame, no status line.
    const quiet = [evmRequest({ to: USDC, data: call('transfer(address,uint256)', OTHER, 25_000_000n) }), evmRequest({ to: OTHER, value: '0x1', data: '0x' }), evmRequest({ to: USDC, data: call('approve(address,uint256)', SPENDER, 5n) })];
    for (const r of quiet) {
      send(r);
      expect(slot()).not.toBeNull();
      expect(slot()?.dataset.state).toBe('none');
      expect(slot()?.childNodes.length).toBe(0);
      expect(slot()?.querySelector('[role=status]')).toBeNull();
    }
    const none = [
      // A chain the switch doesn't name (the engine covers Sepolia and Base Sepolia only).
      evmRequest({}, 8453),
      evmRequest({}, 421614),
      // Contract creation (no `to`).
      { ...evmRequest(), bytes: evmTxSigningPayload(parseEvmTxRequest({ ...txOf(), to: undefined as unknown as string })) },
      // Not a transaction.
      { ...evmRequest(), kind: 'personal_sign', bytes: utf8('Sign in to SwapDemo'), context: {} },
    ];
    for (const r of none) {
      send(r);
      expect(document.querySelector('h2.summary-headline'), JSON.stringify(r.context)).not.toBeNull();
      expect(slot(), JSON.stringify(r.context)).toBeNull();
    }
  });

  it('a chain on the engine’s list but not the switch’s: nothing', () => {
    const only84532: HanaEnv = { ...ENV, evmPreview: { '84532': { rpc: RPC_A, rpcFallback: RPC_B } } };
    const source = scripted(SWAP);
    start(only84532, source);
    send(evmRequest({}, 11155111));
    expect(slot()).toBeNull();
    expect(source.calls).toBe(0);
  });

  it('asks for exactly the request shown: its chain, the user’s address and the decoded transaction', async () => {
    const source = scripted(SWAP);
    start(PREVIEW_ENV, source);
    const r = evmRequest();
    send(r);
    await flush();
    expect(source.calls).toBe(1);
    const req = source.requests[0] as { chainId: number; from: string; tx: { to: string; data: string } };
    expect(req.chainId).toBe(84532);
    expect(req.from).toBe(ME);
    expect(req.tx.to.toLowerCase()).toBe(UNKNOWN.toLowerCase());
    expect(req.tx.data).toBe('0xdeadbeef');
  });
});

describe('switched on: the slot’s states', () => {
  it('window A: the card, its tag and first line, the rows as estimates, the arriving unlisted token’s contract whole in the folded details', async () => {
    start(PREVIEW_ENV, scripted(SWAP));
    send(evmRequest());
    await flush();
    const card = document.querySelector<HTMLElement>('.preview-card');
    expect(card?.dataset.basis).toBe('estimate');
    expect(card?.querySelector('.preview-title')?.textContent).toBe('Test run');
    expect(card?.querySelector('.preview-tag')?.textContent).toBe('Estimate');
    expect(card?.querySelector('.preview-intro')?.textContent).toBe(PREVIEW_TEXT.intro);
    const rows = [...document.querySelectorAll('.preview-slot .preview-row')];
    expect(rows.map((r) => r.getAttribute('aria-label'))).toEqual(['Estimate: You send 25 USDC', 'Estimate: You get 1,234,500,000 units of an unlisted token']);
    expect(rows.map((r) => r.querySelector('.amt-main')?.textContent)).toEqual(['−25', '+1,234,500,000 units']);
    expect(rows[0]?.textContent).toContain('Real USDC (on Journear’s list)');
    // No check mark and no "checked by" on an estimate (review L3 of PR 265): the exact card keeps its own.
    expect(rows[0]?.querySelector('svg, .checked-mark')).toBeNull();
    expect(card?.textContent).not.toContain('checked by');
    expect(rows[1]?.textContent).toContain('Unlisted token');
    expect(rows[1]?.textContent).toContain('Not on Journear’s list');
    // No "To" row: a balance difference says what left, not where it went.
    expect(card?.textContent).not.toMatch(/\bTo\b/u);
    // An arriving unlisted token: no contract row in view, a pointer for screen readers; its contract whole, once, in
    // the folded details' card (D859), after its row again.
    expect(card?.querySelector('dl.preview-token')).toBeNull();
    expect(rows[1]?.querySelector('.sr-only.preview-pointer')?.textContent).toBe(' Its address is under “More details”.');
    const more = document.querySelector('details .preview-fold section.preview-card.preview-more');
    expect(more?.querySelector('.preview-title')?.textContent).toBe('Test run: everything arriving');
    expect([...(more?.querySelectorAll('.preview-row') ?? [])].map((r) => r.getAttribute('aria-label'))).toEqual(['Estimate: You get 1,234,500,000 units of an unlisted token']);
    expect(more?.querySelector('dl.preview-token dd')?.textContent?.toLowerCase()).toBe(UNLISTED_TOKEN);
    expect([...document.querySelectorAll('code.id-full')].filter((c) => (c.textContent ?? '').toLowerCase() === UNLISTED_TOKEN)).toHaveLength(1);
    // The red line of a call Journear can't read stays, first.
    const red = document.querySelector('.risk-box.danger-box');
    expect(red).not.toBeNull();
    expect(red!.compareDocumentPosition(slot()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    watch(document.querySelector('.request')!);
  });

  it('nothing found: one quiet line in the card, worded as no coin or token movement seen, never as safe', async () => {
    start(PREVIEW_ENV, scripted(NOTHING));
    send(evmRequest());
    await flush();
    expect(document.querySelector('.preview-nothing')?.textContent).toBe('In the test run none of your coins or tokens moved, apart from the network fee. It can’t see every kind of change.');
    expect(document.querySelectorAll('.preview-row')).toHaveLength(0);
    expect(document.querySelector('.preview-card .jp-alert')).toBeNull();
    watch(document.querySelector('.request')!);
  });

  it('a partial run: its rows, the amber “may not show everything”, never “nothing found”', async () => {
    start(PREVIEW_ENV, scripted(RUNS.partial as PreviewRun));
    send(evmRequest());
    await flush();
    const amber = document.querySelector('.preview-line.not-measured');
    expect(amber?.classList.contains('jp-alert-warning')).toBe(true);
    expect(amber?.textContent).toBe(`${PREVIEW_TEXT.lines.not_measured.lead} ${PREVIEW_TEXT.lines.not_measured.rest}`);
    expect(document.querySelectorAll('.preview-row')).toHaveLength(1);
    expect(document.querySelector('.preview-nothing')).toBeNull();
    expect(document.querySelector<HTMLElement>('.preview-card')?.dataset.complete).toBe('false');
  });

  it('window B: an “and maybe more” card stays as it is; more leaving adds the red line at the top of the slot', async () => {
    start(PREVIEW_ENV, scripted(ok([['native', -(10n ** 17n)], [USDC, -500_000_000n]])));
    send(evmRequest({ value: '0x16345785d8a0000' }));
    const exact = document.querySelector('section.moves')!.outerHTML;
    await flush();
    expect(document.querySelector('section.moves')!.outerHTML).toBe(exact);
    const card = document.querySelector('.preview-card')!;
    const first = card.querySelector('.jp-alert');
    expect(first?.classList.contains('preview-line')).toBe(true);
    expect(first?.classList.contains('jp-alert-danger')).toBe(true);
    expect(first?.getAttribute('role')).toBe('alert');
    expect(first?.textContent).toBe('The test run shows more leaving your account than this request says. If you’re not sure, reject it.');
    expect([...card.querySelectorAll('.preview-row')].map((r) => r.getAttribute('aria-label'))).toEqual(['Estimate: You send 0.1 ETH', 'Estimate: You send 500 USDC']);
  });

  it('phase 3: “You allow”: each permission a row with its token’s contract and who may take it, the spender written out whole once', async () => {
    start(PREVIEW_ENV, scripted(ALLOW));
    send(evmRequest());
    await flush();
    const card = document.querySelector<HTMLElement>('.preview-card')!;
    const allow = card.querySelector('.group.allow')!;
    // The whole group's count beside its title (the Tech Lead's note on p3-6): tokens and a collection, so "permissions".
    expect(allow.querySelector('h4.group-title')?.textContent).toBe('You allow 3 permissions');
    expect(allow.querySelector('h4.group-title .jp-badge.preview-count')?.textContent).toBe('3 permissions');
    // After what leaves (review L3 of PR 270: before what arrives).
    expect(card.querySelector('.group.out')!.compareDocumentPosition(allow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const rows = [...allow.querySelectorAll('.preview-row.allow')];
    expect(rows.map((r) => r.getAttribute('aria-label'))).toEqual([
      'Estimate: You allow no limit on USDC',
      'Estimate: You allow up to 5,000 units of an unlisted token through a shared permission service (Permit2)',
      'Estimate: You allow all your collectibles',
    ]);
    expect(rows.map((r) => r.querySelector('.amt')?.textContent)).toEqual(['No limitall of it, now or later', 'up to5,000 units', 'No limitall of them, now or later']);
    expect(rows[0]?.textContent).toContain('Real USDC (on Journear’s list)');
    expect(rows[1]?.querySelector('.preview-via')?.textContent).toBe('Through a shared permission service (Permit2)');
    expect(rows[1]?.textContent).toContain('Not on Journear’s list');
    // The rows under them: who may spend (or take) it, the unlisted token's and the collection's contracts.
    const kv = [...allow.querySelectorAll('dl.preview-allow-id')].map((dl) => dl.querySelector('dt')?.textContent);
    expect(kv).toEqual(['Who can spend it', 'Token', 'Who can spend it', 'Collection', 'Who can take them']);
    // D859: the spender is written out whole once; the others are its short form, pointing up.
    const wholes = (id: string) => [...document.querySelectorAll('code.id-full')].filter((c) => (c.textContent ?? '').toLowerCase() === id.toLowerCase());
    expect(wholes(SPENDER)).toHaveLength(1);
    expect(wholes(COLLECTION)).toHaveLength(1);
    expect(wholes(UNLISTED_TOKEN)).toHaveLength(1);
    expect([...allow.querySelectorAll('dl.preview-allow-id .sr-only')].map((x) => x.textContent)).toEqual([' (written out above)', ' (written out above)']);
    // Never "nothing found" beside a permission; the window's red line stays first.
    expect(document.querySelector('.preview-nothing')).toBeNull();
    expect(document.querySelector('.risk-box.danger-box')!.compareDocumentPosition(slot()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    watch(document.querySelector('.request')!);
  });

  it('phase 3: a run that only gives a permission shows its row (no “nothing found”)', async () => {
    start(PREVIEW_ENV, scripted(ok([], 'ok', [allowUsdc(1n)])));
    send(evmRequest());
    await flush();
    expect(document.querySelectorAll('.preview-row')).toHaveLength(1);
    expect(document.querySelector('.preview-row')?.getAttribute('aria-label')).toBe('Estimate: You allow up to 0.000001 USDC');
    expect(document.querySelector('.preview-nothing')).toBeNull();
    expect(document.querySelector('.preview-card .jp-alert')).toBeNull();
  });

  it('phase 3: a limited amount reads as the exact card reads a bound: rounded up is “up to” that, below what is shown is “less than”, never “up to less than”', () => {
    // A listed 18-decimal token (none is on a test network's list today): a list of the test's own.
    const list: KnownTokenList = { ...KNOWN_TOKENS, evm: { ...KNOWN_TOKENS.evm, 84532: { [UNLISTED_TOKEN]: { symbol: 'WETH', name: 'Wrapped Ether', decimals: 18, kind: 'token', sources: ['test'], read: '2026-12-09' } } } };
    const names = ([1n, 10n ** 17n + 1n, 10n ** 18n] as const).map((after) => {
      resetDom();
      const d = dom(document);
      const shown = previewSlot(d, { appName: 'SwapDemo', nativeSymbol: 'ETH' });
      document.body.append(shown.el);
      const run = ok([], 'ok', [{ kind: 'erc20_allowance', token: UNLISTED_TOKEN, spender: SPENDER_LC, before: 0n, after }]);
      shown.show(previewView(summaryOf(decode()), decode(), run, list));
      const row = document.querySelector('.preview-row.allow');
      return [row?.getAttribute('aria-label'), row?.querySelector('.amt')?.textContent];
    });
    expect(names).toEqual([
      ['Estimate: You allow less than 0.000001 WETH', 'less than0.000001'],
      ['Estimate: You allow up to 0.100001 WETH', 'up to0.100001'],
      ['Estimate: You allow up to 1 WETH', 'up to1'],
    ]);
  });

  it('phase 3, window B: an “and maybe more” card beside a permission the run gives: the red “more allowed” line, first', async () => {
    start(PREVIEW_ENV, scripted(ok([['native', -(10n ** 17n)]], 'ok', [allowUsdc(MAX)])));
    send(evmRequest({ value: '0x16345785d8a0000' }));
    const exact = document.querySelector('section.moves')!.outerHTML;
    await flush();
    expect(document.querySelector('section.moves')!.outerHTML).toBe(exact);
    const first = document.querySelector('.preview-card .jp-alert');
    expect(first?.classList.contains('jp-alert-danger')).toBe(true);
    expect(first?.getAttribute('role')).toBe('alert');
    expect(first?.textContent).toBe('The test run shows this also lets someone take your tokens or collectibles, which this request doesn’t say. If you’re not sure, reject it.');
    expect(document.querySelector('.preview-row.allow')?.getAttribute('aria-label')).toBe('Estimate: You allow no limit on USDC');
    watch(document.querySelector('.request')!);
  });

  /** A run giving allowances on `junk` (the user holds none of them: balances read 0 before and after) besides `others`. */
  const sprayed = (junk: readonly string[], after: (i: number) => bigint, others: PermissionChange[] = [], deltas: [string, bigint][] = [[USDC, -25_000_000n]]): PreviewRun => {
    const base = ok(deltas, 'ok', [...junk.map((t, i): PermissionChange => ({ kind: 'erc20_allowance', token: t, spender: SPENDER_LC, before: 0n, after: after(i) })), ...others]) as Extract<PreviewRun, { kind: 'ok' }>;
    return { ...base, deltas: [...base.deltas, ...junk.map((t) => ({ asset: { kind: 'erc20' as const, token: t }, before: 0n, after: 0n }))] };
  };
  const junkTokens = (n: number) => Array.from({ length: n }, (_, i) => `0x7a3e${(i + 1).toString(16).padStart(36, '0')}`);

  it('the Tech Lead’s note on p3-6 (V1, the variant shipped): allowances on unlisted tokens the user doesn’t have are one summary row that looks like many, a button that opens their card; the rest always in view; the count beside the title; “You allow” before “You get”', async () => {
    expect(FOLD_VARIANT).toBe('V1');
    const junk = junkTokens(6);
    // The user holds none of the junk tokens, some of UNLISTED_TOKEN.
    start(PREVIEW_ENV, scripted(sprayed(junk, () => MAX, [allowUsdc(MAX), { kind: 'erc20_allowance', token: UNLISTED_TOKEN, spender: SPENDER_LC, before: 0n, after: MAX }, OPERATOR], [[USDC, -25_000_000n], [UNLISTED_TOKEN, 9n]])));
    send(evmRequest());
    await flush();
    const card = document.querySelector<HTMLElement>('.preview-slot .preview-card')!;
    const groups = [...card.querySelectorAll(':scope > .group')].map((g) => g.querySelector('h4')?.textContent);
    // The whole group's count: 9 (6 folded, 3 in view), tokens and a collection: "permissions". One arrival: no count.
    expect(groups).toEqual(['You send', 'You allow 9 permissions', 'You get']);
    // USDC (listed), UNLISTED_TOKEN (held), the collection: rows with their addresses. No junk row (V1).
    const inView = [...card.querySelectorAll('.preview-row.allow')].map((r) => r.getAttribute('aria-label'));
    expect(inView).toEqual(['Estimate: You allow no limit on USDC', 'Estimate: You allow no limit on an unlisted token', 'Estimate: You allow all your collectibles']);
    expect(card.querySelectorAll('.group.allow .preview-pointer')).toHaveLength(0);
    expect([...card.querySelectorAll('dl.preview-allow-id dt')].map((x) => x.textContent)).toEqual(['Who can spend it', 'Token', 'Who can spend it', 'Collection', 'Who can take them']);
    // The summary row: last in its group, a real button (never a submit), its discs (3, then "+3"), what they are,
    // the strongest permission among them, "See all 6"; its name for screen readers says the count.
    const summary = card.querySelector<HTMLButtonElement>('.group.allow > button.preview-summary.allow')!;
    expect(summary.parentElement?.lastElementChild).toBe(summary);
    expect(summary.type).toBe('button');
    expect(summary.getAttribute('aria-label')).toBe('Estimate: You allow no limit on 6 unlisted tokens you don’t have; all listed under “More details”');
    expect([...summary.querySelectorAll('.tok-stack .tok')].map((t) => t.textContent)).toEqual(['?', '?', '?', '+3']);
    expect(summary.querySelector('.tok-stack')?.getAttribute('aria-hidden')).toBe('true');
    expect(summary.querySelector('.name')?.textContent).toBe('6 unlisted tokens');
    expect(summary.querySelector('.move-sub')?.textContent).toBe('Not on Journear’s list · you don’t have any of them');
    expect(summary.querySelector('.amt')?.textContent).toBe('No limiton all of them');
    expect(summary.querySelector('.preview-see-all')?.textContent).toBe('See all 6 ›');
    // Every junk allowance in the folded details, each with its token and who can spend it.
    const details = document.querySelector<HTMLDetailsElement>('details.request-details')!;
    const folded = details.querySelector<HTMLElement>('.preview-fold section.preview-more-allowed')!;
    expect(folded.querySelector('.preview-title')?.textContent).toBe('Test run: allowed on tokens you don’t have');
    expect(folded.querySelector('.preview-tag')?.textContent).toBe('Estimate');
    expect(folded.querySelectorAll('.preview-row.allow')).toHaveLength(6);
    expect(folded.querySelectorAll('dl.preview-allow-id')).toHaveLength(12);
    // Pressed: the details open, and its card takes the focus. Nothing is answered.
    expect(details.open).toBe(false);
    summary.click();
    expect(details.open).toBe(true);
    expect(document.activeElement).toBe(folded);
    expect(results()).toEqual([]);
    // Each junk token's contract written out whole once on the window; the spender too.
    for (const id of [...junk, SPENDER]) expect([...document.querySelectorAll('code.id-full')].filter((c) => (c.textContent ?? '').toLowerCase() === id.toLowerCase()), id).toHaveLength(1);
    watch(document.querySelector('.request')!);
  });

  it('review L1 of PR 270’s note round: pressing a summary row moves the page, so it restarts the Approve guard: a click right after does nothing; after a fresh wait and move it approves', async () => {
    start(PREVIEW_ENV, scripted(sprayed(junkTokens(2), () => MAX)));
    const r = evmRequest();
    send(r);
    await flush();
    arm();
    expect(primary()?.disabled).toBe(false);
    // The guard armed (a move after the rows landed); the row pressed: the details open, the page jumps.
    click(document.querySelector('.preview-slot button.preview-summary.allow'));
    expect(document.querySelector<HTMLDetailsElement>('details.request-details')?.open).toBe(true);
    expect(primary()?.disabled).toBe(true);
    // A second click with no fresh move (a double-click whose second half lands on Approve): nothing.
    vi.advanceTimersByTime(GUARD_DELAY_MS + 100);
    click(primary());
    expect(results()).toEqual([]);
    arm();
    click(primary());
    expect(results()).toEqual([{ v: 1, t: 'hana:approve-result', id: r.id, approved: true, digest: approvalDigest(digestInput(r)) }]);
  });

  it('the summary row’s amount is the strongest true one: no limit on all, on some, the same limit on each, a different limit on each', async () => {
    const junk = junkTokens(4);
    const cases: [(i: number) => bigint, string, string][] = [
      [(i) => (i === 0 ? 5_000n : MAX), 'No limiton some of them', 'Estimate: You allow no limit on some of 4 unlisted tokens you don’t have; all listed under “More details”'],
      [() => 5_000n, 'up to5,000 units each', 'Estimate: You allow up to 5,000 units each on 4 unlisted tokens you don’t have; all listed under “More details”'],
      [(i) => BigInt(1_000 * (i + 1)), 'Limiteda different amount on each', 'Estimate: You allow a different limit on each of 4 unlisted tokens you don’t have; all listed under “More details”'],
    ];
    for (const [after, amount, name] of cases) {
      resetDom();
      start(PREVIEW_ENV, scripted(sprayed(junk, after)));
      send(evmRequest());
      await flush();
      const summary = document.querySelector('.preview-slot button.preview-summary.allow')!;
      expect(summary.querySelector('.amt')?.textContent).toBe(amount);
      expect(summary.getAttribute('aria-label')).toBe(name);
      // Four discs: all of them shown (a "+1" disc would take the same room).
      expect([...summary.querySelectorAll('.tok-stack .tok')].map((t) => t.textContent)).toEqual(['?', '?', '?', '?']);
    }
  });

  it('the count’s noun: “tokens” when each is a different token, “collections” likewise, else “permissions”; one permission has none', async () => {
    const OTHER = '0x5555555555555555555555555555555555555556';
    const cases: [PermissionChange[], string][] = [
      [[allowUsdc(MAX), PERMIT2_UNLISTED], 'You allow 2 tokens'],
      [[OPERATOR, { ...OPERATOR, collection: OTHER }], 'You allow 2 collections'],
      [[allowUsdc(MAX), { kind: 'erc20_allowance', token: USDC, spender: UNLISTED_TOKEN, before: 0n, after: MAX }], 'You allow 2 permissions'],
      [[allowUsdc(MAX)], 'You allow'],
    ];
    for (const [perms, title] of cases) {
      resetDom();
      start(PREVIEW_ENV, scripted(ok([[USDC, -25_000_000n]], 'ok', perms)));
      send(evmRequest());
      await flush();
      expect(document.querySelector('.preview-slot .group.allow h4')?.textContent).toBe(title);
    }
  });

  it('the splits, both variants: two or more foldable allowances fold; V2 keeps one sample row first only when 2 or more are left for the summary row; arrivals likewise past 2, the coin and listed tokens always rows', () => {
    const perm = (token: string, emptyBalance: boolean, via: 'token' | 'permit2' = 'token') => ({ via, token: { kind: 'unlisted' as const, id: token }, spender: SPENDER_LC, units: null, expiration: null, emptyBalance }) as unknown as Parameters<typeof splitPermissions>[0][number];
    const [a, b, c] = junkTokens(3).map((t) => perm(t, true));
    const held = perm(UNLISTED_TOKEN, false);
    const viaPermit2 = perm(COLLECTION, true, 'permit2');
    // One foldable: no fold.
    expect(splitPermissions([held, a!], 0)).toEqual({ inView: [held, a], rest: [], folded: [] });
    // Two: both in the summary row, also in V2 (a sample would leave one).
    expect(splitPermissions([held, a!, b!], 0)).toEqual({ inView: [held], rest: [a, b], folded: [a, b] });
    expect(splitPermissions([held, a!, b!], 1)).toEqual({ inView: [held], rest: [a, b], folded: [a, b] });
    // Three: V2 keeps the first as a row.
    expect(splitPermissions([a!, viaPermit2, b!, c!], 1)).toEqual({ inView: [a, viaPermit2], rest: [b, c], folded: [a, b, c] });
    expect(splitPermissions([a!, viaPermit2, b!, c!], 0)).toEqual({ inView: [viaPermit2], rest: [a, b, c], folded: [a, b, c] });
    const mv = (kind: 'native' | 'listed' | 'unlisted', n: number, direction: 'in' | 'out' = 'in') => ({ direction, units: BigInt(n), token: kind === 'unlisted' ? { kind, id: `0x${n}` } : { kind, symbol: kind === 'native' ? 'ETH' : 'USDC', id: USDC, decimals: 6 } }) as unknown as Parameters<typeof splitInflows>[0][number];
    const out = mv('listed', 1, 'out');
    const [u1, u2, u3, u4] = [2, 3, 4, 5].map((n) => mv('unlisted', n));
    const coin = mv('native', 6);
    // Up to 2 arrivals: all rows.
    expect(splitInflows([out, u1!, u2!], 0)).toEqual({ inView: [out, u1, u2], rest: [] });
    // Past 2: the coin stays a row (it was among the first 2); V1: every unlisted one in the summary row.
    expect(splitInflows([out, u1!, u2!, coin, u3!], 0)).toEqual({ inView: [out, coin], rest: [u1, u2, u3] });
    // V2: one unlisted sample from the first 2 when 2 or more are left.
    expect(splitInflows([out, u1!, u2!, coin, u3!], 1)).toEqual({ inView: [out, coin, u1], rest: [u2, u3] });
    expect(splitInflows([out, u1!, u2!, u3!, u4!], 1)).toEqual({ inView: [out, u1], rest: [u2, u3, u4] });
    expect(splitInflows([out, u1!, coin, u2!], 1)).toEqual({ inView: [out, coin], rest: [u1, u2] });
  });

  it('re-check nit of PR 270: an arriving unlisted token that is also the folded allowances’ spender is written out whole once in the folded details (both folded cards share what they wrote)', async () => {
    const junk = Array.from({ length: 3 }, (_, i) => `0x7a3e${(i + 1).toString(16).padStart(36, '0')}`);
    const base = ok([[UNLISTED_TOKEN, 5n]], 'ok', junk.map((t): PermissionChange => ({ kind: 'erc20_allowance', token: t, spender: UNLISTED_TOKEN, before: 0n, after: MAX }))) as Extract<PreviewRun, { kind: 'ok' }>;
    start(PREVIEW_ENV, scripted({ ...base, deltas: [...base.deltas, ...junk.map((t) => ({ asset: { kind: 'erc20' as const, token: t }, before: 0n, after: 0n }))] }));
    send(evmRequest());
    await flush();
    const fold = document.querySelector('details .preview-fold')!;
    expect(fold.querySelector('.preview-more:not(.preview-more-allowed)')).not.toBeNull();
    expect(fold.querySelector('.preview-more-allowed')).not.toBeNull();
    expect([...document.querySelectorAll('code.id-full')].filter((c) => (c.textContent ?? '').toLowerCase() === UNLISTED_TOKEN)).toHaveLength(1);
    // The arriving card has it whole; every folded allowance's "Who can spend it" is its short form, pointing up.
    expect(fold.querySelector('.preview-more:not(.preview-more-allowed) code.id-full')?.textContent?.toLowerCase()).toBe(UNLISTED_TOKEN);
    expect([...fold.querySelectorAll('.preview-more-allowed dl.preview-allow-id')].filter((dl) => dl.querySelector('dt')?.textContent === 'Who can spend it').map((dl) => dl.querySelector('.sr-only')?.textContent)).toEqual([' (written out above)', ' (written out above)', ' (written out above)']);
  });

  it('nit of PR 270’s review: an arriving unlisted token also allowed in the card: its pointer says “above”, and no folded card repeats it', async () => {
    start(PREVIEW_ENV, scripted(ok([[USDC, -1_000_000n], [UNLISTED_TOKEN, 5n]], 'ok', [{ kind: 'erc20_allowance', token: UNLISTED_TOKEN, spender: SPENDER_LC, before: 0n, after: MAX }])));
    send(evmRequest());
    await flush();
    expect(document.querySelector('.preview-slot .preview-row.in .preview-pointer')?.textContent).toBe(' Its address is written out above.');
    expect([...document.querySelectorAll('code.id-full')].filter((c) => (c.textContent ?? '').toLowerCase() === UNLISTED_TOKEN)).toHaveLength(1);
    expect(document.querySelector('.preview-fold .preview-more')).toBeNull();
  });

  it('window D: would fail: the amber line, no rows, and the contract’s own words only in the fold', async () => {
    start(PREVIEW_ENV, scripted(RUNS.reverted as PreviewRun));
    send(evmRequest());
    await flush();
    const line = document.querySelector('.preview-line.would-fail');
    expect(line?.textContent).toBe('This would fail if sent now. You may still pay the network fee. Approve only if you expected this from SwapDemo.');
    expect(line?.querySelector('strong.risk-title')?.textContent).toBe('This would fail if sent now.');
    expect(document.querySelectorAll('.preview-row')).toHaveLength(0);
    const fold = document.querySelector('details .preview-fold');
    expect(fold?.textContent).toBe('Why it would fail, in the program’s own words: Too late: deadline passed');
    expect(document.querySelector('details')?.open).toBe(false);
    expect(slot()?.textContent).not.toContain('deadline');
  });

  it('would fail, short of funds: says the coin; disagree and too many: amber, no rows; the app named or “this app”', async () => {
    const cases: [PreviewRun, string, string][] = [
      // Review L1 of PR 270: not harmless (an app holding the signed transaction can send it later).
      [RUNS.funds as PreviewRun, 'would-fail-funds', 'This would fail if sent now. Your account doesn’t have enough ETH for it and its fee. It could still go through later, so approve only if you expected this from this app.'],
      [RUNS.disagree as PreviewRun, 'disagree', 'Journear’s two test runs didn’t agree. No estimate is shown. Approve only if you expected this from this app.'],
      [RUNS.tooMany as PreviewRun, 'too-many', 'The test run involved more items than Journear can list. No estimate is shown.'],
    ];
    for (const [run, cls, text] of cases) {
      start(PREVIEW_ENV, scripted(run));
      send(evmRequest({}, 84532, { appName: '0x1111111111111111111111111111111111111111' }));
      await flush();
      expect(document.querySelector(`.preview-line.${cls}`)?.textContent, cls).toBe(text);
      expect(document.querySelectorAll('.preview-row')).toHaveLength(0);
      watch(document.querySelector('.request')!);
      page.stop();
    }
  });

  it('window E: unavailable: one quiet line, no card, not a warning', async () => {
    for (const run of [RUNS.timeout, RUNS.refused] as PreviewRun[]) {
      start(PREVIEW_ENV, scripted(run));
      send(evmRequest());
      await flush();
      expect(slot()?.textContent).toBe('Journear couldn’t try this out first.');
      expect(slot()?.querySelector('.jp-alert, .preview-card')).toBeNull();
      page.stop();
    }
  });

  it('the 8 s limit: a run still out then is abandoned (its signal aborted) and the quiet line shows', async () => {
    const source = scripted('never');
    start(PREVIEW_ENV, source);
    send(evmRequest());
    await vi.advanceTimersByTimeAsync(PREVIEW_TIMEOUT_MS - 1);
    expect(slot()?.textContent).toBe(PREVIEW_TEXT.loading);
    expect(source.signals[0]?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(source.signals[0]?.aborted).toBe(true);
    // D1100: the source gets one turn to say what was out (this one never answers): the quiet line then.
    await vi.advanceTimersByTimeAsync(1);
    expect(slot()?.textContent).toBe(PREVIEW_TEXT.unavailable);
  });

  it('a late answer for a request no longer on show changes nothing; a new request abandons the old run', async () => {
    const releases: ((r: PreviewRun) => void)[] = [];
    const source: PreviewSource & { signals: AbortSignal[] } = {
      name: 'late',
      signals: [],
      run(_req, signal) {
        source.signals.push(signal);
        return new Promise((r) => {
          releases.push(r);
        });
      },
    };
    start(PREVIEW_ENV, source);
    send(evmRequest());
    // Since phase 5 the second (a listed token's transfer) has a run of its own, the double-check's.
    const second = evmRequest({ to: USDC, data: call('transfer(address,uint256)', OTHER, 1n) });
    send(second);
    expect(source.signals[0]?.aborted).toBe(true);
    releases[0]?.(SWAP);
    await flush();
    expect(document.querySelector('.preview-card')).toBeNull();
  });

  it('a source that throws, and a renderer slot that throws, leave the plain window with its Approve', async () => {
    const throwing: PreviewSource = { name: 'x', run: () => Promise.reject(new Error('boom')) };
    start(PREVIEW_ENV, throwing);
    send(evmRequest());
    await flush();
    expect(slot()?.textContent).toBe(PREVIEW_TEXT.unavailable);
    expect(primary()).not.toBeNull();
    const d = dom(document);
    const plain = renderApproval(d, decode(), 'SwapDemo', { envNetwork: 'testnet', testApp: false, address: ME });
    const failing = renderApproval(d, decode(), 'SwapDemo', {
      envNetwork: 'testnet',
      testApp: false,
      address: ME,
      preview: () => {
        throw new Error('boom');
      },
    });
    expect(failing.outerHTML).toBe(plain.outerHTML);
  });
});

describe('switched on: the Approve guard (R8)', () => {
  it('rows landing restart the guard: a click 500 ms later does nothing; after a fresh wait and move it approves', async () => {
    const source = scripted(SWAP);
    start(PREVIEW_ENV, source);
    const r = evmRequest();
    send(r);
    arm();
    expect(primary()?.disabled).toBe(false);
    await flush();
    expect(document.querySelector('.preview-card')).not.toBeNull();
    expect(primary()?.disabled).toBe(true);
    vi.advanceTimersByTime(500);
    click(primary());
    expect(results()).toEqual([]);
    arm();
    click(primary());
    expect(results()).toEqual([{ v: 1, t: 'hana:approve-result', id: r.id, approved: true, digest: approvalDigest(digestInput(r)) }]);
  });

  it('phase 3: a permission alone landing restarts it too', async () => {
    start(PREVIEW_ENV, scripted(RUNS.allowOnly as PreviewRun));
    send(evmRequest());
    arm();
    await flush();
    expect(document.querySelector('.preview-row.allow')).not.toBeNull();
    expect(primary()?.disabled).toBe(true);
  });

  it('the quiet line doesn’t restart it: an armed Approve stays armed', async () => {
    start(PREVIEW_ENV, scripted(RUNS.timeout as PreviewRun));
    const r = evmRequest();
    send(r);
    arm();
    await flush();
    expect(slot()?.textContent).toBe(PREVIEW_TEXT.unavailable);
    expect(primary()?.disabled).toBe(false);
    click(primary());
    expect(results()[0]).toMatchObject({ id: r.id, approved: true });
  });

  it('Approve is never held for the preview: a press while it loads answers at once, with the same digest as with the switch off', async () => {
    const source = scripted('never');
    start(PREVIEW_ENV, source);
    const r = evmRequest();
    send(r);
    arm();
    click(primary());
    const on = results()[0];
    expect(on).toEqual({ v: 1, t: 'hana:approve-result', id: r.id, approved: true, digest: approvalDigest(digestInput(r)) });
    expect(source.signals[0]?.aborted).toBe(true);
    page.stop();
    start(ENV);
    send(r);
    arm();
    click(primary());
    expect(results()[0]).toEqual(on);
  });

  it('Reject while it loads rejects, and abandons the run', async () => {
    const source = scripted('never');
    start(PREVIEW_ENV, source);
    const r = evmRequest();
    send(r);
    click(secondary());
    expect(results()[0]).toMatchObject({ id: r.id, approved: false });
    expect(source.signals[0]?.aborted).toBe(true);
  });
});

describe('switched on: Approve’s re-check (decision 5 of D976, R9)', () => {
  /** Shows `first`, waits until it is older than 10 s, arms the guard and presses Approve. */
  async function pressLate(first: PreviewRun, ...then: (PreviewRun | 'never')[]): Promise<{ r: Req; source: ReturnType<typeof scripted> }> {
    const source = scripted(first, ...then);
    start(PREVIEW_ENV, source);
    const r = evmRequest();
    send(r);
    await flush();
    await vi.advanceTimersByTimeAsync(RECHECK_AFTER_MS + 1);
    arm();
    click(primary());
    return { r, source };
  }

  it('within 10 s of the result: no re-check, the press answers', async () => {
    const source = scripted(SWAP);
    start(PREVIEW_ENV, source);
    const r = evmRequest();
    send(r);
    await flush();
    arm();
    click(primary());
    expect(results()[0]).toMatchObject({ id: r.id, approved: true });
    expect(source.calls).toBe(1);
  });

  it('later, the same result: tried once more (its line in the slot), then the press answers', async () => {
    const { r, source } = await pressLate(SWAP, SWAP);
    expect(slot()?.textContent).toBe(PREVIEW_TEXT.rechecking);
    expect(results()).toEqual([]);
    await flush();
    expect(source.calls).toBe(2);
    expect(results()).toEqual([{ v: 1, t: 'hana:approve-result', id: r.id, approved: true, digest: approvalDigest(digestInput(r)) }]);
  });

  it('later, worse (more USDC leaving): no answer; the new result with the amber “changed” line first; the guard restarts', async () => {
    const worse = ok([
      [USDC, -900_000_000n],
      [UNLISTED_TOKEN, 1_234_500_000n],
    ]);
    const { r, source } = await pressLate(SWAP, worse);
    await flush();
    expect(results()).toEqual([]);
    const first = document.querySelector('.preview-card .jp-alert');
    expect(first?.classList.contains('changed')).toBe(true);
    expect(first?.classList.contains('jp-alert-warning')).toBe(true);
    expect(first?.textContent).toBe('This changed since you opened it. Check the test run again before you approve.');
    expect(document.querySelector('.preview-row')?.getAttribute('aria-label')).toBe('Estimate: You send 900 USDC');
    expect(primary()?.disabled).toBe(true);
    click(primary());
    expect(results()).toEqual([]);
    // Looked again and pressed again, within 10 s of the new result: it answers.
    arm();
    click(primary());
    expect(results()[0]).toMatchObject({ id: r.id, approved: true });
    expect(source.calls).toBe(2);
  });

  it('worse also: a token leaving that wasn’t, a failure now, a new warning', async () => {
    for (const next of [ok([[USDC, -25_000_000n], [OTHER, -1n]]), RUNS.reverted as PreviewRun, ok([[USDC, -25_000_000n]], 'partial')]) {
      await pressLate(ok([[USDC, -25_000_000n]]), next);
      await flush();
      expect(results(), JSON.stringify(next, (_k, v: unknown) => (typeof v === 'bigint' ? String(v) : v))).toEqual([]);
      expect(document.querySelector('.preview-line.changed')).not.toBeNull();
      page.stop();
    }
  });

  it('better or the same goes through, the fresh result on show (never the older one): less leaving, more arriving', async () => {
    const cases: [PreviewRun, string[]][] = [
      [ok([[USDC, -1_000_000n], [UNLISTED_TOKEN, 1_234_500_000n]]), ['Estimate: You send 1 USDC', 'Estimate: You get 1,234,500,000 units of an unlisted token']],
      [ok([[USDC, -25_000_000n], [UNLISTED_TOKEN, 2_000_000_000n]]), ['Estimate: You send 25 USDC', 'Estimate: You get 2,000,000,000 units of an unlisted token']],
      [ok([[UNLISTED_TOKEN, 1_234_500_000n]]), ['Estimate: You get 1,234,500,000 units of an unlisted token']],
    ];
    for (const [next, names] of cases) {
      const { r } = await pressLate(SWAP, next);
      await flush();
      expect(results()[0]).toMatchObject({ id: r.id, approved: true });
      page.stop();
      // What the slot shows then (the window moves on at once after the answer, so seen on the controller itself).
      resetDom();
      let t = T0;
      const d = dom(document);
      const src = scripted(SWAP, next);
      const wp = windowPreview({ d, decoded: decode(), from: ME, appName: 'SwapDemo', chains: [84532], source: () => src, now: () => t, onAdded: () => undefined });
      const placed = wp.place(summaryOf(decode()))!;
      document.body.append(placed.slot);
      wp.start();
      await flush();
      t += RECHECK_AFTER_MS + 1;
      expect(await wp.beforeApprove()).toBe('go');
      expect([...placed.slot.querySelectorAll('.preview-row')].map((e) => e.getAttribute('aria-label'))).toEqual(names);
      expect(placed.slot.querySelector('.preview-line.changed')).toBeNull();
    }
  });

  it('review M1 of PR 265: worse when what was arriving is gone or smaller (a drained pool, a moved price, a switched claim)', async () => {
    for (const next of [ok([['native', -(10n ** 17n)]]), ok([['native', -(10n ** 17n)], [USDC, 999_000_000n]])]) {
      // On show: "You send 0.1 ETH · You get 1,000 USDC".
      const { r, source } = await pressLate(ok([['native', -(10n ** 17n)], [USDC, 1_000_000_000n]]), next);
      await flush();
      expect(source.calls).toBe(2);
      expect(results()).toEqual([]);
      expect(document.querySelector('.preview-card .jp-alert')?.classList.contains('changed')).toBe(true);
      expect(document.querySelector('.preview-row.in')?.getAttribute('aria-label') ?? null).toBe(next.kind === 'ok' && next.deltas.length === 2 ? 'Estimate: You get 999 USDC' : null);
      expect(primary()?.disabled).toBe(true);
      arm();
      click(primary());
      expect(results()[0]).toMatchObject({ id: r.id, approved: true });
      page.stop();
    }
  });

  it('review L1 of PR 265: too many tokens or providers disagreeing at the re-check is worse: its own line, not the old card', async () => {
    for (const [next, cls] of [[RUNS.tooMany, 'too-many'], [RUNS.disagree, 'disagree']] as [PreviewRun, string][]) {
      const { r } = await pressLate(SWAP, next);
      await flush();
      expect(results()).toEqual([]);
      const lines = [...document.querySelectorAll('.preview-card .jp-alert')].map((e) => e.className);
      expect(lines[0]).toContain('changed');
      expect(lines[1]).toContain(cls);
      expect(document.querySelectorAll('.preview-row')).toHaveLength(0);
      arm();
      click(primary());
      expect(results()[0]).toMatchObject({ id: r.id, approved: true });
      page.stop();
    }
  });

  it('a re-check that gives nothing (unavailable, or past 3 s) lets the press through; the result on show stays (there is no fresh one)', async () => {
    const { r: r1 } = await pressLate(SWAP, RUNS.refused as PreviewRun);
    await flush();
    expect(results()[0]).toMatchObject({ id: r1.id, approved: true });
    page.stop();
    const { r, source } = await pressLate(SWAP, 'never');
    await vi.advanceTimersByTimeAsync(RECHECK_TIMEOUT_MS - 1);
    expect(results()).toEqual([]);
    expect(slot()?.textContent).toBe(PREVIEW_TEXT.rechecking);
    await vi.advanceTimersByTimeAsync(1);
    expect(source.signals[1]?.aborted).toBe(true);
    // D1100: the source gets one turn to say what was out (this one never answers): then the press goes through.
    await vi.advanceTimersByTimeAsync(1);
    expect(results()[0]).toMatchObject({ id: r.id, approved: true });
  });

  it('no re-check after a result that showed nothing to compare (unavailable, disagree, too many)', async () => {
    for (const first of [RUNS.refused, RUNS.disagree, RUNS.tooMany] as PreviewRun[]) {
      const { r, source } = await pressLate(first, SWAP);
      expect(results()[0]).toMatchObject({ id: r.id, approved: true });
      expect(source.calls).toBe(1);
      page.stop();
    }
  });

  it('a second press while it re-checks does nothing more; Reject meanwhile rejects and the late result is ignored', async () => {
    const { r, source } = await pressLate(SWAP, 'never');
    arm();
    click(primary());
    expect(source.calls).toBe(2);
    click(secondary());
    expect(results()).toEqual([{ v: 1, t: 'hana:approve-result', id: r.id, approved: false, digest: approvalDigest(digestInput(r)) }]);
    await vi.advanceTimersByTimeAsync(RECHECK_TIMEOUT_MS);
    expect(results()).toHaveLength(1);
  });

  it('recheckVerdict, case by case', () => {
    const v = (run: PreviewRun) => ({ run, view: previewView(summaryOf(decode()), decode(), run) });
    expect(recheckVerdict(v(SWAP), v(SWAP))).toBe('same');
    expect(recheckVerdict(v(RUNS.reverted as PreviewRun), v(RUNS.funds as PreviewRun))).toBe('same');
    expect(recheckVerdict(v(RUNS.reverted as PreviewRun), v(SWAP))).toBe('worse');
    expect(recheckVerdict(v(NOTHING), v(RUNS.coinOut as PreviewRun))).toBe('worse');
    expect(recheckVerdict(v(SWAP), v(RUNS.timeout as PreviewRun))).toBe('cannot');
    expect(recheckVerdict(v(SWAP), v(RUNS.refused as PreviewRun))).toBe('cannot');
    // Inflows: gone or smaller is worse; larger or a new one is not.
    expect(recheckVerdict(v(SWAP), v(ok([[USDC, -25_000_000n]])))).toBe('worse');
    expect(recheckVerdict(v(SWAP), v(ok([[USDC, -25_000_000n], [UNLISTED_TOKEN, 1_234_499_999n]])))).toBe('worse');
    expect(recheckVerdict(v(SWAP), v(ok([[USDC, -25_000_000n], [UNLISTED_TOKEN, 1_234_500_001n], [OTHER, 5n]])))).toBe('same');
    // Too many and disagree: worse, unless the result on show already said so.
    expect(recheckVerdict(v(SWAP), v(RUNS.tooMany as PreviewRun))).toBe('worse');
    expect(recheckVerdict(v(SWAP), v(RUNS.disagree as PreviewRun))).toBe('worse');
    expect(recheckVerdict(v(RUNS.disagree as PreviewRun), v(RUNS.disagree as PreviewRun))).toBe('same');
    expect(recheckVerdict(v(RUNS.tooMany as PreviewRun), v(RUNS.tooMany as PreviewRun))).toBe('same');
    expect(recheckVerdict(v(RUNS.disagree as PreviewRun), v(SWAP))).toBe('worse');
    // A new warning (a partial run now) is worse.
    expect(recheckVerdict(v(SWAP), v(ok([[USDC, -25_000_000n], [UNLISTED_TOKEN, 1_234_500_000n]], 'partial')))).toBe('worse');
    // Phase 3: a permission given that wasn't, or a larger one (no limit the largest), is worse; the same, smaller or
    // gone is not.
    const allowing = (...p: PermissionChange[]) => ok([[USDC, -25_000_000n]], 'ok', p);
    expect(recheckVerdict(v(allowing()), v(allowing(allowUsdc(1n))))).toBe('worse');
    expect(recheckVerdict(v(allowing(allowUsdc(100n))), v(allowing(allowUsdc(101n))))).toBe('worse');
    expect(recheckVerdict(v(allowing(allowUsdc(100n))), v(allowing(allowUsdc(MAX))))).toBe('worse');
    expect(recheckVerdict(v(allowing(allowUsdc(100n))), v(allowing(allowUsdc(100n), OPERATOR)))).toBe('worse');
    expect(recheckVerdict(v(allowing(allowUsdc(100n))), v(allowing({ kind: 'erc20_allowance', token: USDC, spender: OTHER.toLowerCase(), before: 0n, after: 100n })))).toBe('worse');
    expect(recheckVerdict(v(allowing(allowUsdc(100n))), v(allowing(PERMIT2_UNLISTED, allowUsdc(100n))))).toBe('worse');
    expect(recheckVerdict(v(ALLOW), v(ALLOW))).toBe('same');
    expect(recheckVerdict(v(allowing(allowUsdc(MAX))), v(allowing(allowUsdc(MAX))))).toBe('same');
    expect(recheckVerdict(v(allowing(allowUsdc(100n))), v(allowing(allowUsdc(99n))))).toBe('same');
    expect(recheckVerdict(v(allowing(allowUsdc(MAX))), v(allowing(allowUsdc(100n))))).toBe('same');
    expect(recheckVerdict(v(ALLOW), v(allowing()))).toBe('same');
    // Review L2 of PR 270: Permit2's expiry (not shown) lasting longer at the same or a larger amount is worse; at a
    // smaller amount, or ending sooner, it is not.
    const p2 = (amount: bigint, expiration: bigint): PermissionChange => ({ ...PERMIT2_UNLISTED, after: { amount, expiration } } as PermissionChange);
    const HOUR = 1_800_003_600n;
    const YEAR_2100 = 4_102_444_800n;
    expect(recheckVerdict(v(allowing(p2(100n, HOUR))), v(allowing(p2(100n, YEAR_2100))))).toBe('worse');
    expect(recheckVerdict(v(allowing(p2(100n, HOUR))), v(allowing(p2(200n, YEAR_2100))))).toBe('worse');
    expect(recheckVerdict(v(allowing(p2(100n, HOUR))), v(allowing(p2(99n, YEAR_2100))))).toBe('same');
    expect(recheckVerdict(v(allowing(p2(100n, YEAR_2100))), v(allowing(p2(100n, HOUR))))).toBe('same');
    expect(recheckVerdict(v(allowing(p2(100n, HOUR))), v(allowing(p2(100n, HOUR))))).toBe('same');
    expect(recheckVerdict(v(allowing(p2(MAX160, HOUR))), v(allowing(p2(MAX160, YEAR_2100))))).toBe('worse');
  });

  it('phase 3: later, a larger permission: no answer, the new result with the “changed” line first', async () => {
    const { r } = await pressLate(ok([[USDC, -25_000_000n]], 'ok', [allowUsdc(25_000_000n)]), ok([[USDC, -25_000_000n]], 'ok', [allowUsdc(MAX)]));
    await flush();
    expect(results()).toEqual([]);
    expect(document.querySelector('.preview-card .jp-alert')?.classList.contains('changed')).toBe(true);
    expect(document.querySelector('.preview-row.allow')?.getAttribute('aria-label')).toBe('Estimate: You allow no limit on USDC');
    arm();
    click(primary());
    expect(results()[0]).toMatchObject({ id: r.id, approved: true });
  });
});

describe('D976 phase 4: collectibles (D1076)', () => {
  const rowsIn = (sel = '.preview-slot') => [...document.querySelectorAll<HTMLElement>(`${sel} .preview-row`)];
  const show = async (run: PreviewRun, over: Record<string, string> = {}) => {
    start(PREVIEW_ENV, scripted(run));
    send(evmRequest(over));
    await flush();
  };

  it('one item leaving: the exact card’s look and words (the “#” disc, “Collectible”, “Item 42”, “Not on Journear’s list”, “−1 item”), its collection once, whole', async () => {
    await show(ITEM_OUT);
    const [row] = rowsIn();
    expect(row?.getAttribute('aria-label')).toBe('Estimate: You send collectible 42');
    expect(row?.querySelector('.tok')?.textContent).toBe('#');
    expect(row?.querySelector('.tok')?.classList.contains('collectible')).toBe(true);
    expect(row?.querySelector('.name')?.textContent).toBe('Collectible');
    expect([...(row?.querySelectorAll('.move-sub') ?? [])].map((e) => e.textContent)).toEqual(['Item 42', 'Not on Journear’s list']);
    expect(row?.querySelector('.preview-item code.mono')?.textContent).toBe('42');
    expect(row?.querySelector('.amt-main')?.textContent).toBe('−1 item');
    const col = document.querySelector('.preview-slot dl.preview-collection');
    expect(col?.querySelector('dt')?.textContent).toBe('Collection');
    expect(col?.querySelector('dd code.id-full')?.textContent?.toLowerCase()).toBe(NFT);
    // No "Unlisted token" row for the collection (D2 of D1076), and no "nothing found".
    expect(document.querySelector('.preview-slot')?.textContent).not.toContain('Unlisted token');
    expect(document.querySelector('.preview-slot')?.textContent).not.toContain(PREVIEW_TEXT.nothingFound);
    watch(document.querySelector('.request')!);
  });

  it('several items of one collection: its row once, after the last of them; another collection’s after its own', async () => {
    await show(withItems([nftOut(2n), nftOut(1n), nftOut(5n, NFT_B)]));
    const kids = [...document.querySelectorAll('.preview-slot .group.out > *')].map((e) => (e.matches('.preview-row') ? e.getAttribute('aria-label') : e.matches('dl.preview-collection') ? `Collection ${e.querySelector('dd')?.textContent?.toLowerCase()}` : null)).filter(Boolean);
    expect(kids).toEqual(['Estimate: You send collectible 1', 'Estimate: You send collectible 2', `Collection ${NFT}`, 'Estimate: You send collectible 5', `Collection ${NFT_B}`]);
  });

  it('a count of one item (ERC-1155): “+3 items”, “You get 3 of collectible 7”, the collection under “More details”', async () => {
    await show(MULTI_IN);
    const [row] = rowsIn();
    expect(row?.getAttribute('aria-label')).toBe('Estimate: You get 3 of collectible 7');
    expect(row?.querySelector('.amt-main')?.textContent).toBe('+3 items');
    expect(row?.querySelector('.preview-pointer')?.textContent).toBe(' Its address is under “More details”.');
    expect(document.querySelector('.preview-fold .preview-more dl.preview-collection dd')?.textContent?.toLowerCase()).toBe(MULTI);
  });

  it('a buy: the coin leaving and the item arriving; nothing red (no more leaving than the exact card says)', async () => {
    await show(BUY, { value: '0x2386f26fc10000' });
    expect(rowsIn().map((r) => r.getAttribute('aria-label'))).toEqual(['Estimate: You send 0.01 ETH', 'Estimate: You get collectible 42']);
    expect(document.querySelector('.preview-slot .jp-alert-danger')).toBeNull();
  });

  it('a single item allowed: “You allow” it (“1 item”), its collection, and who can take it', async () => {
    await show(ITEM_ALLOW);
    const [row] = rowsIn();
    expect(row?.getAttribute('aria-label')).toBe('Estimate: You allow collectible 42');
    expect(row?.querySelector('.name')?.textContent).toBe('Collectible');
    expect(row?.querySelector('.move-sub')?.textContent).toBe('Item 42');
    expect(row?.querySelector('.amt-main')?.textContent).toBe('1 item');
    expect(row?.querySelector('.amt small')).toBeNull();
    const labels = [...document.querySelectorAll('.preview-slot dl.preview-allow-id dt')].map((e) => e.textContent);
    expect(labels).toEqual(['Collection', 'Who can take it']);
    watch(document.querySelector('.request')!);
  });

  it('decision D5: 20 items arriving: one summary row (“20 items”, the count beside the title), every one in the folded details', async () => {
    await show(ITEMS_IN);
    const summary = document.querySelector('.preview-slot button.preview-summary.in');
    expect(summary?.getAttribute('aria-label')).toBe('Estimate: You get 20 items; all listed under “More details”');
    expect(document.querySelector('.preview-slot .group.in h4 .preview-count')?.textContent).toBe('20 items');
    expect(summary?.querySelectorAll('.tok')[0]?.textContent).toBe('#');
    expect(rowsIn('.preview-fold')).toHaveLength(20);
    // The collection, whole once, in the fold (after its last item).
    expect([...document.querySelectorAll('code.id-full')].filter((c) => (c.textContent ?? '').toLowerCase() === NFT)).toHaveLength(1);
  });

  it('W2 of D1076: with an item in view first, “15 more items”', () => {
    expect(PREVIEW_TEXT.foldedArriving(15, true, true, false, true)).toBe('15 more items');
    expect(PREVIEW_TEXT.foldedArriving(1, true, true, false, true)).toBe('1 more item');
    expect(PREVIEW_TEXT.groupCount(15, 'items')).toBe('15 items');
  });

  it('20 items leaving: every one a row in view (what leaves is never folded)', async () => {
    await show(ITEMS_OUT);
    expect(rowsIn().filter((r) => r.classList.contains('out'))).toHaveLength(20);
    expect(document.querySelector('.preview-slot button.preview-summary')).toBeNull();
  });

  it('decision D6: an item number over 12 digits is its first 6 and last 4 in view; whole once under “More details”, with a screen-reader pointer', async () => {
    await show(ITEM_LONG);
    const long = LONG_ID.toString();
    const out = rowsIn().find((r) => r.classList.contains('out'));
    expect(long).toHaveLength(78);
    expect(out?.getAttribute('aria-label')).toBe('Estimate: You send collectible 115792…9935');
    expect(out?.querySelector('.preview-item code')?.textContent).toBe('115792…9935');
    expect(out?.querySelector('.preview-pointer')?.textContent).toBe(' Full number under “More details”.');
    const ids = document.querySelector('.preview-fold dl.preview-item-ids');
    expect([...(ids?.querySelectorAll('dt') ?? [])].map((e) => e.textContent)).toEqual(['Item', 'Item']);
    expect([...(ids?.querySelectorAll('code.id-full') ?? [])].map((e) => e.textContent)).toEqual([long, (LONG_ID - 1n).toString()]);
    expect([...document.querySelectorAll('code.id-full')].filter((c) => c.textContent === long)).toHaveLength(1);
    // 12 digits stay whole.
    const twelve = previewView(summaryOf(decode()), decode(), withItems([nftOut(123_456_789_012n)]));
    const d = dom(document);
    const s = previewSlot(d, { appName: 'SwapDemo', nativeSymbol: 'ETH' });
    s.show(twelve);
    expect(s.el.querySelector('.preview-item code')?.textContent).toBe('123456789012');
    expect(s.fold.querySelector('dl.preview-item-ids')).toBeNull();
  });

  it('W4 of D1076: too many: “more items than Journear can list”, no rows', async () => {
    await show({ kind: 'too_many', baseBlock: 1n });
    expect(document.querySelector('.preview-line.too-many')?.textContent).toBe('The test run involved more items than Journear can list. No estimate is shown.');
    expect(rowsIn()).toEqual([]);
  });

  it('decision D1: a collection on Journear’s list (a test list) is named by the list; otherwise “Collectible” with “Not on Journear’s list”, whatever the collection calls itself', () => {
    const list = { ...KNOWN_TOKENS, evm: { ...KNOWN_TOKENS.evm, 84532: { ...KNOWN_TOKENS.evm[84532], '0x6666666666666666666666666666666666666666': { symbol: 'TEST', name: 'Test Club', decimals: 0, kind: 'collectible', sources: ['test'], read: '2026-12-15' } } } } as unknown as KnownTokenList;
    const d = dom(document);
    const s = previewSlot(d, { appName: 'SwapDemo', nativeSymbol: 'ETH' });
    s.show(previewView(summaryOf(decode()), decode(), ITEM_OUT, list));
    expect([...s.el.querySelectorAll('.preview-row .move-sub')].map((e) => e.textContent)).toEqual(['Item 42', 'Real Test Club (on Journear’s list)']);
    expect(s.el.querySelector('.preview-row .name')?.textContent).toBe('Collectible');
  });

  it('the guard restarts when item rows land; a partial run of items keeps the amber line', async () => {
    const source = scripted(ITEM_OUT);
    start(PREVIEW_ENV, source);
    send(evmRequest());
    arm();
    expect(primary()?.disabled).toBe(false);
    await flush();
    expect(primary()?.disabled).toBe(true);
    page.stop();
    resetDom();
    await show(RUNS.itemsPartial as PreviewRun);
    expect(document.querySelector('.preview-line.not-measured, .preview-card .jp-alert-warning')).not.toBeNull();
  });

  it('re-check: a different item of the same collection, one fewer arriving, or an item allowed to someone else is worse; the same is the same', () => {
    const v = (run: PreviewRun) => ({ run, view: previewView(summaryOf(decode()), decode(), run) });
    expect(recheckVerdict(v(ITEM_OUT), v(ITEM_OUT))).toBe('same');
    expect(recheckVerdict(v(ITEM_OUT), v(withItems([nftOut(43n)])))).toBe('worse');
    expect(recheckVerdict(v(ITEM_OUT), v(withItems([nftOut(42n), nftOut(43n)])))).toBe('worse');
    expect(recheckVerdict(v(ITEMS_IN), v(withItems(Array.from({ length: 19 }, (_, i) => nftIn(BigInt(i + 1))))))).toBe('worse');
    expect(recheckVerdict(v(BUY), v(withItems([nftIn(43n)], [['native', -(10n ** 16n)]])))).toBe('worse');
    expect(recheckVerdict(v(MULTI_IN), v(withItems([multi(7n, 0n, 2n)])))).toBe('worse');
    expect(recheckVerdict(v(MULTI_IN), v(withItems([multi(7n, 0n, 4n)])))).toBe('same');
    expect(recheckVerdict(v(ITEM_ALLOW), v(ok([], 'ok', [itemApproval(42n, OTHER)])))).toBe('worse');
    expect(recheckVerdict(v(ITEM_ALLOW), v(ok([], 'ok', [itemApproval(43n)])))).toBe('worse');
    expect(recheckVerdict(v(ITEM_ALLOW), v(ITEM_ALLOW))).toBe('same');
    expect(recheckVerdict(v(ITEM_ALLOW), v(ok([], 'ok', [])))).toBe('same');
  });
});

/** The summary the renderer reads (as renderApproval computes it). */
const summaryOf = (decoded: DecodedApproval): ApprovalSummary => summarizeApproval(decoded, { address: ME });

describe('the safety rules over every fixture × every outcome', () => {
  // [name, the request, whether the window's preview applies to it]. The double-check's windows (D976 phase 5: a coin
  // send, a listed token's transfer or approval) have these rules in approval-double-check.test.ts: this file's heap
  // is near vitest's default limit.
  const FIXTURES: [string, () => DecodedApproval, boolean][] = [
    ['an unknown program', () => decode(), true],
    ['an unknown program, with coin', () => decode({ value: '0x2386f26fc10000' }), true],
    ['an unknown program on Sepolia', () => decode({}, 11155111), true],
    ['a multicall', () => decode({ data: call('multicall(bytes[])', 32n, 0n) }), true],
    ['an unlisted token transfer', () => decode({ to: UNLISTED_TOKEN, data: call('transfer(address,uint256)', OTHER, 5n) }), true],
    ['an unlisted approve, no limit', () => decode({ to: UNLISTED_TOKEN, data: call('approve(address,uint256)', SPENDER, 2n ** 256n - 1n) }), true],
    ['transferFrom on an unknown contract', () => decode({ data: call('transferFrom(address,address,uint256)', ME, OTHER, 1n) }), true],
    ['setApprovalForAll with 1 wei', () => decode({ to: UNLISTED_TOKEN, value: '0x1', data: call('setApprovalForAll(address,bool)', SPENDER, 1n) }), true],
    ['an unknown program that is also the unlisted token', () => decode({ to: UNLISTED_TOKEN }), true],
    ['a message', () => decodeApprovalRequest({ kind: 'personal_sign', chain: 'evm', address: ME, context: {}, bytes: utf8('Sign in') }), false],
    ['raw signing', () => decodeApprovalRequest({ kind: 'raw', chain: 'evm', address: ME, context: {}, bytes: new Uint8Array(32).fill(1) }), false],
  ];
  const OUTCOMES: [string, PreviewRun | 'loading'][] = [['loading', 'loading'], ...Object.entries(RUNS), ['more leaving', ok([['native', -(10n ** 17n)], [USDC, -500_000_000n]])], ['the program’s own token in', ok([[UNLISTED_TOKEN, 7n]])], ['the most rows', MAX_ROWS]];

  /** Renders `decoded` with the window's own preview (its slot shown at `outcome`), and without; `notes`: with the page's own notes. */
  function both(decoded: DecodedApproval, outcome: PreviewRun | 'loading', notes = false, plainToo = true): { plain: HTMLElement; withPreview: HTMLElement; summary: ApprovalSummary | null } {
    const d = dom(document);
    const base = { envNetwork: 'testnet' as const, testApp: notes, ...(notes ? { testAppNoteHere: true } : {}), address: ME, parentOrigin: PARTNER };
    // Journear's own notes (the out-of-policy line, say), built afresh for each render.
    const ctxOf = () => ({ ...base, ...(notes ? { notes: [d.h('div', { class: 'jp-alert jp-alert-warning own-note' }, 'This request is outside the app’s accepted policy.')] } : {}) });
    const ctx = ctxOf();
    // `plainToo` false: a test that reads only the window with its preview skips the plain one (an empty div).
    const plain = plainToo ? renderApproval(d, decoded, 'SwapDemo', ctx) : d.h('div', {});
    let summary: ApprovalSummary | null = null;
    const wp = windowPreview({ d, decoded, from: ME, appName: 'SwapDemo', chains: [84532, 11155111], source: () => null, now: () => T0, onAdded: () => undefined });
    let shown: ReturnType<typeof previewSlot> | null = null;
    const withPreview = renderApproval(d, decoded, 'SwapDemo', {
      ...ctxOf(),
      preview: (s) => {
        summary = deepFreeze(s);
        const placed = wp.place(summary);
        if (!placed) return null;
        // The window's slot, driven directly to the outcome (the controller's run is tested above); quiet on the
        // double-check's windows (phase 5), as the controller makes it.
        shown = previewSlot(d, { appName: 'SwapDemo', nativeSymbol: 'ETH', ...(placed.slot.dataset.state === 'none' ? { quiet: true } : {}) });
        return { slot: shown.el, fold: shown.fold };
      },
    });
    if (shown && summary) (shown as ReturnType<typeof previewSlot>).show(previewView(summary, decoded, outcome));
    return { plain, withPreview, summary };
  }

  // One test per fixture × outcome, here and in the rules below, so each test renders one window (two with the plain
  // one beside it) and stays small. A test per fixture looping over every outcome ran for about 0.5 s on a CI runner
  // (2 CPUs, the other packages' suites beside it) and outran vitest's 5 s limit when the runner stalled; a single
  // test over all of them did the same on a loaded machine before that. A rule that reads only the window with its
  // preview skips the plain one.
  const PAIRS = FIXTURES.flatMap(([name, make, previews]) => OUTCOMES.map(([o, run]) => [name, o, make, run, previews] as const));

  it.each(PAIRS)('R1 additive only: taking out the slot and its fold gives today’s window exactly; the slot comes after every warning and the exact card: %s × %s', (name, o, make, run, previews) => {
    const { plain, withPreview } = both(make(), run);
    const stripped = withPreview.cloneNode(true) as HTMLElement;
    for (const x of [...stripped.querySelectorAll('.preview-slot, .preview-fold')]) x.remove();
    expect(stripped.outerHTML, `${name} × ${o}`).toBe(plain.outerHTML);
    const s = withPreview.querySelector('.preview-slot');
    // The preview shows on the fixtures it applies to, at every outcome (and on no other).
    expect(s !== null, `${name} × ${o}`).toBe(previews);
    if (!s) return;
    for (const before of withPreview.querySelectorAll(':scope > .risk-box, :scope > section.moves, :scope > h2.summary-headline')) expect(before.compareDocumentPosition(s) & Node.DOCUMENT_POSITION_FOLLOWING, `${name} × ${o}`).toBeTruthy();
    watch(withPreview);
  });

  it('the preview applies to at least 6 of the fixtures', () => {
    expect(FIXTURES.filter(([, , previews]) => previews).length).toBeGreaterThanOrEqual(6);
  });

  it.each(PAIRS)('review L2 of PR 265: with Journear’s own notes, the most rows a run can give keeps every outflow (with its contract) and at most 2 inflows (with none) in view; every inflow in the folded details: %s × %s', (name, o, make, run) => {
    const { plain, withPreview, summary } = both(make(), run, true);
    const stripped = withPreview.cloneNode(true) as HTMLElement;
    for (const x of [...stripped.querySelectorAll('.preview-slot, .preview-fold')]) x.remove();
    expect(stripped.outerHTML, `${name} × ${o} (notes)`).toBe(plain.outerHTML);
    const s = withPreview.querySelector('.preview-slot');
    expect(withPreview.querySelector('.own-note'), `${name} × ${o}`).not.toBeNull();
    if (!s || run === 'loading' || !summary) return;
    const view = previewView(summary, make(), run);
    const outs = view.rows.filter((m) => m.direction === 'out').length;
    const ins = view.rows.filter((m) => m.direction === 'in').length;
    expect(s.querySelectorAll('.preview-row.out').length, `${name} × ${o}`).toBe(outs);
    const split = splitInflows(view.rows);
    expect(s.querySelectorAll('.preview-row.in').length, `${name} × ${o}`).toBe(split.inView.filter((m) => m.direction === 'in').length);
    expect(s.querySelectorAll('.preview-row.in').length).toBeLessThanOrEqual(2);
    // Contract rows in view: the unlisted outflows' only.
    const unlistedOut = view.rows.filter((m) => m.direction === 'out' && m.token.kind === 'unlisted').length;
    expect(s.querySelectorAll('dl.preview-token').length, `${name} × ${o}`).toBe(unlistedOut);
    for (const r of s.querySelectorAll('.preview-row.in')) expect(r.querySelector('.preview-pointer') !== null, `${name} × ${o}`).toBe(/unlisted|collectible/u.test(r.getAttribute('aria-label') ?? ''));
    // Phase 4: a collection leaving is named once after its rows, in view.
    const collectionsOut = new Set(view.rows.filter((m) => m.direction === 'out' && m.token.kind === 'collectible').map((m) => (m.token as { id: string }).id.toLowerCase()));
    expect(s.querySelectorAll('dl.preview-collection').length, `${name} × ${o}`).toBe(collectionsOut.size);
    // The folded details: every inflow, when any is left out of view or an unlisted one's contract is nowhere else.
    const fold = withPreview.querySelector('details .preview-fold')!;
    const foldIns = fold.querySelectorAll('.preview-row.in').length;
    expect([0, ins], `${name} × ${o}`).toContain(foldIns);
    if (ins > 2) expect(foldIns).toBe(ins);
    expect(fold.querySelectorAll('.preview-row.out').length).toBe(0);
    // Each unlisted token's contract is written out whole on the window (D859): in view, in the fold or elsewhere.
    for (const m of view.rows.filter((r) => r.token.kind === 'unlisted' || r.token.kind === 'collectible')) {
      const id = (m.token as { id: string }).id;
      const wholes = [...withPreview.querySelectorAll('code.id-full')].filter((c) => (c.textContent ?? '').toLowerCase() === id);
      expect(wholes.length, `${name} × ${o}: ${id}`).toBe(1);
    }
    // Phase 4 (D6 of D1076): an item number longer than 12 digits is shortened in its rows and whole once, in the
    // folded details.
    for (const m of view.rows) {
      if (m.token.kind !== 'collectible' || m.token.item.length <= 12) continue;
      const item = m.token.item;
      expect([...withPreview.querySelectorAll('code.id-full')].filter((c) => c.textContent === item), `${name} × ${o}: ${item}`).toHaveLength(1);
      expect(fold.querySelector('dl.preview-item-ids')?.textContent, `${name} × ${o}`).toContain(item);
    }
    // Phase 3: every permission is a row in view, and each spender, unlisted token and collection it names is written
    // out whole once on the window.
    const allowed = splitPermissions(view.permissions);
    expect(s.querySelectorAll('.preview-row.allow').length, `${name} × ${o}`).toBe(allowed.inView.length);
    expect(fold.querySelectorAll('.preview-row.allow').length).toBe(allowed.folded.length);
    for (const p of view.permissions)
      for (const id of [p.spender, ...(p.token.kind === 'listed' ? [] : [p.token.id])]) {
        const wholes = [...withPreview.querySelectorAll('code.id-full')].filter((c) => (c.textContent ?? '').toLowerCase() === id.toLowerCase());
        expect(wholes.length, `${name} × ${o}: ${id}`).toBe(1);
      }
    // Past 2 arrivals: the summary row, the whole count beside the title.
    const summaryIn = s.querySelector('button.preview-summary.in');
    if (ins > 2) {
      expect(summaryIn?.querySelector('.preview-see-all')?.textContent, `${name} × ${o}`).toBe(`See all ${ins} ›`);
      expect(s.querySelector('.group.in h4 .preview-count')?.textContent).toMatch(new RegExp(`^${ins} (tokens|coins and tokens|items)$`, 'u'));
    } else expect(summaryIn).toBeNull();
  });

  it('review L2 of PR 265: with Journear’s own notes, the most rows a run can give keeps every outflow (with its contract) and at most 2 inflows (with none) in view; every inflow in the folded details: the case the review named', () => {
    // The case the review named: 18 unlisted tokens arriving.
    const { withPreview } = both(decode(), MAX_ROWS, true);
    // V1: all 18 unlisted ones in the summary row.
    expect(withPreview.querySelector('.preview-slot button.preview-summary.in')?.getAttribute('aria-label')).toBe('Estimate: You get 18 unlisted tokens; all listed under “More details”');
    expect(withPreview.querySelector('.preview-slot .group.in h4')?.textContent).toBe('You get 18 tokens');
    expect(withPreview.querySelectorAll('.preview-slot .preview-row.in')).toHaveLength(0);
    const more = withPreview.querySelector('details .preview-fold section.preview-card.preview-more');
    expect(more?.getAttribute('data-basis')).toBe('estimate');
    expect(more?.querySelector('.preview-tag')?.textContent).toBe('Estimate');
    expect(more?.querySelectorAll('.preview-row.in')).toHaveLength(18);
    expect(more?.querySelectorAll('dl.preview-token')).toHaveLength(18);
  });

  it.each(PAIRS)('R2 never softer: the summary is only read (frozen), and no preview word says safe: %s × %s', (name, o, make, run) => {
    const decoded = make();
    const before = JSON.stringify(summaryOf(decoded), (_k, v: unknown) => (typeof v === 'bigint' ? String(v) : v));
    const { summary } = both(decoded, run, false, false);
    if (summary) expect(JSON.stringify(summary, (_k, v: unknown) => (typeof v === 'bigint' ? String(v) : v)), `${name} × ${o}`).toBe(before);
  });

  it('R2 never softer: the summary is only read (frozen), and no preview word says safe: every word', () => {
    // Every branch of the summary rows' words too (the walk calls each function with one argument only).
    const T = PREVIEW_TEXT;
    const branches = [
      ...(['all', 'some', 'differ', { each: '5,000 units' }] as const).map((how) => T.foldedAllowedName(how, T.foldedAllowed(18, false))),
      T.foldedAllowed(17, true),
      T.foldedArriving(3, true, false, true),
      T.foldedArriving(1, true, false, false),
      T.foldedArriving(15, false, true, false),
      T.foldedArrivingName(T.foldedArriving(13, true, false, false), true),
      T.groupCount(9, 'coins and tokens'),
      T.each('5,000 units'),
      T.seeAll(18),
    ];
    expect(branches).toContain('Estimate: You get 13 more tokens, some not on Journear’s list; all listed under “More details”');
    expect(branches).toContain('3 more coins and tokens');
    expect(branches).toContain('1 more token');
    const words = JSON.stringify([PREVIEW_TEXT, branches], (_k, v: unknown) => (typeof v === 'function' ? [(v as (a: string) => unknown)('{App}')].flat().join('') : v));
    for (const soft of [/\bchecked\b/iu]) expect(words, 'no “checked” in the estimate card: the amount is an estimate').not.toMatch(soft);
    for (const soft of [/\bsafe/iu, /\bverified\b/iu, /\bno risk/iu, /\bsecure/iu, /\bguarantee/iu, /\bnothing changes\b/iu, /\bharmless\b/iu]) expect(words).not.toMatch(soft);
    // Plain wording: no straight apostrophes or chain jargon in the words themselves.
    expect(words).not.toMatch(/[a-z]'[a-z]/u);
  });

  it.each(PAIRS)('R3 estimate and exact never mixed: every estimated row sits in the estimate card under its tag and first line, named “Estimate:”; the exact card has none: %s × %s', (name, o, make, run) => {
    const { withPreview } = both(make(), run, false, false);
    for (const r of withPreview.querySelectorAll('.preview-row')) {
      const card = r.closest('.preview-card');
      expect(card?.getAttribute('data-basis'), `${name} × ${o}`).toBe('estimate');
      expect(card?.querySelector('.preview-tag')?.textContent).toBe('Estimate');
      expect(card?.querySelector('.preview-intro')?.textContent).toBe(PREVIEW_TEXT.intro);
      expect(r.getAttribute('aria-label')?.startsWith('Estimate: ')).toBe(true);
    }
    for (const m of withPreview.querySelectorAll('section.moves')) expect(m.querySelector('.preview-row, .preview-card')).toBeNull();
  });

  // Only the outcomes that estimate anything (a whole or a part run), on the fixtures the preview applies to: the
  // others have no estimated row to drop.
  const ESTIMATED = PAIRS.filter(([, , , run, previews]) => previews && run !== 'loading' && (run.kind === 'ok' || run.kind === 'partial'));
  it.each(ESTIMATED)('never a silent drop: every estimated outflow is a row, or the window says too many or couldn’t: %s × %s', (name, o, make, run) => {
    const { withPreview, summary } = both(make(), run, false, false);
    expect(withPreview.querySelector('.preview-slot'), `${name} × ${o}`).not.toBeNull();
    const view = previewView(summary as ApprovalSummary, make(), run as PreviewRun);
    expect(withPreview.querySelectorAll('.preview-row.out').length, `${name} × ${o}`).toBe(view.rows.filter((m) => m.direction === 'out').length);
    // Every inflow: in view, or (all of them again) in the folded details.
    const ins = view.rows.filter((m) => m.direction === 'in').length;
    expect(withPreview.querySelectorAll('.preview-slot .preview-row.in').length + withPreview.querySelectorAll('.preview-fold .preview-row.in').length, `${name} × ${o}`).toBeGreaterThanOrEqual(ins);
    if (ins > 2) expect(withPreview.querySelectorAll('.preview-fold .preview-row.in').length).toBe(ins);
  });

  // Its findings are gathered and compared once: an expect per attribute (about 2,000 elements a fixture) is what made
  // this rule slow.
  const SVG_TAGS = ['path', 'circle', 'rect', 'line', 'polyline'];
  const SVG_ATTRS = ['class', 'viewBox', 'viewbox', 'aria-hidden', 'focusable', 'd', 'cx', 'cy', 'r', 'x', 'y', 'width', 'height', 'rx', 'points', 'x1', 'x2', 'y1', 'y2'];
  const ATTRS = ['class', 'role', 'aria-label', 'aria-hidden', 'aria-expanded', 'aria-controls', 'aria-live', 'tabindex', 'data-basis', 'data-complete', 'type', 'id', 'dir'];
  const FORBIDDEN = 'img, picture, image, iframe, object, embed, video, audio, source, a, link, use, foreignObject, [src], [srcset], [href], [style], [background]';
  it.each(PAIRS)('D1 of D1076: nothing a collection says about itself reaches the window: no picture, link, frame or style in the slot or its fold, only Journear’s words, digits and addresses: %s × %s', (name, o, make, run) => {
    const { withPreview } = both(make(), run, false, false);
    const found: string[] = [];
    for (const part of withPreview.querySelectorAll('.preview-slot, .preview-fold')) {
      // Journear's own icons are inline shapes drawn from its own code (svg.ic of paths, no link, no text).
      for (const svg of part.querySelectorAll('svg')) {
        if (svg.getAttribute('class') !== 'ic') found.push(`svg class ${svg.getAttribute('class')}`);
        for (const el of svg.querySelectorAll('*')) if (!SVG_TAGS.includes(el.tagName.toLowerCase())) found.push(`svg child ${el.tagName}`);
        for (const el of [svg, ...svg.querySelectorAll('*')]) for (const a of el.getAttributeNames()) if (!SVG_ATTRS.includes(a)) found.push(`svg ${a}`);
      }
      for (const e of part.querySelectorAll(FORBIDDEN)) found.push(e.outerHTML.slice(0, 200));
      for (const el of part.querySelectorAll('*')) {
        if (el.closest('svg')) continue;
        for (const a of el.getAttributeNames()) if (!ATTRS.includes(a)) found.push(`${el.tagName} ${a}`);
      }
    }
    expect(found, `${name} × ${o}`).toEqual([]);
  });

  it('D1 of D1076: `/approve`’s `img-src data:` is never fed collection data: the CSP is unchanged, and a run naming the largest ids draws text only', () => {
    expect(authPageMetaCsp({ ...PREVIEW_ENV, devEnv: false }, 'approve')).toContain("img-src 'self' data:");
    // The only image sources are the page's own files and `data:` (Journear's own icons); the preview adds connect-src only.
    const img = (env: HanaEnv) => authPageMetaCsp(env, 'approve').split(';').map((d) => d.trim()).filter((d) => d.startsWith('img-src'));
    expect(img({ ...PREVIEW_ENV, devEnv: false })).toEqual(img({ ...ENV, devEnv: false }));
    const { withPreview } = both(decode(), ok([], 'ok', [itemApproval(LONG_ID, SPENDER_LC, NFT_B)], [nftOut(LONG_ID), nftIn(1n, NFT_B), multi(LONG_ID, 0n, LONG_ID)]));
    const html = [...withPreview.querySelectorAll('.preview-slot, .preview-fold')].map((e) => e.outerHTML).join('');
    expect(html).not.toMatch(/data:|url\(|https?:|ipfs:|ar:\/\//iu);
  });

  it('D859: an arriving unlisted token that is also the program is written out whole once, in the program’s row; its row points there', () => {
    const { withPreview } = both(decode({ to: UNLISTED_TOKEN }), ok([[UNLISTED_TOKEN, 7n]]));
    const wholes = [...withPreview.querySelectorAll('code.id-full')].filter((c) => (c.textContent ?? '').toLowerCase() === UNLISTED_TOKEN);
    expect(wholes).toHaveLength(1);
    expect(withPreview.querySelector('.preview-slot')?.contains(wholes[0]!)).toBe(false);
    // The program's row has it (below the slot): the row in view points down, and the fold needs no card for it.
    expect(withPreview.querySelector('.preview-slot .preview-row.in .preview-pointer')?.textContent).toBe(' Its address is written out below.');
    expect(withPreview.querySelector('.preview-fold .preview-more')).toBeNull();
    expect(withPreview.querySelector('dl.preview-token')).toBeNull();
  });

  it('D859: an unlisted token that leaves keeps its contract row in view (which token leaves is what matters)', () => {
    const { withPreview } = both(decode(), ok([[UNLISTED_TOKEN, -7n]]));
    const s = withPreview.querySelector('.preview-slot')!;
    expect(s.querySelector('.preview-row.out .preview-pointer')).toBeNull();
    expect(s.querySelector('dl.preview-token dd')?.textContent?.toLowerCase()).toBe(UNLISTED_TOKEN);
    expect(withPreview.querySelector('.preview-fold .preview-more')).toBeNull();
  });
});

describe('R12 bounded and private: the build’s providers only, over a recording fetch', () => {
  it('every call goes to one of the two providers, with no credentials, referrer or cache, and carries nothing of the app’s', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const f = vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32005, message: 'limit' } }), { status: 200 });
    });
    win = new FakeWindow('/approve');
    vault = remoteWindow();
    win.opener = asWindow(vault);
    page = startApprovePage({ win, env: PREVIEW_ENV, isGesture: () => true, fetch: f });
    win.dispatch('focus');
    send(evmRequest({}, 84532, { supportId: 'HANA-7Q2M-K9TX', appName: 'Secret App Name', testApp: true }));
    expect(slot()).not.toBeNull();
    await vi.advanceTimersByTimeAsync(PREVIEW_TIMEOUT_MS);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.length).toBeLessThanOrEqual(8);
    for (const c of calls) {
      expect([`${RPC_A}/`, `${RPC_B}/`]).toContain(c.url);
      expect(c.init).toMatchObject({ method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', redirect: 'error' });
      const body = String(c.init.body);
      for (const secret of ['HANA-7Q2M-K9TX', '7Q2M', 'Secret App Name', PARTNER, 'partner.example']) expect(body).not.toContain(secret);
      // D1 of D1076: never a read of what a collection says about itself (tokenURI, uri, name, symbol), as a reader word.
      for (const sel of ['c87b56dd', '0e89341c', '06fdde03', '95d89b41']) expect(body).not.toContain(`${sel}${'0'.repeat(56)}`);
    }
    expect(slot()?.textContent).toBe(PREVIEW_TEXT.unavailable);
  });

  it('the source for a chain is the build’s two providers for it, or none', () => {
    const f = vi.fn();
    expect(windowPreviewSource(PREVIEW_ENV, 84532, f)?.name).toBe(`agree(${RPC_A}, ${RPC_B})`);
    expect(windowPreviewSource(PREVIEW_ENV, 11155111, f)?.name).toBe(`agree(${RPC_A}, ${RPC_B})`);
    expect(windowPreviewSource(ENV, 84532, f)).toBeNull();
    expect(windowPreviewSource(PREVIEW_ENV, 8453, f)).toBeNull();
    // A build naming the staff mainnet demo's chains (the build refuses that first) still gives no source: the window
    // never asks the engine for a mainnet-demo chain.
    const demo = { evmPreview: { '8453': { rpc: 'https://mainnet.base.org', rpcFallback: 'https://base-rpc.publicnode.com' }, '146': { rpc: 'https://rpc.soniclabs.com', rpcFallback: 'https://sonic-rpc.publicnode.com' } } };
    expect(windowPreviewSource(demo, 8453, f)).toBeNull();
    expect(windowPreviewSource(demo, 146, f)).toBeNull();
    // A URL the engine refuses gives no source (the build refuses it first: gen-envs previewProblems).
    expect(windowPreviewSource({ evmPreview: { '84532': { rpc: 'http://example.com', rpcFallback: RPC_B } } }, 84532, f)).toBeNull();
    expect(f).not.toHaveBeenCalled();
  });
});

function deepFreeze<T>(o: T): T {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o as Record<string, unknown>)) deepFreeze(v);
  }
  return o;
}
