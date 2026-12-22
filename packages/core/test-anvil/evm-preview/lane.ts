// Shared set-up for the EVM preview's anvil lane: a local anvil with Sepolia's chain id (so the engine covers it and
// Journear's listed Sepolia tokens apply), the fixture contracts placed by `anvil_setCode`, and helpers to build the
// user's unsigned transaction as the decoder would give it. Nothing here talks to a public network.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Abi, encodeFunctionData, getAddress, hexToBytes, keccak256, serializeTransaction, toHex } from 'viem';
import { type Anvil, FOUNDRY_MISSING, startAnvil } from '../../../../scripts/test/anvil.ts';
import { type DecodedEip1559Tx, decodeEvmTransaction } from '../../src/decode/evm.ts';
import type { DecodedApproval } from '../../src/decode/request.ts';
import { fetchTransport } from '../../src/evm-preview/transport.ts';
import { SLOT_READER_CODE } from '../../src/evm-preview/reader.ts';
import type { PreviewTransport } from '../../src/evm-preview/types.ts';

export { FOUNDRY_MISSING };

/** Skip without anvil, unless the lane is required (verify's `anvil-preview` step, CI). */
export const SKIP: string | null = FOUNDRY_MISSING && process.env.HANA_ANVIL_REQUIRED !== '1' ? FOUNDRY_MISSING : null;

export const SEPOLIA = 11155111;
/** Journear's listed Sepolia USDC and EURC (known-tokens.ts): the fixtures are placed at these addresses. */
export const LISTED_USDC = '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238';
export const LISTED_EURC = '0x08210F9170F89Ab7658F0B5E3fF39b0E03C594D4';
/** anvil's first two development accounts (public test keys, unlocked on anvil). */
export const USER = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
export const OTHER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
/** A non-zero fee recipient for the local blocks (anvil's default is the zero address). */
export const COINBASE = '0x00000000000000000000000000000000c0ffee01';

const HERE = dirname(fileURLToPath(import.meta.url));
const ARTIFACTS = JSON.parse(readFileSync(join(HERE, 'fixtures', 'artifacts.json'), 'utf8')) as {
  contracts: Record<string, { abi: Abi; runtime: string }>;
};

export type Fixture =
  | 'PlainToken'
  | 'FeeToken'
  | 'LyingToken'
  | 'RebasingToken'
  | 'UnreadableToken'
  | 'ClaimsUsdc'
  | 'Router'
  | 'RedPill'
  | 'TimeBomb'
  | 'Reverter'
  | 'Collectible'
  | 'MultiToken'
  | 'OriginToken'
  | 'NamedDrainer'
  | 'Registry'
  | 'WrappedCoin'
  | 'OzV4Token'
  | 'HidingApprover'
  | 'MiniPermit2'
  | 'PermitRouter'
  | 'Marketplace'
  | 'LyingCollectible'
  | 'HidingCollectible'
  | 'TwoForOne'
  | 'GasHeavyCollectible'
  | 'ClaimsUsdcCollectible'
  | 'IndexedToken'
  | 'PaddedDrainer'
  | 'ReceivingDrainer'
  | 'HonestReceiver'
  | 'LoggingReceiver'
  | 'PlainWeth';

export const abi = (name: Fixture): Abi => (ARTIFACTS.contracts[name] as { abi: Abi }).abi;

/** A fixed address for a fixture instance, from a label. */
export const at = (label: string): string => getAddress(`0x${keccak256(toHex(`hana-id/evm-preview-test/${label}`)).slice(26)}`);

type SimulatedBlock = { calls: { status: string; gasUsed: string; returnData: string }[] };

/**
 * `t` as a node of a chain with slot numbers, as Sepolia's are (this anvil has neither them nor SLOTNUM): its blocks say
 * their own number as their slot, so the next block's is + 1, and the engine's code runs with `opcode` in place of SLOTNUM
 * (NUMBER by default): a real nested call in a real EVM. `seen.last`: the last simulated block it answered.
 */
export const withSlots = (t: PreviewTransport, opcode = '43', seen: { last?: SimulatedBlock } = {}): PreviewTransport => ({
  name: t.name,
  send: async (body, s) => {
    const text = await t.send(body.replace(SLOT_READER_CODE, `0x${opcode}${SLOT_READER_CODE.slice(4)}`), s);
    const j = JSON.parse(text) as { result?: unknown };
    const block = (Array.isArray(j.result) ? j.result[0] : j.result) as { number?: string; slotNumber?: string } | undefined;
    if (typeof block !== 'object' || block === null || block.number === undefined) return text;
    block.slotNumber = block.number;
    if (Array.isArray(j.result)) seen.last = block as unknown as SimulatedBlock;
    return JSON.stringify(j);
  },
});

export interface Chain {
  anvil: Anvil;
  /** Places `name`'s runtime code at `address`. */
  place: (name: Fixture, address: string) => Promise<void>;
  /** Sends a transaction from an unlocked account and waits for it; throws if it failed. */
  send: (from: string, to: string, data: string, value?: bigint) => Promise<void>;
  /** Calls `name.fn(args)` on `to` from `from`. */
  call: (name: Fixture, to: string, fn: string, args: readonly unknown[], from?: string, value?: bigint) => Promise<void>;
  /** The user's unsigned transaction, as the decoder gives it. */
  tx: (to: string, data: string, value?: bigint, opts?: { gas?: bigint; from?: string }) => Promise<DecodedEip1559Tx>;
  balance: (address: string) => Promise<bigint>;
  tokenBalance: (token: string, address: string) => Promise<bigint>;
  /** Two endpoints over this node (the engine wants two different names), with slot numbers when it stands in for Sepolia. */
  transports: () => [PreviewTransport, PreviewTransport];
  stop: () => Promise<void>;
}

export const data = (name: Fixture, fn: string, args: readonly unknown[]): string =>
  encodeFunctionData({ abi: abi(name), functionName: fn, args } as Parameters<typeof encodeFunctionData>[0]);

const q = (n: bigint) => `0x${n.toString(16)}`;

/** The transaction's signed-bytes form decoded by the real decoder, as the window has it. */
export function decodedByTheDecoder(tx: DecodedEip1559Tx): DecodedApproval {
  const bytes = serializeTransaction({
    type: 'eip1559',
    chainId: Number(tx.chainId),
    nonce: Number(tx.nonce),
    gas: tx.gasLimit,
    to: tx.to as `0x${string}`,
    value: tx.value,
    data: tx.data as `0x${string}`,
    maxFeePerGas: tx.maxFeePerGas,
    maxPriorityFeePerGas: tx.maxPriorityFeePerGas,
  });
  return { kind: 'evm_tx', chainId: Number(tx.chainId), tx: decodeEvmTransaction(hexToBytes(bytes)) };
}

/**
 * Sends a set-up transaction from an unlocked account and waits for its receipt, then requires success. With automine
 * on, anvil can answer the send before the block with it is mined (under load): a receipt read at once can be null,
 * which the first version took for a failed transaction (the re-review of PR 230 saw a `mint` "fail" once; D924 is the
 * same race on the sponsorship lane, which waits the same way).
 */
export async function sendMined(rpc: Anvil['rpc'], tx: Record<string, string>, ms = 15_000): Promise<void> {
  const hash = await rpc<string>('eth_sendTransaction', [tx]);
  const end = Date.now() + ms;
  for (;;) {
    const receipt = await rpc<{ status: string } | null>('eth_getTransactionReceipt', [hash]);
    if (receipt) {
      if (receipt.status !== '0x1') throw new Error(`set-up transaction reverted: ${tx.to} ${(tx.data ?? '').slice(0, 10)}`);
      return;
    }
    if (Date.now() > end) throw new Error(`set-up transaction not mined in ${ms} ms: ${tx.to} ${(tx.data ?? '').slice(0, 10)}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

/** A local chain with Sepolia's id, a non-zero fee recipient and one block mined. `args`: further anvil flags. */
export async function startChain(chainId = SEPOLIA, args: readonly string[] = []): Promise<Chain> {
  const anvil = await startAnvil({ chainId, args });
  await anvil.rpc('anvil_setCoinbase', [COINBASE]);
  await anvil.rpc('evm_mine', []);
  const send = (from: string, to: string, input: string, value = 0n) => sendMined(anvil.rpc, { from, to, data: input, value: q(value), gas: q(3_000_000n) });
  const chain: Chain = {
    anvil,
    place: async (name, address) => {
      await anvil.rpc('anvil_setCode', [address, (ARTIFACTS.contracts[name] as { runtime: string }).runtime]);
    },
    send,
    call: (name, to, fn, args, from = USER, value = 0n) => send(from, to, data(name, fn, args), value),
    tx: async (to, input, value = 0n, opts = {}) => {
      const from = opts.from ?? USER;
      const nonce = BigInt(await anvil.rpc<string>('eth_getTransactionCount', [from, 'latest']));
      const block = await anvil.rpc<{ baseFeePerGas: string }>('eth_getBlockByNumber', ['latest', false]);
      const maxPriorityFeePerGas = 1_000_000_000n;
      const maxFeePerGas = 2n * BigInt(block.baseFeePerGas) + maxPriorityFeePerGas;
      const gasLimit = opts.gas ?? 500_000n;
      return {
        type: 'eip1559',
        chainId: BigInt(chainId),
        nonce,
        gasLimit,
        to: getAddress(to),
        value,
        data: input,
        selector: input.length >= 10 ? input.slice(0, 10) : null,
        call: null,
        maxFeeWei: gasLimit * maxFeePerGas,
        maxPriorityFeePerGas,
        maxFeePerGas,
        accessList: [],
      };
    },
    balance: async (address) => BigInt(await anvil.rpc<string>('eth_getBalance', [address, 'latest'])),
    tokenBalance: async (token, address) =>
      BigInt(await anvil.rpc<string>('eth_call', [{ to: token, data: data('PlainToken', 'balanceOf', [address]) }, 'latest'])),
    transports: () => {
      const plain = fetchTransport(anvil.url);
      const t = chainId === SEPOLIA ? withSlots(plain) : plain;
      return [
        { name: 'local-a', send: (b, s) => t.send(b, s) },
        { name: 'local-b', send: (b, s) => t.send(b, s) },
      ];
    },
    stop: () => anvil.stop(),
  };
  return chain;
}
