// Sonic in the staff mainnet demo (piece C1): the upgrade watch runs before each demo session, and the runbook names
// the two records a Sonic swap signs against (Sodax's intents contract and the Sonic wallet router), both real ids of
// the watch's list.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { REVIEWED_PROGRAM_RECORD } from '../lib/reviewed-programs-record.ts';

describe('the mainnet demo runbook names Sonic’s watched contracts', () => {
  it('docs/operations.md’s mainnet demo section names sodax-intents and sodax-sonic-wallet-router, and the watch has both', () => {
    const ops = readFileSync(new URL('../../docs/operations.md', import.meta.url), 'utf8');
    const start = ops.indexOf('## Mainnet demo and key export events');
    expect(start).toBeGreaterThan(-1);
    const section = ops.slice(start, ops.indexOf('\n## ', start + 5));
    const ids = new Set(REVIEWED_PROGRAM_RECORD.programs.map((p) => p.id));
    for (const record of ['sodax-intents', 'sodax-sonic-wallet-router']) {
      expect(section, record).toContain(`\`${record}\``);
      expect(ids.has(record), record).toBe(true);
    }
  });

  it('its steps before each Sonic session check the demo account has no code on 146 and no allowance to its router wallet, and forbid importing its key elsewhere', () => {
    const ops = readFileSync(new URL('../../docs/operations.md', import.meta.url), 'utf8');
    const start = ops.indexOf('Before each demo session on Sonic:');
    expect(start).toBeGreaterThan(-1);
    // Its lines' breaks as spaces: a sentence is checked, not where it wraps.
    const steps = ops.slice(start, ops.indexOf('\n\n', start)).replace(/\s+/gu, ' ');
    expect(steps).toContain('`eth_getCode`');
    expect(steps).toContain('must answer `0x`');
    // And no leftover allowance to the user's router wallet (the bridge from Sonic's approval), from both providers.
    expect(steps).toContain("the allowance from the demo account to its Sodax router wallet on Sonic's USDC is 0");
    expect(steps).toContain('0x29219dd400f2Bf60E5a23d13Be72B486D4038894');
    expect(steps).toContain('Never import the demo account’s key into another wallet'.replace('’', "'"));
  });
});
