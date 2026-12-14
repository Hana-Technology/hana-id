// A passkey proof at Passport Home (docs/passkey-spec.md "Passport Home" and piece 6, 6.11 row P5-c): Home's identity
// gate (identity.ts, the proof in `x-hana-home`) and Home's derive (login.ts, the proof in the body) each take one.
// A Home proof works only for Home, and an app's proof never works at Home:
//
//   - the ORDINARY form only: a registering proof sets a passkey up, and Home never sets one up (through Home's exit
//     client the contract opens nothing for a passkey that has no wallet yet, `Nothing to open here`);
//   - `aud` exactly `hana-home` (PASSKEY_HOME_AUD), never an app's `passkey:<scope_id>`; the caller also requires
//     `("passkey", "hana-home")` on the contract's exit list in force;
//   - the nonce the caller expects (the Home nonce for the gate, the session nonce for a derive);
//   - the web address the browser signed (`clientDataJSON.origin`) is this request's own Origin, which the caller has
//     already held to AUTH_ORIGIN: a proof made on another Journear page is not a Home proof, even for `hana-home`;
//   - then the whole check the contract makes (passkey/verify.ts: the passkey domain and address pairs in force, the
//     record read on both RPC providers, the signature), with PASSKEY_RELAY_MARGIN_MS only where the proof is relayed.
//
// The first three are read from the proof's bytes before anything is read from the chain, so a proof meant for an
// app, a sign-up or another Home key costs no chain read. Only the PASSKEYS switch lets a proof get here: the callers
// do not call this with it off, and answer exactly as before this file.
//
// THE GATE'S CACHE (security review of PR 349, LOW). The page sends the same proof in `x-hana-home` with every Home call
// for the sign-in's life, and each full check reads the record on both RPC providers. So a proof the gate verified is
// remembered in this isolate, by sha256 of its text and the request's Origin (never the text), as its `{provider,
// sub}`, for HOME_PROOF_CACHE_MS at most and never past the proof's own end. A hit skips only the record read and the
// signature check of a proof that already passed them: the bytes' checks (4'), the exit list (5'), the header's times,
// the Home key's signature and single use still run on every request, and the proof's nonce binds it to this one Home
// key. A record never changes. What waits up to a minute longer: an emergency removal of a passkey address
// (`set_passkey_origins`), already cached up to 60 s by the verifier, now reaches a Home sign-in within about two.
// It does nothing for a forged proof (never cached) and nothing for the derive, which always checks in full.
//
// SECURITY: a proof is a credential while it is fresh. Nothing here logs it, and no answer carries any part of it, its
// `sub` or its key: a refusal is a fixed code and sentence.
import { type VerifiedPasskeyProof, PASSKEY_HOME_AUD, decodePasskeyProof } from '@hana-id/core/passkey';
import { base64UrlDecode, base64UrlEncode, hex, sha256 } from '../bytes.ts';
import type { Env } from '../env.ts';
import type { LoginToken, LoginTokenResult } from '../login-token.ts';
import { verifyPasskeyProofAt } from '../passkey/verify.ts';
import { TtlCache } from '../views.ts';

export type HomePasskeyResult = { ok: true; token: LoginToken; proof: VerifiedPasskeyProof; pairInForce: boolean } | Extract<LoginTokenResult, { ok: false }>;

const refuse = (status: number, code: string, error: string): Extract<LoginTokenResult, { ok: false }> => ({ ok: false, status, code, error });

/**
 * The checks on the proof's bytes alone (no chain read, no signature): its one form, ordinary, for `hana-home`, with
 * `nonce` (base64url of the 32 bytes, as a token's claim). Null when they pass.
 */
export function homeProofProblem(text: string, nonce: string): Extract<LoginTokenResult, { ok: false }> | null {
  const decoded = decodePasskeyProof(text);
  if (!decoded.ok) return refuse(400, 'invalid_passkey_proof', 'The passkey sign-in is not valid');
  const p = decoded.proof;
  if (p.aud !== PASSKEY_HOME_AUD) return refuse(403, 'not_a_home_client', 'The passkey sign-in is not for Passport Home');
  if (p.form !== 'ordinary') return refuse(403, 'registering_proof', 'Passport Home takes a passkey that is already set up');
  if (base64UrlEncode(p.nonce) !== nonce) return refuse(400, 'nonce_mismatch', 'This passkey sign-in was made for a different sign-in attempt, start again');
  return null;
}

/** How long a verified Home proof is remembered by the gate (see the top of this file). */
export const HOME_PROOF_CACHE_MS = 60_000;
const verifiedAtGate = new TtlCache<{ provider: string; sub: string }>(HOME_PROOF_CACHE_MS, 2000);
const gateKey = async (text: string, origin: string): Promise<string> => `${hex(await sha256(new TextEncoder().encode(text)))}|${origin}`;

/** Tests only. */
export function clearHomeProofCache(): void {
  verifiedAtGate.clear();
}

/**
 * The gate's check (8'): `verifyHomePasskey` without a relay margin, remembered once it passed (see the top of this
 * file). The caller has already run `homeProofProblem` with this nonce and verified the Home key's signature.
 */
export async function verifyHomeGatePasskey(env: Env, text: string, now: number, expect: { nonce: string; origin: string }): Promise<{ ok: true; who: { provider: string; sub: string } } | Extract<LoginTokenResult, { ok: false }>> {
  const key = await gateKey(text, expect.origin);
  const hit = verifiedAtGate.get(key, now);
  if (hit) return { ok: true, who: hit };
  const proved = await verifyHomePasskey(env, text, now, { ...expect, relayed: false });
  if (!proved.ok) return proved;
  const who = { provider: proved.token.provider, sub: proved.token.sub };
  const ttl = Math.min(HOME_PROOF_CACHE_MS, proved.proof.expiresAtMs - now);
  if (ttl > 0) verifiedAtGate.set(key, who, now, ttl);
  return { ok: true, who };
}

/**
 * Verifies a Home passkey proof (see the top of this file). `origin` is the request's Origin, already held to
 * AUTH_ORIGIN by the caller. `relayed`: the proof is about to be relayed (Home's derive), so it must keep the relay's
 * margin. Every refusal is an answer; it throws only on an unexpected error.
 */
export async function verifyHomePasskey(env: Env, text: string, now: number, expect: { nonce: string; origin: string; relayed: boolean }): Promise<HomePasskeyResult> {
  const problem = homeProofProblem(text, expect.nonce);
  if (problem) return problem;
  const proved = await verifyPasskeyProofAt(env, text, now, { aud: PASSKEY_HOME_AUD, nonce: base64UrlDecode(expect.nonce), relayMargin: expect.relayed });
  if (!proved.ok) return proved;
  // Checked once the proof verified: the origin is then the one the browser signed.
  if (proved.proof.origin !== expect.origin) return refuse(403, 'passkey_origin_mismatch', 'The passkey sign-in was made on another page');
  return proved;
}
