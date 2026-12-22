// @vitest-environment happy-dom
// The staff mainnet demo's window preview, the Tech Lead's answer "amber, never held": a fault of ours (here the page's
// hook throwing) never holds Approve by itself in the demo, on a press waiting for the first run and on a re-check
// alike. The answer is decided from the run first, so a result that found something worse still asks once more even
// when showing it throws; the test networks still fail closed and hold it once. A re-check fault holds a press at
// most once: the next press within 10 s goes through. Driven on the controller itself.
import { evmTxSigningPayload, parseEvmTxRequest } from '@hana-id/core';
import { type ApprovalSummary, decodeApprovalRequest } from '@hana-id/core/decode';
import type { PreviewRun, PreviewSource } from '@hana-id/core/evm-preview';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dom } from '../../src/auth/dom.ts';
import { renderApproval } from '../../src/auth/render-approval.ts';
import { RECHECK_AFTER_MS, windowPreview } from '../../src/auth/preview/window-preview.ts';
import { PARTNER, resetDom } from './helpers.ts';

const ME = '0x2c7536E3605D9C16a7a3D7b1898e529396a65c23';
const OTHER = '0x4444444444444444444444444444444444444444';
const FEE = 42_000_000_000_000n;
const COIN = 10n ** 15n;
const T0 = 1_800_000_000_000;
const HONEST: PreviewRun = {
  kind: 'ok',
  permissions: [],
  items: [],
  counts: [],
  baseBlock: 1000n,
  gasUsed: 21_000n,
  feePaidWei: FEE,
  deltas: [{ asset: { kind: 'native' }, before: 10n ** 18n, after: 10n ** 18n - FEE - COIN }],
};
const DOWN: PreviewRun = { kind: 'unavailable', why: 'network' };
/** A result the view can't be built from (a fault of ours in the view): it may have found something worse. */
const UNVIEWABLE = { ...HONEST, deltas: [{ asset: { kind: 'native' }, before: 10n ** 18n, after: 10n ** 18n - FEE - 10n * COIN }], permissions: null } as unknown as PreviewRun;
/** A re-check that couldn't be done, blocked by the transaction now (the re-check's "worse" kind of unavailable). */
const BLOCKED = { kind: 'unavailable', why: 'unsupported', cause: 'transaction' } as PreviewRun;
/** Ten times the card's amount leaving: a result with something to read (a re-check finding it worse). */
const MORE: PreviewRun = { ...HONEST, deltas: [{ asset: { kind: 'native' }, before: 10n ** 18n, after: 10n ** 18n - FEE - 10n * COIN }] };

function setup(o: { demo: boolean; runs: (PreviewRun | Promise<PreviewRun>)[] }) {
  const chainId = o.demo ? 8453 : 84532;
  const tx = { chainId: `0x${chainId.toString(16)}`, nonce: '0x1', gas: '0x5208', maxFeePerGas: '0x2', maxPriorityFeePerGas: '0x1', to: OTHER, value: `0x${COIN.toString(16)}`, data: '0x' };
  const decoded = decodeApprovalRequest({ kind: 'evm_tx', chain: 'evm', address: ME, context: { chainId }, bytes: evmTxSigningPayload(parseEvmTxRequest(tx)) });
  let calls = 0;
  const source = { name: 'scripted', run: () => Promise.resolve(o.runs[Math.min(calls++, o.runs.length - 1)]!) } as unknown as PreviewSource;
  let now = T0;
  // `clock`: the n-th reading of the clock from now on throws (a fault of ours inside the re-check, before its result is kept).
  const fault = { on: false, stop: false, clock: 0 };
  const d = dom(document);
  const wp = windowPreview({
    d,
    decoded,
    from: ME,
    appName: 'SwapDemo',
    chains: [chainId],
    ...(o.demo ? { mainnetDemo: true as const } : {}),
    source: () => source,
    now: () => {
      if (fault.clock > 0 && --fault.clock === 0) throw new Error('a fault of ours');
      return now;
    },
    onAdded: () => {
      // `stop`: the window moves on in the same moment (a new request, an answer), then the fault.
      if (fault.stop) wp.stop();
      if (fault.on) throw new Error('a fault of ours');
    },
  });
  let placed = false;
  const root = renderApproval(d, decoded, 'SwapDemo', {
    envNetwork: 'testnet',
    testApp: o.demo,
    address: ME,
    parentOrigin: PARTNER,
    preview: (s: ApprovalSummary) => {
      const p = wp.place(s);
      placed = p !== null;
      return p;
    },
  });
  document.body.append(root);
  const slotEl = () => document.querySelector<HTMLElement>('.preview-slot');
  // The slot can't be drawn into (a fault of ours in showing anything at all) until it is mended.
  const breakSlot = () => {
    const el = slotEl() as HTMLElement;
    el.replaceChildren = () => {
      throw new Error('a fault of ours');
    };
    return () => Reflect.deleteProperty(el, 'replaceChildren');
  };
  return { wp, fault, placed: () => placed, later: (ms: number) => (now += ms), breakSlot, slotState: () => slotEl()?.dataset.state };
}

const settle = () => new Promise<void>((r) => setTimeout(r, 20));
beforeEach(() => resetDom());
afterEach(() => vi.useRealTimers());

describe('a fault of ours after the run, in the demo: Approve never held', () => {
  it('a press waiting for the first run, whose landing throws: the press goes, with the amber line', async () => {
    let land: (r: PreviewRun) => void = () => undefined;
    const s = setup({ demo: true, runs: [new Promise<PreviewRun>((r) => (land = r))] });
    expect(s.placed()).toBe(true);
    s.wp.start();
    const press = s.wp.beforeApprove();
    expect(press).not.toBeNull();
    s.fault.on = true;
    land(DOWN);
    expect(await press).toBe('go');
    expect(s.wp.busy).toBe(false);
    expect(s.slotState()).toBe('not-tried');
  });

  it('a press waiting for the first run, which lands worse and whose showing throws: still asked once more', async () => {
    let land: (r: PreviewRun) => void = () => undefined;
    const s = setup({ demo: true, runs: [new Promise<PreviewRun>((r) => (land = r))] });
    s.wp.start();
    const press = s.wp.beforeApprove();
    s.fault.on = true;
    land(MORE);
    expect(await press).toBe('ask');
    expect(s.wp.busy).toBe(false);
  });

  it('a re-check that finds it worse, whose showing throws: the decision stands, asked once more', async () => {
    const s = setup({ demo: true, runs: [HONEST, MORE] });
    s.wp.start();
    await settle();
    s.later(RECHECK_AFTER_MS + 1);
    s.fault.on = true;
    const press = s.wp.beforeApprove();
    expect(press).not.toBeNull();
    expect(await press).toBe('ask');
    expect(s.wp.busy).toBe(false);
  });

  it('a re-check that couldn’t be done, whose showing throws: the press goes', async () => {
    const s = setup({ demo: true, runs: [HONEST, { kind: 'unavailable', why: 'unsupported', cause: 'transaction' } as PreviewRun] });
    s.wp.start();
    await settle();
    s.later(RECHECK_AFTER_MS + 1);
    s.fault.on = true;
    expect(await s.wp.beforeApprove()).toBe('go');
    expect(s.wp.busy).toBe(false);
    expect(s.slotState()).toBe('not-tried');
  });

  for (const demo of [true, false]) {
    describe(`a landed result whose view can’t be built (demo: ${demo}): never “no result”, the press asks once`, () => {
      it('on a re-check: asked, with the amber line', async () => {
        const s = setup({ demo, runs: [HONEST, UNVIEWABLE] });
        s.wp.start();
        await settle();
        s.later(RECHECK_AFTER_MS + 1);
        expect(await s.wp.beforeApprove()).toBe('ask');
        expect(s.slotState()).toBe('not-tried');
        // Asked once only: the next press within 10 s goes through; after that it re-checks again.
        s.later(RECHECK_AFTER_MS / 2);
        expect(s.wp.beforeApprove()).toBeNull();
        s.later(RECHECK_AFTER_MS);
        expect(s.wp.beforeApprove()).not.toBeNull();
      });

      it('on the first run, a press waiting: asked, with the amber line', async () => {
        let land: (r: PreviewRun) => void = () => undefined;
        const s = setup({ demo, runs: [new Promise<PreviewRun>((r) => (land = r))] });
        s.wp.start();
        const press = s.wp.beforeApprove();
        land(UNVIEWABLE);
        expect(await press).toBe('ask');
        expect(s.slotState()).toBe('not-tried');
        // Asked once only: the next press is not held by it.
        expect(s.wp.beforeApprove()).toBeNull();
      });

      it('on the first run, no press waiting: the next press asks once, the one after goes', async () => {
        const s = setup({ demo, runs: [UNVIEWABLE] });
        s.wp.start();
        await settle();
        expect(s.slotState()).toBe('not-tried');
        expect(await s.wp.beforeApprove()).toBe('ask');
        expect(s.wp.beforeApprove()).toBeNull();
      });
    });
  }

  for (const demo of [true, false]) {
    describe(`a re-check fault (demo: ${demo}): asked at most once, and only with something on show`, () => {
      // The press reads the clock once, keeping the re-check's result the second time: that one throws.
      const faultBeforeKept = async (s: ReturnType<typeof setup>) => {
        s.wp.start();
        await settle();
        s.later(RECHECK_AFTER_MS + 1);
        s.fault.clock = 2;
        // Wrapped, so awaiting the setup doesn't await the press.
        return { press: s.wp.beforeApprove() };
      };

      it('a worse result read but never kept: asked with the amber line, the next press within 10 s goes', async () => {
        const s = setup({ demo, runs: [HONEST, MORE] });
        const { press } = await faultBeforeKept(s);
        expect(press).not.toBeNull();
        expect(await press).toBe('ask');
        expect(s.wp.busy).toBe(false);
        expect(s.slotState()).toBe('not-tried');
        s.later(RECHECK_AFTER_MS / 2);
        expect(s.wp.beforeApprove()).toBeNull();
        s.later(RECHECK_AFTER_MS);
        expect(s.wp.beforeApprove()).not.toBeNull();
      });

      it('…and the amber line can’t be shown either: asked, and the next press re-checks', async () => {
        const s = setup({ demo, runs: [HONEST, MORE] });
        const { press } = await faultBeforeKept(s);
        expect(press).not.toBeNull();
        const mend = s.breakSlot();
        expect(await press).toBe('ask');
        expect(s.wp.busy).toBe(false);
        mend();
        s.later(RECHECK_AFTER_MS / 2);
        expect(s.wp.beforeApprove()).not.toBeNull();
      });

      it('a fault after the worse result is on show: it stays on show, the next press within 10 s goes', async () => {
        const s = setup({ demo, runs: [HONEST, MORE] });
        s.wp.start();
        await settle();
        s.later(RECHECK_AFTER_MS + 1);
        s.fault.on = true;
        expect(await s.wp.beforeApprove()).toBe('ask');
        expect(s.slotState()).toBe('changed');
        s.later(RECHECK_AFTER_MS / 2);
        expect(s.wp.beforeApprove()).toBeNull();
      });

      it('a worse result kept but never shown, and the amber line can’t be shown either: nothing unseen is kept, the next press re-checks and asks with it on show', async () => {
        const s = setup({ demo, runs: [HONEST, MORE] });
        s.wp.start();
        await settle();
        s.later(RECHECK_AFTER_MS + 1);
        const press = s.wp.beforeApprove();
        expect(press).not.toBeNull();
        // Broken from here: showing the fresh worse result throws after it was kept, and so does the amber line.
        const mend = s.breakSlot();
        expect(await press).toBe('ask');
        expect(s.wp.busy).toBe(false);
        mend();
        s.later(RECHECK_AFTER_MS / 2);
        const again = s.wp.beforeApprove();
        expect(again).not.toBeNull();
        expect(await again).toBe('ask');
        expect(s.slotState()).toBe('changed');
      });
    });
  }

  it('a press waiting on a first run whose view can’t be built and whose showing throws: asked (the fallback view fails too)', async () => {
    let land: (r: PreviewRun) => void = () => undefined;
    const s = setup({ demo: true, runs: [new Promise<PreviewRun>((r) => (land = r))] });
    s.wp.start();
    const press = s.wp.beforeApprove();
    s.fault.on = true;
    land(UNVIEWABLE);
    expect(await press).toBe('ask');
  });

  it('a window that moved on as the fault came: never let through by the demo’s rule (first-run wait and re-check alike)', async () => {
    let land: (r: PreviewRun) => void = () => undefined;
    const a = setup({ demo: true, runs: [new Promise<PreviewRun>((r) => (land = r))] });
    a.wp.start();
    const press = a.wp.beforeApprove();
    a.fault.on = true;
    a.fault.stop = true;
    land(DOWN);
    expect(await press).toBe('ask');
    resetDom();
    const b = setup({ demo: true, runs: [HONEST, BLOCKED] });
    b.wp.start();
    await settle();
    b.later(RECHECK_AFTER_MS + 1);
    b.fault.on = true;
    b.fault.stop = true;
    expect(await b.wp.beforeApprove()).toBe('ask');
  });

  it('the test networks keep failing closed: the same faults hold the press once', async () => {
    let land: (r: PreviewRun) => void = () => undefined;
    const a = setup({ demo: false, runs: [new Promise<PreviewRun>((r) => (land = r))] });
    expect(a.placed()).toBe(true);
    a.wp.start();
    const first = a.wp.beforeApprove();
    a.fault.on = true;
    land(MORE);
    expect(await first).toBe('ask');
    resetDom();
    const b = setup({ demo: false, runs: [HONEST, MORE] });
    b.wp.start();
    await settle();
    b.later(RECHECK_AFTER_MS + 1);
    b.fault.on = true;
    expect(await b.wp.beforeApprove()).toBe('ask');
  });
});
