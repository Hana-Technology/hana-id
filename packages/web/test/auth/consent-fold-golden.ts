// D1058's proof that the switch off changes nothing: the automatic-approvals window for every policy of
// consent-fold-fixtures.ts (and the note, name and refusal variants), drawn by the approval page with piece 5's switch
// off, as HTML: once with every switch off, once with piece 3's ("Reject" first) on alone. The golden file
// `consent-fold-golden.json` was written by this very function running over the page's code before piece 5 (`next`
// @ 440e7c9b), and this file imports nothing piece 5 added. consent-fold.test.ts compares today's page with it.
//
// To write it again (only ever from code without piece 5): put approve-page.ts, render-consent.ts and
// render-approval.ts back as they were at 440e7c9b, run a test that writes
// `JSON.stringify(goldenConsentWindows(), null, 1)` to the file, then restore the files.
import { policyId, validateAutoApprovePolicy } from '@hana-id/core/policy';
import { vi } from 'vitest';
import { startApprovePage } from '../../src/auth/approve-page.ts';
import type { HanaEnv } from '../../src/hana-env.ts';
import { ENV, FakeWindow, PARTNER, asWindow, remoteWindow, resetDom } from './helpers.ts';
import { CONSENT_POLICIES } from './consent-fold-fixtures.ts';

export const GOLDEN_T0 = 1_800_000_000_000;

/** A policy's id, after the window's own validation (throws for an invalid fixture). */
export function idOfPolicy(pol: Record<string, unknown>): string {
  const v = validateAutoApprovePolicy(pol);
  if (!v.ok) throw new Error(`invalid policy fixture: ${JSON.stringify(v)}`);
  return policyId(v.policy);
}

/** The vault's message for `pol` (a test app unless `over` says otherwise). */
export function consentMessage(pol: Record<string, unknown>, over: Record<string, unknown> = {}): Record<string, unknown> & { id: string } {
  return { v: 1, t: 'hana:consent-request', id: 'c'.repeat(32), appName: 'E2E Partner', parentOrigin: PARTNER, policy: pol, policyId: idOfPolicy(pol), expiresAtMs: GOLDEN_T0 + 12 * 3_600_000, position: 1, queued: 1, testApp: true, ...over };
}

/** Every window the golden file holds, by name: the message the vault would send. */
export function consentWindowMessages(): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {};
  for (const [name, pol] of Object.entries(CONSENT_POLICIES)) out[name] = consentMessage(pol);
  const plain = CONSENT_POLICIES.plain as Record<string, unknown>;
  const { testApp: _t, ...live } = consentMessage(plain);
  out['plain: a live app'] = live;
  out['plain: the real-money demo note'] = consentMessage(plain, { mainnetDemo: true });
  // A name shaped like an address: the window doesn't show it (D970), so its sentences say "This app".
  out['multi: an app whose name isn’t shown'] = consentMessage(CONSENT_POLICIES.multi as Record<string, unknown>, { appName: `0x${'ab'.repeat(20)}` });
  out['plain: the shared-wallet line'] = consentMessage(plain, { otherAppsUnknown: true });
  out['a policy the window couldn’t check'] = consentMessage(plain, { policyId: 'a'.repeat(64) });
  return out;
}

/** The two envs of the golden file: everything off, and piece 3's switch alone. */
export const GOLDEN_ENVS: Readonly<Record<'off' | 'reject-first', HanaEnv>> = Object.freeze({ off: ENV, 'reject-first': Object.freeze({ ...ENV, rejectMainOnRed: true as const }) });

/** `#app`'s HTML for every window in each golden env, by "env / name". Uses fake timers itself. */
export function goldenConsentWindows(envs: Readonly<Record<string, HanaEnv>> = GOLDEN_ENVS): Record<string, string> {
  const out: Record<string, string> = {};
  vi.useFakeTimers();
  try {
    for (const [envName, env] of Object.entries(envs)) {
      for (const [name, msg] of Object.entries(consentWindowMessages())) {
        resetDom();
        vi.setSystemTime(GOLDEN_T0);
        const win = new FakeWindow('/approve');
        const vault = remoteWindow();
        win.opener = asWindow(vault);
        const page = startApprovePage({ win, env, isGesture: () => true });
        win.dispatch('focus');
        win.message(msg, ENV.vaultOrigin, vault);
        out[`${envName} / ${name}`] = (document.getElementById('app') as HTMLElement).innerHTML;
        page.stop();
      }
    }
  } finally {
    vi.useRealTimers();
  }
  return out;
}
