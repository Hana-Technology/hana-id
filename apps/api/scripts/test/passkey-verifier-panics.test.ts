// The list of hana-signer's passkey refusals the API holds (src/passkey/verifier-panics.ts, D972, D1003) is the one
// `Refusal::message` in the contract's source gives today. A contract change that adds, removes or rewords one fails
// here until the list is regenerated (`tsx scripts/passkey-verifier-panics.ts --write`).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoRoot } from '@hana-id/env';
import { describe, expect, it } from 'vitest';
import { PASSKEY_REFUSAL_TEXTS } from '../../src/passkey/verifier-panics.ts';
import { passkeyVerifierPanicTexts, passkeyVerifierPanicsFile, refusalMessages } from '../passkey-verifier-panics.ts';

describe('the passkey check’s refusal texts held by the API', () => {
  it('are current with the contract’s source', () => {
    const texts = passkeyVerifierPanicTexts(repoRoot);
    expect([...PASSKEY_REFUSAL_TEXTS]).toEqual(texts);
    expect(readFileSync(join(repoRoot, 'apps/api/src/passkey/verifier-panics.ts'), 'utf8')).toBe(passkeyVerifierPanicsFile(texts));
  });

  it('are every refusal the contract’s check has: one text for each of its 38 refusals, 37 different ones', () => {
    const arms = refusalMessages(repoRoot);
    // `Refusal::ALL` in the same file lists the variants; every one has an arm (the Rust compiler holds the match
    // complete, this holds the script to have read all of it).
    const source = readFileSync(join(repoRoot, 'contracts/hana-signer/src/webauthn.rs'), 'utf8');
    const all = /pub const ALL: \[Refusal; (\d+)\]/u.exec(source);
    expect(all).not.toBeNull();
    expect(arms).toHaveLength(Number(all![1]));
    expect(arms).toHaveLength(38);
    expect(new Set(arms.map((a) => a.variant)).size).toBe(38);
    const texts = passkeyVerifierPanicTexts(repoRoot);
    expect(texts).toHaveLength(37);
    // The two refusals that share a text.
    expect(arms.filter((a) => a.text === 'The passkey was used inside a frame').map((a) => a.variant)).toEqual(['ClientDataCrossOrigin', 'ClientDataTopOrigin']);
    // No text is so short or plain that, matched as a substring of a receipt's failure, it could hit anything, and
    // none sits inside another.
    for (const t of texts) expect(t.length >= 10 && t.includes(' ') && !t.includes('{'), t).toBe(true);
    for (const a of texts) for (const b of texts) if (a !== b) expect(a.includes(b), `${a} / ${b}`).toBe(false);
  });
});
