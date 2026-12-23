// A passkey proof at POST /v1/login: verified here before anything is relayed (docs/passkey-spec.md "Flows" step 8,
// "What the contract verifies"; piece 5 of its build plan, first part, D972). The check is `@hana-id/core/passkey`'s,
// the one the vault runs and the shared vectors hold equal to the contract's: this file only gives it its three
// inputs, each from its one right source (the spec's "Verifier wiring"), and turns its answer into the API's.
//
//   - the passkey domains and web addresses in force: the chain (`get_passkey_config`, chain.ts);
//   - an ordinary proof's record: the chain (`get_passkey`, both RPC providers agreeing, chain.ts);
//   - the time: this Worker's clock, with PASSKEY_RELAY_MARGIN_MS on both sides (below).
//
// Only the contract's check counts. This one exists so the relayer never pays for a proof the contract would refuse.
//
// THE SWITCH. `PASSKEYS` must be `on`, else every passkey proof is refused before it is read. Only the manifest's
// `passkey` block writes it (gen-wrangler; passkey-spec.md piece 6, P5-a). Of the checked-in manifests only
// sandbox-dev's has one (D1068); with the switch on, a proof is still refused until the env's contract (layout v7) has
// the passkey pair in force and the app and its scope have passkeys (docs/operations.md "Switching passkeys on
// (sandbox-dev)"). The limits in the manifest come with piece 7.
//
// SECURITY: a proof is a credential while it is fresh. Nothing here logs it, and no answer carries any part of it:
// a refusal names a fixed code and a fixed sentence (core's errors.ts), never a value.
import { type PasskeyRefusal, type PasskeyVerifyResult, type VerifiedPasskeyProof, PASSKEY_MAX_AHEAD_MS, PASSKEY_PROVIDER, passkeyAud, passkeyRefusalMessage, verifyPasskeyProof, verifyPasskeyProofFor } from '@hana-id/core/passkey';
import { hex, sha256 } from '../bytes.ts';
import type { Env } from '../env.ts';
import type { LoginToken, LoginTokenResult } from '../login-token.ts';
import { getConfig } from '../views.ts';
import { PasskeyRecordDisagreement, passkeyOriginsRead, readPasskeyRecord } from './chain.ts';
import { passkeysOn } from './switch.ts';

export { PASSKEYS_ON, passkeysOn } from './switch.ts';

/**
 * Whether a passkey proof may act on a wallet's sign-ins in this env: the switch is on and the contract is layout v7
 * (`get_config` lists `retire_delay_ms`; only v7's link and removal methods take a passkey proof, D1013). The removal
 * routes (retire.ts `removalOn`) and a passkey proof on the link routes (links.ts) ask it. With the switch off nothing
 * is read. Throws when the switch is on and `get_config` can't be read.
 */
export async function passkeyLinksOn(env: Env): Promise<boolean> {
  if (!passkeysOn(env)) return false;
  return (await getConfig(env)).retire_delay_ms !== null;
}

/**
 * The contract judges `expires_at_ms` against the block time of the block the relayed transaction lands in:
 * `now < expires_at_ms ≤ now + 1 hour`. That block is seconds after this check, and its clock is not this Worker's, so
 * a proof this close to either edge could pass here and be refused there, at the relayer's cost (and as a verifier
 * mismatch). Refused here instead: a proof must still have this long to live, and must end this long before the
 * hour's edge. The page sets about 10 minutes, far from both.
 */
export const PASSKEY_RELAY_MARGIN_MS = 60_000;

/**
 * `pairInForce`: whether the proof's passkey domain and web address were in the contract's list IN FORCE in the read
 * this proof was judged against (false: accepted as a waiting addition whose time had come). It is said of that
 * one read, taken before the proof is looked at; the shared cache is not asked again (it can be replaced or dropped
 * by another request while this one waits). login.ts settles an address refusal on it.
 */
export type PasskeyLoginResult = { ok: true; token: LoginToken; proof: VerifiedPasskeyProof; pairInForce: boolean } | Extract<LoginTokenResult, { ok: false }>;

const refuse = (status: number, code: string, error: string, reason?: PasskeyRefusal): Extract<LoginTokenResult, { ok: false }> => ({ ok: false, status, code, error, ...(reason ? { data: { reason } } : {}) });

const SENTENCES: Partial<Record<PasskeyRefusal, string>> = {
  expired: 'The passkey sign-in took too long, start again',
  expires_too_far: 'The passkey sign-in has the wrong time, check the device clock and start again',
  signature_invalid: 'The passkey sign-in could not be confirmed',
};

/**
 * Verifies a passkey proof for a sign-in to `scopeId` whose session nonce is `nonce` (the 32 bytes: SHA-256 of the
 * session nonce preimage). Every refusal is an answer; it throws only on an unexpected error.
 *
 * `nonce: null` (a passkey's removal, retire.ts): the nonce is not compared here. That nonce commits to the proof's
 * own identity key, which is known only once the proof is verified, so the caller compares `token.nonce` itself,
 * before anything is relayed. Every other check, the audience included, is the same.
 */
export async function verifyPasskeyLogin(env: Env, text: string, now: number, expect: { scopeId: string; nonce: Uint8Array | null }): Promise<PasskeyLoginResult> {
  return verifyPasskeyProofAt(env, text, now, { aud: passkeyAud(expect.scopeId), nonce: expect.nonce, relayMargin: true });
}

/**
 * `verifyPasskeyLogin` for any audience: an app's `passkey:<scope_id>`, or Passport Home's `hana-home`
 * (home/passkey.ts). `relayMargin`: the proof is about to be relayed, so it must also keep PASSKEY_RELAY_MARGIN_MS
 * from both edges of its time (above); false where nothing is relayed (Home's identity gate), where the verifier's own
 * `now < expires_at_ms ≤ now + 1 hour` is the rule.
 */
export async function verifyPasskeyProofAt(env: Env, text: string, now: number, expect: { aud: string; nonce: Uint8Array | null; relayMargin: boolean }): Promise<PasskeyLoginResult> {
  if (!passkeysOn(env)) return refuse(403, 'login_method_disabled', 'Passkey sign-in is not turned on');
  let origins;
  let inForce;
  try {
    ({ origins, inForce } = await passkeyOriginsRead(env, now));
  } catch {
    // The view failed, or the contract has no passkey settings (one from before the passkey change).
    return refuse(502, 'near_unavailable', 'Could not read the passkey settings');
  }
  if (origins.length === 0) return refuse(403, 'login_method_disabled', 'Passkey sign-in is not turned on');

  const read: { failed: 'disagree' | 'read' | null } = { failed: null };
  const expectNonce = expect.nonce;
  const checked = async (ctx: Parameters<typeof verifyPasskeyProof>[1]): Promise<PasskeyVerifyResult> => {
    if (expectNonce !== null) return verifyPasskeyProofFor(text, ctx, { aud: expect.aud, nonce: expectNonce });
    const r = await verifyPasskeyProof(text, ctx);
    if (r.ok && r.proof.aud !== expect.aud) return { ok: false, code: 'aud_mismatch', reason: passkeyRefusalMessage('aud_mismatch') };
    return r;
  };
  const result = await checked(
    {
      nowMs: now,
      origins,
      record: async (cred, keyId) => {
        try {
          return await readPasskeyRecord(env, cred, keyId);
        } catch (err) {
          // Not "no record": the chain could not be read, or its two views differ. The verifier is told nothing is
          // there (it then stops), and the answer below says which it was.
          read.failed = err instanceof PasskeyRecordDisagreement ? 'disagree' : 'read';
          return null;
        }
      },
    },
  );
  if (read.failed === 'disagree') return refuse(502, 'passkey_record_unconfirmed', 'We couldn’t confirm this passkey just now, try again');
  if (read.failed === 'read') return refuse(502, 'near_unavailable', 'We couldn’t read this passkey just now, try again');
  if (!result.ok) {
    if (result.code === 'no_record') return refuse(409, 'passkey_not_set_up', 'This passkey is not set up yet', 'no_record');
    if (result.code === 'aud_mismatch') return refuse(403, 'scope_mismatch', 'The passkey sign-in is for a different app', 'aud_mismatch');
    if (result.code === 'nonce_mismatch') return refuse(400, 'nonce_mismatch', 'This passkey sign-in was made for a different sign-in attempt, start again', 'nonce_mismatch');
    const status = result.code === 'signature_invalid' || result.code === 'expired' ? 401 : 400;
    return refuse(status, 'invalid_passkey_proof', SENTENCES[result.code] ?? 'The passkey sign-in is not valid', result.code);
  }
  const p = result.proof;
  if (expect.relayMargin && p.expiresAtMs - now < PASSKEY_RELAY_MARGIN_MS) return refuse(401, 'invalid_passkey_proof', SENTENCES.expired!, 'expired');
  if (expect.relayMargin && p.expiresAtMs > now + PASSKEY_MAX_AHEAD_MS - PASSKEY_RELAY_MARGIN_MS) return refuse(400, 'invalid_passkey_proof', SENTENCES.expires_too_far!, 'expires_too_far');
  return { ok: true, token: { provider: PASSKEY_PROVIDER, aud: p.aud, sub: p.sub, nonce: p.nonce, kid: null, email: false, expMs: p.expiresAtMs }, proof: p, pairInForce: inForce.some((o) => o.rpId === p.rpId && o.origin === p.origin) };
}

/**
 * The panic cache's key for a passkey request (panic-cache.ts; the spec's "Abuse" table): from the verified content
 * (the method, the scope, the passkey's id and the nonce), not the request's text. A proof has one byte form, so its
 * text would do; this way the key cannot depend on that staying true. Never logged.
 * `linkJwt`: a sign-up's backup token (D1030), whose hash is added, so a sign-up refused for its backup is never
 * answered from the cache when the same session is sent with another backup or none. Without one the key is as before.
 */
export async function passkeyRequestKey(method: string, scopeId: string, proof: Pick<VerifiedPasskeyProof, 'cred' | 'keyId' | 'nonceBytes'>, linkJwt: string | null = null): Promise<string> {
  const link = linkJwt === null ? '' : `\nlink:${hex(await sha256(new TextEncoder().encode(linkJwt)))}`;
  return hex(await sha256(new TextEncoder().encode(`passkey\n${method}\n${scopeId}\n${hex(proof.cred)}\n${hex(proof.keyId)}\n${hex(proof.nonceBytes)}${link}`)));
}
