// Which records of the upgrade watch are a trusted partner's (lib/reviewed-programs-record.ts, `trusted`): every
// Sodax record, and no other. The check decides from the field, never from the id; this test holds the two together,
// so a Sodax record added without the field, or someone else's added with it, fails here at load.
import { describe, expect, it } from 'vitest';
import { REVIEWED_PROGRAM_RECORD } from '../lib/reviewed-programs-record.ts';

describe("the upgrade watch's trusted records", () => {
  it('every sodax- record is trusted as Sodax', () => {
    const sodax = REVIEWED_PROGRAM_RECORD.programs.filter((p) => p.id.startsWith('sodax-'));
    expect(sodax.length).toBeGreaterThan(0);
    for (const p of sodax) expect(p.trusted, p.id).toBe('sodax');
  });

  it('no other record is trusted (a Circle or Tether token, Permit2, NEAR, our own: each fails on any difference)', () => {
    for (const p of REVIEWED_PROGRAM_RECORD.programs.filter((x) => !x.id.startsWith('sodax-'))) expect(p.trusted, p.id).toBeUndefined();
  });

  it("the Squads v4 program Sodax's multisig runs on is Squads Protocol's, not Sodax's: recorded, and not trusted", () => {
    const squads = REVIEWED_PROGRAM_RECORD.programs.find((p) => p.id === 'squads-v4-program');
    expect(squads?.kind).toBe('solana-program');
    expect(squads?.trusted).toBeUndefined();
  });

  it('the field is the only trust: an unknown partner name is never there', () => {
    for (const p of REVIEWED_PROGRAM_RECORD.programs) expect([undefined, 'sodax'], p.id).toContain(p.trusted);
  });
});
