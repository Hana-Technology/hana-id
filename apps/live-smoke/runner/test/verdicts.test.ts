import { describe, expect, it } from 'vitest';
import { classify, describeVerdict, EXIT, exitCodeFor, mayRetry, type Evidence, type Verdict } from '../verdicts.ts';
import { ORIGINS } from './fixtures.ts';

const base: Evidence = { ourHosts: ORIGINS.ourHosts, providerHosts: ORIGINS.providerHosts, expectationMet: true, expectation: 'the card' };

describe('classify: the plan\'s evidence table', () => {
  it('passes when the expectation is met and nothing refused', () => {
    expect(classify({ ...base, responses: [{ host: 'base-one.test', status: 200 }, { host: 'vault.ours.test', status: 200 }] })).toEqual({ kind: 'passed' });
  });
  it('a CSP refusal or a provider missing from connect-src is ours, even when the expectation was met', () => {
    expect(classify({ ...base, cspBlocked: ['base-one.test'] })).toMatchObject({ kind: 'ours', reason: expect.stringContaining('Content Security Policy') });
    expect(classify({ ...base, connectSrcMissing: ['sep-two.test'] })).toMatchObject({ kind: 'ours', reason: expect.stringContaining('sep-two.test') });
  });
  it('CORS on a provider is the provider\'s, named', () => {
    expect(classify({ ...base, expectationMet: false, failures: [{ host: 'sep-two.test', timedOut: false, cors: true }] })).toMatchObject({ kind: 'provider', host: 'sep-two.test', cause: 'cors' });
  });
  it('429, 403 and a JSON-RPC limit error are provider quota, and say real sign-ins may be hit', () => {
    for (const r of [{ host: 'sep-two.test', status: 429 }, { host: 'sep-two.test', status: 403 }, { host: 'sep-two.test', status: 200, limitError: true }]) {
      const v = classify({ ...base, responses: [r] });
      expect(v).toMatchObject({ kind: 'provider', host: 'sep-two.test', cause: 'quota' });
      expect(describeVerdict(v)).toMatch(/real sign-ins/u);
    }
  });
  it('a provider 5xx or no answer is slow or down; our host 5xx is ours', () => {
    expect(classify({ ...base, expectationMet: false, responses: [{ host: 'base-two.test', status: 502 }] })).toMatchObject({ kind: 'provider', host: 'base-two.test', cause: 'slow-or-down' });
    expect(classify({ ...base, expectationMet: false, failures: [{ host: 'near-one.test', timedOut: true }] })).toMatchObject({ kind: 'provider', cause: 'slow-or-down', reason: expect.stringContaining('timeout') });
    expect(classify({ ...base, responses: [{ host: 'auth.ours.test', status: 503 }, { host: 'base-two.test', status: 502 }] })).toMatchObject({ kind: 'ours', reason: expect.stringContaining('auth.ours.test') });
  });
  it('both providers answered 200 and the window still disagrees: ours', () => {
    const v = classify({ ...base, expectationMet: false, responses: [{ host: 'base-one.test', status: 200 }, { host: 'base-two.test', status: 200 }] });
    expect(v).toEqual({ kind: 'ours', reason: 'expected the card' });
  });
  it('a 429 from a host that is not a provider is not called provider quota', () => {
    expect(classify({ ...base, expectationMet: false, responses: [{ host: 'elsewhere.test', status: 429 }] }).kind).toBe('ours');
  });
});

describe('exit codes', () => {
  const p: Verdict = { kind: 'passed' };
  it('0 when all passed (owed by hand does not fail), 1 on anything of ours, 2 on only other trouble', () => {
    expect(exitCodeFor([p, p])).toBe(EXIT.passed);
    expect(exitCodeFor([p, { kind: 'owed-by-hand', reason: 'x' }])).toBe(0);
    expect(exitCodeFor([p, { kind: 'ours', reason: 'x' }, { kind: 'provider', host: 'h', cause: 'quota', reason: 'x' }])).toBe(EXIT.ours);
    for (const v of [{ kind: 'provider', host: 'h', cause: 'cors', reason: 'x' }, { kind: 'harness', reason: 'x' }, { kind: 'wallet-low', chainId: 1, reason: 'x' }, { kind: 'not-run-budget', host: 'h', reason: 'x' }] as Verdict[]) {
      expect(exitCodeFor([p, v])).toBe(EXIT.trouble);
    }
  });
  it('2 when nothing passed at all (nothing ran, or only owed by hand)', () => {
    expect(exitCodeFor([])).toBe(2);
    expect(exitCodeFor([{ kind: 'owed-by-hand', reason: 'x' }])).toBe(2);
  });
  it('the codes are 0, 1, 2 and 3', () => {
    expect(EXIT).toEqual({ passed: 0, ours: 1, trouble: 2, refused: 3 });
  });
});

describe('mayRetry', () => {
  it('once, and only on a provider timeout or 5xx', () => {
    const slow: Verdict = { kind: 'provider', host: 'h', cause: 'slow-or-down', reason: 'x' };
    expect(mayRetry(slow, false)).toBe(true);
    expect(mayRetry(slow, true)).toBe(false);
    for (const cause of ['quota', 'cors', 'refused'] as const) expect(mayRetry({ ...slow, cause }, false)).toBe(false);
    expect(mayRetry({ kind: 'ours', reason: 'csp' }, false)).toBe(false);
  });
});
