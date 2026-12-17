// The approval counter's signed report (src/activity.ts): the layout against test/vectors/activity-v1.json (written by
// scripts/gen-activity-vectors.mjs, an independent implementation), and the closed shape of an entry and a report.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ed25519 } from '@noble/curves/ed25519';
import { describe, expect, it } from 'vitest';
import { ACTIVITY_DOMAIN, ACTIVITY_LIMITS, ACTIVITY_OUTCOMES, type ActivityEntry, activityKeyFits, activityMessage, toActivityEntries, toActivityEntry } from '../src/activity.ts';
import { APPROVAL_CHAINS, APPROVAL_KINDS, NEVER_AUTO_APPROVED_KINDS } from '../src/approval.ts';
import { fromHex, toHex } from '../src/bytes.ts';
import { IDENTITY_MESSAGE_DOMAIN, IDENTITY_WALLET_DOMAIN } from '../src/identity.ts';
import { SESSION_MESSAGE_DOMAIN, VAULT_MESSAGE_DOMAIN } from '../src/layouts.ts';
import * as root from '../src/index.ts';
import pkg from '../package.json';
import vectors from './vectors/activity-v1.json';

const PK = fromHex(vectors.inputs.session_public_key_hex);

describe('activity report vectors', () => {
  it('the file is what its generator writes', () => {
    const script = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'gen-activity-vectors.mjs');
    expect(execFileSync(process.execPath, [script, '--check'], { encoding: 'utf8' })).toContain('up to date');
  });

  it('the test key is the seed’s', () => {
    expect(toHex(ed25519.getPublicKey(fromHex(vectors.inputs.seed_hex)))).toBe(vectors.inputs.session_public_key_hex);
  });

  it('every vector: the message byte for byte, and the generator’s signature verifies over ours', () => {
    expect(vectors.vectors.map((v) => v.entries.length)).toEqual([1, 8, 1, ACTIVITY_LIMITS.maxEntries]);
    for (const v of vectors.vectors) {
      const msg = activityMessage({ signer: v.signer, appId: v.app_id, sessionPublicKey: PK, issuedAtMs: v.issued_at_ms, nonce: fromHex(v.nonce_hex), entries: v.entries as ActivityEntry[] });
      expect(toHex(msg), v.name).toBe(v.message_hex);
      expect(msg.length, v.name).toBe(v.message_bytes);
      expect(ed25519.verify(fromHex(v.signature_hex), msg, PK), v.name).toBe(true);
      // Every entry of the vectors is one the API takes.
      expect(toActivityEntries(v.entries), v.name).toEqual(v.entries);
    }
  });

  it('a change to any field changes the bytes (the signature covers each)', () => {
    const v = vectors.vectors[1]!;
    const input = { signer: v.signer, appId: v.app_id, sessionPublicKey: PK, issuedAtMs: v.issued_at_ms, nonce: fromHex(v.nonce_hex), entries: v.entries as ActivityEntry[] };
    const base = toHex(activityMessage(input));
    const variants = [
      { ...input, signer: 'other.test' },
      { ...input, appId: 'app_other' },
      { ...input, issuedAtMs: input.issuedAtMs + 1 },
      { ...input, nonce: fromHex('ff'.repeat(16)) },
      { ...input, entries: input.entries.slice(1) },
      { ...input, entries: [...input.entries].reverse() },
      { ...input, entries: input.entries.map((e, i) => (i === 0 ? { ...e, n: e.n + 1 } : e)) },
      { ...input, entries: input.entries.map((e, i) => (i === 0 ? { ...e, outcome: 'approved' as const } : e)) },
    ];
    for (const x of variants) expect(toHex(activityMessage(x))).not.toBe(base);
  });

  it('its prefix is no other layout’s', () => {
    for (const other of [IDENTITY_MESSAGE_DOMAIN, IDENTITY_WALLET_DOMAIN, SESSION_MESSAGE_DOMAIN, VAULT_MESSAGE_DOMAIN]) {
      expect(ACTIVITY_DOMAIN.startsWith(other) || other.startsWith(ACTIVITY_DOMAIN)).toBe(false);
    }
  });

  it('the root entry exports it, and the workspace-only subpath (the API’s) imports only the approval kinds and the byte helpers (no DOM types)', () => {
    expect(root.activityMessage).toBe(activityMessage);
    expect(root.ACTIVITY_ENDPOINT).toBe('/v1/vault/activity');
    expect(root.ACTIVITY_KINDS).toBe(root.APPROVAL_KINDS);
    expect(pkg.exports['./activity']).toBe('./src/activity.ts');
    expect(Object.keys(pkg.publishConfig.exports)).not.toContain('./activity');
    const src = readFileSync(new URL('../src/activity.ts', import.meta.url), 'utf8');
    expect([...src.matchAll(/from '([^']+)'/gu)].map((m) => m[1]).sort()).toEqual(['./approval.ts', './bytes.ts']);
  });
});

describe('the closed shape', () => {
  const ok: ActivityEntry = { chain: 'evm', kind: 'evm_tx', outcome: 'approved', n: 3 };

  it('every chain and kind of the approval window fits once paired right; `auto` only where a policy may sign', () => {
    let fits = 0;
    for (const chain of APPROVAL_CHAINS) {
      for (const kind of APPROVAL_KINDS) {
        for (const outcome of ACTIVITY_OUTCOMES) {
          const expected = (kind === 'raw' ? chain === 'stellar' || chain === 'evm' : kind.startsWith(`${chain}_`) || (chain === 'evm' && ['personal_sign', 'eip712'].includes(kind))) && !(outcome === 'auto' && NEVER_AUTO_APPROVED_KINDS.has(kind));
          expect(activityKeyFits(chain, kind, outcome), `${chain} ${kind} ${outcome}`).toBe(expected);
          if (expected) fits += 1;
        }
      }
    }
    // 4 kinds a policy may cover × 4 outcomes, 12 others (raw on two chains) × 3.
    expect(fits).toBe(4 * 4 + 12 * 3);
  });

  it('an entry: exactly its four fields, known values, n from 1 to 200', () => {
    expect(toActivityEntry(ok)).toEqual(ok);
    expect(toActivityEntry({ ...ok, n: ACTIVITY_LIMITS.maxN })).not.toBeNull();
    for (const bad of [
      { ...ok, chain: 'bitcoin' },
      { ...ok, kind: 'evm_transfer' },
      { ...ok, outcome: 'closed' },
      { ...ok, chain: 'stellar' },
      { ...ok, kind: 'raw', chain: 'near' },
      { ...ok, kind: 'personal_sign', outcome: 'auto' },
      { ...ok, n: 0 },
      { ...ok, n: 201 },
      { ...ok, n: 1.5 },
      { ...ok, n: '3' },
      { ...ok, extra: 1 },
      { chain: 'evm', kind: 'evm_tx', outcome: 'approved' },
      { ...ok, address: '0x1234' },
      null,
      [],
      'evm',
    ]) {
      expect(toActivityEntry(bad), JSON.stringify(bad)).toBeNull();
    }
  });

  it('a report: 1 to 40 entries, none twice', () => {
    expect(toActivityEntries([ok])).toEqual([ok]);
    expect(toActivityEntries([])).toBeNull();
    expect(toActivityEntries([ok, { ...ok, n: 1 }])).toBeNull();
    expect(toActivityEntries({ 0: ok })).toBeNull();
    const forty = vectors.vectors[3]!.entries;
    expect(toActivityEntries(forty)).toHaveLength(40);
    expect(toActivityEntries([...forty, { chain: 'sui', kind: 'sui_message', outcome: 'rejected', n: 1 }])).toBeNull();
    expect(() => activityMessage({ signer: 's', appId: 'a', sessionPublicKey: PK, issuedAtMs: 1, nonce: new Uint8Array(16), entries: [] })).toThrow();
    expect(() => activityMessage({ signer: 's', appId: 'a', sessionPublicKey: PK, issuedAtMs: 1, nonce: new Uint8Array(15), entries: [ok] })).toThrow();
    expect(() => activityMessage({ signer: 's', appId: 'a', sessionPublicKey: PK, issuedAtMs: 1, nonce: new Uint8Array(16), entries: [{ ...ok, n: 0 }] })).toThrow();
  });
});
