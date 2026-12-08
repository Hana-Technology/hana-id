// Unconfirmed addresses: a wallet's addresses before its key has confirmed them, for an app that asked for them
// (`createHana({ unconfirmedAddresses: 'read-only' })`) and that Journear switched on.
//
// Each address is an object, never a string, so it can't be passed where an address is expected by mistake. Turned
// into text (a template, String(), a log line, JSON) it gives only the shortened form; the full address is reached
// only through `readOnlyAddress`, which is for reading balances and nothing else.
import { type EarlyChain, EARLY_CHAINS, type UnconfirmedPortAddresses, isCanonicalAddress, shortWalletAddress } from '@hana-id/core';

/** What an `UnconfirmedAddress` turns into as JSON: no full address. */
export interface UnconfirmedAddressJson {
  chain: EarlyChain;
  status: 'unconfirmed';
  display: string;
}

/**
 * One address of a wallet whose key has not confirmed it yet. Frozen.
 *
 * - `display`: the shortened form (`0x3623…fE72`), the same as Journear's sign-in window shows. Show this one, with a
 *   "still loading" mark, and nothing to copy.
 * - `readOnlyAddress`: the whole address, for read-only use such as fetching a balance. Never show it as a deposit
 *   address, never let users copy it, never send funds to it or sign with it until `unconfirmedAddressesEnd` says
 *   `confirmed`; then use the addresses of `login()` and `accountsChanged` instead.
 * - `toString()`, `toJSON()` and template strings give `display` only.
 */
export interface UnconfirmedAddress {
  readonly chain: EarlyChain;
  readonly status: 'unconfirmed';
  readonly display: string;
  readonly readOnlyAddress: string;
  toString(): string;
  toJSON(): UnconfirmedAddressJson;
}

/** The chains whose addresses arrived early (one, two or three). Frozen. */
export type UnconfirmedAddresses = Readonly<{ stellar?: UnconfirmedAddress; evm?: UnconfirmedAddress; near?: UnconfirmedAddress }>;

/** `unconfirmedAddresses`: a sign-in's early addresses; `attempt` names that sign-in (its end event has the same). */
export interface UnconfirmedAddressesEvent {
  readonly attempt: string;
  readonly addresses: UnconfirmedAddresses;
}

/**
 * `unconfirmedAddressesEnd`: what became of them, exactly once for each `unconfirmedAddresses`, before `login()`
 * settles. `confirmed`: the key gave the same addresses (switch to `login()`'s and `accountsChanged`'s). `discard`:
 * anything else; drop them and show the plain wait or the error.
 */
export interface UnconfirmedAddressesEndEvent {
  readonly attempt: string;
  readonly outcome: 'confirmed' | 'discard';
}

/**
 * The object behind an `UnconfirmedAddress`. The full address lives in a private field and is read through a getter on
 * the prototype, so it isn't an own property: spreading the object, `Object.keys`, `structuredClone` and
 * `postMessage` carry only `chain`, `status` and `display`.
 */
class Unconfirmed implements UnconfirmedAddress {
  readonly chain: EarlyChain;
  readonly status = 'unconfirmed' as const;
  readonly display: string;
  readonly #address: string;

  constructor(chain: EarlyChain, address: string) {
    this.chain = chain;
    this.display = shortWalletAddress(chain, address);
    this.#address = address;
    Object.freeze(this);
  }

  get readOnlyAddress(): string {
    return this.#address;
  }

  toString(): string {
    return this.display;
  }

  toJSON(): UnconfirmedAddressJson {
    return { chain: this.chain, status: this.status, display: this.display };
  }

  [Symbol.toPrimitive](): string {
    return this.display;
  }
}
Object.freeze(Unconfirmed.prototype);
Object.freeze(Unconfirmed);

/** The page's objects for the port's addresses (already checked by the port's validator); null if one doesn't hold. */
export function unconfirmedAddresses(port: UnconfirmedPortAddresses): UnconfirmedAddresses | null {
  const out: { stellar?: UnconfirmedAddress; evm?: UnconfirmedAddress; near?: UnconfirmedAddress } = {};
  for (const chain of EARLY_CHAINS) {
    const a = port[chain];
    if (a === undefined) continue;
    if (!isCanonicalAddress(chain, a)) return null;
    out[chain] = new Unconfirmed(chain, a);
  }
  return Object.keys(out).length === 0 ? null : Object.freeze(out);
}
