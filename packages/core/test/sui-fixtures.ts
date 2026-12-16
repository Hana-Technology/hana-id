// Sui test transactions, built with @mysten/sui (the official library, a dev dependency only, never in the vault), so
// the decoder and signer are checked against what real apps send. Test-only keys from the public derivation vectors.
import { bcs } from '@mysten/sui/bcs';
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519';
import { Transaction } from '@mysten/sui/transactions';
import { base58 } from '@scure/base';
import { fromHex } from '../src/bytes.ts';
import { SUI_TESTNET_CHAIN_IDENTIFIER } from '../src/sui/codec.ts';
import { readText } from './helpers.ts';

const V = JSON.parse(readText('vectors/derivation-v1-sui.json')) as { vectors: { sui: { seedHex: string; address: string } }[] };

/** The user: the first Sui vector's key. */
export const USER_SEED = fromHex(V.vectors[0]!.sui.seedHex);
export const USER = Ed25519Keypair.fromSecretKey(USER_SEED);
export const USER_ADDRESS = V.vectors[0]!.sui.address;
/** Someone else (a fixed test key). */
export const OTHER = Ed25519Keypair.fromSecretKey(new Uint8Array(32).fill(7));
export const OTHER_ADDRESS = OTHER.getPublicKey().toSuiAddress();
export const RECIPIENT = Ed25519Keypair.fromSecretKey(new Uint8Array(32).fill(9)).getPublicKey().toSuiAddress();
/** A gas coin (any id, version and digest: the vault checks it on testnet, the decoder never does). */
export const GAS_COIN = { objectId: `0x${'11'.repeat(32)}`, version: '5', digest: base58.encode(new Uint8Array(32).fill(3)) };
export const GAS_COIN_2 = { objectId: `0x${'12'.repeat(32)}`, version: '9', digest: base58.encode(new Uint8Array(32).fill(4)) };
export const PRICE = 1000;
export const BUDGET = 5_000_000;
/** An address-balance reservation as @mysten/sui writes one (its digest ends in twenty 0xac bytes). */
export const RESERVATION = { objectId: `0x${'ab'.repeat(32)}`, version: '0', digest: base58.encode(Uint8Array.from([...new Uint8Array(12).fill(1), ...new Uint8Array(20).fill(0xac)])) };

type Shape = (tx: Transaction) => void;
export interface BuildOptions {
  sender?: string;
  gasOwner?: string;
  payment?: { objectId: string; version: string; digest: string }[];
  expiration?: Parameters<Transaction['setExpiration']>[0];
}

/** Bytes of a transaction built by @mysten/sui's own builder (offline: everything set, nothing to resolve). */
export async function build(shape: Shape, o: BuildOptions = {}): Promise<Uint8Array> {
  const tx = new Transaction();
  tx.setSender(o.sender ?? USER_ADDRESS);
  if (o.gasOwner) tx.setGasOwner(o.gasOwner);
  tx.setGasPrice(PRICE);
  tx.setGasBudget(BUDGET);
  tx.setGasPayment(o.payment ?? [GAS_COIN]);
  if (o.expiration !== undefined) tx.setExpiration(o.expiration);
  shape(tx);
  return tx.build();
}

/** The plain send every library writes: [coin] = splitCoins(gas, [amount]); transferObjects([coin], to). */
export const sendShape =
  (mist: bigint | number = 1_500_000_000n, to: string = RECIPIENT): Shape =>
  (tx) => {
    const [coin] = tx.splitCoins(tx.gas, [tx.pure.u64(mist)]);
    tx.transferObjects([coin], tx.pure.address(to));
  };

/** The same with the whole result passed on (Result(0) rather than NestedResult(0, 0)), and raw values. */
export const sendShapeResult =
  (mist: number = 1000, to: string = RECIPIENT): Shape =>
  (tx) => {
    tx.transferObjects([tx.splitCoins(tx.gas, [mist])], to);
  };

export const PLAIN = (o: BuildOptions = {}): Promise<Uint8Array> => build(sendShape(), o);

/** BCS TransactionData from a JSON shape, through @mysten/sui's own serializer (for shapes its builder won't make). */
export const serialize = (data: Parameters<typeof bcs.TransactionData.serialize>[0]): Uint8Array => bcs.TransactionData.serialize(data).toBytes();

/** The plain send as raw BCS data, for editing one field at a time. */
export function plainData(mist = 1_500_000_000n, to = RECIPIENT) {
  return {
    V1: {
      kind: {
        ProgrammableTransaction: {
          inputs: [{ Pure: { bytes: bcs.u64().serialize(mist).toBytes() } }, { Pure: { bytes: bcs.Address.serialize(to).toBytes() } }],
          commands: [{ SplitCoins: { coin: { GasCoin: true }, amounts: [{ Input: 0 }] } }, { TransferObjects: { objects: [{ NestedResult: [0, 0] }], address: { Input: 1 } } }],
        },
      },
      sender: USER_ADDRESS,
      gasData: { payment: [GAS_COIN], owner: USER_ADDRESS, price: String(PRICE), budget: String(BUDGET) },
      expiration: { None: true },
    },
  } as const;
}

export const VALID_DURING = (chain = SUI_TESTNET_CHAIN_IDENTIFIER) => ({ ValidDuring: { minEpoch: '10', maxEpoch: '11', minTimestamp: null, maxTimestamp: null, chain, nonce: 7 } });

/** The plain send's bytes, synchronously (the same bytes @mysten/sui's builder makes: sui-codec.test.ts checks). */
export const PLAIN_BYTES = (): Uint8Array => serialize(plainData());
