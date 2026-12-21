import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { Budget, capsFor, readBudgetFile } from '../budget.ts';
import { cooldownCheck, markStart, readLastStart } from '../cooldown.ts';
import { MAX_INBOX_READS } from '../signin/signin.ts';
import { ORIGINS } from './fixtures.ts';

describe('the budget', () => {
  it('the checked-in file is valid and its cool-down is 20 minutes', () => {
    const f = readBudgetFile();
    expect(f.cooldownMinutes).toBe(20);
    expect(f.caps.evmPreviewProvider).toBeGreaterThan(0);
    expect(f.caps.nearRpc).toBeGreaterThan(0);
    expect(f.caps.inbox).toBe(32);
  });

  it('the checked-in file caps the test inbox at 32: the 33rd read is refused, nothing more counted', () => {
    const budget = new Budget(capsFor(ORIGINS, readBudgetFile()));
    for (let i = 0; i < 32; i++) expect(budget.take('api.agentmail.to')).toBe(true);
    expect(budget.take('api.agentmail.to')).toBe(false);
    expect(budget.spentOf('api.agentmail.to')).toBe(32);
    expect(MAX_INBOX_READS).toBeLessThan(32);
  });

  it('refuses a file without an inbox cap', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'lsr-budget-')), 'budget.json');
    writeFileSync(path, JSON.stringify({ caps: { evmPreviewProvider: 12, nearRpc: 20 }, cooldownMinutes: 20 }));
    expect(() => readBudgetFile(pathToFileURL(path))).toThrow(/caps\.inbox/u);
  });

  it('refuses a file without positive integer caps', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lsr-budget-'));
    const path = join(dir, 'b.json');
    writeFileSync(path, JSON.stringify({ caps: { evmPreviewProvider: 0, nearRpc: 3, inbox: 32 }, cooldownMinutes: 20 }));
    expect(() => readBudgetFile(pathToFileURL(path))).toThrow(/positive integers/u);
  });

  it('caps every preview provider and NEAR RPC host of the manifest, and nothing of ours', () => {
    const caps = capsFor(ORIGINS, { caps: { evmPreviewProvider: 12, nearRpc: 20, inbox: 32 }, cooldownMinutes: 20 });
    expect(Object.fromEntries(caps)).toEqual({ 'base-one.test': 12, 'base-two.test': 12, 'sep-one.test': 12, 'sep-two.test': 12, 'near-one.test': 20, 'near-two.test': 20, 'near-three.test': 20, 'api.agentmail.to': 32 });
  });

  it('denies a check whose planned calls would pass a cap, and any use of a host that refused us', () => {
    const b = new Budget(new Map([['p.test', 4]]));
    expect(b.deny({ 'p.test': 4 })).toBeNull();
    for (let i = 0; i < 3; i++) b.spend('p.test');
    expect(b.deny({ 'p.test': 1 })).toBeNull();
    expect(b.deny({ 'p.test': 2 })).toMatchObject({ host: 'p.test', why: 'cap', detail: expect.stringContaining('3 of 4') });
    b.refuse('p.test', 'HTTP 429');
    b.refuse('p.test', 'HTTP 403');
    expect(b.deny({ 'p.test': 0 })).toMatchObject({ why: 'refused', detail: expect.stringContaining('HTTP 429') });
  });

  it('take: counts one call under the cap, refuses at the cap or after a refusal, counts an uncapped host', () => {
    const b = new Budget(new Map([['p.test', 2]]));
    expect(b.take('p.test')).toBe(true);
    expect(b.take('p.test')).toBe(true);
    expect(b.take('p.test')).toBe(false);
    expect(b.spentOf('p.test')).toBe(2);
    expect(b.take('mail.test')).toBe(true);
    b.refuse('mail.test', 'HTTP 429');
    expect(b.take('mail.test')).toBe(false);
  });

  it('uncapped hosts are only counted; the table and over-cap list show spend against caps', () => {
    const b = new Budget(new Map([['p.test', 1]]));
    b.spend('ours.test');
    b.spend('p.test');
    b.spend('p.test');
    expect(b.deny({ 'ours.test': 100 })).toBeNull();
    expect(b.table()).toEqual([
      { host: 'ours.test', spent: 1, cap: null, refused: null },
      { host: 'p.test', spent: 2, cap: 1, refused: null },
    ]);
    expect(b.overCap()).toEqual(['p.test']);
  });
});

describe('the cool-down', () => {
  const MIN = 60_000;
  it('lets the first run start, refuses within 20 minutes, allows after', () => {
    expect(cooldownCheck(null, 0, 20, false)).toEqual({ ok: true, forced: false });
    expect(cooldownCheck(0, 5 * MIN, 20, false)).toEqual({ ok: false, waitMs: 15 * MIN, lastStartMs: 0 });
    expect(cooldownCheck(0, 20 * MIN, 20, false)).toEqual({ ok: true, forced: false });
  });
  it('--force overrides and says so', () => {
    expect(cooldownCheck(0, MIN, 20, true)).toEqual({ ok: true, forced: true });
  });
  it('a last start in the future counts as now', () => {
    expect(cooldownCheck(10 * MIN, 0, 20, false)).toEqual({ ok: false, waitMs: 20 * MIN, lastStartMs: 10 * MIN });
  });
  it('the stamp round-trips; a missing or broken one is no last start', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lsr-cool-'));
    const path = join(dir, 'sub', '.last-run.json');
    expect(readLastStart(path)).toBeNull();
    markStart(path, 1234);
    expect(readLastStart(path)).toBe(1234);
    writeFileSync(path, 'not json');
    expect(readLastStart(path)).toBeNull();
  });
});
