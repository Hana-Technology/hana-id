// The EVM transaction preview's types: what a source is asked and what it answers. A source tries the user's
// unsigned transaction out on a copy of the network (`eth_simulateV1`, nothing is sent) and reports how the user's
// coin and token balances would change. Its answer is an ESTIMATE: it never enters the exact "What changes" rows
// (`SummaryMovement`, read from the signed bytes), and the window's own warnings never depend on it.
//
// Workspace only (decision D976): it is not in the root entry and not in the published build (`tsconfig.build.json`
// excludes it). Its one caller is the approval window (phase 2, packages/web src/auth/preview/), switched off by default.
import type { DecodedEvmTx } from '../decode/evm.ts';

/** What a source is asked to try out. */
export interface PreviewRequest {
  /** The chain the request is for (the decoded request's chain). */
  readonly chainId: number;
  /** The user's address (the account that will sign), `0x` + 40 hex. */
  readonly from: string;
  /** Exactly what will be signed: to, value, data, gas limit, nonce and fees. */
  readonly tx: DecodedEvmTx;
}

/** An asset whose balance the run read before and after the user's call. */
export type PreviewAsset = { readonly kind: 'native' } | { readonly kind: 'erc20'; readonly token: string };

/**
 * One balance, read twice in one simulated block: just before the user's call and just after it. Exact numbers in
 * smallest units; for the native coin `before` and `after` include the network fee the run charged.
 */
export interface AssetDelta {
  readonly asset: PreviewAsset;
  readonly before: bigint;
  readonly after: bigint;
}

/**
 * A permission over the user's assets that the run's logs named (D976 phase 3), read from the contract's own state
 * just before and just after the user's call, as balances are: the log only says which one to read (its token, spender
 * or operator), never the amount. Addresses are EIP-55 checksummed.
 *
 *   - `erc20_allowance`: the token's `allowance(user, spender)`, from an ERC-20 `Approval(user, spender, …)` log;
 *   - `permit2_allowance`: Permit2's `allowance(user, token, spender)` (an amount up to 2^160 - 1 and the time it runs
 *     out, in seconds), from Permit2's own `Approval` or `Permit` log naming the user as owner;
 *   - `operator`: the collection's `isApprovedForAll(user, operator)` (every item the user holds there), from an
 *     `ApprovalForAll(user, operator, …)` log.
 */
export type PermissionChange =
  | { readonly kind: 'erc20_allowance'; readonly token: string; readonly spender: string; readonly before: bigint; readonly after: bigint }
  | {
      readonly kind: 'permit2_allowance';
      readonly token: string;
      readonly spender: string;
      readonly before: Permit2Allowance;
      readonly after: Permit2Allowance;
    }
  | { readonly kind: 'operator'; readonly collection: string; readonly operator: string; readonly before: boolean; readonly after: boolean }
  /**
   * D976 phase 4: one ERC-721 item's `getApproved(id)`, from an `Approval(user, approved, id)` log (4 topics). The
   * approved address (EIP-55), or null for nobody (the zero address; or a read that failed where the item's own logs
   * explain it: before a mint, after a burn).
   */
  | { readonly kind: 'item_approval'; readonly collection: string; readonly id: bigint; readonly before: string | null; readonly after: string | null };

/**
 * D976 phase 4: one collectible item the run's logs named, read from its collection's own state just before and just
 * after the user's call (the log only says which item to read, never who owns it or how many):
 *   - `erc721`: `ownerOf(id)`, EIP-55, or null for no owner (the zero address answered; or a read that failed where the
 *     item's own logs explain it: before, when its first log is a mint; after, when its last is a burn). `mineBefore` and
 *     `mineAfter`: whether that owner is the user;
 *   - `erc1155`: the user's `balanceOf(user, id)`.
 * Nothing a collection says about itself is ever read: no name, symbol, picture or link (decision D1 of D1076).
 */
export type ItemChange =
  | {
      readonly kind: 'erc721';
      readonly collection: string;
      readonly id: bigint;
      readonly before: string | null;
      readonly after: string | null;
      readonly mineBefore: boolean;
      readonly mineAfter: boolean;
    }
  | { readonly kind: 'erc1155'; readonly collection: string; readonly id: bigint; readonly before: bigint; readonly after: bigint };

/**
 * D976 phase 4: an ERC-721 collection's own count of the user's items (`balanceOf(user)`), when the items the run read
 * account for its change exactly (owned after minus owned before): compared between providers, never shown (its item
 * rows say it). A count they don't account for stays a balance (`AssetDelta`), shown, and the run is partial.
 */
export interface CountChange {
  /** EIP-55. */
  readonly collection: string;
  readonly before: bigint;
  readonly after: bigint;
}

/** One Permit2 allowance: how much (at most 2^160 - 1) and until when (seconds since 1970; Permit2 refuses after it). */
export interface Permit2Allowance {
  readonly amount: bigint;
  readonly expiration: bigint;
}

/** Why a run gave nothing to show. Each one shows the same quiet "unavailable" line. */
export type PreviewUnavailableWhy =
  /** The caller's signal was aborted (the window's time limit). */
  | 'timeout'
  /** A provider couldn't be reached, answered with an HTTP error, or its answer was too large. */
  | 'network'
  /** A provider doesn't support the call or its parameters, or the request isn't one the preview covers. */
  | 'unsupported'
  /** A provider refused the call (rate limit, its own limits, any other JSON-RPC error). */
  | 'refused'
  /**
   * A provider's answer broke the rules (shape, ids, sizes, overrides not applied, inconsistent rounds; nominations
   * past a cap that only one provider makes).
   */
  | 'malformed'
  /** The chain isn't covered, or a provider simulated another chain. */
  | 'chain'
  /**
   * The two providers' latest blocks were too far apart to compare, or they report different blocks at the same
   * height (a reorganisation, or one lagging): one provider alone can always cause this, so it is quiet, not "disagree".
   */
  | 'stale';

/** Why the transaction would fail. */
export type PreviewFailWhy = 'revert' | 'out_of_gas' | 'insufficient_funds';

/** Who stopped a run that gave no result, when it was the transaction itself (see `PreviewRun`'s `unavailable`). */
export type PreviewUnavailableCause = 'transaction';

/** What a source answers. */
export type PreviewRun =
  /**
   * The run succeeded: every balance read (the coin, every token on Journear's list for the chain, every token the
   * run's logs nominated), every permission and collectible item its logs named (read from state), its gas and the fee
   * it charged.
   */
  | {
      readonly kind: 'ok';
      readonly baseBlock: bigint;
      readonly gasUsed: bigint;
      readonly feePaidWei: bigint;
      readonly deltas: readonly AssetDelta[];
      /** Every permission the logs named and the run could read (phase 3), changed or not. */
      readonly permissions: readonly PermissionChange[];
      /** Every collectible item the logs named and the run could read (phase 4), changed or not. */
      readonly items: readonly ItemChange[];
      /** The collections' counts the items account for (phase 4): not shown. */
      readonly counts: readonly CountChange[];
    }
  /**
   * The run succeeded, but its logs show a change the engine doesn't measure (a collectible it couldn't read or whose
   * collection's view disagrees with its own log, a permission likewise, any other log naming the user, or such a log
   * it can't attribute):
   * the balances and permissions are read as for `ok`, and they are NOT the whole story. Never "nothing found".
   */
  | {
      readonly kind: 'partial';
      readonly baseBlock: bigint;
      readonly gasUsed: bigint;
      readonly feePaidWei: bigint;
      readonly deltas: readonly AssetDelta[];
      readonly permissions: readonly PermissionChange[];
      readonly items: readonly ItemChange[];
      readonly counts: readonly CountChange[];
    }
  /** The run touched more tokens, permissions or collectible items than the preview reads: nothing is listed. */
  | { readonly kind: 'too_many'; readonly baseBlock: bigint }
  /** The transaction would fail if sent now. `reason`: the contract's own words, when they decode as plain text. */
  | { readonly kind: 'reverted'; readonly baseBlock: bigint; readonly why: PreviewFailWhy; readonly reason?: string }
  /**
   * No result. `cause: 'transaction'` only when the transaction itself stopped the run (an app or a contract can
   * force "no result" this way; a provider's own fault never sets it): its gas limit above the
   * chain's per-transaction limit (MAX_TX_GAS), or too close to the block's to leave room for the reads; a token its
   * logs say moved the user's tokens whose balance can't be read; an ERC-1155 log naming the user out of its standard
   * shape (those two only when both providers saw it); an answer to a test run too large from either provider (one is
   * enough: a call padding its logs could otherwise put one answer just over the cap and one just under); both
   * providers failing the test run itself.
   */
  | { readonly kind: 'unavailable'; readonly why: PreviewUnavailableWhy; readonly cause?: PreviewUnavailableCause }
  /** The two providers' answers for the same base block differed. */
  | { readonly kind: 'disagree' };

/** The one swap point: today two public providers (`previewSource`); later a server or a vendor. */
export interface PreviewSource {
  /** For tests and diagnostics only, never shown. */
  readonly name: string;
  /** Never rejects: every failure is a `PreviewRun` of kind `unavailable`. */
  run(req: PreviewRequest, signal: AbortSignal): Promise<PreviewRun>;
}

/** One JSON-RPC endpoint. `send` posts one request body and resolves to the answer's text, or rejects. */
export interface PreviewTransport {
  /** The endpoint's origin, for diagnostics and to tell two endpoints apart. */
  readonly name: string;
  send(body: string, signal: AbortSignal): Promise<string>;
}
