// D1049's absolute proof that the switch off changes nothing: every reject-first fixture, and the automatic-approvals
// window (a red policy, a plain one and a refusal), drawn by the approval page with the switch off, as HTML. The
// golden file `reject-first-golden.json` was written by this very function running over the page's code before piece
// 3 (`next` @ 54b91303: approve-page.ts, render-approval.ts, render-consent.ts, preview/window-preview.ts as they were
// there), so it imports nothing piece 3 added. reject-first.test.ts compares today's switch-off page with it.
//
// To write it again (only ever from code without piece 3): put those four files back as they were at 54b91303, run a
// test that writes `JSON.stringify(goldenOffWindows(), null, 1)` to the file, then restore the files.
import { policyId, validateAutoApprovePolicy } from '@hana-id/core/policy';
import { vi } from 'vitest';
import { startApprovePage } from '../../src/auth/approve-page.ts';
import { policyJson } from '../../../core/test/policy-fixtures.ts';
import type { HanaEnv } from '../../src/hana-env.ts';
import { ENV, FakeWindow, PARTNER, asWindow, remoteWindow, resetDom } from './helpers.ts';
import { FIXTURES, SPONSOR_ENV, SPONSOR_NOW_MS } from './reject-first-fixtures.ts';

const T0 = 1_800_000_000_000;

/** The consent windows the golden file holds, by name: the message the vault would send. */
function consentWindows(): Record<string, Record<string, unknown>> {
  const v = validateAutoApprovePolicy(policyJson());
  if (!v.ok) throw new Error('fixture policy is invalid');
  const red = JSON.parse(JSON.stringify(v.policy)) as Record<string, unknown>;
  const plain = JSON.parse(JSON.stringify(red).replace(/"addressArgs":"any"/gu, '"addressArgs":"self-or-listed"')) as Record<string, unknown>;
  const idOf = (pol: Record<string, unknown>) => {
    const c = validateAutoApprovePolicy(pol);
    if (!c.ok) throw new Error('invalid');
    return policyId(c.policy);
  };
  const consent = (pol: Record<string, unknown>, id: string) => ({ v: 1, t: 'hana:consent-request', id: 'c'.repeat(32), appName: 'Partner App', parentOrigin: PARTNER, policy: pol, policyId: id, expiresAtMs: T0 + 3_600_000, position: 1, queued: 1 });
  return {
    'consent: a red line': consent(red, idOf(red)),
    'consent: no red line': consent(plain, idOf(plain)),
    'consent: a policy the window couldn’t check': consent(plain, 'a'.repeat(64)),
  };
}

/** Every window's `#app` HTML with the switch off (ENV: no `rejectMainOnRed`), by name; `over` on top of the test env. Uses fake timers itself. */
export function goldenOffWindows(over: Partial<HanaEnv> = {}): Record<string, string> {
  const out: Record<string, string> = {};
  const draw = (name: string, msg: Record<string, unknown>, sponsor: boolean) => {
    resetDom();
    vi.setSystemTime(sponsor ? SPONSOR_NOW_MS : T0);
    const win = new FakeWindow('/approve');
    const vault = remoteWindow();
    win.opener = asWindow(vault);
    const page = startApprovePage({ win, env: { ...ENV, ...(sponsor ? SPONSOR_ENV : {}), ...over }, isGesture: () => true });
    win.dispatch('focus');
    win.message(msg, ENV.vaultOrigin, vault);
    out[name] = (document.getElementById('app') as HTMLElement).innerHTML;
    page.stop();
  };
  vi.useFakeTimers();
  try {
    for (const f of FIXTURES) {
      const m = f.make();
      m.id = 'f'.repeat(32);
      draw(f.name, m, f.sponsor === true);
    }
    for (const [name, m] of Object.entries(consentWindows())) draw(name, m, false);
  } finally {
    vi.useRealTimers();
  }
  return out;
}
