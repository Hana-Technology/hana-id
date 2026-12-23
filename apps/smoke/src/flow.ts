// The derive step without the DOM, so tests can drive it against a simulated MPC:
// fresh BLS app key → session signature over the CKD payload → POST /v1/login (the session's first derive, in the
// transaction that opens it) or POST /v1/derive (every later one) → decrypt + pairing check against the
// pinned network key → derivation v1 addresses (@hana-id/core/derivation). Only public results come back; the CKD
// secret is zeroed (addressesFromCkdSecret consumes it) and every reference to it and to the ephemeral scalar is
// dropped when this returns.
import { ckdAppId, decryptCkd, jsonBytes, newAppKey, signDerive, toHex } from '@hana-id/core';
import { addressesFromCkdSecret } from '@hana-id/core/derivation';
import type { CkdResult, DeriveBody, HanaApi } from './api.ts';
import type { PendingSession } from './session.ts';

export interface DeriveInput {
  api: Pick<HanaApi, 'derive'>;
  /** hana-signer account: the MPC caller, part of app_id. */
  signer: string;
  /** Pinned `bls12381g2:…` CKD network key. */
  ckdNetworkKey: string;
  privateKey: CryptoKey;
  sessionPublicKey: Uint8Array;
  /** The session's path as create_session returned it. */
  path: string;
  /** used + 1. */
  counter: number;
}

export interface DeriveOutcome {
  stellar: string;
  evm: `0x${string}`;
  appIdHex: string;
  nearTx: string | null;
  requestId: string | null;
  /** The API's round trip: the login's for a session's first derive. */
  deriveMs: number;
  decryptVerifyMs: number;
  /** The exact request sent (public: session key, counter, signature, BLS public key), for the replay test. */
  body: DeriveBody;
}

const now = (): number => performance.now();

/** Any derive after the session's first. */
export function deriveOnce(i: DeriveInput): Promise<DeriveOutcome> {
  return derive(i, i.counter, async (body) => ({ ...(await i.api.derive(body)), path: i.path }));
}

export interface LoginInput {
  api: Pick<HanaApi, 'login'>;
  ckdNetworkKey: string;
  pending: PendingSession;
  jwt: string;
  /** The session's path as NEAR has it: the API's answer doesn't carry it, and a linked sign-in's isn't its own. */
  readPath: () => Promise<string>;
}

/** Opens the session with its first derive. Only into a wallet that exists: this page asks Google for no address. */
export async function loginOnce(i: LoginInput): Promise<DeriveOutcome & { path: string }> {
  const p = i.pending;
  let path = '';
  const outcome = await derive({ signer: p.signer, ckdNetworkKey: i.ckdNetworkKey, privateKey: p.privateKey, sessionPublicKey: p.publicKey }, 1, async ({ signature, pk1, pk2 }) => {
    const sent = { jwt: i.jwt, sessionPublicKey: jsonBytes(p.publicKey), expiresAtMs: p.expiresAtMs, salt: jsonBytes(p.salt), keyIndex: p.keyIndex, maxUses: p.maxUses, signature, pk1, pk2 };
    const { result, nearTx, requestId } = await i.api.login(sent);
    return { result, nearTx, requestId, path: async () => (path = await i.readPath()) };
  });
  return { ...outcome, path };
}

type Answer = { result: CkdResult; nearTx: string | null; requestId: string | null; path: string | (() => Promise<string>) };

async function derive(i: Pick<DeriveInput, 'signer' | 'ckdNetworkKey' | 'privateKey' | 'sessionPublicKey'>, counter: number, send: (body: DeriveBody) => Promise<Answer>): Promise<DeriveOutcome> {
  let appKey: ReturnType<typeof newAppKey> | null = newAppKey();
  const { pk1, pk2 } = appKey.publicKey.AppPublicKeyPV;
  const signature = await signDerive(i.privateKey, counter, pk1, pk2);
  const body: DeriveBody = { sessionPublicKey: jsonBytes(i.sessionPublicKey), counter, signature: jsonBytes(signature), pk1, pk2 };

  const t0 = now();
  const { result, nearTx, requestId, path } = await send(body);
  const deriveMs = now() - t0;

  const appId = ckdAppId(i.signer, typeof path === 'string' ? path : await path());
  const t1 = now();
  let secret: Uint8Array | null = null;
  try {
    secret = decryptCkd(result, appKey.a, appId, i.ckdNetworkKey);
    const addresses = addressesFromCkdSecret(secret);
    return { ...addresses, appIdHex: toHex(appId), nearTx, requestId, deriveMs, decryptVerifyMs: now() - t1, body };
  } finally {
    secret?.fill(0);
    secret = null;
    appKey = null;
  }
}
