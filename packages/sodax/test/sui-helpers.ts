// Sui test helpers: the real hana.sui (HanaSui from @hana-id/web) over a scripted vault that decides as the vault does
// (core's rule, then the token-send check, then core's signer), a client stand-in with sign-in, accountsChanged and
// prepareApproval, a Sui node stand-in (no network), and transactions built with @mysten/sui, Sodax's among them as its
// SuiSpokeService builds them (@sodax/sdk 2.4.0).
import {
  SUI_TESTNET_CHAIN_IDENTIFIER,
  SUI_TOKEN_REFUSALS,
  base64Decode,
  base64Encode,
  decodeSuiTransactionData,
  signSuiPersonalMessage,
  signSuiTransfer,
  suiAddress,
  suiTransaction,
  TEST_APP_NETWORK_RULE,
} from '@hana-id/core';
import { HanaError, HanaSui, type HanaAddresses } from '@hana-id/web';
import { bcs } from '@mysten/sui/bcs';
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519';
import { Transaction } from '@mysten/sui/transactions';
import { toBase58 } from '@mysten/sui/utils';
import { vi } from 'vitest';
import type { SodaxSuiHana } from '../src/sui.ts';
import type { SuiLibrary } from '../src/sui-sign.ts';
import { EVM, STELLAR } from './helpers.ts';

export const SEED = new Uint8Array(32).fill(21);
const keyOf = (seed: Uint8Array): Uint8Array => Ed25519Keypair.fromSecretKey(seed).getPublicKey().toRawBytes();
export const KEY = keyOf(SEED);
export const SUI = suiAddress(KEY);
export const OTHER_SEED = new Uint8Array(32).fill(22);
export const OTHER_KEY = keyOf(OTHER_SEED);
export const OTHER_SUI = suiAddress(OTHER_KEY);
export const RECIPIENT = Ed25519Keypair.fromSecretKey(new Uint8Array(32).fill(9)).getPublicKey().toSuiAddress();
export const GRPC = 'https://sui-grpc.test';

export const GAS_COIN = { objectId: `0x${'11'.repeat(32)}`, version: '5', digest: toBase58(new Uint8Array(32).fill(3)) };
export const PRICE = 1000;
export const BUDGET = 5_000_000;

type Session = HanaAddresses & { suiPublicKey?: string };
export const SIGNED_IN: Session = { stellar: STELLAR, evm: EVM, sui: SUI, suiPublicKey: base64Encode(KEY) };
export const SIGNED_IN_OTHER: Session = { stellar: STELLAR, evm: EVM, sui: OTHER_SUI, suiPublicKey: base64Encode(OTHER_KEY) };
/** Signed in where Sui is off: no `sui` address. */
export const SUI_OFF: Session = { stellar: STELLAR, evm: EVM };
/** A vault that predates the Sui public key: the address alone. */
export const NO_KEY: Session = { stellar: STELLAR, evm: EVM, sui: SUI };

// ---- the vault ----

export interface VaultCall {
  method: string;
  params: Record<string, unknown>;
}

/** The vault's Sui requests, decided as the vault decides them (vault/signing.ts), signed with `seed`'s key. */
export class FakeSuiVault {
  readonly calls: VaultCall[] = [];
  /** The env's token-send check (rules.suiTokenSends). */
  tokenSends = true;
  /** Set to make the user reject in the window. */
  reject = false;
  /** Whether this app may sign on mainnet (the staff demo, everything on); otherwise 4100 mainnet_not_allowed, as the vault. */
  mainnetAllowed = false;
  /** The session's key (another user's after a switch). */
  seed: Uint8Array = SEED;
  /** Set to hold each answer until `release()` (the window open). */
  hold = false;
  #held: (() => void)[] = [];

  request = async (method: string, params?: unknown): Promise<unknown> => {
    this.calls.push({ method, params: params as Record<string, unknown> });
    if (this.hold) await new Promise<void>((resolve) => this.#held.push(resolve));
    const me = suiAddress(keyOf(this.seed));
    if (method === 'sui_signTransaction') {
      const { network, transaction } = params as { network: 'testnet' | 'mainnet'; transaction: string };
      if (network === 'mainnet' && !this.mainnetAllowed) throw new HanaError(4100, TEST_APP_NETWORK_RULE, { reason: 'mainnet_not_allowed', chain: 'sui', network: 'mainnet' });
      const bytes = base64Decode(transaction);
      let data;
      try {
        data = decodeSuiTransactionData(bytes);
      } catch (e) {
        throw new HanaError(-32602, e instanceof Error ? e.message : 'malformed');
      }
      const checked = suiTransaction(data, me, network);
      if (!checked.ok) throw new HanaError(4100, checked.message, { reason: checked.reason, chain: 'sui' });
      if (checked.send === 'token' && !this.tokenSends) throw new HanaError(4100, SUI_TOKEN_REFUSALS.sui_token_check_off, { reason: 'sui_token_check_off', chain: 'sui' });
      if (this.reject) throw new HanaError(4001, 'User rejected');
      return signSuiTransfer(this.seed, bytes, network);
    }
    if (method === 'sui_signPersonalMessage') {
      if (this.reject) throw new HanaError(4001, 'User rejected');
      return signSuiPersonalMessage(this.seed, base64Decode((params as { message: string }).message));
    }
    throw new HanaError(4200, `No handler for ${method}`);
  };

  release(): void {
    this.hold = false;
    for (const r of this.#held.splice(0)) r();
  }

  seen(method: string): VaultCall[] {
    return this.calls.filter((c) => c.method === method);
  }
}

// ---- the client ----

type Listener = (a: HanaAddresses | null) => void;

/** What registerSodaxSuiWallet reads of createHana's client, over the real hana.sui. */
export class FakeHana {
  #session: Session | null;
  readonly listeners = new Set<Listener>();
  readonly sui: HanaSui;
  /** What the next login signs in as. */
  next: Session = SIGNED_IN;
  readonly login = vi.fn(async () => {
    if (this.#session === null) this.set(this.next);
    return this.addresses as HanaAddresses;
  });
  /** Every window prepared, and whether it was let go of. */
  readonly tickets: { cancel: ReturnType<typeof vi.fn> }[] = [];
  readonly prepareApproval = vi.fn(() => {
    const ticket = { cancel: vi.fn() };
    this.tickets.push(ticket);
    return ticket;
  });
  readonly testApp = true;

  constructor(
    readonly vault = new FakeSuiVault(),
    session: Session | null = SIGNED_IN,
  ) {
    this.#session = session;
    this.sui = new HanaSui({
      suiAddress: () => this.#session?.sui ?? null,
      suiPublicKey: () => this.#session?.suiPublicKey ?? null,
      request: vault.request as never,
    });
  }

  get addresses(): HanaAddresses | null {
    if (this.#session === null) return null;
    const { suiPublicKey: _key, ...addresses } = this.#session;
    return addresses;
  }

  /** `hana.mainnetDemo` (null: off) and `hana.mainnetDemoKnown`, as the client holds them. */
  mainnetDemo: object | null = null;
  mainnetDemoKnown = true;
  readonly demoListeners = new Set<() => void>();
  /** The staff demo turns on or off, as the client emits mainnetDemoChanged. */
  setDemo(on: boolean, known = true): void {
    this.mainnetDemo = on ? { evmChains: [8453] } : null;
    this.mainnetDemoKnown = known;
    for (const l of [...this.demoListeners]) l();
  }

  on(event: string, listener: Listener): this {
    if (event === 'accountsChanged') this.listeners.add(listener);
    if (event === 'mainnetDemoChanged') this.demoListeners.add(listener as unknown as () => void);
    return this;
  }

  removeListener(event: string, listener: Listener): this {
    if (event === 'accountsChanged') this.listeners.delete(listener);
    if (event === 'mainnetDemoChanged') this.demoListeners.delete(listener as unknown as () => void);
    return this;
  }

  /** The session changes (sign-in, sign-out, another user), as the client emits accountsChanged. */
  set(next: Session | null): void {
    this.#session = next;
    const addresses = this.addresses;
    for (const l of [...this.listeners]) l(addresses);
  }

  get client(): SodaxSuiHana {
    return this as unknown as SodaxSuiHana;
  }
}

// ---- the node ----

/** The node stand-in: answers the chain identifier only (every test transaction builds offline). */
export class FakeNode {
  static chainIdentifier = SUI_TESTNET_CHAIN_IDENTIFIER;
  static made: { network: string; baseUrl: string }[] = [];
  static fail = 0;
  static asked = 0;
  /** How many checks never answer (a node that hangs). */
  static hang = 0;
  /** When set, each check waits for it (to act while the check is in flight). */
  static gate: Promise<void> | null = null;
  readonly core = {
    getChainIdentifier: async (): Promise<{ chainIdentifier: string }> => {
      FakeNode.asked += 1;
      if (FakeNode.hang > 0) {
        FakeNode.hang -= 1;
        return new Promise<never>(() => {});
      }
      if (FakeNode.gate !== null) await FakeNode.gate;
      if (FakeNode.fail > 0) {
        FakeNode.fail -= 1;
        throw new Error('fetch failed');
      }
      return { chainIdentifier: FakeNode.chainIdentifier };
    },
  };

  constructor(options: { network: string; baseUrl: string }) {
    FakeNode.made.push(options);
  }

  static reset(): void {
    FakeNode.chainIdentifier = SUI_TESTNET_CHAIN_IDENTIFIER;
    FakeNode.made = [];
    FakeNode.fail = 0;
    FakeNode.asked = 0;
    FakeNode.hang = 0;
    FakeNode.gate = null;
  }
}

/** The real @mysten/sui Transaction (the dev pin) with the node stand-in. */
export const LIB: SuiLibrary = Object.freeze({ Transaction, SuiGrpcClient: FakeNode });

/** A gate: `wait` settles once `open()` is called. */
export function gate(): { wait: Promise<void>; open: () => void } {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => (open = resolve));
  return { wait, open };
}

/** LIB whose builds are counted and each waits for `before` (when given); the first `hang` builds never answer. */
export function countingLib(o: { before?: Promise<void>; hang?: number } = {}): { lib: SuiLibrary; builds: () => number } {
  let builds = 0;
  const lib: SuiLibrary = Object.freeze({
    SuiGrpcClient: FakeNode,
    Transaction: {
      from(serialized: string) {
        const tx = Transaction.from(serialized);
        return {
          setSenderIfNotSet: (sender: string) => tx.setSenderIfNotSet(sender),
          build: async (options: { client: never }) => {
            builds += 1;
            if (builds <= (o.hang ?? 0)) return new Promise<never>(() => {});
            if (o.before !== undefined) await o.before;
            return tx.build(options);
          },
        };
      },
    },
  });
  return { lib, builds: () => builds };
}

// ---- transactions ----

export interface TxOptions {
  sender?: string | null;
  gasOwner?: string;
}

/** A Transaction with everything set but the commands (so it builds offline), the sender the user unless told. */
export function newTx(o: TxOptions = {}): Transaction {
  const tx = new Transaction();
  if (o.sender !== null) tx.setSender(o.sender ?? SUI);
  if (o.gasOwner) tx.setGasOwner(o.gasOwner);
  tx.setGasPrice(PRICE);
  tx.setGasBudget(BUDGET);
  tx.setGasPayment([GAS_COIN]);
  return tx;
}

/** The plain send every library writes: [coin] = splitCoins(gas, [amount]); transferObjects([coin], to). */
export function plainSend(o: TxOptions = {}, mist = 1_500_000_000n, to = RECIPIENT): Transaction {
  const tx = newTx(o);
  const [coin] = tx.splitCoins(tx.gas, [tx.pure.u64(mist)]);
  tx.transferObjects([coin], tx.pure.address(to));
  return tx;
}

/** What a wallet list hands the wallet: `toJSON()` of the app's transaction (dapp-kit's wrapper). */
export const wrap = (tx: Transaction | string) => ({ toJSON: async () => (typeof tx === 'string' ? tx : tx.toJSON()) });

// Sodax's Sui objects (@sodax/types 2.4.0 chains.ts, sui mainnet): the asset manager and connection, `package::module::state`.
export const SODAX_ASSET_MANAGER = { packageId: `0x${'a1'.repeat(32)}`, moduleId: 'asset_manager', stateId: `0x${'a2'.repeat(32)}` };
export const SODAX_CONNECTION = { packageId: `0x${'c1'.repeat(32)}`, moduleId: 'connection', stateId: `0x${'c2'.repeat(32)}` };
const shared = (tx: Transaction, objectId: string) => tx.sharedObjectRef({ objectId, initialSharedVersion: 1, mutable: true });
const bytesArg = (tx: Transaction, hex: string) => tx.pure(bcs.vector(bcs.u8()).serialize(Uint8Array.from(Buffer.from(hex.replace(/^0x/u, ''), 'hex'))));
/** A token the user holds (Sodax's `getCoin` takes the user's coins of it). */
export const TOKEN_TYPE = `0x${'d1'.repeat(32)}::usdc::USDC`;
export const TOKEN_COIN = { objectId: `0x${'d2'.repeat(32)}`, version: '7', digest: toBase58(new Uint8Array(32).fill(8)) };

/** SuiSpokeService.deposit of SUI: splitCoins(gas) then asset_manager::transfer<SUI>(state, connection, coin, to, data). */
export function sodaxDepositNative(): Transaction {
  const tx = newTx();
  const [coin] = tx.splitCoins(tx.gas, [tx.pure.u64(1_000_000n)]);
  tx.moveCall({
    target: `${SODAX_ASSET_MANAGER.packageId}::${SODAX_ASSET_MANAGER.moduleId}::transfer`,
    typeArguments: ['0x2::sui::SUI'],
    arguments: [shared(tx, SODAX_ASSET_MANAGER.stateId), shared(tx, SODAX_CONNECTION.stateId), coin as never, bytesArg(tx, `0x${'ee'.repeat(20)}`), bytesArg(tx, '0x')],
  });
  return tx;
}

/** SuiSpokeService.deposit of a token: splitCoins(the user's coin) then asset_manager::transfer<T>(…). */
export function sodaxDepositToken(): Transaction {
  const tx = newTx();
  const [coin] = tx.splitCoins(tx.objectRef(TOKEN_COIN), [500_000n]);
  tx.moveCall({
    target: `${SODAX_ASSET_MANAGER.packageId}::${SODAX_ASSET_MANAGER.moduleId}::transfer`,
    typeArguments: [TOKEN_TYPE],
    arguments: [shared(tx, SODAX_ASSET_MANAGER.stateId), shared(tx, SODAX_CONNECTION.stateId), coin as never, bytesArg(tx, `0x${'ee'.repeat(20)}`), bytesArg(tx, '0x01')],
  });
  return tx;
}

/** SuiSpokeService.sendMessage: connection::send_message_ua(state, relay id, to, payload). */
export function sodaxSendMessage(): Transaction {
  const tx = newTx();
  tx.moveCall({
    target: `${SODAX_CONNECTION.packageId}::${SODAX_CONNECTION.moduleId}::send_message_ua`,
    arguments: [shared(tx, SODAX_CONNECTION.stateId), tx.pure.u256(146n), bytesArg(tx, `0x${'ee'.repeat(20)}`), bytesArg(tx, '0x0102')],
  });
  return tx;
}

/** A token send in the one shape Journear signs, as hana.sui.tokenSend builds it (base64, as an app hands it on). */
export function tokenSendBase64(hana: FakeHana): string {
  return base64Encode(
    hana.sui.tokenSend({ coinType: TOKEN_TYPE, to: RECIPIENT, amount: 250_000n, coins: [TOKEN_COIN], gasPrice: PRICE, gasBudget: BUDGET, gasPayment: [GAS_COIN] }),
  );
}

/** The vault's answer to sui_signTransaction. */
export interface SuiSignAnswer {
  bytes: string;
  signature: string;
  digest: string;
}

/**
 * Vault answers that aren't the bytes asked for, signed by the account's key: each must be refused (4100) by both
 * entries before anything is returned or executed (sui-sign.ts, core suiTransactionSignedBy).
 */
export async function suiAnswerTampers(): Promise<[string, (r: SuiSignAnswer) => SuiSignAnswer][]> {
  const other = signSuiTransfer(SEED, await plainSend({}, 7n).build(), 'testnet');
  const flip = (text: string, at: number): string => {
    const b = base64Decode(text);
    b[at]! ^= 1;
    return base64Encode(b);
  };
  return [
    ['other bytes, signed by the account’s key', () => other],
    ['other bytes beside the signature of ours', (r) => ({ ...r, bytes: other.bytes })],
    ['a signature that doesn’t verify', (r) => ({ ...r, signature: flip(r.signature, 10) })],
    ['another digest', (r) => ({ ...r, digest: other.digest })],
    ['ours beside another key', (r) => {
      const b = base64Decode(r.signature);
      b.set(OTHER_KEY, 65);
      return { ...r, signature: base64Encode(b) };
    }],
  ];
}

/** The vault, its sui_signTransaction answers changed by `tamper`. */
export function tamperSuiAnswers(vault: FakeSuiVault, tamper: (r: SuiSignAnswer) => SuiSignAnswer): void {
  const honest = vault.request;
  vault.request = async (method: string, params?: unknown) => {
    const r = await honest(method, params);
    return method === 'sui_signTransaction' ? tamper(r as SuiSignAnswer) : r;
  };
}
