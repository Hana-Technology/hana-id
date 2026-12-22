// M5f (the Solana and Sui mainnet plan, section 2.5): the window's word that it takes the wide `ownAddresses`
// (hana:approve-takes { own: 2 }, right before its hello). The queue sends the wide form only to a window that said
// so, and only beside a request that has one; every other window gets exactly today's message. A request that needs
// the wide form (a Sodax deposit from Sui) is never sent to a window that didn't say so: it ends `reload`, and a window
// left with nothing to show is closed.
import { type ApprovalSubject, type OwnAddresses, parseWindowMessage, utf8 } from '@hana-id/core';
import { describe, expect, it } from 'vitest';
import { Approvals, type WindowOwnAddresses } from '../../src/vault/approvals.ts';
import { Launcher } from '../../src/vault/launcher.ts';
import { ENV, FakeLauncherView, FakeWindow, PARTNER, TestTimers, approveDigest, sleepReal } from './harness.ts';
import { subjectOf, swapFixture } from '../../../core/test/sodax-subjects.ts';

const EVM = '0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826';
const STELLAR = 'GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57';
const SUI = `0x${'6c'.repeat(32)}`;
const NARROW: OwnAddresses = { evm: EVM, stellar: STELLAR };
const WIDE: OwnAddresses = { evm: EVM, stellar: STELLAR, sui: SUI };
// The queue's own checks only need a subject the window's validator takes; the Sui one needs `sui` equal to its address.
const evmSubject = (): ApprovalSubject => subjectOf(swapFixture('Base USDC → Stellar USDC'));
const suiSubject = (): ApprovalSubject => ({ kind: 'sui_tx', chain: 'sui', address: SUI, context: { suiNetwork: 'mainnet' }, bytes: Uint8Array.of(0, 1, 2) }) as ApprovalSubject;
const personal = (): ApprovalSubject => ({ kind: 'personal_sign', chain: 'evm', address: EVM, context: {}, bytes: utf8('hi') });

function make() {
  const timers = new TestTimers();
  const view = new FakeLauncherView();
  const opened: FakeWindow[] = [];
  const parent = new FakeWindow('partner');
  const approvals = new Approvals({
    authOrigin: ENV.authOrigin,
    parentWindow: parent,
    appName: 'Partner',
    parentOrigin: PARTNER,
    open: (url, name, features) => {
      const w = new FakeWindow(url, name, features);
      opened.push(w);
      return w;
    },
    launcher: new Launcher(view, () => undefined, timers),
    timers,
    now: () => timers.now,
    onStop: () => undefined,
  });
  const say = (w: FakeWindow, data: Record<string, unknown>) => approvals.handleMessage({ data: { v: 1, ...data }, origin: ENV.authOrigin, source: w, ports: [] });
  const connect = (takes: boolean | 2 | 3): FakeWindow => {
    view.click();
    const popup = opened.at(-1)!;
    if (takes) say(popup, { t: 'hana:approve-takes', own: takes === true ? 2 : takes });
    say(popup, { t: 'hana:approve-hello' });
    return popup;
  };
  const requests = (w: FakeWindow) => w.posted.map((p) => p.message).filter((m) => m.t === 'hana:approve-request');
  const answer = (w: FakeWindow, m: Record<string, unknown>, approved: boolean) => say(w, { t: 'hana:approve-result', id: m.id, approved, digest: approveDigest(m) });
  return { approvals, connect, requests, answer, say, parent };
}

const tick = () => sleepReal(5);
const own = (narrow: OwnAddresses | null, wide: OwnAddresses | null, needsTakes = false): WindowOwnAddresses => ({ narrow, wide, needsTakes });

describe('the takes-gate', () => {
  it('a window that said it takes the wide form gets it, in a message its validator takes', async () => {
    const { approvals, connect, requests, answer } = make();
    const done = approvals.requestApproval(suiSubject(), undefined, undefined, undefined, own(null, WIDE, true));
    const popup = connect(true);
    await tick();
    const [m] = requests(popup);
    expect(m!.ownAddresses).toEqual(WIDE);
    expect(parseWindowMessage(m, ['hana:approve-request'])).not.toBeNull();
    answer(popup, m!, true);
    expect(await done).toBe('approved');
  });

  it('H an older window (no takes): a Sui deposit is never sent, ends `reload`, and the window with nothing else is closed', async () => {
    const { approvals, connect, requests } = make();
    const done = approvals.requestApproval(suiSubject(), undefined, undefined, undefined, own(null, WIDE, true));
    const popup = connect(false);
    expect(await done).toBe('reload');
    expect(requests(popup)).toEqual([]);
    expect(popup.posted.map((p) => p.message.t)).toContain('hana:approve-close');
    expect(popup.closed).toBe(true);
  });

  it('H an older window: the next request in the queue still shows, as today', async () => {
    const { approvals, connect, requests, answer } = make();
    const sui = approvals.requestApproval(suiSubject(), undefined, undefined, undefined, own(null, WIDE, true));
    const evm = approvals.requestApproval(personal());
    const popup = connect(false);
    expect(await sui).toBe('reload');
    await tick();
    const [m] = requests(popup);
    expect(m).toMatchObject({ kind: 'personal_sign', position: 1, queued: 1 });
    expect(m).not.toHaveProperty('ownAddresses');
    answer(popup, m!, true);
    expect(await evm).toBe('approved');
  });

  it('H an older window: an EVM request with a wide form gets today’s narrow form (or none), byte for byte', async () => {
    for (const narrow of [NARROW, null]) {
      const { approvals, connect, requests } = make();
      void approvals.requestApproval(evmSubject(), undefined, undefined, undefined, own(narrow, WIDE_EVM, false));
      const popup = connect(false);
      await tick();
      const [m] = requests(popup);
      if (narrow) expect(m!.ownAddresses).toEqual(NARROW);
      else expect(m).not.toHaveProperty('ownAddresses');
      approvals.cancelAll();
    }
  });

  it('a window that takes it, beside a request with no wide form, gets today’s message (never a wide one made up)', async () => {
    const { approvals, connect, requests } = make();
    void approvals.requestApproval(evmSubject(), undefined, undefined, undefined, own(NARROW, null, false));
    const popup = connect(true);
    await tick();
    expect(requests(popup)[0]!.ownAddresses).toEqual(NARROW);
    approvals.cancelAll();
  });

  it('a bare OwnAddresses (today’s call) sends its two keys only, whatever the window takes', async () => {
    const { approvals, connect, requests } = make();
    void approvals.requestApproval(evmSubject(), undefined, undefined, undefined, { ...NARROW, sui: SUI });
    const popup = connect(true);
    await tick();
    expect(requests(popup)[0]!.ownAddresses).toEqual(NARROW);
    approvals.cancelAll();
  });

  it('H takes counts only for the hello that follows it from the same window: another window’s takes, or a stale one, does not', async () => {
    const { approvals, connect, requests, say } = make();
    const stranger = new FakeWindow('elsewhere');
    say(stranger, { t: 'hana:approve-takes', own: 2 });
    const done = approvals.requestApproval(suiSubject(), undefined, undefined, undefined, own(null, WIDE, true));
    const popup = connect(false);
    expect(await done).toBe('reload');
    expect(requests(popup)).toEqual([]);
  });

  it('H a reloaded window that no longer says takes loses the wide form', async () => {
    const { approvals, connect, requests, say } = make();
    const first = approvals.requestApproval(suiSubject(), undefined, undefined, undefined, own(null, WIDE, true));
    const popup = connect(true);
    await tick();
    expect(requests(popup)).toHaveLength(1);
    // The page reloads as an older one (hello alone): the request on show is not sent to it again.
    say(popup, { t: 'hana:approve-hello' });
    expect(await first).toBe('reload');
    expect(requests(popup)).toHaveLength(1);
  });

  it('a partner-opened window that says takes before its hello is adopted with it', async () => {
    const { approvals, requests, say, parent } = make();
    const done = approvals.requestApproval(suiSubject(), undefined, undefined, undefined, own(null, WIDE, true));
    const popup = new FakeWindow(`${ENV.authOrigin}/approve?from=partner&v=x`, 'p', 'popup', parent);
    say(popup, { t: 'hana:approve-takes', own: 2 });
    say(popup, { t: 'hana:approve-hello' });
    await tick();
    expect(requests(popup)[0]!.ownAddresses).toEqual(WIDE);
    approvals.cancelAll();
    expect(await done).toBe('cancelled');
  });

  it('H a takes message that isn’t exactly { own: 2 } is no takes', async () => {
    const { approvals, requests, say, connect } = make();
    const done = approvals.requestApproval(suiSubject(), undefined, undefined, undefined, own(null, WIDE, true));
    const popup = connect(false);
    // Too late anyway, and malformed: neither makes the window take it.
    say(popup, { t: 'hana:approve-takes', own: 3 });
    expect(await done).toBe('reload');
    expect(requests(popup)).toEqual([]);
  });
});

const WIDE_EVM: OwnAddresses = { evm: EVM, stellar: STELLAR, sui: SUI };

// M6g: a Solana-signed Sodax deposit needs a window that said `own: 3` (it takes the details too); its details go only
// beside the wide form, to such a window. A Sui deposit still needs 2 or more; every other request is today's message.
describe('the takes-gate, level 3 (a Solana deposit’s details)', () => {
  const SOLANA = 'GQfGhEZAygXHyvqKG5D8nCyJAzEcSvxezp8w8zcdBHL2';
  const SOLANA_WIDE: OwnAddresses = { evm: EVM, stellar: STELLAR, solana: SOLANA };
  const solanaSubject = (): ApprovalSubject => ({ kind: 'solana_tx', chain: 'solana', address: SOLANA, context: { solanaNetwork: 'mainnet' }, bytes: Uint8Array.of(1, 0, 1, 2) }) as ApprovalSubject;
  const solanaOwn = (data: `0x${string}` = '0xabcd'): WindowOwnAddresses => ({ narrow: null, wide: SOLANA_WIDE, needsTakes: false, sodaxData: data });

  it('a window that said 3 gets the details beside the wide form, in a message its validator takes', async () => {
    const { approvals, connect, requests, answer } = make();
    const done = approvals.requestApproval(solanaSubject(), undefined, undefined, undefined, solanaOwn());
    const popup = connect(3);
    await tick();
    const [m] = requests(popup);
    expect(m!.ownAddresses).toEqual(SOLANA_WIDE);
    expect(m!.sodaxData).toBe('0xabcd');
    expect(parseWindowMessage(m, ['hana:approve-request'])).not.toBeNull();
    answer(popup, m!, true);
    expect(await done).toBe('approved');
  });

  it('H a window that said 2, or nothing: never sent, ends `reload`; the details never posted', async () => {
    for (const takes of [2, false] as const) {
      const { approvals, connect, requests } = make();
      const done = approvals.requestApproval(solanaSubject(), undefined, undefined, undefined, solanaOwn());
      const popup = connect(takes);
      expect(await done, String(takes)).toBe('reload');
      expect(requests(popup)).toEqual([]);
      expect(JSON.stringify(popup.posted.map((p) => p.message))).not.toContain('abcd');
    }
  });

  it('H a takes word from another window doesn’t count for this one’s hello', async () => {
    const { approvals, connect, say, requests } = make();
    const done = approvals.requestApproval(solanaSubject(), undefined, undefined, undefined, solanaOwn());
    say(new FakeWindow('elsewhere'), { t: 'hana:approve-takes', own: 3 });
    const popup = connect(false);
    expect(await done).toBe('reload');
    expect(requests(popup)).toEqual([]);
  });

  it('a window that said 3 still takes a Sui deposit (2 or more) and today’s requests, without any details', async () => {
    const { approvals, connect, requests, answer } = make();
    const sui = approvals.requestApproval(suiSubject(), undefined, undefined, undefined, own(null, WIDE, true));
    const evm = approvals.requestApproval(personal());
    const popup = connect(3);
    await tick();
    const [a] = requests(popup);
    expect(a!.ownAddresses).toEqual(WIDE);
    expect('sodaxData' in a!).toBe(false);
    answer(popup, a!, true);
    expect(await sui).toBe('approved');
    await tick();
    const b = requests(popup).at(-1)!;
    expect('sodaxData' in b).toBe(false);
    expect('ownAddresses' in b).toBe(false);
    answer(popup, b, true);
    expect(await evm).toBe('approved');
  });

  it('details without the wide form are never queued as needing 3, and never sent', async () => {
    const { approvals, connect, requests, answer } = make();
    const done = approvals.requestApproval(solanaSubject(), undefined, undefined, undefined, { narrow: null, wide: null, needsTakes: false, sodaxData: '0xabcd' });
    const popup = connect(3);
    await tick();
    const [m] = requests(popup);
    expect('sodaxData' in m!).toBe(false);
    answer(popup, m!, false);
    expect(await done).toBe('rejected');
  });
});
