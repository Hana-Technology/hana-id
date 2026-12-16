// Sui token-send test transactions (phase 3a), built with @mysten/sui (the official library, a dev dependency only):
// the accepted shape as the plan's recipe writes it (mergeCoins, then moveCall 0x2::pay::split_and_transfer<T>), raw
// BCS data for shapes the builder won't make, and the library's own default shapes (coinWithBalance, plan 1.1) as its
// resolver really builds them, from an offline fake client that answers the reads it makes (no network).
import { bcs } from '@mysten/sui/bcs';
import { Transaction, coinWithBalance } from '@mysten/sui/transactions';
import { base58 } from '@scure/base';
import { SUI_TESTNET_CHAIN_IDENTIFIER } from '../src/sui/codec.ts';
import { BUDGET, GAS_COIN, PRICE, RECIPIENT, USER_ADDRESS } from './sui-fixtures.ts';

/** Circle's Sui testnet USDC (the list's one entry). */
export const TESTNET_USDC = '0xa1ec7fc00a6f40db9693ad1415d0c193ad3906494428cf252621037bd7117e29::usdc::USDC';
/** A token on no list, from a package of no one's. */
export const UNLISTED = `0x${'c0'.repeat(32)}::points::POINTS`;
/** A copy of USDC: the same module and name, another package. */
export const COPY_USDC = `0x${'de'.repeat(32)}::usdc::USDC`;

/** A token coin: id 0x{seed}…, version 3 + seed, a digest of the seed byte. */
export const tokenCoin = (seed: number) => ({ objectId: `0x${seed.toString(16).padStart(2, '0').repeat(32)}`, version: String(3 + seed), digest: base58.encode(new Uint8Array(32).fill(seed)) });
export const COIN_A = tokenCoin(0x21);
export const COIN_B = tokenCoin(0x22);
export const COIN_C = tokenCoin(0x23);
/** `n` distinct token coins. */
export const coins = (n: number) => Array.from({ length: n }, (_, i) => tokenCoin(0x30 + i));

type Ref = { objectId: string; version: string; digest: string };

export interface TokenSendOptions {
  coinType?: string;
  coins?: Ref[];
  amount?: bigint;
  to?: string;
  sender?: string;
  gasOwner?: string;
  /** The gas payment; `[]` is the address-balance form (then an expiration naming a chain is needed). */
  payment?: Ref[];
  expiration?: Parameters<Transaction['setExpiration']>[0];
}

/** The plan's recipe (section 4), built offline by @mysten/sui: merge when 2 or more coins, then the one call. */
export async function tokenSend(o: TokenSendOptions = {}): Promise<Uint8Array> {
  const tx = new Transaction();
  tx.setSender(o.sender ?? USER_ADDRESS);
  if (o.gasOwner) tx.setGasOwner(o.gasOwner);
  tx.setGasPrice(PRICE);
  tx.setGasBudget(BUDGET);
  tx.setGasPayment(o.payment ?? [GAS_COIN]);
  if (o.expiration !== undefined) tx.setExpiration(o.expiration);
  const cs = o.coins ?? [COIN_A];
  const first = tx.objectRef(cs[0] as Ref);
  if (cs.length > 1) tx.mergeCoins(first, cs.slice(1).map((c) => tx.objectRef(c)));
  tx.moveCall({ target: '0x2::pay::split_and_transfer', typeArguments: [o.coinType ?? TESTNET_USDC], arguments: [first, tx.pure.u64(o.amount ?? 25_000_000n), tx.pure.address(o.to ?? RECIPIENT)] });
  return tx.build();
}

/** BCS TransactionData from a JSON shape, through @mysten/sui's own serializer. */
export const serialize = (data: Parameters<typeof bcs.TransactionData.serialize>[0]): Uint8Array => bcs.TransactionData.serialize(data).toBytes();

const FRAMEWORK = `0x${'0'.repeat(63)}2`;
type Data = ReturnType<typeof tokenData>;

/** The accepted shape as raw BCS data (for editing one field at a time): coins, then the amount, then the recipient. */
export function tokenData(o: { coins?: Ref[]; amount?: bigint; to?: string; coinType?: string; payment?: Ref[] } = {}) {
  const cs = o.coins ?? [COIN_A];
  const n = cs.length;
  return {
    V1: {
      kind: {
        ProgrammableTransaction: {
          inputs: [
            ...cs.map((c) => ({ Object: { ImmOrOwnedObject: c } })),
            { Pure: { bytes: bcs.u64().serialize(o.amount ?? 25_000_000n).toBytes() } },
            { Pure: { bytes: bcs.Address.serialize(o.to ?? RECIPIENT).toBytes() } },
          ] as unknown[],
          commands: [
            ...(n > 1 ? [{ MergeCoins: { destination: { Input: 0 }, sources: cs.slice(1).map((_, i) => ({ Input: i + 1 })) } }] : []),
            { MoveCall: { package: FRAMEWORK, module: 'pay', function: 'split_and_transfer', typeArguments: [o.coinType ?? TESTNET_USDC], arguments: [{ Input: 0 }, { Input: n }, { Input: n + 1 }] } },
          ] as unknown[],
        },
      },
      sender: USER_ADDRESS,
      gasData: { payment: o.payment ?? [GAS_COIN], owner: USER_ADDRESS, price: String(PRICE), budget: String(BUDGET) },
      expiration: { None: true } as unknown,
    },
  };
}

/** The accepted shape's bytes with `edit` applied to its data. */
export function edited(edit: (d: Data) => void, o: Parameters<typeof tokenData>[0] = {}): Uint8Array {
  const d = tokenData(o);
  edit(d);
  return serialize(d as never);
}

/** The PTB of raw data, for edits. */
export const ptbOf = (d: Data) => d.V1.kind.ProgrammableTransaction as { inputs: unknown[]; commands: Record<string, Record<string, unknown>>[] };

export const VALID_DURING = (chain = SUI_TESTNET_CHAIN_IDENTIFIER) => ({ ValidDuring: { minEpoch: '10', maxEpoch: '11', minTimestamp: null, maxTimestamp: null, chain, nonce: 7 } });
/** A ValidDuring naming testnet with these epoch bounds (null leaves one open). */
export const validDuring = (minEpoch: string | null, maxEpoch: string | null) => ({ ValidDuring: { minEpoch, maxEpoch, minTimestamp: null, maxTimestamp: null, chain: SUI_TESTNET_CHAIN_IDENTIFIER, nonce: 7 } });
/** A digest in the coin reservation form (any 12 bytes, then twenty 0xac): the address balance as an object ref. */
export const RESERVED_DIGEST = base58.encode(Uint8Array.from([...new Uint8Array(12).fill(5), ...new Uint8Array(20).fill(0xac)]));

/** What the fake client knows of the user: its coins of the token (each with a balance), and its address balances. */
export interface Holdings {
  coins: (Ref & { balance: bigint })[];
  /** The token in the address balance. */
  addressBalance?: bigint;
  /** SUI in the address balance (pays the fee with no gas coin when it covers the budget). */
  suiAddressBalance?: bigint;
}

const SUI_TYPE = `${FRAMEWORK}::sui::SUI`;

/**
 * An offline stand-in for a Sui client: exactly the reads @mysten/sui 3.1.2's resolver makes for a coinWithBalance
 * send with the budget and price set (getBalance, listCoins, getCurrentSystemState, getChainIdentifier), answered from
 * `h`. Returning no resolveTransactionPlugin makes the library use its own core resolver (transactions/resolve.mjs).
 */
function fakeClient(coinType: string, h: Holdings) {
  const suiCoins = [{ ...GAS_COIN, balance: '9000000000', type: SUI_TYPE, owner: { $kind: 'AddressOwner', AddressOwner: USER_ADDRESS } }];
  const core = {
    resolveTransactionPlugin: () => undefined,
    getBalance: async ({ coinType: t }: { coinType?: string }) => {
      const isSui = t === undefined || t === SUI_TYPE || t === '0x2::sui::SUI';
      const addressBalance = isSui ? (h.suiAddressBalance ?? 0n) : (h.addressBalance ?? 0n);
      const coinBalance = isSui ? 9_000_000_000n : h.coins.reduce((s, c) => s + c.balance, 0n);
      return { balance: { coinType: t ?? SUI_TYPE, balance: String(coinBalance + addressBalance), coinBalance: String(coinBalance), addressBalance: String(addressBalance) } };
    },
    listCoins: async ({ coinType: t }: { coinType: string }) => ({
      objects: t === coinType ? h.coins.map((c) => ({ objectId: c.objectId, version: c.version, digest: c.digest, balance: String(c.balance), type: `${FRAMEWORK}::coin::Coin<${coinType}>` })) : suiCoins,
      hasNextPage: false,
      cursor: null,
    }),
    getCurrentSystemState: async () => ({ systemState: { epoch: '10', referenceGasPrice: String(PRICE) } }),
    getChainIdentifier: async () => ({ chainIdentifier: SUI_TESTNET_CHAIN_IDENTIFIER }),
  };
  return { core } as never;
}

/**
 * What @mysten/sui builds for `tx.transferObjects([coinWithBalance({ type, balance })], to)` (the library's default
 * token send, plan 1.1) for a user holding `h`: the gas payment left for the resolver to choose.
 */
export async function librarySend(h: Holdings, amount = 25_000_000n, coinType = TESTNET_USDC, to = RECIPIENT): Promise<Uint8Array> {
  const tx = new Transaction();
  tx.setSender(USER_ADDRESS);
  tx.setGasPrice(PRICE);
  tx.setGasBudget(BUDGET);
  tx.transferObjects([coinWithBalance({ type: coinType, balance: amount })], to);
  return tx.build({ client: fakeClient(coinType, h) });
}
