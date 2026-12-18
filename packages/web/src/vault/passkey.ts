// The vault's passkey sign-in (docs/passkey-spec.md "Piece 6", 6.4 "The vault", PR 6-1): what the vault does with a
// passkey's answer the sign-in window relays, before anything is sent. The vault never calls WebAuthn itself (its
// frame is given `publickey-credentials-get=()` and `-create=()`); it only reads the answer, the chain and its clock.
//
//  1. Gate. A passkey is offered only when the env's build has a passkey domain (`HanaEnv.passkey`, the manifest's
//     switch), the app's GET /v1/app lists `passkey`, the page's SDK is PASSKEY_SDK_MIN or later, and the page did not
//     ask for a method by name (`passkeyOffered`). Otherwise nothing here runs, and an answer that names a passkey is
//     refused as any malformed answer is.
//  2. Settings, read on BOTH providers and required to agree (6.7 item 5): the passkey domains and web addresses in
//     force (`get_passkey_config`, with an addition that has waited its time counted after the same 60 s margin the API
//     uses), and the scope's passkey client (`scope_for_client("passkey", "passkey:<scope>")` names this scope).
//     Started early, when the window says its device sheet is up (`passkey`), and read once more if that read failed.
//  3. Finding the key ("How the contract gets the public key"). A registering answer carries the key its challenge
//     names. An ordinary one does not: ES256, the two (rarely four) keys its signature verifies under
//     (`recoverEs256Keys`), and for each the record `get_passkey(cred, key_id)` and the identity, all side by side on
//     both providers; RS256, the list `get_rsa_passkeys(cred, 0, RSA_PASSKEYS_READ_MAX)` and each listed record until
//     one verifies. Exactly one record may be found, the same on both providers, and filed under its own key.
//     Recovery only chooses which record to read: the record decides.
//  4. The proof. The vault builds it itself, from its own claims (the audience `passkey:<scope>`, the end time it sent
//     in auth-params, the session nonce) and the answer's parts, and verifies it with the core verifier
//     (`verifyPasskeyProofFor`) under the settings read in 2, on the server-corrected clock. The proof must name this
//     env's passkey domain and its auth origin's exact web address. No claim is ever taken from the relay.
//  5. The identity, read on both providers: `get_identity(scope, "passkey", sub)` must be the identity itself (a passkey
//     is never a member, 6.1), and its `retirement` says whether a removal waits or is in force; both are judged before
//     anything is sent, so a waiting removal is shown before the wallet opens and a done one sends nothing.
//
// Every doubt is a refusal: a provider that fails or disagrees, a second provider missing, a record that isn't its
// key's, a proof the verifier refuses. The window is told which kind (`passkey_check`) and may try again. The callers
// hand in views whose failed reads are made once more on the same provider (../path-check.ts `retryAfterPause`, within
// the read's own time bound); an answer, a malformed one or a disagreement never is, so `both` judges as before.
//
// SECURITY: an answer and a proof are credentials while fresh: nothing here logs them, and no error or result carries
// one, a credential id, a key, a `sub` or a path; a refusal carries a code only. The decoded parts are zeroed after the
// proof is built. Records and settings are public chain data.
import {
  type AccountView,
  type AppConfig,
  type IdentityRef,
  type IdentityView,
  PASSKEY_SDK_MIN,
  type PasskeyRemoval,
  type PasskeyRemovalAction,
  type PasskeyRemovalChange,
  type RelayPasskeyAnswer,
  base64UrlDecode,
  base64UrlEncode,
  bytesEqual,
  fromHex,
  identityKeyHex,
  isLoginMethod,
  linkChangeNonce,
  parseAccountView,
  parseIdentityView,
  randomBytes,
  sdkAtLeast,
  toHex,
} from '@hana-id/core';
import {
  PASSKEY_ALG_ES256,
  PASSKEY_ALG_RS256,
  PasskeyError,
  type PasskeyAlg,
  type PasskeyAssertion,
  type PasskeyKey,
  type PasskeyOrigin,
  type VerifiedPasskeyProof,
  buildOrdinaryProof,
  buildRegisteringProof,
  es256DerToRaw,
  passkeyAud,
  passkeyCred,
  passkeyKeyId,
  passkeyKeyProblem,
  passkeySignedMessage,
  recoverEs256Keys,
  verifyPasskeyProofFor,
  verifyRs256,
} from '@hana-id/core/passkey';
import type { HanaEnv } from '../hana-env.ts';
import type { IndependentViews } from '../path-check.ts';

/** The provider name of a passkey identity, in every path and identity key. */
export const PASSKEY_PROVIDER = 'passkey';
/** How many RSA passkeys under one id the vault reads before it says it found none (docs/passkey-spec.md To confirm 18). */
export const RSA_PASSKEYS_READ_MAX = 20;
/** The contract lists at most this many passkey domains and web addresses. */
export const MAX_PASSKEY_ORIGINS = 4;
/** A waiting addition counts this long after its time (the API's margin: the contract judges by the block's clock). */
export const PASSKEY_ORIGIN_MARGIN_MS = 60_000;
/**
 * How many `passkey_check` notices one sign-in sends (each answered by a try again, a Continue or a choice). Three
 * keep the follow-up channel's room for `leave` and the last word (FOLLOW_SLOTS: notices at slots 2, 4, 6, then
 * `leave`'s three from 8).
 */
export const PASSKEY_NOTICES_MAX = 3;
/**
 * After `keep` on a waiting removal, the removal must still be this far off, or the sign-in stops as for a removal in
 * force: the contract judges by the block's clock, and a relay sent just before the time would only be refused at
 * the relayer's cost (the API's own margin for a session's edges).
 */
export const PASSKEY_REMOVAL_MARGIN_MS = 60_000;

/**
 * Whether this sign-in offers a passkey (the first lock of two; the window's own build is the second): the env's
 * build has a passkey domain that is exactly its auth origin's host, the app lists `passkey`, the page's SDK takes
 * passkeys, and the page asked for no method by name or for a passkey (piece 6-3).
 */
export function passkeyOffered(env: Pick<HanaEnv, 'passkey' | 'authOrigin'>, app: Pick<AppConfig, 'loginMethods'>, sdk: string | null | undefined, requestedMethod: string | undefined): boolean {
  if (!env.passkey || (requestedMethod !== undefined && requestedMethod !== 'passkey')) return false;
  if (!sdkAtLeast(sdk, PASSKEY_SDK_MIN)) return false;
  if (!Array.isArray(app.loginMethods) || !app.loginMethods.includes('passkey')) return false;
  let host: string;
  try {
    host = new URL(env.authOrigin).hostname;
  } catch {
    return false;
  }
  return env.passkey.rpId === host;
}

/** A sign-in's passkey settings, as both providers agree. */
export interface PasskeySettings {
  origins: PasskeyOrigin[];
}

/** Why a passkey's answer opened nothing yet; the window's `passkey_check` notice says the same. */
export type PasskeyRefused =
  | { kind: 'not_ready' }
  | { kind: 'unchecked'; code: string }
  /**
   * `waitMs`: the removal's own wait (request to `effectiveAtMs`); `recorded`: the chain recorded it; `sub`: the
   * identity whose removal it is (for a page that must know it is the passkey it asked about; never sent on).
   */
  | { kind: 'removed'; effectiveAtMs: number; waitMs: number; recorded: boolean; sub: string }
  | { kind: 'removal_waiting'; effectiveAtMs: number; waitMs: number; signIn: PasskeySignIn };

/** What a checked answer signs in as: the proof to send, its identity and the view both providers gave of it. */
export interface PasskeySignIn {
  /** The proof's text (`passkey:` ‖ base64url), exactly what is sent as `jwt` and hashed into the session's payload. */
  proof: string;
  /** The proof's end time (the vault's own claim). */
  expiresAtMs: number;
  form: 'registering' | 'ordinary';
  /** 64 lowercase hex characters: the identity rule's `sub`. */
  sub: string;
  view: IdentityView;
  /**
   * An ordinary answer's record as the chain holds it (public values), and `cred` (SHA-256 of the credential id) it is
   * filed under: a change to a waiting removal is checked under this record only (piece 6-5). Absent for a registering
   * answer (a new passkey has no removal).
   */
  record?: { key: PasskeyKey; cred: Uint8Array; keyId: Uint8Array };
}

export type PasskeyOutcome = { kind: 'ok'; signIn: PasskeySignIn } | PasskeyRefused;

/** A refusal for a doubt about the chain (a provider down or disagreeing, one provider only, an answer out of shape). */
class Unchecked extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

const unchecked = (code: string): { kind: 'unchecked'; code: string } => ({ kind: 'unchecked', code });

/** One view on both providers, side by side; each answer parsed by `parse`. Throws Unchecked when either fails or they differ. */
async function both<T>(views: IndependentViews, method: string, args: unknown, parse: (raw: unknown) => T, same: (a: T, b: T) => boolean): Promise<T> {
  let a: T;
  let b: T;
  try {
    [a, b] = await Promise.all([views.primary(method, args).then(parse), views.second(method, args).then(parse)]);
  } catch {
    throw new Unchecked('chain_unreadable');
  }
  if (!same(a, b)) throw new Unchecked('providers_disagree');
  return a;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 512;
const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** `get_passkey_config` (contract layout v6): the pairs in force, and additions with their time. Throws on another shape. */
export function parsePasskeyConfig(raw: unknown): { origins: PasskeyOrigin[]; pending: (PasskeyOrigin & { effectiveAtMs: number })[] } {
  if (!isObj(raw) || !Array.isArray(raw.origins) || raw.origins.length > MAX_PASSKEY_ORIGINS) throw new Error('get_passkey_config');
  const origins = raw.origins.map((p: unknown) => {
    if (!Array.isArray(p) || p.length !== 2 || !isText(p[0]) || !isText(p[1])) throw new Error('get_passkey_config origins');
    return { rpId: p[0], origin: p[1] };
  });
  const pendingRaw = raw.pending_origins ?? [];
  if (!Array.isArray(pendingRaw) || pendingRaw.length > MAX_PASSKEY_ORIGINS) throw new Error('get_passkey_config pending_origins');
  const pending = pendingRaw.map((p: unknown) => {
    if (!isObj(p) || !isText(p.rp_id) || !isText(p.origin) || !Number.isSafeInteger(p.effective_at_ms) || (p.effective_at_ms as number) < 0) throw new Error('get_passkey_config pending_origins');
    return { rpId: p.rp_id, origin: p.origin, effectiveAtMs: p.effective_at_ms as number };
  });
  return { origins, pending };
}

/** `get_passkey(cred, key_id)`: `{alg, key}` (hex) or null. Throws on another shape. */
export function parsePasskeyRecord(raw: unknown): PasskeyKey | null {
  if (raw === null) return null;
  if (!isObj(raw) || (raw.alg !== PASSKEY_ALG_ES256 && raw.alg !== PASSKEY_ALG_RS256) || typeof raw.key !== 'string' || raw.key.length > 1024 || !/^(?:[0-9a-f]{2})+$/u.test(raw.key)) {
    throw new Error('get_passkey');
  }
  return { alg: raw.alg, key: fromHex(raw.key) };
}

const sameRecord = (a: PasskeyKey | null, b: PasskeyKey | null): boolean => (a === null || b === null ? a === b : a.alg === b.alg && bytesEqual(a.key, b.key));

/** `get_rsa_passkeys(cred, from, limit)`: key ids (hex), oldest first. Throws on another shape. */
export function parseRsaList(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length > 100 || !raw.every((k) => typeof k === 'string' && /^[0-9a-f]{64}$/u.test(k))) throw new Error('get_rsa_passkeys');
  return raw as string[];
}

/**
 * The passkey settings this sign-in judges a proof against, read on both providers: the pairs in force, plus each
 * waiting addition whose time came PASSKEY_ORIGIN_MARGIN_MS ago, and the scope's passkey client must name `scopeId`.
 * Throws Unchecked (`chain_unreadable`, `providers_disagree`, `client_not_in_force`, `no_passkey_domain`).
 */
export async function readPasskeySettings(views: IndependentViews, scopeId: string, nowMs: () => number): Promise<PasskeySettings> {
  const [config, scope] = await Promise.all([
    readPasskeyConfig(views),
    both(
      views,
      'scope_for_client',
      { provider: PASSKEY_PROVIDER, aud: passkeyAud(scopeId) },
      (raw) => {
        if (raw !== null && typeof raw !== 'string') throw new Error('scope_for_client');
        return raw;
      },
      (a, b) => a === b,
    ),
  ]);
  if (scope !== scopeId) throw new Unchecked('client_not_in_force');
  return { origins: originsInForce(config, nowMs()) };
}

/** `get_passkey_config` on both providers, which must agree. Throws Unchecked. */
const readPasskeyConfig = (views: IndependentViews): Promise<ReturnType<typeof parsePasskeyConfig>> => both(views, 'get_passkey_config', {}, parsePasskeyConfig, sameJson);

/** The pairs in force, plus each waiting addition whose time came PASSKEY_ORIGIN_MARGIN_MS ago. Throws Unchecked when none. */
function originsInForce(config: ReturnType<typeof parsePasskeyConfig>, now: number): PasskeyOrigin[] {
  const matured = config.pending.filter((p) => p.effectiveAtMs + PASSKEY_ORIGIN_MARGIN_MS <= now).map(({ rpId, origin }) => ({ rpId, origin }));
  const origins = [...config.origins, ...matured].slice(0, MAX_PASSKEY_ORIGINS);
  if (origins.length === 0) throw new Unchecked('no_passkey_domain');
  return origins;
}

/**
 * The passkey domains and web addresses in force, read on both providers (no scope's client): what a proof for an
 * audience that is no app's (Passport Home's `hana-home`, piece 6-6) is judged against. The settings, or the code.
 */
export async function readPasskeyOrigins(views: IndependentViews | null, nowMs: () => number): Promise<PasskeySettings | { code: string }> {
  if (!views) return { code: 'one_provider' };
  try {
    return { origins: originsInForce(await readPasskeyConfig(views), nowMs()) };
  } catch (e) {
    return { code: e instanceof Unchecked ? e.code : 'chain_unreadable' };
  }
}

/** The settings read, as a promise that never rejects: the settings or the refusal's code. */
export type SettingsRead = Promise<PasskeySettings | { code: string }>;

/** `readPasskeySettings`, settled (a read started early must never be an unhandled rejection). */
export function startSettingsRead(views: IndependentViews | null, scopeId: string, nowMs: () => number): SettingsRead {
  if (!views) return Promise.resolve({ code: 'one_provider' });
  return readPasskeySettings(views, scopeId, nowMs).catch((e: unknown) => ({ code: e instanceof Unchecked ? e.code : 'chain_unreadable' }));
}

/** What `checkPasskeyAnswer` needs beside the answer. */
export interface PasskeyCheckInput {
  env: Pick<HanaEnv, 'passkey' | 'authOrigin'>;
  scopeId: string;
  /** The session nonce's 32 bytes (`passkeySessionNonce`). */
  nonce: Uint8Array;
  /** The proof's end time the vault sent in auth-params. */
  expiresAtMs: number;
  /** The server-corrected clock. */
  nowMs: () => number;
  /** The env's two providers, each read alone; null with one provider (every answer is then refused). */
  views: IndependentViews | null;
  /** The settings read this sign-in started (early, or now); `fresh`: read again (once, when that read failed). */
  settings: (fresh: boolean) => SettingsRead;
}

interface Decoded {
  assertion: PasskeyAssertion;
  key: PasskeyKey | null;
}

/** The answer's parts as bytes. A part that fails to decode zeroes the parts decoded before it, then throws. */
function decodeAnswer(a: RelayPasskeyAnswer): Decoded {
  const parts: Uint8Array[] = [];
  const take = (text: string): Uint8Array => {
    const bytes = base64UrlDecode(text);
    parts.push(bytes);
    return bytes;
  };
  try {
    const assertion: PasskeyAssertion = { credentialId: take(a.id), authenticatorData: take(a.authData), clientDataJSON: take(a.clientData), signature: take(a.sig) };
    return { assertion, key: a.key ? { alg: a.key.alg as PasskeyAlg, key: take(a.key.key) } : null };
  } catch (e) {
    for (const p of parts) p.fill(0);
    throw e;
  }
}

function zeroDecoded(d: Decoded): void {
  d.assertion.credentialId.fill(0);
  d.assertion.authenticatorData.fill(0);
  d.assertion.clientDataJSON.fill(0);
  d.assertion.signature.fill(0);
  d.key?.key.fill(0);
}

/** The record an ordinary answer's signature was made under, found by the key's candidates. Throws Unchecked. */
async function findRecord(views: IndependentViews, scopeId: string | null, d: Decoded): Promise<{ record: PasskeyKey; keyId: Uint8Array; identity: Promise<IdentityView> | null } | null> {
  const cred = passkeyCred(d.assertion.credentialId);
  const credHex = toHex(cred);
  const message = passkeySignedMessage(d.assertion.authenticatorData, d.assertion.clientDataJSON);
  // With no scope (a Home proof, piece 6-6) only the record is read: the identity is a question per scope.
  const identityOf = (keyId: Uint8Array): Promise<IdentityView> | null => (scopeId === null ? null : both(views, 'get_identity', { scope_id: scopeId, provider: PASSKEY_PROVIDER, sub: toHex(keyId) }, parseIdentityView, sameJson));
  const recordAt = (keyId: Uint8Array): Promise<PasskeyKey | null> => both(views, 'get_passkey', { cred: credHex, key_id: toHex(keyId) }, parsePasskeyRecord, sameRecord);

  if (d.assertion.signature.length === 256) {
    // RS256: no candidates from the signature. The list under this id, oldest first, and each record (on both
    // providers) in turn until one verifies: one at a time, so a list padded by others costs reads only up to the
    // real key's place, never all 20 on each try.
    const listed = await both(views, 'get_rsa_passkeys', { cred: credHex, from: 0, limit: RSA_PASSKEYS_READ_MAX }, parseRsaList, sameJson);
    for (const hex of listed.slice(0, RSA_PASSKEYS_READ_MAX)) {
      const keyId = fromHex(hex);
      const record = await recordAt(keyId);
      if (!record) continue;
      if (record.alg !== PASSKEY_ALG_RS256 || passkeyKeyProblem(record.alg, record.key) !== null || !bytesEqual(passkeyKeyId(record.alg, record.key), keyId)) throw new Unchecked('record_mismatch');
      if (verifyRs256(record.key, message, d.assertion.signature)) return { record, keyId, identity: identityOf(keyId) };
    }
    return null;
  }

  // ES256: the two (rarely four) keys the signature verifies under, each record and identity read side by side.
  let raw: Uint8Array;
  try {
    raw = es256DerToRaw(d.assertion.signature);
  } catch (e) {
    throw new Unchecked(e instanceof PasskeyError ? e.code : 'sig_der');
  }
  let keys: Uint8Array[];
  try {
    keys = recoverEs256Keys(raw, message);
  } catch (e) {
    throw new Unchecked(e instanceof PasskeyError ? e.code : 'sig_range');
  }
  const candidates = keys.map((key) => {
    const keyId = passkeyKeyId(PASSKEY_ALG_ES256, key);
    const identity = identityOf(keyId);
    // Read beside the records; only the found one's answer is used (a failed read of another candidate is not a doubt).
    identity?.catch(() => undefined);
    return { key, keyId, record: recordAt(keyId), identity };
  });
  const records = await Promise.all(candidates.map((c) => c.record));
  const found = candidates.filter((_, i) => records[i] !== null);
  if (found.length === 0) return null;
  // At most one can exist: a record needs a registering proof made by that very key. Two means a provider lies.
  if (found.length > 1) throw new Unchecked('records_ambiguous');
  const hit = found[0]!;
  const record = records[candidates.indexOf(hit)] as PasskeyKey;
  if (record.alg !== PASSKEY_ALG_ES256 || !bytesEqual(record.key, hit.key)) throw new Unchecked('record_mismatch');
  return { record, keyId: hit.keyId, identity: hit.identity };
}

/**
 * D1152: the proofs `checkPasskeyAnswer` could build from an ORDINARY ES256 answer, before any chain read: one for each
 * key its signature verifies under (`recoverEs256Keys`), from the same claims, so the one the check passes is, text
 * for text, one of these. Empty for a registering answer (a sign-up has nothing to look up), an RS256 one (its key
 * comes only from the chain), more than `max` candidates, or any doubt. Never throws; zeroes the decoded parts. Only
 * the held early lookup uses them (early-held.ts): nothing is trusted from them.
 */
export function passkeyCandidateProofs(answer: RelayPasskeyAnswer, i: Pick<PasskeyCheckInput, 'scopeId' | 'expiresAtMs' | 'nonce'>, max: number): string[] {
  if (answer.form !== 'ordinary') return [];
  let d: Decoded;
  try {
    d = decodeAnswer(answer);
  } catch {
    return [];
  }
  const claims = { aud: passkeyAud(i.scopeId), expiresAtMs: i.expiresAtMs, nonce: Uint8Array.from(i.nonce) };
  try {
    if (d.assertion.signature.length === 256) return [];
    const keys = recoverEs256Keys(es256DerToRaw(d.assertion.signature), passkeySignedMessage(d.assertion.authenticatorData, d.assertion.clientDataJSON));
    if (keys.length === 0 || keys.length > max) return [];
    return keys.map((key) => buildOrdinaryProof({ alg: PASSKEY_ALG_ES256, key, claims, assertion: d.assertion }));
  } catch {
    return [];
  } finally {
    zeroDecoded(d);
    claims.nonce.fill(0);
  }
}

/**
 * Checks one passkey answer and says what the sign-in does with it: `ok` (sign in with `signIn`), or why not.
 * Never throws; never logs.
 */
export async function checkPasskeyAnswer(answer: RelayPasskeyAnswer, i: PasskeyCheckInput): Promise<PasskeyOutcome> {
  const views = i.views;
  if (!views) return unchecked('one_provider');
  if (!i.env.passkey) return unchecked('passkeys_off');
  let d: Decoded;
  try {
    d = decodeAnswer(answer);
  } catch {
    return unchecked('answer_invalid');
  }
  // The claims' copy of the nonce, zeroed with the answer's parts below.
  const aud = passkeyAud(i.scopeId);
  const claims = { aud, expiresAtMs: i.expiresAtMs, nonce: Uint8Array.from(i.nonce) };
  try {
    let settings = await i.settings(false);
    // A read that failed (started early, perhaps before a provider recovered) is made once more.
    if ('code' in settings) settings = await i.settings(true);
    if ('code' in settings) return unchecked(settings.code);
    let proof: string;
    let record: { key: PasskeyKey; cred: Uint8Array; keyId: Uint8Array } | null = null;
    let identity: Promise<IdentityView>;
    if (answer.form === 'registering') {
      const key = d.key as PasskeyKey;
      try {
        proof = buildRegisteringProof({ alg: key.alg, key: key.key, claims, assertion: d.assertion });
      } catch (e) {
        return unchecked(e instanceof PasskeyError ? e.code : 'answer_invalid');
      }
      identity = both(views, 'get_identity', { scope_id: i.scopeId, provider: PASSKEY_PROVIDER, sub: toHex(passkeyKeyId(key.alg, key.key)) }, parseIdentityView, sameJson);
    } else {
      const found = await findRecord(views, i.scopeId, d);
      if (!found) return { kind: 'not_ready' };
      record = { key: found.record, cred: passkeyCred(d.assertion.credentialId), keyId: found.keyId };
      identity = found.identity as Promise<IdentityView>;
      try {
        proof = buildOrdinaryProof({ alg: found.record.alg, key: found.record.key, claims, assertion: d.assertion });
      } catch (e) {
        return unchecked(e instanceof PasskeyError ? e.code : 'answer_invalid');
      }
    }
    // A failed identity read is settled here, before the verifier's own await, so it is never left unhandled.
    identity.catch(() => undefined);
    // The verifier is given only the record found above, and only under its own place (`cred`, `key_id`).
    const kept = record;
    const recordAt = (cred: Uint8Array, keyId: Uint8Array): PasskeyKey | null => (kept && bytesEqual(cred, kept.cred) && bytesEqual(keyId, kept.keyId) ? kept.key : null);
    const verified = await verifyPasskeyProofFor(proof, { nowMs: i.nowMs(), origins: settings.origins, record: recordAt }, { aud, nonce: i.nonce });
    if (!verified.ok) return unchecked(verified.code);
    const p: VerifiedPasskeyProof = verified.proof;
    // This env's passkey domain and its auth origin's own address, beside the chain's list (a pair for another env's
    // pages is refused here even while the chain still lists it).
    if (p.rpId !== i.env.passkey.rpId || p.origin !== new URL(i.env.authOrigin).origin) return unchecked('origin_not_this_env');
    const view = await identity;
    if (view.key !== identityKeyHex(i.scopeId, PASSKEY_PROVIDER, p.sub)) return unchecked('identity_mismatch');
    // A passkey is only ever a wallet's root (no contract method makes it a member): any other standing is a doubt.
    if (view.status !== 'own' || view.root !== null) return unchecked('identity_unexpected');
    const signIn: PasskeySignIn = { proof, expiresAtMs: i.expiresAtMs, form: p.form, sub: p.sub, view, ...(kept ? { record: kept } : {}) };
    const r = view.retirement;
    const waitMs = r ? Math.max(0, r.effectiveAtMs - r.requestedAtMs) : 0;
    if (r?.inForce) return { kind: 'removed', effectiveAtMs: r.inForceAtMs ?? r.effectiveAtMs, waitMs, recorded: r.recorded, sub: p.sub };
    if (r) return { kind: 'removal_waiting', effectiveAtMs: r.effectiveAtMs, waitMs, signIn };
    return { kind: 'ok', signIn };
  } catch (e) {
    return unchecked(e instanceof Unchecked ? e.code : 'chain_unreadable');
  } finally {
    zeroDecoded(d);
    claims.nonce.fill(0);
  }
}

/**
 * A passkey a page already found on the chain in this sign-in (Passport Home, piece 6-6): its raw id (for
 * `allowCredentials`), the id's hash, its key and the key's fingerprint. Public values only. A later proof of the same
 * sign-in is checked against it alone: no record is read again, and an answer from any other passkey is refused.
 */
export interface KnownPasskey {
  id: Uint8Array;
  cred: Uint8Array;
  keyId: Uint8Array;
  key: PasskeyKey;
}

/** What `checkPasskeyProof` says: the proof to send, its identity and the passkey; or why there is none. */
export type PasskeyProofOutcome = { kind: 'ok'; proof: string; sub: string; passkey: KnownPasskey } | { kind: 'not_ready' } | { kind: 'unchecked'; code: string };

/** What `checkPasskeyProof` needs beside the answer. */
export interface PasskeyProofInput {
  env: Pick<HanaEnv, 'passkey' | 'authOrigin'>;
  /** The proof's audience: `hana-home` for Home's own sign-in and its derive, `passkey:<scope>` for a removal's stop. */
  aud: string;
  /** The 32 nonce bytes the page built the challenge from. */
  nonce: Uint8Array;
  expiresAtMs: number;
  nowMs: () => number;
  /** The env's two providers, each read alone (for the record, when `known` is absent). */
  views: IndependentViews | null;
  /** The passkey domains and web addresses in force (`readPasskeyOrigins`). */
  origins: PasskeyOrigin[];
  known?: KnownPasskey;
}

/**
 * An ORDINARY passkey answer as a proof for `aud` (Passport Home, piece 6-6; the vault's own sign-in is
 * `checkPasskeyAnswer`): the record found as the vault finds it (both providers, one record, filed under its own key)
 * unless the sign-in already holds it, the proof built from the page's own claims, verified with the core verifier
 * under `origins`, for this env's passkey domain and its auth origin's own address. Reads no identity: whether the
 * passkey has a wallet, or a removal, is a question per scope. Never throws; never logs; the answer's parts are zeroed.
 */
export async function checkPasskeyProof(answer: RelayPasskeyAnswer, i: PasskeyProofInput): Promise<PasskeyProofOutcome> {
  if (!i.env.passkey) return unchecked('passkeys_off');
  if (answer.form !== 'ordinary') return unchecked('answer_invalid');
  let d: Decoded;
  try {
    d = decodeAnswer(answer);
  } catch {
    return unchecked('answer_invalid');
  }
  const claims = { aud: i.aud, expiresAtMs: i.expiresAtMs, nonce: Uint8Array.from(i.nonce) };
  try {
    const id = Uint8Array.from(d.assertion.credentialId);
    const cred = passkeyCred(d.assertion.credentialId);
    let found: { key: PasskeyKey; keyId: Uint8Array };
    if (i.known) {
      // The same passkey as the sign-in's: its id, and (below) a signature under its own key.
      if (!bytesEqual(cred, i.known.cred)) return unchecked('passkey_mismatch');
      found = { key: i.known.key, keyId: i.known.keyId };
    } else {
      if (!i.views) return unchecked('one_provider');
      const hit = await findRecord(i.views, null, d);
      if (!hit) return { kind: 'not_ready' };
      found = { key: hit.record, keyId: hit.keyId };
    }
    let proof: string;
    try {
      proof = buildOrdinaryProof({ alg: found.key.alg, key: found.key.key, claims, assertion: d.assertion });
    } catch (e) {
      return unchecked(e instanceof PasskeyError ? e.code : 'answer_invalid');
    }
    const recordAt = (c: Uint8Array, keyId: Uint8Array): PasskeyKey | null => (bytesEqual(c, cred) && bytesEqual(keyId, found.keyId) ? found.key : null);
    const verified = await verifyPasskeyProofFor(proof, { nowMs: i.nowMs(), origins: i.origins, record: recordAt }, { aud: i.aud, nonce: i.nonce });
    if (!verified.ok) return unchecked(verified.code);
    const p = verified.proof;
    if (p.rpId !== i.env.passkey.rpId || p.origin !== new URL(i.env.authOrigin).origin) return unchecked('origin_not_this_env');
    return { kind: 'ok', proof, sub: p.sub, passkey: { id, cred, keyId: Uint8Array.from(found.keyId), key: { alg: found.key.alg, key: Uint8Array.from(found.key.key) } } };
  } catch (e) {
    return unchecked(e instanceof Unchecked ? e.code : 'chain_unreadable');
  } finally {
    zeroDecoded(d);
    claims.nonce.fill(0);
  }
}

/**
 * A passkey's identity in one scope, read on both providers, which must agree (Passport Home's wallets, piece 6-6,
 * D1028 question 5 (a)). The view, or the code of the doubt: a provider down, no second provider, or a difference.
 */
export async function readPasskeyIdentityOrDoubt(views: IndependentViews | null, scopeId: string, sub: string): Promise<IdentityView | { code: string }> {
  if (!views) return { code: 'one_provider' };
  try {
    const view = await readPasskeyIdentity(views, scopeId, sub);
    // The identity asked about, or the answer is someone else's.
    return view.key === identityKeyHex(scopeId, PASSKEY_PROVIDER, sub) ? view : { code: 'identity_mismatch' };
  } catch (e) {
    return { code: e instanceof Unchecked ? e.code : 'chain_unreadable' };
  }
}

/**
 * Piece 6-3: `get_account` of a passkey wallet's root (`sub`), read on both providers, as the vault reads everything
 * about a passkey (6.7 item 5): the methods and the removal `hana.account()` reports. Throws when the env has one
 * provider, when either fails, or when they differ: the caller answers with an error, never a guess.
 */
export async function readPasskeyAccount(views: IndependentViews | null, scopeId: string, sub: string): Promise<AccountView | null> {
  if (!views) throw new Unchecked('one_provider');
  return both(views, 'get_account', { scope_id: scopeId, provider: PASSKEY_PROVIDER, sub }, parseAccountView, sameJson);
}

/**
 * Piece 6-3: `hana.account()`'s `passkeyRemoval` from a passkey wallet's account view (both providers agreed on it):
 * null without a removal. The asker's kind is the passkey's own when it asked itself, else the member's whose identity
 * key it is; null when that sign-in is no longer in the wallet. Never an identity key or a `sub`. The request's own
 * time is not given, though a page can work it out while the removal waits (`effectiveAtMs` less the contract's
 * public removal delay): it is not a secret.
 */
export function passkeyRemovalOf(view: AccountView, scopeId: string): PasskeyRemoval | null {
  const r = view.retirement;
  if (!r) return null;
  let requestedByKind: PasskeyRemoval['requestedByKind'] = null;
  if (view.root.provider === PASSKEY_PROVIDER && r.requestedBy === identityKeyHex(scopeId, PASSKEY_PROVIDER, view.root.sub)) requestedByKind = PASSKEY_PROVIDER;
  else {
    const member = view.members.find((m) => m.key === r.requestedBy);
    if (member && isLoginMethod(member.provider)) requestedByKind = member.provider;
  }
  return { effectiveAtMs: r.inForce ? (r.inForceAtMs ?? r.effectiveAtMs) : r.effectiveAtMs, requestedByKind, inForce: r.inForce, final: r.inForce && r.recorded };
}

/** The SDK on the page takes passkeys (PASSKEY_SDK_MIN or later). */
export const sdkTakesPasskey = (sdk: string | null | undefined): boolean => sdkAtLeast(sdk, PASSKEY_SDK_MIN);

/**
 * Whether this vault holds a passkey wallet's session at all: the env's build has passkeys switched on and the page's
 * SDK takes them (the rule a saved session of such a wallet is reopened by, `Vault.recordHeldBack`). A Google or email
 * sign-in that is a backup of a passkey's wallet opens that wallet only where this holds; anywhere else it is refused
 * as before (`root_unsupported`), so no page on an older SDK and no build without the switch ever holds such a session.
 * Not the app's own choice of methods: a backup must still open the wallet after an app stops offering passkeys.
 */
export const passkeyWalletsOpen = (env: Pick<HanaEnv, 'passkey'>, sdk: string | null | undefined): boolean => !!env.passkey && sdkTakesPasskey(sdk);

/** A stored or live session's path is a passkey wallet's own path in `scopeId`. */
export const isPasskeyLoginPath = (path: string, scopeId: string): boolean => {
  const prefix = `${scopeId}#${PASSKEY_PROVIDER}#`;
  return path.startsWith(prefix) && /^[0-9a-f]{64}#\d{1,10}$/u.test(path.slice(prefix.length));
};

// ---- piece 6-5: a change to a waiting removal, by the passkey (docs/passkey-spec.md 6.5) ----
//
// On a waiting removal's screen the passkey holder may stop it ("Keep this passkey": `cancel_retire_root`) or remove
// the sign-in that asked ("Remove that sign-in": `unlink_identity`). Each is one more passkey prompt, an ORDINARY proof
// whose nonce is the `link_change` nonce for that action: the passkey's own identity key as the root, the actor (the
// passkey itself) or the member acted on, the account's epoch, a fresh salt. The vault reads the account on both
// providers, offers the parts the window can't know (`PasskeyRemovalChange`), recomputes the nonce from the action
// the window names and its own reads, builds the proof under the record this sign-in was checked against, verifies
// it, and only then relays it (login.ts). Nothing here sends anything.

/** What a change to this sign-in's waiting removal commits to, as the vault read it; `change` is the window's copy. */
export interface RemovalOffer {
  change: PasskeyRemovalChange;
  rootIk: string;
  epoch: number;
  /** The vault's salt (32 bytes); zeroed by the caller once the change is over. */
  salt: Uint8Array;
  /** The sign-in that asked, when the passkey may remove it (an active Google or email member). */
  by: { ik: string; provider: 'google' | 'email' } | null;
  /** The removal as it was read (a stop must find this one still waiting). */
  requestedAtMs: number;
}

/** The passkey's identity on both providers (they must agree). Throws Unchecked. */
export function readPasskeyIdentity(views: IndependentViews, scopeId: string, sub: string): Promise<IdentityView> {
  return both(views, 'get_identity', { scope_id: scopeId, provider: PASSKEY_PROVIDER, sub }, parseIdentityView, sameJson);
}

/**
 * What the window may ask the passkey to sign for a change to `signIn`'s waiting removal, from the account read now on
 * both providers; null when no change can be offered (an ordinary answer only, the account unreadable, the providers
 * disagreeing, or the account not as the identity view said: its root, its removal, its epoch). Never throws.
 */
export async function removalOffer(views: IndependentViews | null, scopeId: string, signIn: PasskeySignIn): Promise<RemovalOffer | null> {
  const waiting = signIn.view.retirement;
  if (!views || !signIn.record || !waiting || waiting.inForce) return null;
  let account: AccountView | null;
  try {
    account = await readPasskeyAccount(views, scopeId, signIn.sub);
  } catch {
    return null;
  }
  const rootIk = signIn.view.key;
  if (!account || account.root.provider !== PASSKEY_PROVIDER || account.root.sub !== signIn.sub || identityKeyHex(scopeId, PASSKEY_PROVIDER, signIn.sub) !== rootIk) return null;
  const r = account.retirement;
  if (!r || r.inForce || r.requestedBy !== waiting.requestedBy || r.requestedAtMs !== waiting.requestedAtMs || account.epoch !== signIn.view.accountEpoch) return null;
  // "Remove that sign-in" only for a sign-in the passkey can remove: another active member, Google or email.
  const member = r.requestedBy === rootIk ? undefined : account.members.find((m) => m.key === r.requestedBy && m.active);
  const by: RemovalOffer['by'] = member && (member.provider === 'google' || member.provider === 'email') ? { ik: member.key, provider: member.provider } : null;
  const salt = randomBytes(32);
  return {
    change: { rootIk, epoch: account.epoch, salt: base64UrlEncode(salt), ...(by ? { by } : {}) },
    rootIk,
    epoch: account.epoch,
    salt,
    by,
    requestedAtMs: r.requestedAtMs,
  };
}

/** The `link_change` nonce of `action` under `offer` (the bytes a proof carries), or null for an unlink with nobody to remove. */
export function removalNonce(signer: string, scopeId: string, action: PasskeyRemovalAction, offer: RemovalOffer): Uint8Array | null {
  if (action === 'unlink' && !offer.by) return null;
  const member = action === 'keep' ? offer.rootIk : (offer.by as { ik: string }).ik;
  return base64UrlDecode(linkChangeNonce(signer, scopeId, action === 'keep' ? 'cancel-retire-root' : 'unlink', fromHex(offer.rootIk), fromHex(member), offer.epoch, offer.salt));
}

/**
 * Checks the passkey's answer for a change and builds its proof: the same credential this sign-in was checked under,
 * an ordinary proof from the vault's own claims (`aud`, the sign-in's end time, `nonce`: the change's), verified under
 * that record only, naming this env's passkey domain and auth origin and the same `sub`. Never throws; never logs.
 */
export async function checkRemovalAnswer(answer: RelayPasskeyAnswer, signIn: PasskeySignIn, nonce: Uint8Array, i: Omit<PasskeyCheckInput, 'nonce' | 'views'>): Promise<{ ok: true; proof: string } | { ok: false; code: string }> {
  const kept = signIn.record;
  if (!kept || answer.form !== 'ordinary') return { ok: false, code: 'answer_invalid' };
  if (!i.env.passkey) return { ok: false, code: 'passkeys_off' };
  let d: Decoded;
  try {
    d = decodeAnswer(answer);
  } catch {
    return { ok: false, code: 'answer_invalid' };
  }
  const aud = passkeyAud(i.scopeId);
  const claims = { aud, expiresAtMs: i.expiresAtMs, nonce: Uint8Array.from(nonce) };
  try {
    // Another passkey's answer (or another id for the same key) is never this sign-in's.
    if (!bytesEqual(passkeyCred(d.assertion.credentialId), kept.cred)) return { ok: false, code: 'passkey_mismatch' };
    let settings = await i.settings(false);
    if ('code' in settings) settings = await i.settings(true);
    if ('code' in settings) return { ok: false, code: settings.code };
    let proof: string;
    try {
      proof = buildOrdinaryProof({ alg: kept.key.alg, key: kept.key.key, claims, assertion: d.assertion });
    } catch (e) {
      return { ok: false, code: e instanceof PasskeyError ? e.code : 'answer_invalid' };
    }
    const recordAt = (cred: Uint8Array, keyId: Uint8Array): PasskeyKey | null => (bytesEqual(cred, kept.cred) && bytesEqual(keyId, kept.keyId) ? kept.key : null);
    const verified = await verifyPasskeyProofFor(proof, { nowMs: i.nowMs(), origins: settings.origins, record: recordAt }, { aud, nonce });
    if (!verified.ok) return { ok: false, code: verified.code };
    const p = verified.proof;
    if (p.rpId !== i.env.passkey.rpId || p.origin !== new URL(i.env.authOrigin).origin) return { ok: false, code: 'origin_not_this_env' };
    if (p.sub !== signIn.sub) return { ok: false, code: 'identity_mismatch' };
    return { ok: true, proof };
  } catch {
    return { ok: false, code: 'chain_unreadable' };
  } finally {
    zeroDecoded(d);
    claims.nonce.fill(0);
  }
}

// ---- piece 6-5b: a waiting removal, as a backup of the wallet meets it (docs/passkey-spec.md 6.5, F) ----
//
// A Google or email sign-in that is an active member of a wallet made with a passkey is told of the passkey's waiting
// removal before the wallet opens, and may stop it ("Keep this passkey": `cancel_retire_root` with this sign-in as
// the actor, which the contract allows any active backup). There is no passkey prompt here: the stop is proved by a
// fresh sign-in of the same method (Google again, or one more code) whose token carries the `link_change` nonce of
// `cancel-retire-root` for this root, this member, the account's epoch and a salt made here. The vault offers that
// nonce only from the account read now on both providers, checks the token against it, and only then relays it
// (login.ts). Nothing here sends anything.

/** What a backup's stop of its wallet's waiting removal commits to, as the vault read it. */
export interface BackupRemovalOffer {
  /** The wallet's root (the passkey) and this sign-in, as identity keys (hex). */
  rootIk: string;
  memberIk: string;
  epoch: number;
  /** The vault's salt (32 bytes); zeroed by the caller once the stop is over. */
  salt: Uint8Array;
  /** The `link_change` nonce a proof must carry (the token's `nonce` claim). */
  nonce: string;
  /** The removal as it was read (a stop must find this one still waiting). */
  requestedAtMs: number;
}

/**
 * The account `member` is in, on both providers (they must agree), only while it is still what the member's own view
 * said: the same passkey root, `member` an active member of it. Null when it has none; throws Unchecked when the
 * chain can't be read, the providers differ, or the account is another one.
 */
export async function readBackupAccount(views: IndependentViews, scopeId: string, member: IdentityRef, root: IdentityRef): Promise<AccountView | null> {
  const account = await both(views, 'get_account', { scope_id: scopeId, provider: member.provider, sub: member.sub }, parseAccountView, sameJson);
  if (!account) return null;
  const memberIk = identityKeyHex(scopeId, member.provider, member.sub);
  if (root.provider !== PASSKEY_PROVIDER || account.root.provider !== root.provider || account.root.sub !== root.sub) throw new Unchecked('account_changed');
  if (!account.members.some((m) => m.key === memberIk && m.active && m.provider === member.provider)) throw new Unchecked('account_changed');
  return account;
}

/**
 * What `member` (an active Google or email sign-in of the wallet `view` names) may sign to stop the wallet's waiting
 * removal, from `account`: the member's account as `readBackupAccount` read it on both providers. Null when no stop
 * can be offered (no account, or the account not as the member's view said: its root, its removal, its epoch).
 */
export function backupRemovalOffer(account: AccountView | null, signer: string, scopeId: string, member: IdentityRef, view: IdentityView): BackupRemovalOffer | null {
  const waiting = view.retirement;
  const root = view.root;
  if (!waiting || waiting.inForce || view.status !== 'member' || !root || root.provider !== PASSKEY_PROVIDER) return null;
  if (member.provider !== 'google' && member.provider !== 'email') return null;
  const memberIk = identityKeyHex(scopeId, member.provider, member.sub);
  if (view.key !== memberIk) return null;
  const r = account?.retirement;
  if (!account || account.root.provider !== root.provider || account.root.sub !== root.sub) return null;
  if (!r || r.inForce || r.requestedBy !== waiting.requestedBy || r.requestedAtMs !== waiting.requestedAtMs || r.effectiveAtMs !== waiting.effectiveAtMs || account.epoch !== view.accountEpoch) return null;
  const rootIk = identityKeyHex(scopeId, root.provider, root.sub);
  const salt = randomBytes(32);
  return { rootIk, memberIk, epoch: account.epoch, salt, nonce: linkChangeNonce(signer, scopeId, 'cancel-retire-root', fromHex(rootIk), fromHex(memberIk), account.epoch, salt), requestedAtMs: r.requestedAtMs };
}
