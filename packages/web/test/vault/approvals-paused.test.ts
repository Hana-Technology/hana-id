// D971 (the Tech Lead's wording decision of 2026-12-07): the approval queue carries the vault's word that a request is
// asked only because auto-approve is paused (approvals.ts `paused`) into the window's message as `autoApprovePaused`.
// The queue asks when it builds the message, never earlier, sends the flag only as `true`, never beside an
// auto-approve note, and a check that fails costs the line and nothing else.
import { type ApprovalSubject, parseWindowMessage, utf8 } from '@hana-id/core';
import { describe, expect, it } from 'vitest';
import { Approvals } from '../../src/vault/approvals.ts';
import { Launcher } from '../../src/vault/launcher.ts';
import { ENV, FakeLauncherView, FakeWindow, PARTNER, TestTimers, approveDigest, sleepReal } from './harness.ts';

const ADDRESS = '0x3fC91A3afd70395Cd496C647d5a6CC9D4B2b7FAD';
const subject = (text = 'hi'): ApprovalSubject => ({ kind: 'personal_sign', chain: 'evm', address: ADDRESS, context: {}, bytes: utf8(text) });

function make() {
  const timers = new TestTimers();
  const view = new FakeLauncherView();
  const opened: FakeWindow[] = [];
  const approvals = new Approvals({
    authOrigin: ENV.authOrigin,
    parentWindow: new FakeWindow('partner'),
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
  const connect = (): FakeWindow => {
    view.click();
    const popup = opened.at(-1)!;
    approvals.handleMessage({ data: { v: 1, t: 'hana:approve-hello' }, origin: ENV.authOrigin, source: popup, ports: [] });
    return popup;
  };
  const requests = (w: FakeWindow) => w.posted.map((p) => p.message).filter((m) => m.t === 'hana:approve-request');
  const answer = (w: FakeWindow, m: Record<string, unknown>, approved: boolean) =>
    approvals.handleMessage({ data: { v: 1, t: 'hana:approve-result', id: m.id, approved, digest: approveDigest(m) }, origin: ENV.authOrigin, source: w, ports: [] });
  return { approvals, connect, requests, answer };
}

const tick = () => sleepReal(5);

describe('the queue’s "auto-approve is paused" flag', () => {
  it('sent as `true` when the vault’s check says so, in a message the window accepts; absent with no check or a check that says no', async () => {
    const { approvals, connect, requests, answer } = make();
    const told = approvals.requestApproval(subject('a'), undefined, undefined, () => true);
    const plain = approvals.requestApproval(subject('b'));
    const no = approvals.requestApproval(subject('c'), undefined, undefined, () => false);
    const popup = connect();
    await tick();
    const [first] = requests(popup);
    expect(first).toMatchObject({ autoApprovePaused: true, position: 1, queued: 3 });
    expect(first).not.toHaveProperty('autoApprove');
    expect(parseWindowMessage(first, ['hana:approve-request'])).not.toBeNull();
    // The flag is no part of the approval: the digest of the message is the same without it, and that digest approves.
    const { autoApprovePaused: _flag, ...without } = first!;
    expect(approveDigest(first!)).toEqual(approveDigest(without));
    answer(popup, first!, true);
    expect(await told).toBe('approved');
    await tick();
    expect(requests(popup)[1]).not.toHaveProperty('autoApprovePaused');
    answer(popup, requests(popup)[1]!, false);
    expect(await plain).toBe('rejected');
    await tick();
    expect(requests(popup)[2]).not.toHaveProperty('autoApprovePaused');
    answer(popup, requests(popup)[2]!, true);
    expect(await no).toBe('approved');
  });

  it('asked when the request is put on screen, not when it joined the queue', async () => {
    const { approvals, connect, requests, answer } = make();
    // Not paused when the three join the queue (no window yet); paused by the time the window opens.
    let paused = false;
    const check = () => paused;
    const first = approvals.requestApproval(subject('a'), undefined, undefined, check);
    const second = approvals.requestApproval(subject('b'), undefined, undefined, check);
    const third = approvals.requestApproval(subject('c'), undefined, undefined, check);
    paused = true;
    const popup = connect();
    await tick();
    expect(requests(popup)).toHaveLength(1);
    expect(requests(popup)[0]).toMatchObject({ autoApprovePaused: true });
    // It stops being true while the first is on screen: the second, shown after, doesn't say it.
    paused = false;
    answer(popup, requests(popup)[0]!, true);
    expect(await first).toBe('approved');
    await tick();
    expect(requests(popup)[1]).not.toHaveProperty('autoApprovePaused');
    // And true again by the time the third is shown.
    paused = true;
    answer(popup, requests(popup)[1]!, true);
    expect(await second).toBe('approved');
    await tick();
    expect(requests(popup)[2]).toMatchObject({ autoApprovePaused: true });
    answer(popup, requests(popup)[2]!, false);
    expect(await third).toBe('rejected');
  });

  it('a check that throws costs the line only: the request is sent without it and can be approved', async () => {
    const { approvals, connect, requests, answer } = make();
    const done = approvals.requestApproval(subject(), undefined, undefined, () => {
      throw new Error('boom');
    });
    const popup = connect();
    await tick();
    expect(requests(popup)).toHaveLength(1);
    expect(requests(popup)[0]).not.toHaveProperty('autoApprovePaused');
    expect(parseWindowMessage(requests(popup)[0], ['hana:approve-request'])).not.toBeNull();
    answer(popup, requests(popup)[0]!, true);
    expect(await done).toBe('approved');
  });

  it('never beside an auto-approve note (the window would refuse the message): the note wins', async () => {
    const { approvals, connect, requests, answer } = make();
    const done = approvals.requestApproval(subject(), { label: 'Swaps', active: true, reason: 'daily_count_reached' }, undefined, () => true);
    const popup = connect();
    await tick();
    const [m] = requests(popup);
    expect(m).toMatchObject({ autoApprove: { label: 'Swaps', active: true, reason: 'daily_count_reached' } });
    expect(m).not.toHaveProperty('autoApprovePaused');
    expect(parseWindowMessage(m, ['hana:approve-request'])).not.toBeNull();
    answer(popup, m!, false);
    expect(await done).toBe('rejected');
  });
});
