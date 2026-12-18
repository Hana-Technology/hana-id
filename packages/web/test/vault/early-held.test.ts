// D1152: the held early lookup (early-held.ts) and the candidate proofs it sends (passkey.ts `passkeyCandidateProofs`).
// The whole-vault behaviour (sent beside the check, released only after it, dropped unseen otherwise) is in
// early-passkey.test.ts; here the object's own rules: one answer out, only for the exact proof, every other request
// aborted, nothing out after a drop, the sign-in's end and the time limit ending every request.
import { p256 } from '@noble/curves/nist';
import { describe, expect, it } from 'vitest';
import { type RelayPasskeyAnswer, base64UrlEncode, sha256, utf8 } from '@hana-id/core';
import { PASSKEY_ALG_ES256, decodePasskeyProof, passkeyKeyId, passkeySignedMessage } from '@hana-id/core/passkey';
import { EARLY_LOOKUP_TIMEOUT_MS } from '../../src/vault/early-check.ts';
import { HELD_CANDIDATES_MAX, HeldLookup } from '../../src/vault/early-held.ts';
import type { EarlyLookupAnswer } from '../../src/vault/early-wire.ts';
import { passkeyCandidateProofs } from '../../src/vault/passkey.ts';
import type { Timers } from '../../src/vault/runtime.ts';

const KNOWN = Object.freeze({ known: false }) as unknown as EarlyLookupAnswer;

/** A fake `send`: each request waits for `answer(proof)` or its abort; records what was sent and aborted. */
function wire() {
  const sent: string[] = [];
  const aborted: string[] = [];
  const answers = new Map<string, (a: EarlyLookupAnswer | null) => void>();
  const send = (proof: string, signal: AbortSignal) =>
    new Promise<EarlyLookupAnswer | null>((resolve) => {
      sent.push(proof);
      answers.set(proof, resolve);
      signal.addEventListener('abort', () => {
        aborted.push(proof);
        resolve(null);
      });
    });
  return { sent, aborted, send, answer: (proof: string, a: EarlyLookupAnswer | null = KNOWN) => answers.get(proof)?.(a) };
}

/** Timers whose timeouts run only when `fire()` is called. */
function manualTimers(): Timers & { fire(): void } {
  const due: (() => void)[] = [];
  return {
    setTimeout: (fn: () => void) => {
      due.push(fn);
      return due.length;
    },
    clearTimeout: () => undefined,
    fire: () => {
      for (const fn of due.splice(0)) fn();
    },
  } as unknown as Timers & { fire(): void };
}

describe('HeldLookup (D1152)', () => {
  it('sends every candidate at once; `take` hands out only the exact proof’s answer and aborts the rest', async () => {
    const w = wire();
    const signin = new AbortController();
    const h = new HeldLookup(['a', 'b'], { send: w.send, signal: signin.signal, perfNow: () => 7 });
    expect(w.sent).toEqual(['a', 'b']);
    expect(h.startedAt).toBe(7);
    const kept = h.take('b')!;
    expect(w.aborted).toEqual(['a']);
    w.answer('b');
    expect(await kept.answer).toBe(KNOWN);
    // Once only.
    expect(h.take('b')).toBeNull();
  });

  it('a proof it does not hold, null, or `drop`: nothing out, every request aborted, answers arriving later unseen', async () => {
    for (const end of [(h: HeldLookup) => h.take('other'), (h: HeldLookup) => h.take(null), (h: HeldLookup) => h.drop()]) {
      const w = wire();
      const h = new HeldLookup(['a', 'b'], { send: w.send, signal: new AbortController().signal, perfNow: () => 0 });
      expect(end(h) ?? null).toBeNull();
      expect(w.aborted.sort()).toEqual(['a', 'b']);
      w.answer('a');
      expect(h.take('a')).toBeNull();
      h.drop();
    }
  });

  it('the sign-in’s end, the time limit, or the taker’s `abort` ends a request: its answer is then null', async () => {
    const w = wire();
    const signin = new AbortController();
    const h = new HeldLookup(['a'], { send: w.send, signal: signin.signal, perfNow: () => 0 });
    const kept = h.take('a')!;
    signin.abort();
    w.answer('a');
    expect(await kept.answer).toBeNull();

    const timers = manualTimers();
    const w2 = wire();
    const h2 = new HeldLookup(['a'], { send: w2.send, signal: new AbortController().signal, perfNow: () => 0, timers });
    timers.fire();
    w2.answer('a');
    expect(await h2.take('a')!.answer).toBeNull();
    expect(EARLY_LOOKUP_TIMEOUT_MS).toBeGreaterThan(0);

    const w3 = wire();
    const k3 = new HeldLookup(['a'], { send: w3.send, signal: new AbortController().signal, perfNow: () => 0 }).take('a')!;
    k3.abort();
    w3.answer('a');
    expect(await k3.answer).toBeNull();
  });

  it('a sign-in already ended sends nothing usable; a `send` that throws is a null answer', async () => {
    const signin = new AbortController();
    signin.abort();
    const w = wire();
    const h = new HeldLookup(['a'], { send: w.send, signal: signin.signal, perfNow: () => 0 });
    expect(await h.take('a')!.answer).toBeNull();
    expect(w.sent).toEqual([]);
    const bad = new HeldLookup(['a'], { send: () => Promise.reject(new Error('down')), signal: new AbortController().signal, perfNow: () => 0 });
    expect(await bad.take('a')!.answer).toBeNull();
  });
});

describe('passkeyCandidateProofs (D1152)', () => {
  const priv = p256.utils.randomPrivateKey();
  const key = p256.getPublicKey(priv, true);
  const input = { scopeId: 'scope1', expiresAtMs: 1_800_000_000_000, nonce: new Uint8Array(32).fill(3) };
  const ordinary = (): RelayPasskeyAnswer => {
    const clientData = utf8(JSON.stringify({ type: 'webauthn.get', challenge: 'x', origin: 'https://auth.example', crossOrigin: false }));
    const authData = new Uint8Array(37).fill(1);
    const sig = p256.sign(sha256(passkeySignedMessage(authData, clientData)), priv, { prehash: false, lowS: true }).toDERRawBytes();
    return { form: 'ordinary', id: base64UrlEncode(new Uint8Array(16).fill(9)), authData: base64UrlEncode(authData), clientData: base64UrlEncode(clientData), sig: base64UrlEncode(sig) };
  };

  it('an ordinary ES256 answer: one proof per key the signature verifies under, the real key’s among them; the nonce given is left as it was', () => {
    const nonce = Uint8Array.from(input.nonce);
    const proofs = passkeyCandidateProofs(ordinary(), { ...input, nonce }, HELD_CANDIDATES_MAX);
    expect(proofs.length).toBeGreaterThanOrEqual(1);
    expect(proofs.length).toBeLessThanOrEqual(HELD_CANDIDATES_MAX);
    const realKeyId = Buffer.from(passkeyKeyId(PASSKEY_ALG_ES256, key)).toString('hex');
    const keyIds = proofs.map((p) => {
      const d = decodePasskeyProof(p);
      if (!d.ok || d.proof.form !== 'ordinary') throw new Error('not an ordinary proof');
      return Buffer.from(d.proof.keyId).toString('hex');
    });
    expect(keyIds).toContain(realKeyId);
    expect(Array.from(nonce)).toEqual(Array.from(input.nonce));
  });

  it('none for a sign-up, past `max`, or an answer out of shape', () => {
    expect(passkeyCandidateProofs({ ...ordinary(), form: 'registering', key: { alg: PASSKEY_ALG_ES256, key: base64UrlEncode(key) } }, input, HELD_CANDIDATES_MAX)).toEqual([]);
    expect(passkeyCandidateProofs(ordinary(), input, 1)).toEqual([]);
    expect(passkeyCandidateProofs({ ...ordinary(), sig: '!!' }, input, HELD_CANDIDATES_MAX)).toEqual([]);
    expect(passkeyCandidateProofs({ ...ordinary(), sig: base64UrlEncode(new Uint8Array(256)) }, input, HELD_CANDIDATES_MAX)).toEqual([]);
  });
});
