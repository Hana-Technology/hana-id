// Test helper: rows awaiting the Tech Lead as the reviewed change would list them on KNOWN_TOKENS. A row counts as
// cleared only once it is off the awaiting list AND listed (mainnet-demo.ts rowCleared), so a test of "the Tech Lead
// has reviewed these" moves the rows here; taking them off the awaiting list alone is a deletion, and stays refused.
// Type-only imports, so a file mocking known-tokens.ts can use this inside its mock.
import type { KnownTokenEntry } from '../src/known-tokens.ts';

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
