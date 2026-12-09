// The fingerprint salt (decision 5 (c); docs/instant-signin-spec.md "The fingerprint"): worked out from one API secret
// and the wallet's path, so a lost or deleted row is rebuilt with the same salt at the next full sign-in, and two
// devices recording the same wallet at once get the same salt.
//
//   salt = HMAC-SHA256(FINGERPRINT_SALT_KEY, "hana-id/wallet-fingerprint-salt/v1" ‖ 0x00 ‖ borsh(signer) ‖ borsh(path)
//                      ‖ generation u32le ‖ derivation_version u32le ‖ borsh(chain))
//
// FINGERPRINT_SALT_KEY is base64 of 32 bytes (a Worker secret, `.secrets/<env>/fingerprint-salt-key`, 0600). Whoever
// holds it can work out every salt (every path is public), so it is kept like USER_ID_KEY: never logged, never in a
// response, never replaced (a new key gives new salts that no longer match the entries on chain until the generation
// is raised). Without it the API writes no fingerprint row (the lookup still serves rows already written).
import type { FingerprintChain } from '@hana-id/core/wallet-fingerprint';
import type { Env } from '../env.ts';
import { log } from '../log.ts';

export const FINGERPRINT_SALT_DOMAIN = 'hana-id/wallet-fingerprint-salt/v1';

let parsed: { raw: string | undefined; key: CryptoKey | null } | null = null;

/** FINGERPRINT_SALT_KEY as an HMAC key, parsed once per value; null (one warning per value) when missing or malformed. */
export async function fingerprintSaltKey(env: Pick<Env, 'FINGERPRINT_SALT_KEY'>): Promise<CryptoKey | null> {
  if (parsed && parsed.raw === env.FINGERPRINT_SALT_KEY) return parsed.key;
  let key: CryptoKey | null = null;
  try {
    const raw = env.FINGERPRINT_SALT_KEY?.trim() ?? '';
    if (/^[A-Za-z0-9+/]{43}=$/u.test(raw)) {
      const bytes = Uint8Array.from(atob(raw), (c) => c.charCodeAt(0));
      if (bytes.length === 32) key = await crypto.subtle.importKey('raw', bytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
      bytes.fill(0);
    }
  } catch {
    key = null;
  }
  if (!key) log({ event: 'fingerprint_salt_unavailable', code: env.FINGERPRINT_SALT_KEY === undefined ? 'missing_key' : 'bad_key' }, 'warn');
  parsed = { raw: env.FINGERPRINT_SALT_KEY, key };
  return key;
}

export interface SaltInput {
  signer: string;
  path: string;
  generation: number;
  derivationVersion: number;
  chain: FingerprintChain;
}

const u32le = (n: number): Uint8Array => {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n, true);
  return b;
};
const borshString = (s: string): Uint8Array => {
  const bytes = new TextEncoder().encode(s);
  return concat([u32le(bytes.length), bytes]);
};
const concat = (parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

/** The salt's HMAC input (layout in the header; borsh strings are a u32le byte length and the UTF-8 bytes). */
export function fingerprintSaltInput(i: SaltInput): Uint8Array {
  return concat([new TextEncoder().encode(FINGERPRINT_SALT_DOMAIN), Uint8Array.of(0), borshString(i.signer), borshString(i.path), u32le(i.generation), u32le(i.derivationVersion), borshString(i.chain)]);
}

/** The 32-byte salt for one chain of one wallet. */
export async function fingerprintSalt(key: CryptoKey, i: SaltInput): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, fingerprintSaltInput(i)));
}
