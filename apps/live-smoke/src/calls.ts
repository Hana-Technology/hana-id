// The test calls: a fixed table, the only requests this page can make. Nothing here comes from the URL, the page or
// the runner: each button sends exactly the request its row builds for the signed-in wallet. Every request is signed
// only (eth_signTransaction, personal_sign), never broadcast, and each would be harmless if someone broadcast it: a
// 1 wei sent to the burn address, 0 sent to yourself, 1 wei wrapped into the chain's own WETH9, or a message.
//
// The runner (the live smoke test's Playwright project) clicks `[data-call="<id>"]` and reads the outcome from the same
// button's `data-result` (page.ts). The ids are part of that contract: renaming one breaks the runner.
import { LIVE_SMOKE_CHAIN_IDS } from './config.ts';

export { LIVE_SMOKE_CHAIN_IDS };

/**
 * The unknown call's gas limit, on both chains. A first `deposit()` writes a new storage slot, which Sepolia prices far
 * higher since its gas rules changed: 134 169 gas there, 45 246 on Base Sepolia (eth_estimateGas, 2026-12-22). More
 * than twice the larger one, so the test run can't fail for want of gas; at 1 gwei a window needs 0.0003 test ETH.
 */
export const DEPOSIT_GAS = 300_000;

/** `deposit()`'s selector on WETH9 (keccak-256 of `deposit()`, first 4 bytes). */
export const WETH9_DEPOSIT_SELECTOR = '0xd0e30db0';

/**
 * Where the plain send's 1 wei goes, on both chains: the well-known burn address, nobody's account and not one of
 * ours. Another address, not yourself: a send to yourself moves nothing, so it has no exact card and the window would
 * show the "nothing moved" estimate instead of checking the send in silence.
 */
export const PLAIN_SEND_TO = '0x000000000000000000000000000000000000dEaD';

/** The message personal_sign signs: proves nothing, moves nothing. */
export const TEST_MESSAGE = 'Journear Passport live smoke test (test networks): this signature proves nothing and moves nothing.';

export type CallKind = 'unknown-call' | 'plain-send' | 'self-send' | 'personal-sign';

export interface TestCall {
  /** The button's `data-call`: `unknown-call-<chain>`, `plain-send-<chain>`, `self-send-<chain>` or `personal-sign`. */
  id: string;
  kind: CallKind;
  /** The EVM chain the call is on; null for personal_sign (no chain, no provider call). */
  chainId: number | null;
  /** The button's text. */
  label: string;
}

type Hex = `0x${string}`;

/** EIP-1559 fields as eth_signTransaction takes them, fully filled, so the SDK makes no RPC call to fill them. */
export interface TestEvmTx {
  type: '0x2';
  chainId: Hex;
  nonce: '0x0';
  gas: Hex;
  maxFeePerGas: Hex;
  maxPriorityFeePerGas: Hex;
  to: string;
  value: '0x0' | '0x1';
  data: '0x' | typeof WETH9_DEPOSIT_SELECTOR;
}

export type CallRequest =
  | { method: 'wallet_switchEthereumChain'; params: [{ chainId: Hex }] }
  | { method: 'eth_signTransaction'; params: [TestEvmTx] }
  | { method: 'personal_sign'; params: [Hex, string] };

const CHAIN_NAMES: Readonly<Record<number, string>> = Object.freeze({ 84532: 'Base Sepolia', 11155111: 'Sepolia' });

const quantity = (n: number | bigint): Hex => `0x${n.toString(16)}`;

/** `0x` hex of the UTF-8 bytes (personal_sign's message parameter). */
export const utf8Hex = (text: string): Hex => `0x${[...new TextEncoder().encode(text)].map((b) => b.toString(16).padStart(2, '0')).join('')}`;

/**
 * Each chain's WETH9: the same addresses as @hana-id/core's harmless notes (`HARMLESS_NOTES`, the pinned contracts),
 * copied rather than imported because only the approval window may import the preview module (core's transport test).
 * test/calls.test.ts reads harmless-notes.ts and fails if they differ.
 */
export const WETH9: Readonly<Record<number, string>> = Object.freeze({
  84532: '0x4200000000000000000000000000000000000006',
  11155111: '0xfff9976782d46cc05630d1f6ebab18b2324d6b14',
});

/** The chain's WETH9; throws for a chain without one. */
export function weth9On(chainId: number): string {
  const a = Object.hasOwn(WETH9, chainId) ? WETH9[chainId] : undefined;
  if (!a) throw new Error(`no pinned WETH9 on chain ${chainId}`);
  return a;
}

/** The table: per chain the unknown call, the plain send and the send to yourself, then one personal_sign. */
export function testCalls(chainIds: readonly number[] = LIVE_SMOKE_CHAIN_IDS): TestCall[] {
  const calls: TestCall[] = [];
  for (const id of chainIds) {
    const name = CHAIN_NAMES[id];
    if (!name) throw new Error(`chain ${id} is not a live smoke chain`);
    calls.push({ id: `unknown-call-${id}`, kind: 'unknown-call', chainId: id, label: `Unknown call on ${name} (1 wei into WETH9)` });
    calls.push({ id: `plain-send-${id}`, kind: 'plain-send', chainId: id, label: `Plain send on ${name} (1 wei to the burn address)` });
    calls.push({ id: `self-send-${id}`, kind: 'self-send', chainId: id, label: `Send to yourself on ${name} (0, as the demo's test send)` });
  }
  calls.push({ id: 'personal-sign', kind: 'personal-sign', chainId: null, label: 'Sign a message' });
  return calls;
}

const isAddress = (a: string): boolean => /^0x[0-9a-fA-F]{40}$/u.test(a);

/**
 * The requests one click sends, in order, for the wallet `self`: a chain switch then the transaction, or the message.
 * Fees as the demo's test send: 1 gwei max, 0.1 gwei tip, nonce 0.
 */
export function callRequests(call: TestCall, self: string): CallRequest[] {
  if (!isAddress(self)) throw new Error('self must be a 0x address');
  if (call.kind === 'personal-sign') return [{ method: 'personal_sign', params: [utf8Hex(TEST_MESSAGE), self] }];
  if (call.chainId === null) throw new Error(`${call.id} needs a chain`);
  const chainId = quantity(call.chainId);
  const fees = { type: '0x2', chainId, nonce: '0x0', maxFeePerGas: quantity(1_000_000_000), maxPriorityFeePerGas: quantity(100_000_000) } as const;
  const tx: TestEvmTx =
    call.kind === 'unknown-call'
      ? { ...fees, gas: quantity(DEPOSIT_GAS), to: weth9On(call.chainId), value: '0x1', data: WETH9_DEPOSIT_SELECTOR }
      : call.kind === 'plain-send'
        ? // 1 wei to another address: a coin send with a value has an exact card, so the preview checks it in silence.
          { ...fees, gas: quantity(21_000), to: PLAIN_SEND_TO, value: '0x1', data: '0x' }
        : // 0 to yourself, the demo's test send: nothing moves, so there's no exact card and the window shows the
          // "nothing moved" estimate.
          { ...fees, gas: quantity(21_000), to: self, value: '0x0', data: '0x' };
  return [
    { method: 'wallet_switchEthereumChain', params: [{ chainId }] },
    { method: 'eth_signTransaction', params: [tx] },
  ];
}
