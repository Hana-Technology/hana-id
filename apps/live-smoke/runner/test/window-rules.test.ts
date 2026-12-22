import { describe, expect, it } from 'vitest';
import { defaultChecks } from '../checks/index.ts';
import { windowChecks } from '../checks/window-checks.ts';
import { CLOSE_4001_MAX_MS, FAILED_LOADS, PENDING_HOLD_MS, RELOAD_SHOW_MS, SETTLE_MS, closedIn, isOneSignature, signedOnce, tryAgainHarnessLimit, withoutOwnAborts } from '../checks/window-rules.ts';
import { classify, mayRetry } from '../verdicts.ts';
import { ORIGINS } from './fixtures.ts';

const SIG = `0x${'ab'.repeat(65)}`;

describe('the approval window checks', () => {
  it('are registered after the example, call no provider, and run in every engine', () => {
    const ids = defaultChecks().select().map((c) => c.id);
    expect(ids.filter((id) => id === 'personal-sign' || id.startsWith('window-'))).toEqual(['personal-sign', 'window-reload', 'window-close', 'window-try-again']);
    for (const c of windowChecks) {
      expect(c.uses).toBeUndefined();
      expect(c.engines).toBeUndefined();
    }
  });
});

describe('timing bounds', () => {
  it('the close bound is above the local stack\'s 3 s and the vault\'s 0.5 s poll, and no looser than 6 s', () => {
    expect(CLOSE_4001_MAX_MS).toBeGreaterThan(3_000);
    expect(CLOSE_4001_MAX_MS).toBeLessThanOrEqual(6_000);
  });
  it('a reloaded window shows its request within 2 s', () => expect(RELOAD_SHOW_MS).toBe(2_000));
  it('the request is held pending 3 s, a second result watched for 1.5 s, and a failing window loads twice', () => {
    expect(PENDING_HOLD_MS).toBe(3_000);
    expect(SETTLE_MS).toBe(1_500);
    expect(FAILED_LOADS).toBe(2);
  });
  it('a missing or impossible time fails even with the right result', () => {
    const rejected = { results: ['rejected'], code: '4001', output: 'User rejected' };
    expect(closedIn(rejected, null)).toMatchObject({ met: false, expectation: expect.stringContaining(`not within ${CLOSE_4001_MAX_MS} ms`) });
    expect(closedIn(rejected, Number.NaN).met).toBe(false);
    expect(closedIn(rejected, -1).met).toBe(false);
  });
  it('a 4001 at the bound passes, one past it or none at all fails', () => {
    const rejected = { results: ['rejected'], code: '4001', output: 'User rejected' };
    expect(closedIn(rejected, 2_900).met).toBe(true);
    expect(closedIn(rejected, CLOSE_4001_MAX_MS).met).toBe(true);
    expect(closedIn(rejected, CLOSE_4001_MAX_MS + 1)).toMatchObject({ met: false, expectation: expect.stringContaining(`after ${CLOSE_4001_MAX_MS + 1} ms`) });
    expect(closedIn({ results: [], code: null, output: '' }, null)).toMatchObject({ met: false, expectation: expect.stringContaining('no result not within') });
  });
});

describe('signedOnce and closedIn', () => {
  it('one signed result with one signature passes', () => {
    expect(isOneSignature(SIG)).toBe(true);
    expect(signedOnce({ results: ['signed'], code: null, output: SIG }).met).toBe(true);
  });
  it('two results, a rejection, or an output that is not one signature fails', () => {
    expect(signedOnce({ results: ['signed', 'signed'], code: null, output: SIG })).toMatchObject({ met: false, expectation: expect.stringContaining('signed, signed') });
    expect(signedOnce({ results: ['rejected'], code: '4001', output: 'x' })).toMatchObject({ met: false, expectation: expect.stringContaining('(code 4001)') });
    expect(signedOnce({ results: ['signed'], code: null, output: SIG + SIG.slice(2) })).toMatchObject({ met: false, expectation: expect.stringContaining('not one signature') });
    expect(isOneSignature('0x1234')).toBe(false);
  });
  it('a close that signed, or gave another code, fails', () => {
    expect(closedIn({ results: ['signed'], code: null, output: SIG }, 1_000).met).toBe(false);
    expect(closedIn({ results: ['error'], code: '-32603', output: 'x' }, 1_000).met).toBe(false);
    expect(closedIn({ results: ['rejected', 'rejected'], code: '4001', output: 'x' }, 1_000).met).toBe(false);
  });
});

describe('verdicts', () => {
  const ev = { ourHosts: ORIGINS.ourHosts, providerHosts: ORIGINS.providerHosts };
  it('the check\'s own blocked files are not counted; a real failure of the same host beside them still is', () => {
    const own = { host: 'auth.ours.test', timedOut: false };
    expect(withoutOwnAborts([own, own, { host: 'near-one.test', timedOut: true }], 'auth.ours.test', 2)).toEqual([{ host: 'near-one.test', timedOut: true }]);
    expect(withoutOwnAborts([own, own, { host: 'auth.ours.test', timedOut: true }], 'auth.ours.test', 2)).toEqual([{ host: 'auth.ours.test', timedOut: true }]);
    expect(withoutOwnAborts([own, own, own], 'auth.ours.test', 2)).toEqual([own]);
  });
  it('each guard holds with the check\'s own failures not first: another host, a timeout and CORS are kept', () => {
    const own = { host: 'auth.ours.test', timedOut: false };
    const other = { host: 'vault.ours.test', timedOut: false };
    const slow = { host: 'auth.ours.test', timedOut: true };
    const cors = { host: 'auth.ours.test', timedOut: false, cors: true };
    expect(withoutOwnAborts([other, own, own], 'auth.ours.test', 2)).toEqual([other]);
    expect(withoutOwnAborts([slow, own, own], 'auth.ours.test', 2)).toEqual([slow]);
    expect(withoutOwnAborts([cors, own, own], 'auth.ours.test', 2)).toEqual([cors]);
    expect(withoutOwnAborts([other, slow, cors, own], 'auth.ours.test', 2)).toEqual([other, slow, cors]);
    expect(withoutOwnAborts([own, other], 'auth.ours.test', 0)).toEqual([own, other]);
  });
  it('a miss with every host answering is ours, and never retried', () => {
    const v = classify({ ...ev, responses: [{ host: 'vault.ours.test', status: 200 }], expectationMet: false, expectation: 'x' });
    expect(v).toEqual({ kind: 'ours', reason: 'expected x' });
    expect(mayRetry(v, false)).toBe(false);
  });
  it('a vault or API 5xx is ours and named; a NEAR RPC down is the provider\'s', () => {
    expect(classify({ ...ev, responses: [{ host: 'api.ours.test', status: 502 }], expectationMet: false, expectation: 'x' })).toMatchObject({ kind: 'ours', reason: expect.stringContaining('api.ours.test') });
    expect(classify({ ...ev, failures: [{ host: 'near-one.test', timedOut: true }], expectationMet: false, expectation: 'x' })).toMatchObject({ kind: 'provider', host: 'near-one.test' });
  });
  it('Try again whose line stays on show is a harness limit in WebKit only', () => {
    expect(tryAgainHarnessLimit('webkit', true)).toMatchObject({ kind: 'harness', reason: expect.stringContaining('harness limit') });
    expect(tryAgainHarnessLimit('webkit', false)).toBeNull();
    expect(tryAgainHarnessLimit('chromium', true)).toBeNull();
  });
});
