// `hana.stellar`, the Stellar signer (docs/batch-b-spec.md "Partner client", "Port methods"): the same call shapes as
// the Stellar Wallets Kit module, so the SWK module, the Sodax adapter and partners use one API.
//
// - getAddress() logs in when needed, with the popup opened synchronously (call it from a click; the vault's launcher
//   is the fallback when the browser blocks it or the call isn't in a click, D959), else asks the vault (silent).
// - signTransaction, signAuthEntry: the network passphrase is the call's, else `stellar.networkPassphrase` from
//   createHana; the vault shows it on the approval screen and binds it into the approval digest.
// - signMessage: SEP-53, approval every time. A message that is a blind hash (32 bytes, text that is only a 32-byte
//   hash in hex, or text that is exactly a 32-byte hash in canonical base64) follows the raw-signing rule: a test
//   app's is 4100 `hash_message_not_allowed_for_test_apps` here.
// - Each sign method sends its request synchronously in the call, so a call from a click opens the approval popup in
//   that click (client.ts, D99).
// - getNetwork(): from `stellar.networkPassphrase`.
import { ErrorCode, type PortMethod, type PortParamsMap, type PortResultMap, TEST_APP_HASH_RULE, isStellarHashMessage, utf8 } from '@hana-id/core';
import type { MessageWait } from './approval-window.ts';
import { HanaError, RpcCode } from './errors.ts';
import { serviceUrl } from './urls.ts';

export interface StellarConfig {
  networkPassphrase: string;
  horizonUrl?: string;
  sorobanRpcUrl?: string;
}

export const STELLAR_NETWORKS: Readonly<Record<string, string>> = {
  'Public Global Stellar Network ; September 2015': 'PUBLIC',
  'Test SDF Network ; September 2015': 'TESTNET',
  'Test SDF Future Network ; October 2022': 'FUTURENET',
};

export interface StellarSignOptions {
  networkPassphrase?: string;
  /** If given, must be the vault's address (4100 otherwise). */
  address?: string;
}

export interface StellarHost {
  stellarAddress(): string | null;
  login(): Promise<{ stellar: string }>;
  request<M extends PortMethod>(method: M, params?: PortParamsMap[M]): Promise<PortResultMap[M]>;
  /** While a sign-in is loading the wallet, synchronously in the click: hands the message over now, else null (`send` it). */
  messageWait?: MessageWait<'stellar_signMessage'>;
  /** A pk_test_ app: a message that is a blind hash is refused before any window opens (the vault refuses it too). */
  testApp?: boolean;
}

/** Validates `stellar` config; Horizon and Soroban RPC URLs by the service-URL rule (https for a live app). */
export function validateStellarConfig(s: StellarConfig, live = true): StellarConfig {
  if (typeof s !== 'object' || s === null || typeof s.networkPassphrase !== 'string' || s.networkPassphrase.length === 0 || s.networkPassphrase.length > 256) {
    throw new TypeError('stellar.networkPassphrase must be a non-empty string');
  }
  for (const k of ['horizonUrl', 'sorobanRpcUrl'] as const) {
    const v = s[k];
    if (v !== undefined) serviceUrl(v, `stellar.${k}`, live);
  }
  return { ...s };
}

export class HanaStellarSigner {
  readonly #host: StellarHost;
  readonly #config: StellarConfig | undefined;

  constructor(host: StellarHost, config: StellarConfig | undefined) {
    this.#host = host;
    this.#config = config;
  }

  /** `{address}`. Not async up to window.open, so a call from a click keeps the browser's user activation. */
  getAddress(): Promise<{ address: string }> {
    if (this.#host.stellarAddress() === null) return this.#host.login().then((a) => ({ address: a.stellar }));
    return this.#host.request('stellar_getAddress');
  }

  async signTransaction(xdr: string, opts: StellarSignOptions = {}): Promise<{ signedTxXdr: string; signerAddress: string }> {
    return this.#host.request('stellar_signTransaction', withAddress({ xdr, networkPassphrase: this.#passphrase(opts) }, opts));
  }

  async signAuthEntry(preimageXdr: string, opts: StellarSignOptions = {}): Promise<{ signedAuthEntry: string; signerAddress: string }> {
    return this.#host.request('stellar_signAuthEntry', withAddress({ preimageXdr, networkPassphrase: this.#passphrase(opts) }, opts));
  }

  async signMessage(message: string | Uint8Array, opts: Pick<StellarSignOptions, 'address'> = {}): Promise<{ signedMessage: string; signerAddress: string }> {
    // A test app's blind hash (32 bytes, a 32-byte hash's hex, or its canonical base64): refused before any window opens.
    if (this.#host.testApp === true && (typeof message === 'string' || message instanceof Uint8Array) && isStellarHashMessage(typeof message === 'string' ? utf8(message) : message)) {
      throw new HanaError(ErrorCode.unauthorized, TEST_APP_HASH_RULE, { reason: 'hash_message_not_allowed_for_test_apps' });
    }
    const params = () => withAddress({ message }, opts);
    const send = () => this.#host.request('stellar_signMessage', params());
    return this.#host.messageWait?.('stellar_signMessage', params, send) ?? send();
  }

  async getNetwork(): Promise<{ network: string; networkPassphrase: string }> {
    const networkPassphrase = this.#config?.networkPassphrase;
    if (networkPassphrase === undefined) throw new HanaError(RpcCode.invalidParams, 'No Stellar network is configured (createHana({stellar}))');
    return { network: STELLAR_NETWORKS[networkPassphrase] ?? 'CUSTOM', networkPassphrase };
  }

  #passphrase(opts: StellarSignOptions): string {
    const p = opts.networkPassphrase ?? this.#config?.networkPassphrase;
    if (p === undefined) throw new HanaError(RpcCode.invalidParams, 'networkPassphrase is required (pass it, or set createHana({stellar}))');
    return p;
  }
}

function withAddress<T extends object>(params: T, opts: { address?: string }): T & { address?: string } {
  return opts.address === undefined ? params : { ...params, address: opts.address };
}
