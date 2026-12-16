// The harmless notes (D1101, the Tech Lead's choice B of 2026-12-16): a log naming the user that a few exact, pinned
// contracts write on an honest plain coin send, which would otherwise make the run partial and the double-check's
// window amber. Only a wrapped coin's `Deposit(address indexed dst, uint256 wad)` today: a coin sent to WETH9 with no
// data is a deposit, and WETH9 logs it. Strict, as the Tech Lead asked: the contract's exact address on the chain, its
// runtime code's keccak-256 pinned here (the provider probe checks both endpoints serve exactly that code, as for
// Permit2: docs/operations.md "Harmless notes"), the event's exact signature and shape, and the note counts only when
// the contract's own balance read for the user rose by exactly the logged amounts (measure.ts). Anything else (the
// same event from any other contract, another event, another shape, a balance that disagrees) still makes the run
// partial. Never the app's word: nothing here comes from the request.
//
// Not covered, and why: a Safe's `SafeReceived(address indexed sender, uint256 value)`. It is logged by the receiving
// Safe's own proxy, at any address, running whatever singleton its storage names, so there is no exact contract to
// pin without reading the proxy's code and its singleton at run time (the engine reads no code). Sends to a Safe keep
// the amber line.

/** keccak-256 of `Deposit(address,uint256)`, WETH9's event. */
export const DEPOSIT_TOPIC = '0xe1fffcc4923d04b559f4d29a8bfc6cda04eb5b0d3c460751c2402c5c5cc9109c';

export interface HarmlessNote {
  /** What it is, for the probe's line and the docs. */
  readonly name: string;
  /** Lowercase. */
  readonly address: string;
  /** keccak-256 of its runtime code (`eth_getCode`'s bytes), lowercase `0x` + 64 hex. */
  readonly codeHash: string;
  /** The one event of it that counts: today always DEPOSIT_TOPIC. */
  readonly topic: string;
}

/**
 * Per chain (test networks only), the pinned contracts. Read on 2026-12-16 from two public providers per chain (both
 * equal), each code containing the Deposit topic itself (no proxy); to be re-derived by a second person before it
 * merges (docs/operations.md "Harmless notes").
 */
export const HARMLESS_NOTES: Readonly<Record<number, readonly HarmlessNote[]>> = Object.freeze({
  // Sepolia: WETH9 (Uniswap's deployments page lists it as Sepolia's WETH).
  11155111: Object.freeze([Object.freeze({ name: 'WETH9', address: '0xfff9976782d46cc05630d1f6ebab18b2324d6b14', codeHash: '0xc864e10689f2da18833652a3b075d43106e87f0f90d95ee64f6f0b33bc026083', topic: DEPOSIT_TOPIC })]),
  // Base Sepolia: the OP Stack's WETH9 predeploy.
  84532: Object.freeze([Object.freeze({ name: 'WETH9', address: '0x4200000000000000000000000000000000000006', codeHash: '0x83f731a17e6c0cdd04bc6f60b15d3e789e215b71403087b84b48650a1e5cbb21', topic: DEPOSIT_TOPIC })]),
});

/** The chain's pinned notes (none for a chain not listed). */
export const harmlessNotesOn = (chainId: number, table: Readonly<Record<number, readonly HarmlessNote[]>> = HARMLESS_NOTES): readonly HarmlessNote[] => (Object.hasOwn(table, chainId) ? (table[chainId] as readonly HarmlessNote[]) : []);
