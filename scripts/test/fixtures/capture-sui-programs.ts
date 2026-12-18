// Records the upgrade watch's Sui fixture (piece M5c), by hand and once: `pnpm exec tsx test/fixtures/capture-sui-programs.ts`
// from scripts/. Read-only: GetServiceInfo and GetObject on Sui mainnet's two recorded providers (Mysten and Suiscan),
// for each Sodax object the record watches and the previous package version (9) the diff tool's test compares with,
// and ListDynamicFields (every page) for each shared object whose dynamic fields the record lists. With
// `--dynamic-fields-only` it records the listings alone and keeps every other recorded answer as it is.
// Every request carries the probes' one generic client name (lib/probe-fetch.ts). Public chain data only: no key, no
// account of ours. Writes sui-programs.json beside this file: each request and the answer's message bytes (base64),
// per provider. The tests replay it; they never ask the network.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { grpcWebTransport } from '@hana-id/core/sui-preview';
import { probeFetch } from '../../lib/probe-fetch.ts';
import { REVIEWED_PROGRAM_RECORD } from '../../lib/reviewed-programs-record.ts';
import { SUI_DYNAMIC_FIELD_MAX_PAGES, SUI_DYNAMIC_FIELD_PAGE_SIZE, SUI_GET_OBJECT, SUI_LIST_DYNAMIC_FIELDS, SUI_SERVICE_INFO, parseSuiDynamicFieldsPage, suiCall, suiDynamicFieldsRequest, suiObjectRequest, SUI_OBJECT_MASK, SUI_PACKAGE_MASK } from '../../lib/sui-program-read.ts';

/** Sodax's asset manager package, version 9 (sodax-sui-deposits.json's `packages.v9`). */
const SODAX_SUI_PACKAGE_V9 = '0xe5f0bfc0dcb121b5130e05f6739b4d82431580ae8b0302640a022be0de771845';

const net = REVIEWED_PROGRAM_RECORD.networks.sui;
const asked: { id: string; mask: readonly string[] }[] = [{ id: SODAX_SUI_PACKAGE_V9, mask: SUI_PACKAGE_MASK }];
for (const p of REVIEWED_PROGRAM_RECORD.programs) {
  if (p.kind === 'sui-package') asked.push({ id: p.package, mask: SUI_PACKAGE_MASK });
  if (p.kind === 'sui-upgrade-cap') asked.push({ id: p.cap, mask: SUI_OBJECT_MASK });
  if (p.kind === 'sui-object') asked.push({ id: p.object, mask: SUI_OBJECT_MASK });
}
const listed = REVIEWED_PROGRAM_RECORD.programs.flatMap((p) => (p.kind === 'sui-object' && p.dynamicFields !== undefined ? [p.object] : []));
const listingsOnly = process.argv.includes('--dynamic-fields-only');
const file = join(import.meta.dirname, 'sui-programs.json');
type Call = { origin: string; method: string; request: string; answer: string };
const calls: Call[] = listingsOnly ? (JSON.parse(readFileSync(file, 'utf8')) as { calls: Call[] }).calls.filter((c) => c.method !== SUI_LIST_DYNAMIC_FIELDS) : [];
const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64');
for (const p of net.providers) {
  const t = grpcWebTransport(p.url, probeFetch(fetch), 1 << 20);
  const one = async (method: string, request: Uint8Array) => {
    const answer = await suiCall(t, method, request, 10_000);
    calls.push({ origin: new URL(p.url).origin, method, request: b64(request), answer: b64(answer) });
    return answer;
  };
  if (!listingsOnly) {
    await one(SUI_SERVICE_INFO, new Uint8Array(0));
    for (const a of asked) await one(SUI_GET_OBJECT, suiObjectRequest(a.id, a.mask));
  }
  // Each page as the check asks it (its page size, each next token), so the replay answers the check's own requests.
  for (const parent of listed) {
    let token: Uint8Array | undefined;
    let whole = false;
    for (let page = 0; page < SUI_DYNAMIC_FIELD_MAX_PAGES; page++) {
      const next = parseSuiDynamicFieldsPage(await one(SUI_LIST_DYNAMIC_FIELDS, suiDynamicFieldsRequest(parent, SUI_DYNAMIC_FIELD_PAGE_SIZE, token)), parent).nextPageToken;
      if (next === null) {
        whole = true;
        break;
      }
      token = next;
    }
    // The check fails past the page limit: a recording cut there would only replay a listing the check refuses.
    if (!whole) throw new Error(`${parent} on ${p.url}: more than ${SUI_DYNAMIC_FIELD_MAX_PAGES} pages of dynamic fields; nothing written`);
  }
}
const recordedAt = listingsOnly ? (JSON.parse(readFileSync(file, 'utf8')) as { recordedAt: string }).recordedAt : new Date().toISOString();
writeFileSync(file, `${JSON.stringify({ recordedAt, ...(listingsOnly ? { dynamicFieldsRecordedAt: new Date().toISOString() } : {}), calls }, null, 1)}\n`);
console.log(`recorded ${calls.length} calls`);
