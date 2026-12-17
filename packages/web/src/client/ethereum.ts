// `hana.ethereum`, the EIP-1193 provider (docs/batch-b-spec.md "EIP-1193"), and its EIP-6963 announcement.
//
// | Method | Behaviour |
// |---|---|
// | eth_requestAccounts | [address]. Logged out: opens the login popup synchronously (call it from a click); if the browser blocks it, or the call isn't in a click (no user activation, D959), the vault's launcher appears and the call resolves after the user clicks it and logs in |
// | eth_accounts | [address] or [] (the vault answers) |
// | eth_chainId, wallet_switchEthereumChain | among `evm.chains`, answered here; an unknown chain is 4902; a test app (pk_test_) switching to a chain outside the testnet list (except a mainnet its vault said the app's demo allows, D428) is 4100 `mainnet_not_allowed` (D39) |
// | eth_sendTransaction | fill (evm-tx.ts) from the current chain's RPC → vault eth_signTransaction (approval) → eth_sendRawTransaction, one at a time per chain; a filled nonce is never below one past the last one broadcast here. A test app on a mainnet chain is refused before anything is filled (4100 `mainnet_not_allowed`; the vault refuses it too) |
// | eth_signTransaction, personal_sign, eth_signTypedData_v4 | the vault, with approval (the transaction is filled first). A personal_sign whose message is a blind hash (32 bytes, or text that is only a 32-byte hash in hex) follows the raw-signing rule: a test app's is 4100 `hash_message_not_allowed_for_test_apps` before any window opens; a live app's needs its raw signing on (else 4100 `hash_message_off`, from the vault) |
// | wallet_getCapabilities, wallet_sendCalls, wallet_getCallsStatus | EIP-5792 (version 2.0.0) over the sponsored actions only (`hana.evm.sendSponsored`, D838): `atomic: supported` on the configured chains the vault sponsors; a batch on any other chain is 5710. `eth_sendTransaction` is never sponsored |
// | wallet_revokePermissions | MetaMask's MIP-2, `[{ eth_accounts: {} }]` → null (D949): signs this app out on this device, exactly as hana.logout() (wagmi's disconnect sends it). Naming only other permissions revokes nothing (none is held) → null; malformed params are -32602. No popup. A second call while one runs joins it. A host without `logout` answers 4200 |
//
// eth_accounts and eth_requestAccounts made while any sign-out of this client runs (hana.logout(), the SWK module's
// disconnect, wallet_revokePermissions) wait for it, at most SIGN_OUT_WAIT_MS, then answer as usual (D949). The vault's
// logout replies once the device is signed out, before the API is told, so the wait is normally a few milliseconds.
// | eth_sign and other signing or wallet methods (wallet_requestPermissions, wallet_getPermissions included) | 4200 |
// | read-only methods (READ_ONLY_METHODS) | forwarded to the current chain's rpcUrl |
// | eth_sendRawTransaction | forwarded to the current chain's rpcUrl: it broadcasts what the dapp already signed |
//
// Every signing method opens the approval popup synchronously in the call (D99), before any await: called from a click,
// it opens in that click, as login does; otherwise the vault's launcher is the fallback. eth_sendTransaction and
// eth_signTransaction open it before filling the transaction, so the window is up while the RPC answers.
//
// Errors are ProviderRpcError with numeric codes (errors.ts maps Hana's string codes). Events: `connect {chainId}`
// once the vault is ready, `chainChanged`, `accountsChanged`, and `disconnect` (4900) when the vault connection dies.
// Logging out is `accountsChanged []`, as wallets do, not `disconnect`; so is wallet_revokePermissions' sign-out.
//
// `hana.destroy()` retires the provider for good (D936): every request rejects with 4900 from then on, then
// `accountsChanged []` and `disconnect` (4900, unless it already said so), and it lets go of its client and listeners.
//
// EIP-6963 (D936): the announcement carries a HanaEip6963Provider, not `hana.ethereum` itself: one per page and
// environment (`rdns`), with one uuid for the page's lifetime, forwarding to the `hana.ethereum` of the newest live
// client of that environment. A wallet list that keeps the first announcement of a uuid (mipd, wagmi) so keeps one
// that works however often the wallet is turned off (`destroy()`) and on (`createHana`). The trade-off: two clients
// of one environment alive at once share it (the newest's).
import { ErrorCode, type PortMethod, type PortParamsMap, type PortResultMap, TEST_APP_HASH_RULE, TEST_APP_NETWORK_RULE, from0xHex, isEvmAddress, isHashMessage, isTestEvmChain, toHex, utf8 } from '@hana-id/core';
import { Emitter } from './emitter.ts';
import { ProviderRpcError, RpcCode, hanaError, toProviderRpcError } from './errors.ts';
import { type NormalizedTx, fillTransaction, normalizeTxInput, toQuantity } from './evm-tx.ts';
import type { ApprovalTicket } from './approval-window.ts';
import { HANA_ID_ICON, HANA_ID_NAME } from './icon.ts';
import { type FetchLike, jsonRpc } from './rpc.ts';
import { serviceUrl } from './urls.ts';
import { randomHex } from './random.ts';
import { type SendSponsoredParams, type SendSponsoredResult, sponsoredCalls } from './evm-sponsor.ts';

type Hex = `0x${string}`;

export interface EvmChainConfig {
  id: number;
  rpcUrl: string;
}

export interface EvmConfig {
  chains: EvmChainConfig[];
  defaultChainId: number;
}

export interface RequestArguments {
  readonly method: string;
  readonly params?: readonly unknown[] | object;
}

export interface ProviderConnectInfo {
  readonly chainId: Hex;
}

export interface EthereumEvents {
  connect: [ProviderConnectInfo];
  disconnect: [ProviderRpcError];
  chainChanged: [Hex];
  accountsChanged: [string[]];
}

/** What the provider needs from the client. */
export interface EthereumHost {
  /** The vault's EVM address while logged in, else null. */
  evmAddress(): string | null;
  /** hana.login(): opens the popup synchronously. */
  login(): Promise<{ evm: string }>;
  /**
   * hana.logout(): signs this app out on this device, in every tab (what wallet_revokePermissions does). Without it,
   * wallet_revokePermissions is 4200.
   */
  logout?(): Promise<void>;
  /** The sign-outs of this client in flight (any caller), settling when they have; null when none. Never rejects. */
  signingOut?(): Promise<void> | null;
  request<M extends PortMethod>(method: M, params?: PortParamsMap[M]): Promise<PortResultMap[M]>;
  /** hana.prepareApproval(): opens the approval popup now, for a request sent after an await. */
  prepareApproval?(): ApprovalTicket;
  /**
   * Quiet sign-in, called synchronously in the caller's click: null unless a sign-in is loading the wallet;
   * then the approval window opens now and the promise settles when that sign-in does (the call's hold on the window,
   * to cancel() if it ends without a request; rejected 4100 or 4001 otherwise).
   */
  walletWait?(): Promise<ApprovalTicket> | null;
  fetch: FetchLike;
  /** A pk_test_ app: only the testnet chains of @hana-id/core TEST_EVM_CHAINS can be switched to or sent on. */
  testApp?: boolean;
  /**
   * The mainnet demo: the EVM mainnets this test app's vault said it may use (its `mainnetDemo` event), let
   * through the early check too; the vault still decides each request.
   */
  demoEvmChains?: () => readonly number[];
  /** The chains the vault sponsors (`hana.evm.sponsoredChains`), for EIP-5792. */
  sponsoredChains?: () => readonly number[];
  /** The client's `ready` (as `hana.ready`), for `wallet_getCapabilities` before it: the sponsored chains come with it. */
  ready?(): Promise<unknown>;
  /** hana.evm.sendSponsored: called synchronously, so its approval window opens in the caller's click. */
  sendSponsored?: (p: SendSponsoredParams) => Promise<SendSponsoredResult>;
}

/** EIP-5792's error codes this provider uses. */
export const EIP5792 = Object.freeze({
  unsupportedCapability: 5700,
  unsupportedChain: 5710,
  duplicateId: 5720,
  unknownBundle: 5730,
  bundleTooLarge: 5740,
});

/** The EIP-5792 version this provider speaks (the request's `version` must be it). */
export const CALLS_VERSION = '2.0.0';

/**
 * How long eth_accounts and eth_requestAccounts wait for a sign-out in flight before answering as usual, so a stalled
 * vault can't hang them. A sign-out answers once the device is signed out, without waiting for the network, so the
 * wait is normally short.
 */
export const SIGN_OUT_WAIT_MS = 5_000;

/** At most this many batch ids are remembered for wallet_getCallsStatus (oldest forgotten first). */
export const CALLS_REMEMBERED = 256;

/** Methods with no side effect on the user's account, forwarded to the chain RPC as they are. */
export const READ_ONLY_METHODS: ReadonlySet<string> = new Set([
  'eth_blobBaseFee',
  'eth_blockNumber',
  'eth_call',
  'eth_createAccessList',
  'eth_estimateGas',
  'eth_feeHistory',
  'eth_gasPrice',
  'eth_getBalance',
  'eth_getBlockByHash',
  'eth_getBlockByNumber',
  'eth_getBlockReceipts',
  'eth_getBlockTransactionCountByHash',
  'eth_getBlockTransactionCountByNumber',
  'eth_getCode',
  'eth_getFilterChanges',
  'eth_getFilterLogs',
  'eth_getLogs',
  'eth_getProof',
  'eth_getStorageAt',
  'eth_getTransactionByBlockHashAndIndex',
  'eth_getTransactionByBlockNumberAndIndex',
  'eth_getTransactionByHash',
  'eth_getTransactionCount',
  'eth_getTransactionReceipt',
  'eth_getUncleByBlockHashAndIndex',
  'eth_getUncleByBlockNumberAndIndex',
  'eth_getUncleCountByBlockHash',
  'eth_getUncleCountByBlockNumber',
  'eth_maxPriorityFeePerGas',
  'eth_newBlockFilter',
  'eth_newFilter',
  'eth_newPendingTransactionFilter',
  'eth_protocolVersion',
  'eth_syncing',
  'eth_uninstallFilter',
  'net_listening',
  'net_peerCount',
  'net_version',
  'web3_clientVersion',
  'web3_sha3',
]);

/**
 * Validates `evm` config: positive unique chain IDs, RPC URLs by the service-URL rule (http(s); https for a live app
 * unless on loopback), a listed default. Throws TypeError.
 */
export function validateEvmConfig(evm: EvmConfig, live = true): EvmConfig {
  if (typeof evm !== 'object' || evm === null || !Array.isArray(evm.chains) || evm.chains.length === 0) throw new TypeError('evm.chains must be a non-empty array');
  const ids = new Set<number>();
  const chains = evm.chains.map((c, i) => {
    if (typeof c !== 'object' || c === null || !Number.isSafeInteger(c.id) || c.id <= 0) throw new TypeError(`evm.chains[${i}].id must be a positive integer`);
    if (ids.has(c.id)) throw new TypeError(`evm.chains lists chain ${c.id} twice`);
    ids.add(c.id);
    return { id: c.id, rpcUrl: serviceUrl(c.rpcUrl, `evm.chains[${i}].rpcUrl`, live) };
  });
  if (!ids.has(evm.defaultChainId)) throw new TypeError('evm.defaultChainId must be one of evm.chains');
  return { chains, defaultChainId: evm.defaultChainId };
}

const chainHex = (id: number): Hex => `0x${id.toString(16)}`;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const err = (code: number, message: string, data?: unknown) => new ProviderRpcError(code, message, data);

/** personal_sign's message as other wallets read it: a 0x hex string is the message bytes, anything else is UTF-8 text. */
const personalSignMessage = (m: string): Hex => (/^0x(?:[0-9a-fA-F]{2})*$/u.test(m) ? (m as Hex) : `0x${toHex(utf8(m))}`);
const noop = () => {};
const nonceKey = (chainId: number, from: string) => `${chainId}:${from.toLowerCase()}`;
/** The 4900 a retired provider, or an announced one with no live client, rejects with (the vault-gone one's words). */
const disconnectedError = (): ProviderRpcError => toProviderRpcError(hanaError(ErrorCode.disconnected));

/** What a retired provider has instead of its client: nothing to reach, so it keeps nothing of the client alive. */
const RETIRED_HOST: EthereumHost = Object.freeze({
  evmAddress: () => null,
  login: () => Promise.reject(disconnectedError()),
  logout: () => Promise.reject(disconnectedError()),
  request: () => Promise.reject(disconnectedError()),
  fetch: () => Promise.reject(disconnectedError()),
});

/** What the announced provider hears from a client's provider: each of its events, before any public listener. */
type EventSink = <E extends keyof EthereumEvents>(event: E, args: EthereumEvents[E]) => void;

/** A provider's state as its listeners last heard it: the announced provider replays it when it moves to that one. */
interface HeardState {
  readonly accounts: readonly string[];
  readonly connected: boolean;
  readonly chainId: Hex | null;
}

/** Module-private access to a provider's sinks and state (set in its static block; not reachable from a page). */
let attachSink: (p: HanaEthereumProvider, sink: EventSink) => void;
let detachSink: (p: HanaEthereumProvider, sink: EventSink) => void;
let heardState: (p: HanaEthereumProvider) => HeardState;

/** A validated transaction call, pinned to the signer and chain current when the dapp made it. */
interface TxCall {
  input: NormalizedTx;
  from: string;
  chain: EvmChainConfig;
}

export class HanaEthereumProvider extends Emitter<EthereumEvents> {
  /** Lets dapps and connectors recognise the provider when they read flags. */
  readonly isHanaId = true;
  /** The client, until `retire()` swaps in RETIRED_HOST. */
  #host: EthereumHost;
  readonly #chains: ReadonlyMap<number, EvmChainConfig>;
  #chainId: number | null;
  #lastAccounts: string[] = [];
  /** `connect` was emitted and no `disconnect` since. */
  #connected = false;
  #retired = false;
  /** How deep `emit` is: a retire() from a listener says its teardown once the delivery in progress is out. */
  #emitting = 0;
  /** The teardown retire() left for the end of that delivery. */
  #teardown: (() => void) | null = null;
  /**
   * The announced providers forwarding this one (module-private, so a host's `removeAllListeners()` can't cut them
   * off). They hear each event before the public listeners.
   */
  readonly #sinks = new Set<EventSink>();

  static {
    attachSink = (p, sink) => void p.#sinks.add(sink);
    detachSink = (p, sink) => void p.#sinks.delete(sink);
    heardState = (p) => ({ accounts: [...p.#lastAccounts], connected: p.#connected, chainId: p.chainId });
  }
  /**
   * Per chain ID, the settled tail of the eth_sendTransaction queue. Each one fills its nonce from the RPC's 'pending'
   * count only after the one before it was broadcast or failed, so back-to-back sends (approve, then swap) get
   * consecutive nonces instead of the same one.
   */
  readonly #sendQueue = new Map<number, Promise<void>>();
  /**
   * Per `<chainId>:<from>`, one past the highest nonce this provider has broadcast. A filled nonce is never below it:
   * a load-balanced RPC can answer the next 'pending' count from a node that hasn't seen the last broadcast yet.
   */
  readonly #nextNonce = new Map<string, bigint>();
  /** EIP-5792 batches sent from this page: id → chain and the relayer's transaction (CALLS_REMEMBERED at most). */
  readonly #batches = new Map<string, { chainId: number; transactionHash: Hex | null }>();
  /** The sign-out a wallet_revokePermissions started (hana.logout()), until it settles: another revoke joins it. */
  #signingOut: Promise<void> | null = null;

  constructor(host: EthereumHost, evm: EvmConfig | undefined) {
    super();
    this.#host = host;
    this.#chains = new Map((evm?.chains ?? []).map((c) => [c.id, c]));
    this.#chainId = evm?.defaultChainId ?? null;
  }

  /**
   * Sinks first (the announced provider), then the public listeners. A teardown that a listener started (retire())
   * goes out after this delivery, so every listener hears this event before `accountsChanged []` and `disconnect`,
   * and nothing after them.
   */
  override emit<E extends keyof EthereumEvents>(event: E, ...args: EthereumEvents[E]): boolean {
    this.#emitting++;
    try {
      for (const sink of [...this.#sinks]) sink(event, args);
      return super.emit(event, ...args);
    } finally {
      this.#emitting--;
      const teardown = this.#emitting === 0 ? this.#teardown : null;
      if (teardown) {
        this.#teardown = null;
        teardown();
      }
    }
  }

  /** The current chain as `0x` hex, or null when no EVM chain is configured. */
  get chainId(): Hex | null {
    return this.#chainId === null ? null : chainHex(this.#chainId);
  }

  /** The chain IDs of `evm.chains`, in config order (empty without evm config). The Sodax adapter checks against it. */
  get chainIds(): number[] {
    return [...this.#chains.keys()];
  }

  request(args: RequestArguments): Promise<unknown> {
    // After hana.destroy(): EIP-1193's "disconnected" for every method, the ones answered here (eth_chainId) and the
    // RPC's (reads, eth_sendRawTransaction) included.
    if (this.#retired) return Promise.reject(disconnectedError());
    if (!isObject(args) || typeof args.method !== 'string' || args.method.length === 0) {
      return Promise.reject(err(RpcCode.invalidParams, 'request() takes {method, params?}'));
    }
    const params = (args.params ?? []) as unknown;
    // Synchronous up to window.open, so a call from a click keeps the browser's user activation. While a sign-out
    // runs, it waits for it (at most SIGN_OUT_WAIT_MS): the sign-in then can't open in the click, and the vault's
    // launcher is the fallback, as for any blocked popup.
    if (args.method === 'eth_requestAccounts') {
      const wait = this.#signOutWait();
      if (wait === null) return this.#requestAccounts();
      return wait.then(() => (this.#retired ? Promise.reject(disconnectedError()) : this.#requestAccounts()));
    }
    return this.#dispatch(args.method, params).catch((e: unknown) => {
      throw toProviderRpcError(e);
    });
  }

  #requestAccounts(): Promise<string[]> {
    const address = this.#host.evmAddress();
    if (address !== null) return Promise.resolve([address]);
    return this.#host.login().then(
      (a) => [a.evm],
      (e: unknown) => {
        throw toProviderRpcError(e);
      },
    );
  }

  async #dispatch(method: string, params: unknown): Promise<unknown> {
    switch (method) {
      case 'eth_accounts': {
        const wait = this.#signOutWait();
        if (wait !== null) {
          await wait;
          if (this.#retired) throw disconnectedError(); // destroyed while waiting
        }
        return this.#host.request('eth_accounts');
      }
      case 'wallet_revokePermissions':
        return this.#revokePermissions(params);
      case 'eth_chainId':
        return chainHex(this.#current().id);
      case 'wallet_switchEthereumChain':
        return this.#switchChain(params);
      case 'wallet_addEthereumChain':
        // Only the partner's configured chains exist here: "adding" one of them is a no-op, anything else is 4902.
        this.#chainParam(params);
        return null;
      case 'eth_sendTransaction':
        return this.#afterWallet(() => this.#sendTransaction(params), true);
      case 'eth_signTransaction':
        return this.#afterWallet(async () => (await this.#signTransaction(this.#txCall(params))).raw, true);
      case 'personal_sign':
        // Before any window opens (the waiting one included): a test app's blind hash is refused here too.
        this.#hashEarly(params);
        return this.#afterWallet(() => {
          if (!Array.isArray(params) || params.length < 2 || typeof params[0] !== 'string') throw err(RpcCode.invalidParams, 'personal_sign takes [message, address]');
          const address = this.#own(params[1]);
          return this.#host.request('personal_sign', [personalSignMessage(params[0]), address]);
        });
      case 'eth_signTypedData_v4':
        return this.#afterWallet(() => {
          if (!Array.isArray(params) || params.length !== 2) throw err(RpcCode.invalidParams, 'eth_signTypedData_v4 takes [address, typedData]');
          const address = this.#own(params[0]);
          const typed = typeof params[1] === 'string' ? params[1] : isObject(params[1]) ? JSON.stringify(params[1]) : null;
          if (typed === null) throw err(RpcCode.invalidParams, 'typedData must be a JSON string or object');
          return this.#host.request('eth_signTypedData_v4', [address, typed]);
        });
      case 'wallet_getCapabilities':
        // Before `ready` the sponsored chains aren't known: wait for it (bounded by the client's timeouts), as
        // hana.evm.sponsorship() does, rather than answer no capabilities.
        if (this.#host.ready) await this.#host.ready();
        if (this.#retired) throw disconnectedError(); // destroyed while waiting
        return this.#capabilities(params);
      case 'wallet_sendCalls':
        return this.#afterWallet(() => this.#sendCalls(params));
      case 'wallet_getCallsStatus':
        return this.#callsStatus(params);
      case 'eth_sendRawTransaction':
        // Not a read (sweep PART-6): it broadcasts a transaction the dapp already holds signed, on the current chain.
        // Hana signs nothing here, so it is passed to the RPC as is.
        return this.#rpc(method, Array.isArray(params) ? params : [params]);
      default:
        if (READ_ONLY_METHODS.has(method)) return this.#rpc(method, Array.isArray(params) ? params : [params]);
        throw err(ErrorCode.unsupportedMethod, `Journear Passport does not support ${method}`);
    }
  }

  /**
   * wallet_revokePermissions([{ eth_accounts: {} }]) → null (MetaMask's MIP-2; wagmi's disconnect sends exactly this,
   * D949). Journear Passport gives a site one permission, its account, so revoking `eth_accounts` signs this app out on
   * this device, exactly as hana.logout() does (every tab of the app; `accountsChanged []`, no `disconnect`; a sign-in
   * or approval window open for the app ends as logout ends it). Nothing of the request reaches the vault: it can sign
   * out only the session hana.logout() would. Other permission names hold nothing here, so revoking them changes
   * nothing (null). The params must be `[object]` with at least one name, each mapped to an object (its contents, MIP-2
   * caveats, are ignored): anything else is -32602 and signs nothing out.
   */
  #revokePermissions(params: unknown): Promise<null> | null {
    const p = Array.isArray(params) && params.length === 1 ? params[0] : undefined;
    if (!isObject(p)) throw err(RpcCode.invalidParams, 'wallet_revokePermissions takes [{ eth_accounts: {} }]');
    const names = Object.keys(p);
    if (names.length === 0 || names.some((n) => n.length === 0 || !isObject(p[n]))) {
      throw err(RpcCode.invalidParams, 'wallet_revokePermissions takes [{ <permission>: {} }] with at least one permission');
    }
    if (!Object.hasOwn(p, 'eth_accounts')) return null;
    return this.#signOut().then(() => null);
  }

  /** hana.logout(), once at a time: a call while one runs gets the same outcome. */
  #signOut(): Promise<void> {
    if (this.#signingOut !== null) return this.#signingOut;
    const logout = this.#host.logout;
    if (!logout) return Promise.reject(err(ErrorCode.unsupportedMethod, 'Journear Passport does not support wallet_revokePermissions here'));
    const run = logout.call(this.#host);
    this.#signingOut = run;
    const done = () => {
      if (this.#signingOut === run) this.#signingOut = null;
    };
    run.then(done, done);
    return run;
  }

  /**
   * Settles when the sign-outs in flight have (the client's, any caller, and this provider's own), or after
   * SIGN_OUT_WAIT_MS, whichever comes first; null when none runs. Never rejects.
   */
  #signOutWait(): Promise<void> | null {
    const pending = [this.#signingOut, this.#host.signingOut?.() ?? null].filter((p): p is Promise<void> => p !== null);
    if (pending.length === 0) return null;
    return new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, SIGN_OUT_WAIT_MS);
      const done = () => {
        clearTimeout(timer);
        resolve();
      };
      Promise.allSettled(pending).then(done, done);
    });
  }

  #current(): EvmChainConfig {
    const chain = this.#chainId === null ? undefined : this.#chains.get(this.#chainId);
    if (!chain) throw err(ErrorCode.chainNotConfigured, 'No EVM chain is configured (createHana({evm}))');
    return chain;
  }

  #chainParam(params: unknown): EvmChainConfig {
    const p = Array.isArray(params) ? params[0] : undefined;
    if (!isObject(p) || typeof p.chainId !== 'string') throw err(RpcCode.invalidParams, 'Expected [{chainId}]');
    let id: number;
    try {
      const n = BigInt(toQuantity(p.chainId, 'chainId'));
      id = n <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(n) : -1;
    } catch {
      throw err(RpcCode.invalidParams, 'chainId must be a 0x hex quantity');
    }
    this.#testnetOnly(id, p.chainId);
    const chain = this.#chains.get(id);
    if (!chain) throw err(ErrorCode.chainNotConfigured, `Chain ${p.chainId} is not configured`, { chainId: p.chainId });
    return chain;
  }

  /**
   * A test app's personal_sign whose message is a blind hash (32 bytes, or text that is only a 32-byte hash in hex) is
   * refused before any window opens, as raw signing is for a test app: such a hash can authorise a mainnet action.
   * The vault refuses it too, and its answer is the one that counts (a live app's depends on its raw-signing setting).
   */
  #hashEarly(params: unknown): void {
    if (!this.#host.testApp || !Array.isArray(params) || typeof params[0] !== 'string') return;
    if (isHashMessage(from0xHex(personalSignMessage(params[0])))) throw err(ErrorCode.unauthorized, TEST_APP_HASH_RULE, { reason: 'hash_message_not_allowed_for_test_apps' });
  }

  /**
   * A test app's keys come from the testnet MPC: a chain outside the testnet list is refused, unless the app's
   * vault said the mainnet demo lets it use that chain; the vault still decides every request.
   */
  #testnetOnly(id: number, chainId: string = chainHex(id)): void {
    if (this.#host.testApp && !isTestEvmChain(id) && !(this.#host.demoEvmChains?.() ?? []).includes(id)) throw err(ErrorCode.unauthorized, TEST_APP_NETWORK_RULE, { reason: 'mainnet_not_allowed', chainId });
  }

  #switchChain(params: unknown): null {
    const chain = this.#chainParam(params);
    if (chain.id !== this.#chainId) {
      this.#chainId = chain.id;
      this.emit('chainChanged', chainHex(chain.id));
    }
    return null;
  }

  /**
   * Quiet sign-in: runs a signing call now, or, while a sign-in is loading the wallet, once that wallet is
   * there. Called before any await, so the approval window opens in the caller's click either way. After a wait `run`
   * is exactly the call it would have been: the same checks against the finished wallet (an address that isn't its own
   * is 4100, as #own and #txCall say), the same request. A call that then ends without a request lets go of the
   * waiting window. `chainBound`: a transaction is for the chain current at the call; a switch during the wait refuses it.
   */
  #afterWallet<T>(run: () => T | Promise<T>, chainBound = false): T | Promise<T> {
    const wait = this.#host.walletWait?.() ?? null;
    if (wait === null) return run();
    const chainAtCall = this.#chainId;
    return wait.then(async (hold) => {
      try {
        if (this.#retired) throw disconnectedError(); // destroyed while waiting
        if (chainBound && this.#chainId !== chainAtCall) throw err(RpcCode.invalidParams, 'The chain changed while the transaction was being prepared');
        return await run();
      } catch (e) {
        hold.cancel();
        throw e;
      }
    });
  }

  /** `address` must be the vault's (any case); returns the vault's form. */
  #own(address: unknown): string {
    const mine = this.#host.evmAddress();
    if (mine === null) throw err(ErrorCode.unauthorized, 'Not logged in to Journear Passport');
    if (typeof address !== 'string' || !isEvmAddress(address) || address.toLowerCase() !== mine.toLowerCase()) {
      throw err(ErrorCode.unauthorized, 'The address is not the Journear Passport account');
    }
    return mine;
  }

  /** Checks `[transaction]` and the signer, and pins the current chain. */
  #txCall(params: unknown): TxCall {
    if (!Array.isArray(params) || params.length !== 1) throw err(RpcCode.invalidParams, 'Expected [transaction]');
    const input = normalizeTxInput(params[0]);
    const from = this.#host.evmAddress();
    if (from === null) throw err(ErrorCode.unauthorized, 'Not logged in to Journear Passport');
    const chain = this.#current();
    this.#testnetOnly(chain.id);
    return { input, from, chain };
  }

  /** Fills the transaction from its chain's RPC and has the vault sign it (approval). Returns the raw tx and its nonce. */
  async #signTransaction(call: TxCall): Promise<{ raw: Hex; nonce: bigint }> {
    const { input, from, chain } = call;
    // Before the fill's first await: the approval popup opens in the caller's click (D99).
    const ticket = this.#prepare();
    const minNonce = this.#nextNonce.get(nonceKey(chain.id, from));
    let tx: Awaited<ReturnType<typeof fillTransaction>>;
    try {
      tx = await fillTransaction(input, {
        from,
        chainId: chain.id,
        rpc: (m, p) => jsonRpc(this.#host.fetch, chain.rpcUrl, m, p),
        ...(minNonce !== undefined ? { minNonce } : {}),
      });
    } catch (e) {
      ticket.cancel();
      throw e;
    }
    // The chain may have been switched since the call (while queued or filling): sign only for the chain the dapp
    // asked on, and only while it is still the current one.
    if (this.#chainId !== chain.id) {
      ticket.cancel();
      throw err(RpcCode.invalidParams, 'The chain changed while the transaction was being prepared');
    }
    const raw = await this.#host.request('eth_signTransaction', { tx });
    return { raw, nonce: BigInt(tx.nonce) };
  }

  /** Queues the call behind earlier eth_sendTransaction calls on its chain (see #sendQueue). */
  #sendTransaction(params: unknown): Promise<Hex> {
    const call = this.#txCall(params);
    // Now, in the caller's click, not after the queue ahead of it (D99). A window no request used closes on failure.
    const ticket = this.#prepare();
    const id = call.chain.id;
    const run = (this.#sendQueue.get(id) ?? Promise.resolve()).then(() => this.#signAndBroadcast(call));
    run.catch(() => ticket.cancel());
    const tail = run.then(noop, noop);
    this.#sendQueue.set(id, tail);
    void tail.then(() => {
      if (this.#sendQueue.get(id) === tail) this.#sendQueue.delete(id);
    });
    return run;
  }

  async #signAndBroadcast(call: TxCall): Promise<Hex> {
    const { raw, nonce } = await this.#signTransaction(call);
    // Broadcast on the chain it was filled and signed for, even if the dapp switched chains during the approval:
    // another chain's RPC would refuse it (EIP-155), and the approved transaction would be lost.
    const hash = await jsonRpc(this.#host.fetch, call.chain.rpcUrl, 'eth_sendRawTransaction', [raw]);
    if (typeof hash !== 'string' || !/^0x[0-9a-fA-F]{64}$/u.test(hash)) throw err(RpcCode.internal, 'EVM RPC returned a malformed transaction hash');
    const key = nonceKey(call.chain.id, call.from);
    const next = nonce + 1n;
    if ((this.#nextNonce.get(key) ?? 0n) < next) this.#nextNonce.set(key, next);
    return hash as Hex;
  }

  // ---- EIP-5792: the sponsored actions as batches (D838) ----

  /** The configured chains the vault sponsors (a batch can be sent, and its receipt read, only there). */
  #batchChains(): number[] {
    const sponsored = this.#host.sponsoredChains?.() ?? [];
    return [...this.#chains.keys()].filter((id) => sponsored.includes(id) && !(this.#host.testApp && !isTestEvmChain(id)));
  }

  /** wallet_getCapabilities([address, chainIds?]): `{ "<chain hex>": { atomic: { status: "supported" } } }`. */
  #capabilities(params: unknown): Record<Hex, { atomic: { status: 'supported' } }> {
    const p = Array.isArray(params) ? params : [];
    if (p.length > 2 || (p.length > 0 && typeof p[0] !== 'string')) throw err(RpcCode.invalidParams, 'wallet_getCapabilities takes [address, chainIds?]');
    if (p.length > 0) this.#own(p[0]);
    let wanted: number[] | null = null;
    if (p[1] !== undefined) {
      if (!Array.isArray(p[1]) || !p[1].every((c) => typeof c === 'string' && /^0x[0-9a-fA-F]{1,16}$/u.test(c))) throw err(RpcCode.invalidParams, 'chainIds must be 0x hex chain IDs');
      wanted = (p[1] as string[]).map((c) => Number(BigInt(c)));
    }
    const out: Record<Hex, { atomic: { status: 'supported' } }> = {};
    for (const id of this.#batchChains()) if (wanted === null || wanted.includes(id)) out[chainHex(id)] = { atomic: { status: 'supported' } };
    return out;
  }

  /**
   * wallet_sendCalls([{version: "2.0.0", id?, from?, chainId, atomicRequired, calls, capabilities?}]) → `{id}`: the
   * calls as one sponsored action (hana.evm.sendSponsored: the approval window, then Journear's relayer). Resolves once
   * the batch ran. Value must be 0 on every call; a capability the provider doesn't have is 5700 unless `optional`.
   */
  #sendCalls(params: unknown): Promise<{ id: string }> {
    const p = Array.isArray(params) && params.length === 1 ? params[0] : undefined;
    if (!isObject(p)) throw err(RpcCode.invalidParams, 'wallet_sendCalls takes [{version, chainId, atomicRequired, calls}]');
    if (p.version !== CALLS_VERSION) throw err(RpcCode.invalidParams, `Only EIP-5792 version ${CALLS_VERSION} is supported`);
    if (typeof p.atomicRequired !== 'boolean') throw err(RpcCode.invalidParams, 'atomicRequired must be a boolean');
    if (p.from !== undefined) this.#own(p.from);
    else if (this.#host.evmAddress() === null) throw err(ErrorCode.unauthorized, 'Not logged in to Journear Passport');
    if (p.id !== undefined && (typeof p.id !== 'string' || p.id.length === 0 || p.id.length > 4096)) throw err(RpcCode.invalidParams, 'id must be a string of up to 4096 characters');
    const id = typeof p.id === 'string' ? p.id : `0x${randomHex(32)}`;
    if (this.#batches.has(id)) throw err(EIP5792.duplicateId, 'A batch with this id was already sent');
    if (typeof p.chainId !== 'string' || !/^0x[0-9a-fA-F]{1,16}$/u.test(p.chainId)) throw err(RpcCode.invalidParams, 'chainId must be a 0x hex chain ID');
    const chainId = Number(BigInt(p.chainId));
    this.#unsupportedCapability(p.capabilities);
    const calls = Array.isArray(p.calls) ? p.calls : null;
    if (calls === null || calls.length === 0) throw err(RpcCode.invalidParams, 'calls must be a non-empty array');
    if (calls.length > 8) throw err(EIP5792.bundleTooLarge, 'At most 8 calls in one batch');
    for (const c of calls) if (isObject(c)) this.#unsupportedCapability(c.capabilities);
    // Our own copies, without the per-call capabilities just checked (sponsoredCalls refuses unknown fields).
    const plain = calls.map((c: unknown) => (isObject(c) ? { to: c.to, data: c.data, ...(c.value !== undefined ? { value: c.value } : {}) } : c));
    let checked: ReturnType<typeof sponsoredCalls>;
    try {
      checked = sponsoredCalls(plain);
    } catch (e) {
      throw err(RpcCode.invalidParams, e instanceof Error ? e.message : 'Malformed calls');
    }
    if (!this.#batchChains().includes(chainId) || !this.#host.sendSponsored) throw err(EIP5792.unsupportedChain, `Journear Passport can't send batches on chain ${p.chainId}`, { chainId: p.chainId });
    // Synchronously, before any await: the approval window opens in the caller's click (D99).
    const sent = this.#host.sendSponsored({ chainId, calls: checked });
    this.#remember(id, { chainId, transactionHash: null });
    return sent.then(
      (r) => {
        this.#remember(id, { chainId, transactionHash: r.transactionHash });
        return { id };
      },
      (e: unknown) => {
        this.#batches.delete(id);
        throw e;
      },
    );
  }

  /** 5700 for a capability that isn't marked `optional: true` (this provider has none to offer on a request). */
  #unsupportedCapability(capabilities: unknown): void {
    if (capabilities === undefined) return;
    if (!isObject(capabilities)) throw err(RpcCode.invalidParams, 'capabilities must be an object');
    for (const [name, value] of Object.entries(capabilities)) {
      if (!(isObject(value) && value.optional === true)) throw err(EIP5792.unsupportedCapability, `Unsupported capability: ${name.slice(0, 64)}`);
    }
  }

  #remember(id: string, batch: { chainId: number; transactionHash: Hex | null }): void {
    this.#batches.delete(id);
    this.#batches.set(id, batch);
    while (this.#batches.size > CALLS_REMEMBERED) this.#batches.delete(this.#batches.keys().next().value as string);
  }

  /**
   * wallet_getCallsStatus([id]): 100 while the page waits for the batch or the chain's RPC has no receipt yet; 200
   * with the receipt once it has (500 if it shows a revert). `atomic: true`. An id this page didn't send is 5730.
   */
  async #callsStatus(params: unknown): Promise<Record<string, unknown>> {
    const id = Array.isArray(params) && params.length === 1 && typeof params[0] === 'string' ? params[0] : null;
    if (id === null) throw err(RpcCode.invalidParams, 'wallet_getCallsStatus takes [id]');
    const batch = this.#batches.get(id);
    if (!batch) throw err(EIP5792.unknownBundle, 'Unknown batch id');
    const base = { version: CALLS_VERSION, id, chainId: chainHex(batch.chainId), atomic: true };
    const chain = this.#chains.get(batch.chainId);
    if (batch.transactionHash === null || !chain) return { ...base, status: 100 };
    const receipt = await jsonRpc(this.#host.fetch, chain.rpcUrl, 'eth_getTransactionReceipt', [batch.transactionHash]);
    if (!isObject(receipt)) return { ...base, status: 100 };
    const logs = Array.isArray(receipt.logs) ? receipt.logs.filter(isObject).map((l) => ({ address: l.address, data: l.data, topics: l.topics })) : [];
    return {
      ...base,
      status: receipt.status === '0x1' ? 200 : 500,
      receipts: [{ logs, status: receipt.status, blockHash: receipt.blockHash, blockNumber: receipt.blockNumber, gasUsed: receipt.gasUsed, transactionHash: batch.transactionHash }],
    };
  }

  #prepare(): ApprovalTicket {
    return this.#host.prepareApproval?.() ?? { cancel: noop };
  }

  #rpc(method: string, params: readonly unknown[]): Promise<unknown> {
    return jsonRpc(this.#host.fetch, this.#current().rpcUrl, method, params);
  }

  // ---- called by the client ----

  /** The vault became ready. */
  connected(): void {
    if (this.#retired || this.#chainId === null) return;
    this.#connected = true;
    this.emit('connect', { chainId: chainHex(this.#chainId) });
  }

  /** The vault's addresses changed (null: logged out). Emits only on a change. */
  accountsChanged(evm: string | null): void {
    if (this.#retired) return;
    const next = evm === null ? [] : [evm];
    if (next.length === this.#lastAccounts.length && next.every((a, i) => a === this.#lastAccounts[i])) return;
    this.#lastAccounts = next;
    this.emit('accountsChanged', next);
  }

  /** The vault connection died. */
  disconnected(): void {
    if (this.#retired) return;
    this.accountsChanged(null);
    this.#connected = false;
    this.emit('disconnect', err(ErrorCode.disconnected, 'The Journear Passport vault is disconnected'));
  }

  /**
   * hana.destroy(): from this call on every request rejects with 4900 (also one made from a listener of the events
   * below) and the client is let go (RETIRED_HOST), so a host still holding the provider keeps neither the client nor
   * its frame alive; then `accountsChanged []` (if it had an account) and `disconnect` (4900, if connected), after
   * the event being delivered if a listener called it; then the listeners are dropped and no event fires again.
   * Idempotent.
   */
  retire(): void {
    if (this.#retired) return;
    this.#retired = true;
    this.#host = RETIRED_HOST;
    this.#nextNonce.clear();
    this.#batches.clear();
    const hadAccounts = this.#lastAccounts.length > 0;
    const wasConnected = this.#connected;
    this.#lastAccounts = [];
    this.#connected = false;
    const teardown = () => {
      if (hadAccounts) this.emit('accountsChanged', []);
      if (wasConnected) this.emit('disconnect', err(ErrorCode.disconnected, 'The Journear Passport vault is disconnected'));
      this.removeAllListeners();
    };
    if (this.#emitting > 0) this.#teardown = teardown;
    else teardown();
  }
}

// ---- EIP-6963 ----

export interface Eip6963ProviderInfo {
  readonly uuid: string;
  readonly name: string;
  readonly icon: string;
  readonly rdns: string;
}

/** EIP-6963's `EIP6963ProviderDetail`: what `eip6963:announceProvider` carries and `hana.eip6963` is (frozen). */
export interface Eip6963ProviderDetail {
  readonly info: Eip6963ProviderInfo;
  readonly provider: HanaEip6963Provider;
}

/**
 * The provider's `rdns`: the reverse-DNS name of the env's authOrigin host (Q26 is open until the production domain,
 * Q15, is chosen; deriving it from a host Hana controls keeps it truthful meanwhile).
 */
export function rdnsFor(authOrigin: string): string {
  return new URL(authOrigin).hostname.split('.').reverse().join('.');
}

/** Points an announced provider at a client's provider, or at none (set in the class's static block). */
let bindAnnounced: (announced: HanaEip6963Provider, to: HanaEthereumProvider | null) => void;
/** The provider an announced one forwards to now, or null. */
let boundTo: (announced: HanaEip6963Provider) => HanaEthereumProvider | null;

/** What the announced provider rejects with while no client is bound (code 4900, EIP-1193's "disconnected"). */
const turnedOffError = (): ProviderRpcError => new ProviderRpcError(ErrorCode.disconnected, 'Journear Passport is turned off on this page.');

const sameAccounts = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * The EIP-1193 provider EIP-6963 announces (`hana.eip6963.provider`): one per page and environment (`rdns`), never
 * replaced, so wallet lists that keep the first announcement of a uuid (mipd, and wagmi through it) keep one that
 * works however often the wallet is turned off and on. It forwards to the `hana.ethereum` of the newest live client
 * of its environment, else to the next newest, else to none: then every request rejects with 4900 ("Journear Passport
 * is turned off on this page.") and no event fires. A request goes to the provider bound when it is made, whose own
 * promise is returned. When it moves to another client it says what changed for its listeners (`accountsChanged`,
 * `chainChanged`, then `connect` or `disconnect`), as a wallet whose account changed would. Its events go out one at a
 * time to every listener, in one order, so every listener ends with the bound client's state. It holds nothing of a
 * destroyed client. Frozen; only the SDK binds one. Shared by the page: remove only your own listeners.
 */
export class HanaEip6963Provider extends Emitter<EthereumEvents> {
  /** Lets dapps and connectors recognise the provider when they read flags. */
  readonly isHanaId = true;
  #current: HanaEthereumProvider | null = null;
  /** What this provider's listeners last heard (EIP-1193 state), so a move to another client says only what changed. */
  #accounts: readonly string[] = [];
  #connected = false;
  #chainId: Hex | null = null;
  /**
   * Every event this provider says, in one order: each goes to all its listeners before the next starts, and one
   * caused meanwhile (a listener created or destroyed a client) waits its turn. Events only: `request` is direct.
   */
  readonly #queue: { event: keyof EthereumEvents; args: unknown[] }[] = [];
  #draining = false;
  readonly #sink: EventSink = (event, args) => this.#forward(event, args);

  static {
    bindAnnounced = (announced, to) => announced.#bind(to);
    boundTo = (announced) => announced.#current;
  }

  constructor() {
    super();
    // Shared by every client of the page's environment: a page script can't swap `request` or add a field.
    Object.freeze(this);
  }

  /** As `hana.ethereum.chainId` of the bound client, or null with none. */
  get chainId(): Hex | null {
    return this.#current?.chainId ?? null;
  }

  /** As `hana.ethereum.chainIds` of the bound client, or empty with none. */
  get chainIds(): number[] {
    return this.#current?.chainIds ?? [];
  }

  request(args: RequestArguments): Promise<unknown> {
    // Synchronous, as hana.ethereum's: a call from a click keeps the browser's user activation for the popup.
    return this.#current === null ? Promise.reject(turnedOffError()) : this.#current.request(args);
  }

  /** A bound provider's event: said in turn. */
  #forward<E extends keyof EthereumEvents>(event: E, args: EthereumEvents[E]): void {
    this.#say(event, args);
    this.#drain();
  }

  /**
   * Queues an event, after recording it as what the listeners will have heard (the state a move compares with).
   * Never a second `connect` without a `disconnect` between them, nor a `disconnect` when not connected.
   */
  #say<E extends keyof EthereumEvents>(event: E, args: EthereumEvents[E]): void {
    if (event === 'accountsChanged') this.#accounts = [...(args[0] as string[])];
    else if (event === 'connect') {
      if (this.#connected) return;
      this.#connected = true;
      this.#chainId = (args[0] as ProviderConnectInfo).chainId;
    } else if (event === 'disconnect') {
      if (!this.#connected) return;
      this.#connected = false;
    } else if (event === 'chainChanged') this.#chainId = args[0] as Hex;
    this.#queue.push({ event, args });
  }

  /** Delivers the queue in order, unless a delivery is already doing so further up the stack. */
  #drain(): void {
    if (this.#draining) return;
    this.#draining = true;
    try {
      // A listener's throw is the Emitter's (rethrown on a fresh task): it never stops this loop.
      for (let next = this.#queue.shift(); next; next = this.#queue.shift()) this.emit(next.event, ...(next.args as EthereumEvents[typeof next.event]));
    } finally {
      this.#draining = false;
    }
  }

  #bind(to: HanaEthereumProvider | null): void {
    const from = this.#current;
    if (from === to) return;
    if (from !== null) detachSink(from, this.#sink);
    this.#current = to;
    if (to !== null) attachSink(to, this.#sink);
    // Say what changed, in the order a provider says it: accounts, chain, then connect or disconnect, compared with what
    // the listeners will have heard once the queue is out. All of it is queued before any of it is delivered, so a
    // listener that moves the entry again only adds its own changes after these.
    const next: HeardState = to === null ? { accounts: [], connected: false, chainId: null } : heardState(to);
    if (!sameAccounts(next.accounts, this.#accounts)) this.#say('accountsChanged', [[...next.accounts]]);
    if (next.connected && this.#connected && next.chainId !== null && next.chainId !== this.#chainId) this.#say('chainChanged', [next.chainId]);
    if (next.connected && !this.#connected && next.chainId !== null) this.#say('connect', [{ chainId: next.chainId }]);
    if (!next.connected && this.#connected) this.#say('disconnect', [to === null ? turnedOffError() : disconnectedError()]);
    this.#drain();
  }
}

/** A page's one announcement for an environment: its frozen detail and the live clients, oldest first. */
interface Entry {
  readonly detail: Eip6963ProviderDetail;
  readonly live: HanaEthereumProvider[];
  /** A client being destroyed with no other client live: the entry stays on it until its last events are out. */
  retiring: HanaEthereumProvider | null;
  /** Answers `eip6963:requestProvider` while any client of the environment lives. */
  readonly answer: () => void;
  answering: boolean;
}

/**
 * Per window, per `rdns`, the page's one entry. Module memory only, never storage: a page load (a new module) starts
 * empty, so a uuid never outlives its page and never reaches another origin.
 */
const pageEntries = new WeakMap<Window, Map<string, Entry>>();

/** Binds the entry to its newest live client, or to none; not while a client's last events are going out. */
function follow(entry: Entry): void {
  if (entry.retiring !== null) return;
  bindAnnounced(entry.detail.provider, entry.live.at(-1) ?? null);
}

/** What announceEip6963 returns to the client. */
export interface Eip6963Announcement {
  readonly detail: Eip6963ProviderDetail;
  /**
   * At the start of `destroy()`: this client leaves the entry, which moves at once to the next newest live client; with
   * none, it stays on this one for its last events (`accountsChanged []`, `disconnect`).
   */
  release(): void;
  /** At the end of `destroy()`: the entry lets go of this client, and stops answering if no client is left. */
  stop(): void;
}

/**
 * Announces the page's entry for `rdns` (`eip6963:announceProvider`) now and on every `eip6963:requestProvider`
 * while a client of it lives, and points it at `provider`, the newest. The first client of an environment in a page
 * makes the entry: a fresh random v4 uuid (crypto.randomUUID) and a HanaEip6963Provider, kept in memory for the
 * page's lifetime only; every later one announces the same frozen detail, so a store keyed by uuid has one entry.
 */
export function announceEip6963(win: Window, provider: HanaEthereumProvider, rdns: string): Eip6963Announcement {
  let byRdns = pageEntries.get(win);
  if (!byRdns) {
    byRdns = new Map();
    pageEntries.set(win, byRdns);
  }
  let made = byRdns.get(rdns);
  if (!made) {
    const info: Eip6963ProviderInfo = Object.freeze({ uuid: crypto.randomUUID(), name: HANA_ID_NAME, icon: HANA_ID_ICON, rdns });
    const detail: Eip6963ProviderDetail = Object.freeze({ info, provider: new HanaEip6963Provider() });
    made = { detail, live: [], retiring: null, answer: () => win.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail })), answering: false };
    byRdns.set(rdns, made);
  }
  const entry = made;
  entry.live.push(provider);
  follow(entry);
  if (!entry.answering) {
    entry.answering = true;
    win.addEventListener('eip6963:requestProvider', entry.answer);
  }
  entry.answer();
  let released = false;
  let stopped = false;
  const release = () => {
    if (released) return;
    released = true;
    const i = entry.live.indexOf(provider);
    if (i >= 0) entry.live.splice(i, 1);
    if (boundTo(entry.detail.provider) !== provider) return;
    if (entry.live.length === 0 && entry.retiring === null) entry.retiring = provider;
    else follow(entry);
  };
  return {
    detail: entry.detail,
    release,
    stop: () => {
      if (stopped) return;
      stopped = true;
      release();
      if (entry.retiring === provider) entry.retiring = null;
      follow(entry);
      if (entry.live.length === 0 && entry.answering) {
        entry.answering = false;
        win.removeEventListener('eip6963:requestProvider', entry.answer);
      }
    },
  };
}
