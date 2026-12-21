import { describe, expect, it } from 'vitest';
import { CheckRegistry, type SmokeCheck } from '../checks.ts';
import { defaultChecks } from '../checks/index.ts';
import { parseArgs } from '../cli.ts';
import { ENGINES, parseEngines } from '../engines.ts';

describe('arguments', () => {
  it('an env, and the defaults', () => {
    expect(parseArgs(['sandbox-dev'])).toEqual({ env: 'sandbox-dev', force: false, engines: ['chromium'], checks: [], headless: false, resetProfiles: false });
  });
  it('the flags', () => {
    expect(parseArgs(['--force', 'sandbox-dev', '--engine', 'chromium', '--check', 'personal-sign, x', '--headless'])).toEqual({ env: 'sandbox-dev', force: true, engines: ['chromium'], checks: ['personal-sign', 'x'], headless: true, resetProfiles: false });
  });
  it('--reset-profiles, alone', () => {
    expect(parseArgs(['sandbox-dev', '--reset-profiles'])).toMatchObject({ env: 'sandbox-dev', resetProfiles: true });
    expect(() => parseArgs(['sandbox-dev', '--reset-profiles', '--force'])).toThrow(/no other option/u);
  });
  it('refuses no env, two envs, a bad name, an unknown flag or engine, a flag without value', () => {
    for (const argv of [[], ['a', 'b'], ['../x'], ['e', '--retry'], ['e', '--engine', 'firefox'], ['e', '--check']]) expect(() => parseArgs(argv), argv.join(' ')).toThrow();
  });
});

describe('engines', () => {
  it('Chromium only for now, as a list', () => {
    expect(ENGINES).toEqual(['chromium']);
    expect(parseEngines(undefined)).toEqual(['chromium']);
    expect(() => parseEngines('webkit')).toThrow(/knows chromium/u);
  });
});

describe('the check registry', () => {
  const check = (id: string): SmokeCheck => ({ id, title: id, run: async () => ({ kind: 'passed' }) });
  it('keeps order, selects by id, refuses duplicates, bad ids and unknown names', () => {
    const r = new CheckRegistry().register(check('a')).register(check('b-2'));
    expect(r.select().map((c) => c.id)).toEqual(['a', 'b-2']);
    expect(r.select(['b-2']).map((c) => c.id)).toEqual(['b-2']);
    expect(() => r.register(check('a'))).toThrow(/twice/u);
    expect(() => r.register(check('Bad id'))).toThrow(/lower-case/u);
    expect(() => r.select(['nope'])).toThrow(/unknown check/u);
  });
  it('the default checks: the personal_sign example first, calling no provider, then the four preview checks', () => {
    const checks = defaultChecks().select();
    expect(checks.map((c) => c.id)).toEqual(['personal-sign', 'unknown-call-84532', 'plain-send-84532', 'unknown-call-11155111', 'plain-send-11155111']);
    expect(checks[0]?.uses).toBeUndefined();
  });
});
