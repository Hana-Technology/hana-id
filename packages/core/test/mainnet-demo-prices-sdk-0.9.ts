// The `mainnetDemoPrices` port event's check, equivalent to a 0.9.0 SDK's (and 0.8.0's: the source is unchanged between
// sdk-v0.8.0 and `next` at daeaa6205): packages/core/src/mainnet-demo-prices.ts' parseMainnetDemoPrices with its four
// assets and bands, which protocol.ts runs with `nowMs` null. Frozen, so a test can show that what the vault sends the
// page is still a book that SDK takes (M3a, D1167): SOL and SUI join the vault's book, never the page's, until M4.
// Never edit it to match a change; a change that this check would refuse is a change for M4's SDK gate.

const ASSETS = Object.freeze(['ETH', 'XLM', 'USDC', 'EURC'] as const);
type Asset = (typeof ASSETS)[number];
const BOUNDS: Readonly<Record<Asset, { floorUsdMicros: bigint; ceilingUsdMicros: bigint }>> = {
  ETH: { floorUsdMicros: 1_000_000_000n, ceilingUsdMicros: 8_000_000_000n },
  XLM: { floorUsdMicros: 70_000n, ceilingUsdMicros: 1_000_000n },
  USDC: { floorUsdMicros: 950_000n, ceilingUsdMicros: 1_050_000n },
  EURC: { floorUsdMicros: 1_000_000n, ceilingUsdMicros: 1_350_000n },
};

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
const sameKeys = (v: Record<string, unknown>, keys: readonly string[]): boolean => {
  const present = Object.keys(v);
  return present.length === keys.length && keys.every((k) => Object.hasOwn(v, k));
};

/** Whether a 0.9.0 SDK keeps a `mainnetDemoPrices` event with this `data` (it drops the event otherwise). */
export function sdk090TakesMainnetDemoPrices(raw: unknown): boolean {
  if (!isRecord(raw) || !sameKeys(raw, ['atMs', 'assets']) || !isRecord(raw.assets) || !sameKeys(raw.assets, ASSETS)) return false;
  let live = 0;
  for (const asset of ASSETS) {
    const e = raw.assets[asset];
    if (!isRecord(e) || !sameKeys(e, ['usdMicros', 'source']) || typeof e.usdMicros !== 'string' || !/^[1-9]\d{0,15}$/u.test(e.usdMicros)) return false;
    const micros = BigInt(e.usdMicros);
    if (e.source === 'live') {
      if (!(micros >= BOUNDS[asset].floorUsdMicros && micros <= BOUNDS[asset].ceilingUsdMicros)) return false;
      live += 1;
    } else if (e.source !== 'fixed' || micros !== BOUNDS[asset].ceilingUsdMicros) return false;
  }
  const { atMs } = raw;
  if (live === 0) return atMs === null;
  return Number.isSafeInteger(atMs) && (atMs as number) > 0;
}
