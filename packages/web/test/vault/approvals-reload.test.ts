// D1118 (the load watcher's reload of a window whose files failed): what the vault's approval queue holds whatever a
// window does after it answered. A window that answered is a started page, which the watcher never reloads; this pins
// that, should a hello or a result still come from it, nothing is signed twice and nothing answered twice: a hello
// from the same window after the answer shows the next request (or nothing), and a repeated result for the answered
// id is told `rejected` and settles nothing.
import { type ApprovalSubject, utf8 } from '@hana-id/core';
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
  const hello = (w: FakeWindow) => approvals.handleMessage({ data: { v: 1, t: 'hana:approve-hello' }, origin: ENV.authOrigin, source: w, ports: [] });
  const connect = (): FakeWindow => {
    view.click();
    const popup = opened.at(-1)!;
    hello(popup);
    return popup;
  };
  const sent = (w: FakeWindow, t: string) => w.posted.map((p) => p.message).filter((m) => m.t === t);
  const answer = (w: FakeWindow, m: Record<string, unknown>, approved: boolean) =>
    approvals.handleMessage({ data: { v: 1, t: 'hana:approve-result', id: m.id, approved, digest: approveDigest(m) }, origin: ENV.authOrigin, source: w, ports: [] });
  return { approvals, connect, hello, sent, answer };
}

const tick = () => sleepReal(5);

describe('D1118: after an answer, a hello or a repeated result from the same window signs nothing more', () => {
  it('approved once: a later hello sends nothing again, and the same result again is told `rejected`', async () => {
    const { approvals, connect, hello, sent, answer } = make();
    let settled = 0;
    const done = approvals.requestApproval(subject()).then((o) => {
      settled += 1;
      return o;
    });
    const popup = connect();
    await tick();
    const [request] = sent(popup, 'hana:approve-request');
    answer(popup, request!, true);
    expect(await done).toBe('approved');
    // The same window says hello again (as a reloaded page would): no request is on show, none is sent again.
    hello(popup);
    await tick();
    expect(sent(popup, 'hana:approve-request')).toHaveLength(1);
    // The same approval again, for the id already answered: told `rejected`, and the request does not settle again.
    answer(popup, request!, true);
    await tick();
    const answered = sent(popup, 'hana:approve-answered').filter((m) => m.id === request!.id);
    expect(answered.map((m) => m.outcome)).toEqual(['approved', 'rejected']);
    expect(settled).toBe(1);
    expect(approvals.pending).toBe(0);
  });

  it('a hello before any answer shows the same request again (a reloaded window lost it), and it is answered once', async () => {
    const { approvals, connect, hello, sent, answer } = make();
    const done = approvals.requestApproval(subject());
    const popup = connect();
    await tick();
    hello(popup);
    await tick();
    const requests = sent(popup, 'hana:approve-request');
    expect(requests).toHaveLength(2);
    expect(requests[1]!.id).toBe(requests[0]!.id);
    answer(popup, requests[1]!, true);
    expect(await done).toBe('approved');
    answer(popup, requests[0]!, true);
    await tick();
    expect(sent(popup, 'hana:approve-answered').map((m) => m.outcome)).toEqual(['approved', 'rejected']);
  });
});
