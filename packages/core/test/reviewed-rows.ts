// Test helper: rows awaiting the Tech Lead as the reviewed change would list them on KNOWN_TOKENS. A row counts as
// cleared only once it is off the awaiting list AND listed (mainnet-demo.ts rowCleared), so a test of "the Tech Lead
// has reviewed these" moves the rows here; taking them off the awaiting list alone is a deletion, and stays refused.
// Type-only imports, so a file mocking known-tokens.ts can use this inside its mock.
import type { KnownTokenEntry, KnownTokenList, TokenNetwork } from '../src/known-tokens.ts';

/** `rows` (awaiting rows, by address) as KNOWN_TOKENS lists them: each the same row without `owed`. */
export function asListed(rows: Readonly<Record<string, unknown>> | undefined): Record<string, KnownTokenEntry> {
  return Object.fromEntries(
    Object.entries(rows ?? {}).map(([address, r]) => {
      const { owed: _owed, ...row } = r as KnownTokenEntry & { readonly owed?: string };
      return [address, row];
    }),
  );
}

/**
 * KNOWN_TOKENS' EVM rows (`listed`) with the awaiting rows `moved` added, by chain: each `moved` row as asListed makes
 * it (rows `listed` already has on that chain stay).
 */
export function withListed(
  listed: Readonly<Record<number, Readonly<Record<string, KnownTokenEntry>>>>,
  moved: Readonly<Record<number, Readonly<Record<string, unknown>>>>,
): Record<number, Record<string, KnownTokenEntry>> {
  const out: Record<number, Record<string, KnownTokenEntry>> = Object.fromEntries(Object.entries(listed).map(([id, rows]) => [Number(id), { ...rows }]));
  for (const [id, rows] of Object.entries(moved)) out[Number(id)] = { ...(out[Number(id)] ?? {}), ...asListed(rows) };
  return out;
}

/**
 * The rows the Tech Lead checked on 2026-12-22 and moved onto KNOWN_TOKENS, by chain: Sonic's four (wS, USDC, USDT,
 * WETH) and Base's and Arbitrum's USDT. For the tests of what a row still awaiting the Tech Lead refuses (withRowsAwaiting).
 */
export const SIGNED_OFF_ROWS: Readonly<Record<number, readonly string[]>> = Object.freeze({
  146: Object.freeze(['0x039e2fB66102314Ce7b64Ce5Ce3E5183bc94aD38', '0x29219dd400f2Bf60E5a23d13Be72B486D4038894', '0x6047828dc181963ba44974801FF68e538dA5eaF9', '0x50c42dEAcD8Fc9773493ED674b675bE577f2634b']),
  8453: Object.freeze(['0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2']),
  42161: Object.freeze(['0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9']),
});

/**
 * The two lists with `rows` (by chain, addresses as KNOWN_TOKENS keys them) still awaiting the Tech Lead: each taken off
 * `listed` (KNOWN_TOKENS' EVM rows) and put on `awaiting` with an `owed`, as before the check that listed them. A test
 * of the held rule uses this instead of whatever the lists hold today. Throws on a row `listed` doesn't have.
 */
export function withRowsAwaiting(
  listed: Readonly<Record<number, Readonly<Record<string, KnownTokenEntry>>>>,
  rows: Readonly<Record<number, readonly string[]>> = SIGNED_OFF_ROWS,
): { awaiting: Record<number, Record<string, KnownTokenEntry & { readonly owed: string }>>; listed: Record<number, Record<string, KnownTokenEntry>> } {
  const out: Record<number, Record<string, KnownTokenEntry>> = Object.fromEntries(Object.entries(listed).map(([id, r]) => [Number(id), { ...r }]));
  const awaiting: Record<number, Record<string, KnownTokenEntry & { readonly owed: string }>> = {};
  for (const [id, addresses] of Object.entries(rows)) {
    for (const a of addresses) {
      const row = out[Number(id)]?.[a];
      if (row === undefined) throw new Error(`withRowsAwaiting: ${id} ${a} is not listed`);
      delete out[Number(id)]![a];
      awaiting[Number(id)] = { ...(awaiting[Number(id)] ?? {}), [a]: { ...row, owed: 'the Tech Lead’s check (test)' } };
    }
  }
  return { awaiting, listed: out };
}

/**
 * For a test file's `vi.mock('../src/known-tokens.ts', …)`: the module with `rows` awaiting the Tech Lead again
 * (withRowsAwaiting), so the file tests what a held row refuses whatever the lists hold today. Its knownToken reads the
 * held list by default too, so the window doesn't name a held token either.
 */
export function heldKnownTokens<M extends { readonly KNOWN_TOKENS: KnownTokenList; readonly knownToken: (net: TokenNetwork, id: string, list?: KnownTokenList) => KnownTokenEntry | null }>(
  original: M,
  rows: Readonly<Record<number, readonly string[]>> = SIGNED_OFF_ROWS,
): M {
  const held = withRowsAwaiting(original.KNOWN_TOKENS.evm, rows);
  const list: KnownTokenList = { ...original.KNOWN_TOKENS, evm: held.listed };
  const knownToken = (net: TokenNetwork, id: string, l: KnownTokenList = list): KnownTokenEntry | null => original.knownToken(net, id, l);
  return { ...original, KNOWN_TOKENS: list, KNOWN_TOKENS_AWAITING_TECH_LEAD: { evm: held.awaiting }, knownToken };
}
