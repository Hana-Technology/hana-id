// The passkey differential corpus (docs/passkey-spec.md "Tests": "one generator feeds the same inputs to the
// contract's parsing code (built natively) and to the TypeScript verifier, and any disagreement on accept or refuse
// fails"). test/passkey-diff.ts makes the inputs and records this side's verdicts; the contract's tests
// (contracts/hana-signer/src/tests/webauthn/differential.rs) give the same inputs to `webauthn.rs` and compare.
//
// The fixed corpus, test/vectors/passkey-diff-v1.json, is held current here: a change to the generator or to the
// verifier that changes a verdict fails this test until the file is written again, and the written file then goes
// through the contract's tests.
//
//   PASSKEY_DIFF_WRITE=1 pnpm --filter @hana-id/core test passkey-diff     write the fixed corpus
//   PASSKEY_DIFF_OUT=/tmp/diff.json PASSKEY_DIFF_CASES=200000 PASSKEY_DIFF_SEED=7 pnpm --filter @hana-id/core test passkey-diff
//                                                                          write a larger one elsewhere, then
//   PASSKEY_DIFF_CORPUS=/tmp/diff.json cargo test webauthn::differential   (in contracts/hana-signer) compare
//
// `pnpm verify --full` does the last two with 40,000 cases (its step `passkey-diff`, PASSKEY_DIFF in
// scripts/verify.mjs).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { toHex } from '../src/bytes.ts';
import { DIFF_CASES, DIFF_OFF_CURVE_RECORD, DIFF_SEED, type DiffCorpus, OFF_CURVE_RECORD_FAULT, OVER_IN_BYTES_FAULT, diffCorpusText, generateDiffCorpus } from './passkey-diff.ts';

const FILE = fileURLToPath(new URL('vectors/passkey-diff-v1.json', import.meta.url));
vi.setConfig({ testTimeout: 600_000 });

/** Refusals no proof can meet here: a key of the wrong length (a proof's key is read at its one length; the code is
 *  for a key handed in on its own), and the codes of the builders and of the caller's own expectations. */
const UNREACHABLE = ['key_length', 'sig_der', 'aud_mismatch', 'nonce_mismatch', 'input_invalid'];
const ALL_CODES = readFileSync(fileURLToPath(new URL('../src/passkey/errors.ts', import.meta.url)), 'utf8')
  .split('const MESSAGES')[1]!
  .split('\n};')[0]!
  .split('\n')
  .slice(1)
  .map((line) => line.trim().split(':')[0]!);

describe('the passkey differential corpus', () => {
  let corpus: DiffCorpus;

  it('is what the generator writes and this verifier says', async () => {
    corpus = await generateDiffCorpus(DIFF_SEED, DIFF_CASES);
    const text = diffCorpusText(corpus);
    expect(JSON.parse(text)).toEqual(JSON.parse(JSON.stringify(corpus)));
    if (process.env.PASSKEY_DIFF_WRITE === '1') writeFileSync(FILE, text);
    expect(readFileSync(FILE, 'utf8') === text, 'test/vectors/passkey-diff-v1.json is stale: PASSKEY_DIFF_WRITE=1 pnpm --filter @hana-id/core test passkey-diff, then run the contract\'s tests').toBe(true);
  });

  it('the generator is deterministic: the same seed, the same corpus', async () => {
    const [a, b] = [await generateDiffCorpus(7, 60), await generateDiffCorpus(7, 60)];
    expect(diffCorpusText(a)).toBe(diffCorpusText(b));
    expect(diffCorpusText(await generateDiffCorpus(8, 60))).not.toBe(diffCorpusText(a));
  });

  it('is worth comparing: right proofs are accepted, every refusal is reached, both forms and both algorithms', () => {
    const count = (test: (c: DiffCorpus['cases'][number]) => boolean): number => corpus.cases.filter(test).length;
    expect(corpus.cases).toHaveLength(DIFF_CASES);
    // Every input made to be right is accepted, and they are a good share.
    const right = corpus.cases.filter((c) => c.what === 'right');
    expect(right.length).toBeGreaterThan(DIFF_CASES / 10);
    expect(right.filter((c) => c.verdict !== 'ok')).toEqual([]);
    // So are the faults that are none ("nothing wrong", "in time", the limits), most of the time: each is reached.
    for (const part of ['nothing wrong', 'in time', 'the most allowed', 'the deepest allowed', 'a pair as good']) {
      expect(count((c) => c.what.includes(part) && c.verdict === 'ok'), part).toBeGreaterThan(0);
    }
    expect(count((c) => c.verdict === 'ok' && c.registering === true)).toBeGreaterThan(50);
    expect(count((c) => c.verdict === 'ok' && c.registering === false)).toBeGreaterThan(50);
    // Statements nobody chose a verdict for land on both sides.
    for (const what of ['a generated statement', 'a statement with bytes changed, signed']) {
      expect(count((c) => c.what === what && c.verdict === 'ok'), what).toBeGreaterThan(2);
      expect(count((c) => c.what === what && c.verdict !== 'ok'), what).toBeGreaterThan(20);
    }
    // The record no signature verifies under (an X on no point of the curve) is in the corpus, and this side refuses
    // it as a record that is not a key; the contract names the signature (differential.rs, the fourth difference).
    expect(corpus.records.filter((r) => r.public_key === toHex(DIFF_OFF_CURVE_RECORD.key))).toHaveLength(DIFF_OFF_CURVE_RECORD.creds.length);
    expect(count((c) => c.what === OFF_CURVE_RECORD_FAULT && c.verdict === 'record_mismatch')).toBeGreaterThan(0);
    // The text limit is counted in bytes, as the contract counts it: a text over 4,096 bytes and under 4,096 UTF-16
    // units is in the corpus, and is too long here whatever else is wrong with it (it was "not base64url" while this
    // side counted units, which differential.rs then had to let pass).
    const overInBytes = corpus.cases.filter((c) => c.what === OVER_IN_BYTES_FAULT);
    expect(overInBytes.length).toBeGreaterThan(0);
    for (const c of overInBytes) {
      expect([c.proof.length <= 4096, new TextEncoder().encode(c.proof).length > 4096], c.what).toEqual([true, true]);
      expect(c.verdict, c.what).toBe('text_too_long');
    }
    // And no input at all is over the limit in bytes with another verdict, or within it and called too long.
    for (const c of corpus.cases) expect(c.verdict === 'text_too_long', c.what).toBe(new TextEncoder().encode(c.proof).length > 4096);
    const reached = new Set(corpus.cases.map((c) => c.verdict));
    expect(ALL_CODES.filter((code) => !reached.has(code) && !UNREACHABLE.includes(code))).toEqual([]);
    expect(ALL_CODES).toHaveLength(42);
    // No private key and nothing that is not a proof: every input is one line of text.
    for (const c of corpus.cases) expect(typeof c.proof).toBe('string');
  });

  const out = process.env.PASSKEY_DIFF_OUT;
  it.skipIf(!out)('writes a larger corpus for a longer run (PASSKEY_DIFF_OUT, PASSKEY_DIFF_CASES, PASSKEY_DIFF_SEED)', async () => {
    const cases = Number(process.env.PASSKEY_DIFF_CASES ?? '20000');
    const seed = Number(process.env.PASSKEY_DIFF_SEED ?? '1');
    expect(Number.isSafeInteger(cases) && cases > 0 && Number.isSafeInteger(seed)).toBe(true);
    mkdirSync(dirname(out!), { recursive: true });
    writeFileSync(out!, diffCorpusText(await generateDiffCorpus(seed, cases)));
  });
});
