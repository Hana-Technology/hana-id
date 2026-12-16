// Passport Home's passkey (docs/passkey-spec.md "Piece 6", 6-6; D1028 questions 2 and 5; D1032; D1039): one device
// prompt and the proof built from it, for each of the three things Home asks a passkey for:
//   - Home's own sign-in: an ordinary proof for `hana-home` whose nonce is the Home key's (`homeNonce`'s bytes), and
//     whose end is the Home sign-in's own, so the API's gate takes it for the whole sign-in (D1032);
//   - a wallet's opening (the Addresses tab and the move): an ordinary proof for `hana-home` whose nonce is the derive
//     session's (`passkeySessionNonce`), sent to `POST /v1/home/login` (home-export.ts);
//   - "Keep this passkey" for one wallet: an ordinary proof for `passkey:<scope>` over that wallet's
//     `cancel-retire-root` nonce (home-passkey-keep.ts), never `hana-home` (the contract resolves it as a link method).
// Every proof is built and verified here from the page's own claims before anything is sent, as the vault does with a
// window's answer (vault/passkey.ts `checkPasskeyProof`): the record read on both NEAR providers (the sign-in's), the
// passkey domains in force read on both, this env's passkey domain and the auth origin's own address. After the
// sign-in, a prompt is for that one passkey only (`allowCredentials`), checked against the record already found.
//
// Which wallets the passkey has (D1028 question 5 (a)): `get_identity(scope, "passkey", sub)` on both providers for
// each wallet Home lists, an `own` identity whose path was derived (`opened`) being a wallet. Every listed scope is read,
// not only those whose passkey client is in force: a scope that switched passkeys off (`remove_client`) still holds the
// passkey's wallet, which Home's exit client reaches (the spec, "Which apps accept passkeys").
//
// SECURITY: the device's answer, the proof and the passkey's record are kept in memory only, never logged, stored or
// put in a URL or message; a refusal carries a code only. Home's page is the auth origin itself (top-level, its own
// Permissions-Policy lifts `publickey-credentials-get` for `/home`); it signs only challenges it built.
import { type IdentityView, base64UrlDecode } from '@hana-id/core';
import { PASSKEY_HOME_AUD, ordinaryChallenge } from '@hana-id/core/passkey';
import type { HanaEnv } from '../hana-env.ts';
import { type KnownPasskey, PASSKEY_PROVIDER, checkPasskeyProof, readPasskeyIdentityOrDoubt, readPasskeyOrigins } from '../vault/passkey.ts';
import type { NearReader } from './near-rpc.ts';
import { retryAfterPause } from '../path-check.ts';
import { deviceErrorCode, deviceRefusal, getOptions, promptTimeout, relayAnswer, webAuthnIn } from './passkey-device.ts';
import { PASSKEY_TEXT } from './passkey-page.ts';
import type { PageWindow } from './page-window.ts';

export { PASSKEY_PROVIDER, type KnownPasskey };

/**
 * Every line Home's passkey shows, as the Tech Lead chose them (D1027: W1, W2, W3, W20 to W23, W32, W33; the removal
 * flow's C, E, G, J, L, O; D1017 and D1023 reused). Nothing else is drawn in words.
 */
export const HOME_PASSKEY_TEXT = Object.freeze({
  /** W1: the sign-in's button, beside "Continue with Google" and "Continue with email"; no create on Home (D1083). */
  button: PASSKEY_TEXT.button,
  /** W33: under W1, for a holder who lost the passkey. */
  lost: 'Lost this passkey? Sign in with your backup.',
  /** The top bar's who line (the Tech Lead, 2026-12-11, D1039). */
  signedIn: 'Signed in with a passkey',
  /** Before moving a wallet out, in place of Google's and email's how-it-goes line (the Tech Lead, 2026-12-11, D1039). */
  moveIntro: 'Confirm with your passkey first.',
  /** "Signing in" and W2 while the device's sheet is up. */
  signingIn: PASSKEY_TEXT.signingIn,
  useYours: PASSKEY_TEXT.useYours,
  /** W3: a closed sheet, or no passkey for this domain on the device. */
  noneHeading: PASSKEY_TEXT.noneHeading,
  /** W20, W21: the passkey's record isn't on the chain yet. */
  notReady: PASSKEY_TEXT.notReady,
  notReadyElsewhere: PASSKEY_TEXT.notReadyElsewhere,
  /** W22: the chain couldn't be checked, or the answer wasn't a proof. */
  unchecked: PASSKEY_TEXT.unchecked,
  /** W23: no WebAuthn in this browser (a muted line in place of the button). */
  noWebAuthn: PASSKEY_TEXT.noWebAuthn,
  /** "Sign-in stopped": the device refused the page's domain (`SecurityError`, a set-up fault). */
  stopped: PASSKEY_TEXT.stopped,
  tryAgain: PASSKEY_TEXT.tryAgain,
  /** W32: "Your wallets" for a passkey with none. */
  noWallets: 'This passkey has no wallets yet.',
  /** D1017 line 7: the passkey's removal is in force in a wallet (the API's `409 sign_in_removed`). */
  removedNow: PASSKEY_TEXT.removedNow,
  /** D1017 "Keep this passkey" (the removal's stop), and the removal flow's words (D1027 C, E, G, J, L, O). */
  keep: 'Keep this passkey',
  stopping: 'Stopping the removal',
  stoppedTitle: 'Removal stopped',
  stillWorks: 'The passkey still works.',
  notStoppedTitle: 'Removal not stopped',
  stillStopsStart: 'The passkey still stops working on ',
  stillStopsEnd: '.',
  nothingToStop: 'Nothing to stop. The passkey still works.',
  tooLateStart: 'Too late. Passkey removed on ',
  unknownTitle: 'We couldn’t check the removal',
  unknown: 'Something went wrong, so we can’t tell whether the removal stopped. Sign in again to check.',
});

/** What one prompt gave. Only `ok` carries a proof; every other kind is why there is none (nothing was sent). */
export type HomePasskeyOutcome =
  | { kind: 'ok'; proof: string; sub: string; passkey: KnownPasskey }
  /** The person closed the sheet, its time ran out, the device has no passkey here, or it failed (W3). */
  | { kind: 'cancelled'; code: string }
  /** The device refused the page's domain (`SecurityError`): "Sign-in stopped". */
  | { kind: 'security'; code: string }
  /** The passkey's record isn't on the chain (W20). */
  | { kind: 'not_ready' }
  /** Another passkey than the sign-in's answered (a prompt after the sign-in). */
  | { kind: 'mismatch' }
  /** The chain or the answer couldn't be checked (W22), with the code for support. */
  | { kind: 'unchecked'; code: string }
  /** No WebAuthn in this browser (W23). */
  | { kind: 'no_webauthn' };

export interface HomePasskeyDeps {
  win: PageWindow;
  env: Pick<HanaEnv, 'passkey' | 'authOrigin' | 'signer'>;
  near: Pick<NearReader, 'independent'>;
  /** The server-corrected clock. */
  now: () => number;
}

/** The claims a prompt's proof commits to: its audience, its 32 nonce bytes and its end. */
export interface HomePasskeyClaims {
  aud: string;
  nonce: Uint8Array;
  expiresAtMs: number;
}

/**
 * Whether Home offers its passkey sign-in at all: this build has a passkey domain that is the auth origin's own host
 * (the manifest pins it so; a page elsewhere would make proofs the contract refuses), and the API says the exit client
 * `("passkey", "hana-home")` is in force (`passkeySignIn`).
 */
export function homePasskeyOffered(env: Pick<HanaEnv, 'passkey' | 'authOrigin'>, passkeySignIn: boolean): boolean {
  if (!env.passkey || !passkeySignIn) return false;
  try {
    return new URL(env.authOrigin).hostname === env.passkey.rpId;
  } catch {
    return false;
  }
}

/** Whether this browser can ask for a passkey (W23 otherwise). */
export const homeHasWebAuthn = (win: PageWindow): boolean => webAuthnIn(win as never) !== null;

/** The claims of Home's own sign-in: `hana-home`, the Home key's nonce bytes, the Home sign-in's own end (D1032). */
export const homeSignInClaims = (identity: { nonce: string; expiresAtMs: number }): HomePasskeyClaims => ({ aud: PASSKEY_HOME_AUD, nonce: base64UrlDecode(identity.nonce), expiresAtMs: identity.expiresAtMs });

/**
 * One device prompt for `claims`, then the proof checked as the contract will check it. The device's sheet is asked
 * for before anything is awaited, so it stays inside the click's user activation. `known`: the sign-in's passkey, the
 * only one a later prompt offers and accepts. Never throws; the claims' nonce is zeroed.
 */
export async function homePasskeyProof(deps: HomePasskeyDeps, claims: HomePasskeyClaims, known?: KnownPasskey): Promise<HomePasskeyOutcome> {
  const nonce = Uint8Array.from(claims.nonce);
  claims.nonce.fill(0);
  try {
    const creds = webAuthnIn(deps.win as never);
    if (!creds) return { kind: 'no_webauthn' };
    const passkey = deps.env.passkey;
    if (!passkey) return { kind: 'unchecked', code: 'passkeys_off' };
    const timeout = promptTimeout(claims.expiresAtMs, deps.now());
    if (timeout === null) return { kind: 'unchecked', code: 'proof_expired' };
    const challenge = ordinaryChallenge({ aud: claims.aud, expiresAtMs: claims.expiresAtMs, nonce: Uint8Array.from(nonce) });
    let asked: Promise<Credential | null>;
    try {
      asked = creds.get(getOptions({ rpId: passkey.rpId, challenge, timeout, ...(known ? { allow: known.id } : {}) }));
    } catch (e) {
      asked = Promise.reject(e);
    } finally {
      challenge.fill(0);
    }
    // The passkey domains in force, on both providers, read while the sheet is up (a failed read made once more).
    const views = retryAfterPause(deps.near.independent(deps.env.signer));
    const origins = readPasskeyOrigins(views, deps.now);
    let c: Credential | null;
    try {
      c = await asked;
    } catch (e) {
      void origins.catch(() => undefined);
      const r = deviceRefusal(e, 'get');
      return r === 'security' ? { kind: 'security', code: deviceErrorCode(e) } : { kind: 'cancelled', code: deviceErrorCode(e) };
    }
    const answer = relayAnswer(c, null);
    if (!answer) return { kind: 'unchecked', code: 'answer_invalid' };
    const read = await origins;
    if ('code' in read) return { kind: 'unchecked', code: read.code };
    const out = await checkPasskeyProof(answer, { env: deps.env, aud: claims.aud, nonce, expiresAtMs: claims.expiresAtMs, nowMs: deps.now, views, origins: read.origins, ...(known ? { known } : {}) });
    if (out.kind === 'ok') return out;
    if (out.kind === 'not_ready') return out;
    return out.code === 'passkey_mismatch' ? { kind: 'mismatch' } : out;
  } catch {
    return { kind: 'unchecked', code: 'answer_invalid' };
  } finally {
    nonce.fill(0);
  }
}

/** One wallet as the chain has it for the passkey: its identity, or why it couldn't be read (a failed read, never "none"). */
export type PasskeyWalletRead = { scopeId: string; view: IdentityView } | { scopeId: string; code: string };

/** Reads at once, so a slow provider holds up a few, never the whole list. */
const READS_AT_ONCE = 5;

/** `get_identity(scope, "passkey", sub)` on both providers for each of `scopeIds`, READS_AT_ONCE at a time, in order. */
export async function readPasskeyWallets(near: Pick<NearReader, 'independent'>, signer: string, sub: string, scopeIds: readonly string[]): Promise<PasskeyWalletRead[]> {
  const views = near.independent(signer);
  const out: PasskeyWalletRead[] = [];
  for (let i = 0; i < scopeIds.length; i += READS_AT_ONCE) {
    const batch = scopeIds.slice(i, i + READS_AT_ONCE);
    const read = await Promise.all(batch.map((scopeId) => readPasskeyIdentityOrDoubt(views, scopeId, sub)));
    read.forEach((r, j) => out.push('code' in r ? { scopeId: batch[j]!, code: r.code } : { scopeId: batch[j]!, view: r }));
  }
  return out;
}

/** The passkey has a wallet in this scope: its own identity, whose own path was derived once (a passkey is only ever a root). */
export const isPasskeyWallet = (view: IdentityView): boolean => view.status === 'own' && view.opened;

/** The passkey's removal is in force in this wallet: it no longer opens it. */
export const passkeyRemovedIn = (view: IdentityView): boolean => view.retirement?.inForce === true;
