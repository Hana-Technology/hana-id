// The list of hana-signer's refusal texts the API holds (src/passkey/signer-panics.ts, D972) is the one its source
// gives today. A contract change that adds, removes or rewords a refusal fails here until the list is regenerated
// (`tsx scripts/signer-panics.ts --write`). The passkey check's own refusals (`Refusal::message`) are NOT in this
// list: they are what `isPasskeyVerifierMismatch` counts (src/passkey/verifier-panics.ts, its own generator and test).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoRoot } from '@hana-id/env';
import { describe, expect, it } from 'vitest';
import { SIGNER_PANICS_BEFORE_PASSKEYS } from '../../src/passkey/signer-panics.ts';
import { passkeyVerifierPanicTexts } from '../passkey-verifier-panics.ts';
import { signerPanicTexts, signerPanicsFile } from '../signer-panics.ts';

describe('the signer’s refusal texts held by the API', () => {
  it('are current with the contract’s source', () => {
    const texts = signerPanicTexts(repoRoot);
    expect([...SIGNER_PANICS_BEFORE_PASSKEYS]).toEqual(texts);
    expect(readFileSync(join(repoRoot, 'apps/api/src/passkey/signer-panics.ts'), 'utf8')).toBe(signerPanicsFile(texts));
  });

  it('hold the refusals a login can meet that are not about a proof, and none of the passkey check’s own', () => {
    const texts = signerPanicTexts(repoRoot);
    for (const t of ['JWT must have three parts', 'Invalid token signature', 'Malformed JWT claims', 'Session expiry must be within 7 days', 'Session key already in use', 'Token is for an unregistered app', 'Client is not in this scope', 'Sign-in method link is pending', 'Account is full']) expect(texts).toContain(t);
    for (const t of passkeyVerifierPanicTexts(repoRoot)) expect(texts, t).not.toContain(t);
    for (const t of texts) expect(t.length >= 10 && t.includes(' ') && !t.includes('{'), t).toBe(true);
  });
});
