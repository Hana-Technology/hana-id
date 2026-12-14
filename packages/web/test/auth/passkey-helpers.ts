// Test doubles for the sign-in window's passkey step (piece 6-2): a software authenticator that answers
// `navigator.credentials.create()` and `.get()` as a browser does (P-256, discoverable, user verification), and the
// vault's side of the login relay (the window's answers read and decrypted, the vault's notices written).
import { p256 } from '@noble/curves/nist';
import { type FollowNotice, type RelayCiphertext, type RelayPayload, base64UrlEncode, concatBytes, decryptRelayPayload, encryptRelayValue, followSlot, fromHex, sha256, utf8 } from '@hana-id/core';
import { vi } from 'vitest';
import type { PasskeyCredentials } from '../../src/auth/passkey-device.ts';

const SPKI_P256_PREFIX = fromHex('3059301306072a8648ce3d020106082a8648ce3d030107034200');

export interface SoftPasskey {
  id: Uint8Array;
  priv: Uint8Array;
  /** The compressed point (the identity rule's ES256 key). */
  key: Uint8Array;
}

type Call = { kind: 'create'; options: CredentialCreationOptions } | { kind: 'get'; options: CredentialRequestOptions };

/** A DOMException as a browser's WebAuthn throws it. */
export const domError = (name: string): Error => new DOMException('', name);

export class SoftAuthenticator implements PasskeyCredentials {
  readonly passkeys: SoftPasskey[] = [];
  readonly calls: Call[] = [];
  /** The next calls' refusals, in order (a DOMException name), before anything else is judged. */
  readonly refusals: string[] = [];
  /** `getPublicKey()` answers nothing (6.3 F: "This device can't make a passkey"). */
  noPublicKey = false;
  /** Flags in authData (UP | UV by default). */
  flags = 0x05;
  /** Piece 6-4: the flags byte of a create's authenticator data (`getAuthenticatorData()`); null: the call is absent. */
  createFlags: number | null = null;

  constructor(
    readonly rpId: string,
    readonly origin: string,
  ) {}

  async create(o: CredentialCreationOptions): Promise<Credential | null> {
    this.calls.push({ kind: 'create', options: o });
    const refusal = this.refusals.shift();
    if (refusal) throw domError(refusal);
    const pk = o.publicKey as PublicKeyCredentialCreationOptions;
    const excluded = (pk.excludeCredentials ?? []).map((c) => new Uint8Array(c.id as ArrayBuffer));
    if (this.passkeys.some((p) => excluded.some((e) => e.length === p.id.length && e.every((b, i) => b === p.id[i])))) throw domError('InvalidStateError');
    const priv = p256.utils.randomPrivateKey();
    const passkey: SoftPasskey = { id: crypto.getRandomValues(new Uint8Array(16)), priv, key: p256.getPublicKey(priv, true) };
    this.passkeys.push(passkey);
    const spki = concatBytes(SPKI_P256_PREFIX, p256.getPublicKey(priv, false));
    const noKey = this.noPublicKey;
    const createFlags = this.createFlags;
    const authData = (): ArrayBuffer => {
      const data = new Uint8Array(37);
      data[32] = createFlags as number;
      return data.buffer;
    };
    return {
      type: 'public-key',
      id: base64UrlEncode(passkey.id),
      rawId: Uint8Array.from(passkey.id).buffer,
      response: {
        getPublicKey: () => (noKey ? null : Uint8Array.from(spki).buffer),
        getPublicKeyAlgorithm: () => -7,
        clientDataJSON: new ArrayBuffer(8),
        attestationObject: new ArrayBuffer(8),
        ...(createFlags === null ? {} : { getAuthenticatorData: authData }),
      },
    } as unknown as Credential;
  }

  async get(o: CredentialRequestOptions): Promise<Credential | null> {
    this.calls.push({ kind: 'get', options: o });
    const refusal = this.refusals.shift();
    if (refusal) throw domError(refusal);
    const pk = o.publicKey as PublicKeyCredentialRequestOptions;
    const allow = (pk.allowCredentials ?? []).map((c) => new Uint8Array(c.id as ArrayBuffer));
    const candidates = allow.length === 0 ? this.passkeys : this.passkeys.filter((p) => allow.some((a) => a.length === p.id.length && a.every((b, i) => b === p.id[i])));
    const passkey = candidates[candidates.length - 1];
    // No passkey for this domain: the device's own sheet says so, and to the page it is a cancel.
    if (!passkey) throw domError('NotAllowedError');
    return this.assert(passkey, new Uint8Array(pk.challenge as ArrayBuffer));
  }

  /** The answer of `passkey` to `challenge`, as the browser returns it. */
  assert(passkey: SoftPasskey, challenge: Uint8Array): Credential {
    const clientData = utf8(JSON.stringify({ type: 'webauthn.get', challenge: base64UrlEncode(challenge), origin: this.origin, crossOrigin: false }));
    const authData = new Uint8Array(37);
    authData.set(sha256(utf8(this.rpId)));
    authData[32] = this.flags;
    const sig = p256.sign(sha256(concatBytes(authData, sha256(clientData))), passkey.priv, { prehash: false, lowS: true }).toDERRawBytes();
    return {
      type: 'public-key',
      id: base64UrlEncode(passkey.id),
      rawId: Uint8Array.from(passkey.id).buffer,
      response: { authenticatorData: authData.buffer, clientDataJSON: clientData.buffer, signature: Uint8Array.from(sig).buffer, userHandle: null },
    } as unknown as Credential;
  }

  /** The calls of one kind, in order. */
  of<K extends Call['kind']>(kind: K): Extract<Call, { kind: K }>['options'][] {
    return this.calls.filter((c) => c.kind === kind).map((c) => c.options) as never;
  }
}

/** The login relay as the API keeps it: one value per slot, read once; a read of an empty slot waits a moment. */
export function relayApi() {
  const slots = new Map<string, RelayCiphertext>();
  const api = {
    getApp: vi.fn(),
    login: vi.fn(),
    writeRelay: vi.fn(async (id: string, v: RelayCiphertext) => {
      if (slots.has(id)) throw Object.assign(new Error('relay_used'), { code: 'relay_used' });
      slots.set(id, v);
    }),
    readRelay: vi.fn(async (id: string) => {
      const v = slots.get(id);
      if (!v) {
        await new Promise((r) => setTimeout(r, 2));
        return null;
      }
      slots.delete(id);
      return { ...v, serverTimeMs: 1_800_000_000_000 };
    }),
  };
  return {
    api,
    slots,
    /** The vault writes `notice` in follow-up slot `n`. */
    async vaultSays(relayKey: Uint8Array, followKey: Uint8Array, n: number, notice: FollowNotice): Promise<void> {
      const { id } = followSlot(followKey, n);
      slots.set(id, await encryptRelayValue(relayKey, id, notice));
    },
    /** The window's value in `id` (the login's slot, or a follow-up slot's id), decrypted as the vault does. */
    async read(relayKey: Uint8Array, id: string): Promise<RelayPayload> {
      await vi.waitFor(() => {
        if (!api.writeRelay.mock.calls.some((c) => c[0] === id)) throw new Error(`nothing written to ${id}`);
      });
      const call = api.writeRelay.mock.calls.find((c) => c[0] === id)!;
      return decryptRelayPayload(relayKey, id, call[1] as RelayCiphertext);
    },
  };
}
