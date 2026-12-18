// Records the upgrade watch's Sui fixture (piece M5c), by hand and once: `pnpm exec tsx test/fixtures/capture-sui-programs.ts`
// from scripts/. Read-only: GetServiceInfo and GetObject on Sui mainnet's two recorded providers (Mysten and Suiscan),
// for each Sodax object the record watches and the previous package version (9) the diff tool's test compares with.
// Every request carries the probes' one generic client name (lib/probe-fetch.ts). Public chain data only: no key, no
// account of ours. Writes sui-programs.json beside this file: each request and the answer's message bytes (base64),
// per provider. The tests replay it; they never ask the network.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { grpcWebTransport } from '@hana-id/core/sui-preview';
import { probeFetch } from '../../lib/probe-fetch.ts';
import { REVIEWED_PROGRAM_RECORD } from '../../lib/reviewed-programs-record.ts';
import { SUI_GET_OBJECT, SUI_SERVICE_INFO, suiCall, suiObjectRequest, SUI_OBJECT_MASK, SUI_PACKAGE_MASK } from '../../lib/sui-program-read.ts';

/** Sodax's asset manager package, version 9 (sodax-sui-deposits.json's `packages.v9`). */
const SODAX_SUI_PACKAGE_V9 = '0xe5f0bfc0dcb121b5130e05f6739b4d82431580ae8b0302640a022be0de771845';

const net = REVIEWED_PROGRAM_RECORD.networks.sui;
const asked: { id: string; mask: readonly string[] }[] = [{ id: SODAX_SUI_PACKAGE_V9, mask: SUI_PACKAGE_MASK }];
for (const p of REVIEWED_PROGRAM_RECORD.programs) {
  if (p.kind === 'sui-package') asked.push({ id: p.package, mask: SUI_PACKAGE_MASK });
  if (p.kind === 'sui-upgrade-cap') asked.push({ id: p.cap, mask: SUI_OBJECT_MASK });
  if (p.kind === 'sui-object') asked.push({ id: p.object, mask: SUI_OBJECT_MASK });
}
const calls: { origin: string; method: string; request: string; answer: string }[] = [];
const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64');
for (const p of net.providers) {
  const t = grpcWebTransport(p.url, probeFetch(fetch), 1 << 20);
  const one = async (method: string, request: Uint8Array) => calls.push({ origin: new URL(p.url).origin, method, request: b64(request), answer: b64(await suiCall(t, method, request, 10_000)) });
  await one(SUI_SERVICE_INFO, new Uint8Array(0));
  for (const a of asked) await one(SUI_GET_OBJECT, suiObjectRequest(a.id, a.mask));
}
writeFileSync(join(import.meta.dirname, 'sui-programs.json'), `${JSON.stringify({ recordedAt: new Date().toISOString(), calls }, null, 1)}\n`);
console.log(`recorded ${calls.length} calls`);
