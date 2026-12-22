import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CheckRegistry, type SmokeCheck } from '../checks.ts';
import { defaultChecks } from '../checks/index.ts';
import { parseArgs } from '../cli.ts';
import { ENGINES, parseEngines } from '../engines.ts';

const PACKAGE = fileURLToPath(new URL('../../', import.meta.url));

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
    for (const argv of [[], ['a', 'b'], ['../x'], ['e', '--retry'], ['e', '--engine', 'firefox'], ['e', '--check'], ['e', '--check', ',']]) expect(() => parseArgs(argv), argv.join(' ')).toThrow();
  });
});

describe('a mistyped --check', () => {
  it('exits 3 with the known names, before the env is even read: no page, no cool-down stamp', () => {
    // An env that doesn't exist: were the checks picked any later, the message would be about it (and nothing could start).
    const r = spawnSync(join(PACKAGE, 'node_modules/.bin/tsx'), ['runner/main.ts', 'no-such-env', '--check', 'personal-sing'], { cwd: PACKAGE, encoding: 'utf8' });
    expect(r.status).toBe(3);
    expect(r.stderr).toMatch(/unknown check "personal-sing": registered are personal-sign,/u);
  }, 30_000);

  it('nothing runs between the page server opening and the try that closes it', () => {
    const main = readFileSync(join(PACKAGE, 'runner/main.ts'), 'utf8');
    expect(main).toMatch(/return EXIT\.refused;\n {2}\}\n {2}try \{\n {4}markStart\(stamp, now\);/u);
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
  it('the default checks: the personal_sign example first, calling no provider', () => {
    const checks = defaultChecks().select();
    expect(checks[0]?.id).toBe('personal-sign');
    expect(checks[0]?.uses).toBeUndefined();
  });
});
