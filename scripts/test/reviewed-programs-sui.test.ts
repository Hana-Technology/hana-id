// The upgrade watch on Sui (piece M5c), against the recorded mainnet answers (fixtures/sui-programs.json, replayed:
// never the network). The record passes as recorded; everything hostile fails closed, naming the program and the
// provider: a new package version, the UpgradeCap changed, a provider disagreeing, a malformed answer, a replayed old
// answer. A missing or unreadable answer is never "unchanged". Plus the record's own Sui rules, offline.
import { describe, expect, it } from 'vitest';
import { REVIEWED_PROGRAMS, SODAX_NETWORKS, type SodaxSuiNetwork } from '@hana-id/core/decode';
import { GrpcStatusError, grpcWebTransport, lenField, varintField } from '@hana-id/core/sui-preview';
import { PROGRAM_RETRY_PAUSE_MS, ProviderDownError, checkSuiPrograms, readingsOn, recordNetworkProblems, suiRecordProblems } from '../lib/reviewed-programs-check.ts';
import { REVIEWED_PROGRAM_RECORD, type ReviewedProgramRecord, type SuiDynamicFieldRecord, type SuiMultisigRecord, type SuiObjectRecord, type SuiPackageRecord, type SuiUpgradeCapRecord } from '../lib/reviewed-programs-record.ts';
import {
  SUI_DYNAMIC_FIELD_MAX_PAGES,
  SUI_DYNAMIC_FIELD_PAGE_SIZE,
  SUI_GET_OBJECT,
  SUI_LIST_DYNAMIC_FIELDS,
  SUI_SERVICE_INFO,
  type SuiDynamicFieldRead,
  type SuiObjectRead,
  SuiReadError,
  parseSuiDynamicFieldsPage,
  parseSuiHead,
  parseSuiObject,
  suiDynamicFieldId,
  suiJsonValue,
  suiMultisigAddress,
  suiStringKey,
} from '../lib/sui-program-read.ts';
import { untrusted } from './untrusted-record.ts';
import { SUI_FIXTURE, type SuiTweak, askedOf, grpcWebResponse, encodeDynamicFieldsPage, encodeHead, encodeJson, encodeObject, listingAskedOf, recordedHead, recordedListing, recordedObject, suiReplay } from './sui-programs-fixture.ts';

// With no program trusted (untrusted-record.ts): every difference below fails, as a record of anyone but Sodax would.
const R = untrusted(REVIEWED_PROGRAM_RECORD);
const [MYSTEN, SUISCAN] = R.networks.sui.providers.map((p) => new URL(p.url).origin) as [string, string];
const HOST = (o: string) => new URL(o).host;
const NOW_S = recordedHead(MYSTEN).timestampS + 30;
const NOW = () => new Date(NOW_S * 1000);
const sui = R.programs.filter((p): p is Extract<(typeof R.programs)[number], { kind: `sui-${string}` }> => p.kind.startsWith('sui-'));
const PKG = sui.find((p): p is SuiPackageRecord => p.kind === 'sui-package')!;
const CAP = sui.find((p): p is SuiUpgradeCapRecord => p.kind === 'sui-upgrade-cap')!;
const CONFIG = sui.find((p): p is SuiObjectRecord => p.id === 'sodax-sui-asset-manager-config')!;
const STATE = sui.find((p): p is SuiObjectRecord => p.id === 'sodax-sui-connection-state')!;
const ADMIN = sui.find((p): p is SuiObjectRecord => p.id === 'sodax-sui-asset-manager-admin-cap')!;
const CONN_ADMIN = sui.find((p): p is SuiObjectRecord => p.id === 'sodax-sui-connection-admin-cap')!;
const EXECUTOR = sui.find((p): p is SuiObjectRecord => p.id === 'sodax-sui-asset-manager-executor')!;
const SUI_LIMIT = sui.find((p): p is SuiObjectRecord => p.id === 'sodax-sui-rate-limit-sui')!;
const RATE_STATE = sui.find((p): p is SuiObjectRecord => p.id === 'sodax-sui-rate-limits-state')!;
const MULTISIG = sui.find((p): p is SuiMultisigRecord => p.kind === 'sui-multisig')!;
const ROW = SODAX_NETWORKS.find((n): n is SodaxSuiNetwork => n.kind === 'sui')!;
const NEW_PACKAGE = `0x${'ab'.repeat(32)}`;
const STRING_TYPE_ID = '0x0000000000000000000000000000000000000000000000000000000000000001::string::String';
const OTHER = `0x${'cd'.repeat(32)}`;

/** The pauses before a second ask, as asked (instant). */
const run = (tweak?: SuiTweak, record: ReviewedProgramRecord = R) => {
  const replay = suiReplay(NOW_S, tweak);
  const pauses: number[] = [];
  const pause = async (ms: number) => void pauses.push(ms);
  return checkSuiPrograms({ suiTransport: replay.transportOf, now: NOW, record, pause }).then((r) => ({ ...r, seen: replay.seen, pauses }));
};
/** A tweak that answers GetObject about `id` with the recorded answer changed by `f`, on `origins` (both by default). */
const objectTweak =
  (id: string, f: (o: SuiObjectRead) => SuiObjectRead | Uint8Array | Error, origins: readonly string[] = [MYSTEN, SUISCAN]): SuiTweak =>
  (origin, method, request) => {
    if (method !== SUI_GET_OBJECT || !origins.includes(origin) || askedOf(request).id !== id) return undefined;
    const o = f(recordedObject(origin, id));
    return o instanceof Uint8Array || o instanceof Error ? o : encodeObject(o);
  };

describe('the recorded answers', () => {
  it('pass on both providers, reading only (GetServiceInfo, GetObject, ListDynamicFields), with no notice', async () => {
    const r = await run();
    expect(r.failures).toEqual([]);
    expect(r.affects).toEqual([]);
    expect(r.notices).toEqual([]);
    expect(r.at).toEqual({ sui: R.read.at.sui });
    expect(new Set(r.seen.map((s) => s.method))).toEqual(new Set([SUI_SERVICE_INFO, SUI_GET_OBJECT, SUI_LIST_DYNAMIC_FIELDS]));
    for (const p of sui.filter((x) => x.kind !== 'sui-multisig')) for (const o of [MYSTEN, SUISCAN]) expect(r.lines.some((l) => l.includes(p.name) && l.includes(`via ${HOST(o)}:`)), `${p.id} ${o}`).toBe(true);
  });

  it('are what the encoders write again (so the hostile answers below have the real shape)', () => {
    for (const c of SUI_FIXTURE.calls) {
      const answer = Uint8Array.from(Buffer.from(c.answer, 'base64'));
      if (c.method === SUI_SERVICE_INFO) {
        expect(parseSuiHead(encodeHead(parseSuiHead(answer)))).toEqual(parseSuiHead(answer));
        continue;
      }
      if (c.method === SUI_LIST_DYNAMIC_FIELDS) {
        const { parent } = listingAskedOf(Buffer.from(c.request, 'base64'));
        const page = parseSuiDynamicFieldsPage(answer, parent);
        expect(parseSuiDynamicFieldsPage(encodeDynamicFieldsPage(parent, page.fields, page.nextPageToken ?? undefined), parent)).toEqual(page);
        continue;
      }
      const { id, want } = askedOf(Buffer.from(c.request, 'base64'));
      const o = parseSuiObject(answer, id, want);
      expect(parseSuiObject(encodeObject(o), id, want)).toEqual(o);
    }
  });

  it('the record is the fixture, the multisig its own keys, the network rules hold', () => {
    expect(suiMultisigAddress(MULTISIG.members, MULTISIG.threshold)).toBe(MULTISIG.address);
    expect(suiRecordProblems(R)).toEqual([]);
    expect(recordNetworkProblems(R)).toEqual([]);
    // Core's Sui row, the reader's pin, is what the record watches.
    expect(PKG.package).toBe(ROW.assetManager.package);
    expect(CONFIG.object).toBe(ROW.config.objectId);
    expect(STATE.object).toBe(ROW.connection.objectId);
    expect(R.networks.sui.chainIdentifier).toBe(ROW.chainIdentifier);
    const m = recordedObject(MYSTEN, PKG.package);
    expect(Object.fromEntries(m.modules!.map((x) => [x.name, x.sha256]))).toEqual(PKG.modules);
    expect(m.linkage).toEqual(PKG.linkage);
  });
});

describe('a new package version fails, before and after Sodax switches the Config', () => {
  it('the UpgradeCap names a new version: fails on both providers, and its moved object version is a notice', async () => {
    const r = await run(objectTweak(CAP.cap, (o) => ({ ...o, version: o.version + 5n, json: { ...o.json, package: NEW_PACKAGE, version: '12' } })));
    expect(r.failures).toEqual([
      `reviewed-programs ${CAP.id}: package is ${NEW_PACKAGE} on ${HOST(MYSTEN)}, the record says ${PKG.package}`,
      `reviewed-programs ${CAP.id}: version is 12 on ${HOST(MYSTEN)}, the record says 11`,
      `reviewed-programs ${CAP.id}: package is ${NEW_PACKAGE} on ${HOST(SUISCAN)}, the record says ${PKG.package}`,
      `reviewed-programs ${CAP.id}: version is 12 on ${HOST(SUISCAN)}, the record says 11`,
    ]);
    // Every entry: Sui's own two, and every other network's, which may deliver on Sui (piece M5d); and the reading of a
    // bridge from Sonic (piece D3), which may deliver on Sui too.
    expect(r.affects).toEqual([`${CAP.id} differs or wasn’t read: it carries ${readingsOn(CAP.id).join(', ')}`]);
    expect(readingsOn(CAP.id)).toEqual(expect.arrayContaining([...REVIEWED_PROGRAMS.map((e) => e.id), 'the Sonic-start bridge reading (SODAX_SONIC_BRIDGE_READING)']));
    expect(r.notices).toHaveLength(1);
    expect(r.notices[0]).toMatch(/object version of Sodax Sui asset manager UpgradeCap .* has moved since the record: it was 1144922992, it is 1144922997/u);
    expect(r.notices[0]).toMatch(/The check fails on this program/u);
  });

  it("on the real record (Sodax's, trusted) the same new version is a note: verdict ok, nothing fails", async () => {
    const r = await run(objectTweak(CAP.cap, (o) => ({ ...o, version: o.version + 5n, json: { ...o.json, package: NEW_PACKAGE, version: '12' } })), REVIEWED_PROGRAM_RECORD);
    expect(r.verdict).toBe('ok');
    expect(r.failures).toEqual([]);
    expect(r.trustedNotes).toContain(`reviewed-programs ${CAP.id}: version is 12 on ${HOST(MYSTEN)}, the record says 11`);
    expect(r.trustedAffects).toEqual([expect.stringMatching(new RegExp(`^${CAP.id} \\(trusted: sodax\\) differs: it carries `, 'u'))]);
    // One provider only: the two disagree, which fails on a trusted record too.
    const one = await run(objectTweak(CAP.cap, (o) => ({ ...o, json: { ...o.json, version: '12' } }), [SUISCAN]), REVIEWED_PROGRAM_RECORD);
    expect(one.verdict).toBe('failed');
    expect(one.failures.some((f) => f.startsWith(`reviewed-programs ${CAP.id}: the two providers disagree`))).toBe(true);
  });

  it('the Config switched to the new package (`update_package`), or its version gate moved (`migrate`)', async () => {
    const r = await run(objectTweak(CONFIG.object, (o) => ({ ...o, json: { ...o.json, latest_package_id: NEW_PACKAGE.slice(2), version: '8' } })));
    expect(r.failures).toHaveLength(2);
    for (const h of [MYSTEN, SUISCAN]) expect(r.failures.find((f) => f.startsWith(`reviewed-programs ${CONFIG.id}: fields is `) && f.includes(`on ${HOST(h)}`))).toMatch(/"latest_package_id":"abab/u);
  });

  it('the hub the Config sends to, or the validators of the State, re-pointed with no upgrade', async () => {
    const hub = await run(objectTweak(CONFIG.object, (o) => ({ ...o, json: { ...o.json, hub_asset_manager: Buffer.alloc(20, 7).toString('base64') } })));
    expect(hub.failures.filter((f) => f.startsWith(`reviewed-programs ${CONFIG.id}:`))).toHaveLength(2);
    const vals = await run(objectTweak(STATE.object, (o) => ({ ...o, json: { ...o.json, validators_threshold: '1' } })));
    expect(vals.failures.filter((f) => f.startsWith(`reviewed-programs ${STATE.id}:`))).toHaveLength(2);
    // What moves with every message doesn't fail: a later sequence number and object version.
    const moving = await run(objectTweak(STATE.object, (o) => ({ ...o, version: o.version + 40n, json: { ...o.json, conn_sn: '99999' } })));
    expect(moving.failures).toEqual([]);
    expect(moving.notices).toEqual([]);
  });
});

describe('the UpgradeCap or an admin cap changed fails', () => {
  it('transferred to another address, or its policy changed', async () => {
    const owner = await run(objectTweak(CAP.cap, (o) => ({ ...o, owner: { kind: 'address', address: OTHER }, version: o.version + 1n })));
    expect(owner.failures.filter((f) => f.includes(`owner is ${OTHER}`))).toHaveLength(2);
    const policy = await run(objectTweak(CAP.cap, (o) => ({ ...o, json: { ...o.json, policy: 128 } })));
    expect(policy.failures).toEqual([`reviewed-programs ${CAP.id}: policy is 128 on ${HOST(MYSTEN)}, the record says 0`, `reviewed-programs ${CAP.id}: policy is 128 on ${HOST(SUISCAN)}, the record says 0`]);
    // Made immutable (`make_immutable`): the cap is gone, so it can't be read: fails.
    const gone = await run(objectTweak(CAP.cap, () => new Error('NOT_FOUND')));
    expect(gone.failures).toContain(`reviewed-programs ${CAP.id}: only 0 of the 2 providers answered: the check needs both`);
  });

  it('an AdminCap given away, or shared: fails; used in place (its version moved): a notice only', async () => {
    const away = await run(objectTweak(ADMIN.object, (o) => ({ ...o, owner: { kind: 'address', address: OTHER } })));
    expect(away.failures.filter((f) => f.startsWith(`reviewed-programs ${ADMIN.id}: owner is`))).toHaveLength(2);
    const shared = await run(objectTweak(ADMIN.object, (o) => ({ ...o, owner: { kind: 'shared', initialSharedVersion: '5' } })));
    expect(shared.failures.filter((f) => f.startsWith(`reviewed-programs ${ADMIN.id}: owner is`))).toHaveLength(2);
    const used = await run(objectTweak(CONN_ADMIN.object, (o) => ({ ...o, version: o.version + 3n })));
    expect(used.failures).toEqual([]);
    expect(used.notices).toHaveLength(1);
    expect(used.notices[0]).toMatch(/Not a failure: the check passes/u);
    expect(used.notices[0]).toContain(`change \`objectVersion: ${CONN_ADMIN.objectVersion}\` in the ${CONN_ADMIN.id} entry to \`objectVersion: ${CONN_ADMIN.objectVersion + 3}\``);
  });

  it('the asset manager’s AdminCap used at all (it can add an executor the check can’t see): fails, no notice', async () => {
    const used = await run(objectTweak(ADMIN.object, (o) => ({ ...o, version: o.version + 3n })));
    expect(used.failures).toHaveLength(2);
    for (const f of used.failures) expect(f).toMatch(new RegExp(`^reviewed-programs ${ADMIN.id}: object version ${ADMIN.objectVersion + 3} on .*, the record says ${ADMIN.objectVersion}: it was used since the record`, 'u'));
    expect(used.notices).toEqual([]);
    for (const f of used.failures) expect(f).toMatch(/so any use counts as a difference; read its transactions/u);
  });

  it("on Sodax's trusted record a use on both providers is a note; a use seen on one provider only fails (they disagree)", async () => {
    const both = await run(objectTweak(ADMIN.object, (o) => ({ ...o, version: o.version + 3n })), REVIEWED_PROGRAM_RECORD);
    expect(both.verdict).toBe('ok');
    expect(both.failures).toEqual([]);
    expect(both.trustedNotes).toHaveLength(2);
    expect(both.passed).toContain('sui');
    const one = await run(objectTweak(ADMIN.object, (o) => ({ ...o, version: o.version + 3n }), [SUISCAN]), REVIEWED_PROGRAM_RECORD);
    expect(one.verdict).toBe('failed');
    expect(one.failures).toEqual([`reviewed-programs ${ADMIN.id}: the providers disagree on its object version (${ADMIN.objectVersion} on ${HOST(MYSTEN)}, ${ADMIN.objectVersion + 3} on ${HOST(SUISCAN)}; the record says ${ADMIN.objectVersion})`]);
    expect(one.trustedNotes).toEqual([expect.stringMatching(new RegExp(`^reviewed-programs ${ADMIN.id}: object version ${ADMIN.objectVersion + 3} on ${HOST(SUISCAN)}, `, 'u'))]);
    expect(one.passed).not.toContain('sui');
    // Untrusted, the same one-provider use fails twice: the use and the disagreement.
    const untrustedOne = await run(objectTweak(ADMIN.object, (o) => ({ ...o, version: o.version + 3n }), [SUISCAN]));
    expect(untrustedOne.failures).toHaveLength(2);
  });
});

describe('a provider disagreeing fails, even when one matches the record', () => {
  it('one provider sees another validator set', async () => {
    const r = await run(objectTweak(STATE.object, (o) => ({ ...o, json: { ...o.json, validators: [...(o.json!.validators as string[]), 'BBBB'] } }), [SUISCAN]));
    expect(r.failures).toHaveLength(2);
    expect(r.failures[0]).toMatch(new RegExp(`^reviewed-programs ${STATE.id}: fields is .* on ${HOST(SUISCAN)}, the record says`, 'u'));
    expect(r.failures[1]).toMatch(new RegExp(`^reviewed-programs ${STATE.id}: the two providers disagree \\(fields: `, 'u'));
  });

  it('one provider reads the cap at another version: a notice naming both, and the compared values still need both', async () => {
    const r = await run(objectTweak(CAP.cap, (o) => ({ ...o, version: o.version + 1n }), [MYSTEN]));
    expect(r.failures).toEqual([]);
    expect(r.notices[0]).toMatch(/the two providers disagree on the object version/u);
  });

  it('a provider on another chain (testnet), or behind by more than the gap', async () => {
    const chain = await run((o, m, _r, a) => (m === SUI_SERVICE_INFO && o === SUISCAN ? encodeHead({ ...parseSuiHead(a), chainId: '4c78adac' }) : undefined));
    expect(chain.failures[0]).toBe(`reviewed-programs Sui: ${HOST(SUISCAN)}: ${HOST(SUISCAN)} is on chain "4c78adac", the record says Sui (${R.networks.sui.chainIdentifier})`);
    expect(chain.affects).toHaveLength(sui.length);
    const behind = await run((o, m, _r, a) => (m === SUI_SERVICE_INFO && o === SUISCAN ? encodeHead({ ...parseSuiHead(a), checkpoint: parseSuiHead(a).checkpoint - 10_000n }) : undefined));
    expect(behind.failures[0]).toMatch(/^reviewed-programs Sui: the providers' latest checkpoints are \d+ apart .*one is behind$/u);
    expect(behind.at).toEqual({});
  });
});

describe('a malformed answer fails, never reads as unchanged', () => {
  const cases: [string, SuiTweak][] = [
    ['bytes that are no message', objectTweak(CONFIG.object, () => new Uint8Array([0xff, 0xff, 0xff]))],
    ['an empty answer', objectTweak(CONFIG.object, () => new Uint8Array(0))],
    ['no value (json) in the object', objectTweak(CONFIG.object, (o) => ({ ...o, json: null }))],
    ['an answer about another object', objectTweak(CONFIG.object, (o) => ({ ...o, objectId: OTHER }))],
    ['a field every message moves is missing', objectTweak(STATE.object, (o) => ({ ...o, json: Object.fromEntries(Object.entries(o.json!).filter(([k]) => k !== 'conn_sn')) }))],
    ['a compared field is missing', objectTweak(CONFIG.object, (o) => ({ ...o, json: Object.fromEntries(Object.entries(o.json!).filter(([k]) => k !== 'hub_nid')) }))],
    ['a field nobody recorded appears', objectTweak(CONFIG.object, (o) => ({ ...o, json: { ...o.json, executor: OTHER } }))],
    ['a package whose module is listed twice', objectTweak(PKG.package, (o) => ({ ...o, modules: [...o.modules!, o.modules![0]!] }))],
    ['a package with no module', objectTweak(PKG.package, (o) => ({ ...o, modules: [] }))],
    ['a package that is no package (owned by an address)', objectTweak(PKG.package, (o) => ({ ...o, owner: { kind: 'address', address: OTHER } }))],
    ['an UpgradeCap of another type', objectTweak(CAP.cap, (o) => ({ ...o, objectType: `${OTHER}::package::UpgradeCap` }))],
    ['an UpgradeCap with its version as a number', objectTweak(CAP.cap, (o) => ({ ...o, json: { ...o.json, version: 11 } }))],
    ['a digest that is not base58', objectTweak(CONFIG.object, (o) => ({ ...o, digest: '0OIl' }))],
    ['a JSON value nested too deep', objectTweak(CONFIG.object, (o) => ({ ...o, json: { ...o.json, publisher: [[[[[[[[[['x']]]]]]]]]] } }))],
    ['a gRPC error', objectTweak(CONFIG.object, () => new Error('UNAVAILABLE'))],
  ];
  for (const [what, tweak] of cases) {
    it(what, async () => {
      const r = await run(tweak);
      expect(r.failures.length, what).toBeGreaterThan(0);
      expect(r.affects.length).toBeGreaterThan(0);
    });
  }

  it('a head without its checkpoint time, or a JSON value of two kinds at once', async () => {
    const r = await run((o, m) => (m === SUI_SERVICE_INFO && o === MYSTEN ? lenField(1, R.networks.sui.chainIdentifier) : undefined));
    expect(r.failures[0]).toMatch(/GetServiceInfo: no chain id, checkpoint or time/u);
    expect(() => suiJsonValue(new Uint8Array([...lenField(3, 'a'), ...varintField(4, true)]))).toThrow(/not exactly one kind/u);
    expect(suiJsonValue(encodeJson({ a: ['b', true, null, 3] }))).toEqual({ a: ['b', true, null, 3] });
  });

  it('a provider that does not answer: fails, the program is affected, the counter notice says it couldn’t read', async () => {
    const r = await run(objectTweak(CONN_ADMIN.object, () => new Error('no answer in 10000 ms'), [SUISCAN]));
    expect(r.failures).toEqual([`reviewed-programs ${CONN_ADMIN.id}: ${HOST(SUISCAN)}: no answer in 10000 ms`, `reviewed-programs ${CONN_ADMIN.id}: only 1 of the 2 providers answered: the check needs both`]);
    // A partial run names no checkpoint.
    expect(r.at).toEqual({});
    expect(r.notices[0]).toMatch(/couldn't read the object version/u);
  });
});

describe('a replayed old answer fails', () => {
  it('an old head (its checkpoint time more than five minutes ago)', async () => {
    const r = await run((o, m, _r, a) => (m === SUI_SERVICE_INFO && o === MYSTEN ? encodeHead({ ...parseSuiHead(a), timestampS: NOW_S - 3600 }) : undefined));
    expect(r.failures[0]).toMatch(new RegExp(`^reviewed-programs Sui: ${HOST(MYSTEN)}: .* is 3600 s old .*the answer is an old one$`, 'u'));
    expect(r.at).toEqual({});
  });

  it('the UpgradeCap as it was before the update (a lower object version), on one provider', async () => {
    const r = await run(objectTweak(CAP.cap, (o) => ({ ...o, version: 1_140_839_721n }), [SUISCAN]));
    expect(r.failures).toContain(`reviewed-programs ${CAP.id}: ${HOST(SUISCAN)}: object version 1140839721 on ${HOST(SUISCAN)} is below the record's ${CAP.objectVersion}: a stale or replayed answer`);
  });

  it('a shared object below its recorded version (the Config as it was), even with the same fields', async () => {
    const r = await run(objectTweak(CONFIG.object, (o) => ({ ...o, version: BigInt(CONFIG.objectVersion) - 1n })));
    expect(r.failures.filter((f) => f.includes('a stale or replayed answer'))).toHaveLength(2);
  });

  it('the previous package (version 9) answered for the reviewed id', async () => {
    const v9 = SUI_FIXTURE.calls.find((c) => c.origin === MYSTEN && c.method === SUI_GET_OBJECT && askedOf(Buffer.from(c.request, 'base64')).id !== PKG.package && askedOf(Buffer.from(c.request, 'base64')).want === 'package')!;
    const r = await run(objectTweak(PKG.package, () => Buffer.from(v9.answer, 'base64')));
    expect(r.failures).toContain(`reviewed-programs ${PKG.id}: ${HOST(MYSTEN)}: GetObject: an answer about another object`);
  });
});

describe('the record’s own Sui rules (offline)', () => {
  const swap = (f: (p: (typeof R.programs)[number]) => (typeof R.programs)[number]): ReviewedProgramRecord => ({ ...R, programs: R.programs.map(f) });

  it('a multisig key or threshold that does not make the address; a cap owned by someone else', () => {
    const key = swap((p) => (p.kind === 'sui-multisig' ? { ...p, members: p.members.map((m, i) => (i === 3 ? { ...m, signer: Buffer.alloc(32, 1).toString('base64') } : m)) } : p));
    expect(suiRecordProblems(key)[0]).toMatch(/^reviewed-programs sodax-sui-admin: its members and threshold make 0x[0-9a-f]{64}, not 0x06b9841e/u);
    const thr = swap((p) => (p.kind === 'sui-multisig' ? { ...p, threshold: 3 } : p));
    expect(suiRecordProblems(thr)[0]).toMatch(/its members and threshold make/u);
    const owner = swap((p) => (p.id === CAP.id && p.kind === 'sui-upgrade-cap' ? { ...p, owner: OTHER } : p));
    expect(suiRecordProblems(owner)).toEqual([`reviewed-programs ${CAP.id}: its owner ${OTHER} is no recorded multisig on "sui"`]);
    expect(() => suiMultisigAddress([{ scheme: 0, signer: 'AAAA', weight: 1 }], 1)).toThrow(TypeError);
  });

  it('against core’s Sui row: the package, the Config and State shared versions, what the Config names, the cap', () => {
    const pkg = swap((p) => (p.kind === 'sui-package' ? { ...p, package: OTHER } : p));
    expect(recordNetworkProblems(pkg)).toContain(`reviewed-programs Sui: no program on it is Sodax's Sui package ${ROW.assetManager.package}`);
    const isv = swap((p) => (p.id === CONFIG.id ? { ...CONFIG, owner: { kind: 'shared', initialSharedVersion: '1' } } : p));
    expect(recordNetworkProblems(isv)).toEqual([`reviewed-programs Sui: Sodax's Config ${ROW.config.objectId} isn't recorded as shared at ${ROW.config.initialSharedVersion}`]);
    const latest = swap((p) => (p.id === CONFIG.id ? { ...CONFIG, fields: { ...CONFIG.fields, latest_package_id: NEW_PACKAGE.slice(2) } } : p));
    expect(recordNetworkProblems(latest)).toEqual([`reviewed-programs ${CONFIG.id}: latest_package_id isn't recorded as the reviewed package ${ROW.assetManager.package}`]);
    const hub = swap((p) => (p.id === CONFIG.id ? { ...CONFIG, fields: { ...CONFIG.fields, hub_asset_manager: Buffer.alloc(20, 7).toString('base64') } } : p));
    expect(recordNetworkProblems(hub)[0]).toMatch(/hub_asset_manager 0x0707.* isn't the hub asset manager the record watches on Sonic/u);
    const relay = swap((p) => (p.id === STATE.id ? { ...STATE, fields: { ...STATE.fields, chain_id: '22' } } : p));
    expect(recordNetworkProblems(relay)).toEqual([`reviewed-programs ${STATE.id}: chain_id isn't recorded as Sui's relay id 21`]);
    const cap = swap((p) => (p.id === CAP.id && p.kind === 'sui-upgrade-cap' ? { ...p, version: '12' } : p));
    expect(recordNetworkProblems(cap)).toEqual([`reviewed-programs ${CAP.id}: version 12 isn't the reviewed package's 11`]);
    const none = { ...R, programs: R.programs.filter((p) => p.id !== CAP.id) };
    expect(recordNetworkProblems(none)).toEqual([`reviewed-programs Sui: no UpgradeCap is recorded naming the reviewed package ${ROW.assetManager.package}`]);
    const chain = { ...R, networks: { ...R.networks, sui: { ...R.networks.sui, chainIdentifier: '4c78adac' } } };
    expect(recordNetworkProblems(chain)[0]).toMatch(/^reviewed-programs Sui: keyed "sui" on Sui chain "4c78adac", but Sodax's "sui" is Sui on Sui chain/u);
  });

  it('a field both compared and moving, or a recorded version that is none', () => {
    const both2 = swap((p) => (p.id === STATE.id ? { ...STATE, moving: [...STATE.moving, 'chain_id'] } : p));
    expect(suiRecordProblems(both2)).toEqual([`reviewed-programs ${STATE.id}: a field is both compared and moving, or none is compared`]);
    const v = swap((p) => (p.id === ADMIN.id ? { ...ADMIN, objectVersion: 0 } : p));
    expect(suiRecordProblems(v)).toEqual([`reviewed-programs ${ADMIN.id}: the record's objectVersion is 0, not an object version`]);
  });
});

describe('dynamic fields, tables and linked caps (review round)', () => {
  const swap = (f: (p: (typeof R.programs)[number]) => (typeof R.programs)[number] | null): ReviewedProgramRecord => ({ ...R, programs: R.programs.map(f).filter((p): p is (typeof R.programs)[number] => p !== null) });

  it('the executor and each recorded token limit sit at the id their parent and key make (offline)', () => {
    for (const p of [EXECUTOR, SUI_LIMIT]) expect(suiDynamicFieldId(p.dynamicField!.parent, p.dynamicField!.keyType, p.dynamicField!.key)).toBe(p.object);
    const wrong = swap((p) => (p.id === SUI_LIMIT.id ? { ...SUI_LIMIT, dynamicField: { ...SUI_LIMIT.dynamicField!, key: suiStringKey('0x2::sui::SUI') } } : p));
    expect(suiRecordProblems(wrong)[0]).toMatch(new RegExp(`^reviewed-programs ${SUI_LIMIT.id}: its parent and key make the dynamic field 0x[0-9a-f]{64}, not ${SUI_LIMIT.object}$`, 'u'));
  });

  it('the executor switched off or another one in its place; a token limit raised; a token added to the table: fail', async () => {
    const off = await run(objectTweak(EXECUTOR.object, (o) => ({ ...o, json: { ...o.json, value: false } })));
    expect(off.failures.filter((f) => f.startsWith(`reviewed-programs ${EXECUTOR.id}: fields is`))).toHaveLength(2);
    const other = await run(objectTweak(EXECUTOR.object, (o) => ({ ...o, json: { ...o.json, name: { executor: OTHER } } })));
    expect(other.failures.filter((f) => f.startsWith(`reviewed-programs ${EXECUTOR.id}:`))).toHaveLength(2);
    const raised = await run(objectTweak(SUI_LIMIT.object, (o) => ({ ...o, json: { ...o.json, value: { ...(o.json!.value as object), max_available: '99999999999999999' } } })));
    expect(raised.failures.filter((f) => f.startsWith(`reviewed-programs ${SUI_LIMIT.id}: fields is`))).toHaveLength(2);
    const added = await run(objectTweak(RATE_STATE.object, (o) => ({ ...o, json: { ...o.json, token_configs: { ...(o.json!.token_configs as object), size: '20' } } })));
    expect(added.failures.filter((f) => f.startsWith(`reviewed-programs ${RATE_STATE.id}:`))).toHaveLength(2);
    // What a payout moves (how much is available, when it was last used) and a version above the record: no failure.
    const payout = await run(objectTweak(SUI_LIMIT.object, (o) => ({ ...o, version: o.version + 9n, json: { ...o.json, value: { ...(o.json!.value as object), available: '1', last_updated: '1797600000' } } })));
    expect(payout.failures).toEqual([]);
    // A moving key missing is an answer out of shape.
    const missing = await run(objectTweak(SUI_LIMIT.object, (o) => ({ ...o, json: { ...o.json, value: { max_available: '43825908585600', rate_per_second: '1217386349', available: '1' } } })));
    expect(missing.failures[0]).toMatch(/its value has no value\.last_updated/u);
  });

  it('a table re-pointed (its id) fails; only its size moves', async () => {
    const receipts = await run(objectTweak(STATE.object, (o) => ({ ...o, json: { ...o.json, receipts: { id: OTHER, size: '24172' } } })));
    expect(receipts.failures.filter((f) => f.startsWith(`reviewed-programs ${STATE.id}: fields is`))).toHaveLength(2);
    const deposits = await run(objectTweak(CONFIG.object, (o) => ({ ...o, json: { ...o.json, token_deposits: { id: OTHER, size: '20' } } })));
    expect(deposits.failures.filter((f) => f.startsWith(`reviewed-programs ${CONFIG.id}: fields is`))).toHaveLength(2);
    const executed = await run(objectTweak(RATE_STATE.object, (o) => ({ ...o, json: { ...o.json, executed_messages: { id: OTHER, size: '36' } } })));
    expect(executed.failures.filter((f) => f.startsWith(`reviewed-programs ${RATE_STATE.id}: fields is`))).toHaveLength(2);
    const sizes = await run(objectTweak(STATE.object, (o) => ({ ...o, json: { ...o.json, receipts: { ...(o.json!.receipts as object), size: '30000' } } })));
    expect(sizes.failures).toEqual([]);
  });

  it('a value of another JSON type (a number where a string was recorded) fails; a non-finite number is refused', async () => {
    const r = await run(objectTweak(CONFIG.object, (o) => ({ ...o, json: { ...o.json, version: 7 } })));
    expect(r.failures.filter((f) => f.startsWith(`reviewed-programs ${CONFIG.id}: fields is`))).toHaveLength(2);
    const nan = new Uint8Array(9);
    nan[0] = (2 << 3) | 1;
    new DataView(nan.buffer).setFloat64(1, Number.NaN, true);
    expect(() => suiJsonValue(nan)).toThrow(/not finite/u);
  });

  it('a linked package’s UpgradeCap names a new version: fails', async () => {
    const linked = sui.find((p): p is SuiUpgradeCapRecord => p.id === 'sodax-sui-connection-upgrade-cap')!;
    const r = await run(objectTweak(linked.cap, (o) => ({ ...o, json: { ...o.json, version: '3', package: NEW_PACKAGE } })));
    expect(r.failures.filter((f) => f.startsWith(`reviewed-programs ${linked.id}:`))).toHaveLength(4);
  });

  it('the record must hold each AdminCap, the executor, the asset manager cap failing on use, and each linked cap', () => {
    expect(recordNetworkProblems(swap((p) => (p.id === 'sodax-sui-rate-limits-admin-cap' ? null : p)))).toEqual([`reviewed-programs Sui: the rate limits's AdminCap (${RATE_STATE.type.split('::')[0]}::rate_limits::AdminCap) isn't recorded as an owned, watched cap`]);
    expect(recordNetworkProblems(swap((p) => (p.id === ADMIN.id ? { ...ADMIN, moveFails: false } : p)))).toEqual([`reviewed-programs ${ADMIN.id}: a use of it must fail the check (moveFails): it adds executors and switches the Config's package`]);
    // With the executor's record gone, the Config's listed executor field is unread too.
    expect(recordNetworkProblems(swap((p) => (p.id === EXECUTOR.id ? null : p))).sort()).toEqual(
      [
        'reviewed-programs Sui: no executor of the Config is recorded',
        `reviewed-programs ${CONFIG.id}: its dynamic field ${EXECUTOR.object} has no record reading its value (a sui-object at that id, parent ${CONFIG.object}, the same key and key type), and no \`unread\` saying why none is needed`,
      ].sort(),
    );
    expect(recordNetworkProblems(swap((p) => (p.id === 'sodax-sui-dependency-upgrade-cap' ? null : p)))).toEqual(['reviewed-programs Sui: no UpgradeCap is recorded for the linked package 0xae195d2f41acbd290738d306a6ff360d1a86e0c10544b6377e1988889b50caa4']);
  });
});

describe('the guard for Sui entries (piece M5d): the hub’s words for relay id 21 must be recorded', () => {
  const entry = (network: string, code: readonly string[] = []) => ({ id: `sodax-${network}-swap`, network, code });
  const HUB_WORDS = /^(relayMode|spokeAssetManager|assets|perChain)\[21\]/u;
  /** The record without the hub's words for relay id 21 (as it was before piece M5d). */
  const withoutSuiHub: ReviewedProgramRecord = {
    ...R,
    programs: R.programs.map((p) => (p.kind === 'evm-storage' ? { ...p, words: p.words.filter((w) => !HUB_WORDS.test(w.label)) } : p)),
  };

  it('the build’s record holds them, with Sui’s two entries and every entry naming Sui’s records', () => {
    expect(REVIEWED_PROGRAMS.filter((e) => e.network === 'sui').map((e) => e.id)).toEqual(['sodax-sui-swap', 'sodax-sui-bridge']);
    expect(recordNetworkProblems(R)).toEqual([]);
  });

  it('spokeAssetManager[21] is held to the text the recorded Config derives: a re-pointed, cut or extra word fails', () => {
    const settingsId = 'sodax-hub-asset-manager-settings';
    const tweak = (f: (w: { label: string; slot: string; value: string }) => { label: string; slot: string; value: string } | null): ReviewedProgramRecord => ({
      ...R,
      programs: R.programs.map((p) => (p.kind === 'evm-storage' && p.id === settingsId ? { ...p, words: p.words.flatMap((w) => { const x = f(w); return x ? [x] : []; }) } : p)),
    });
    const fails = (r: ReviewedProgramRecord) => recordNetworkProblems(r).filter((x) => x.includes('spokeAssetManager[21]'));
    expect(fails(R)).toEqual([]);
    // Another package in the text (the current one instead of the type origin): data 0 and data 1 change.
    const other = Buffer.from(`${ROW.assetManager.package}::asset_manager::${ROW.config.objectId}`, 'utf8').toString('hex');
    const repointed = tweak((w) => {
      const m = /^spokeAssetManager\[21\] data (\d)$/u.exec(w.label);
      return m ? { ...w, value: `0x${other.slice(Number(m[1]) * 64, Number(m[1]) * 64 + 64).padEnd(64, '0')}` } : w;
    });
    // The package is 66 of the text's bytes: data 0, 1 and 2 change.
    expect(fails(repointed)).toEqual(
      [0, 1, 2].map((d) => `reviewed-programs ${settingsId}: spokeAssetManager[21]: spokeAssetManager[21] data ${d} isn't recorded as the text 0xa17a409164d1676db71b411ab50813ba2c7dd547d2df538c699049566f1ff922::asset_manager::${ROW.config.objectId} (149 bytes) at its own slot`),
    );
    // Another length, a word at another slot, a missing word, an extra word.
    expect(fails(tweak((w) => (w.label === 'spokeAssetManager[21]' ? { ...w, value: `0x${(301).toString(16).padStart(64, '0')}` } : w)))).toHaveLength(1);
    expect(fails(tweak((w) => (w.label === 'spokeAssetManager[21] data 4' ? { ...w, slot: `0x${(BigInt(w.slot) + 1n).toString(16)}` } : w)))).toHaveLength(1);
    expect(fails(tweak((w) => (w.label === 'spokeAssetManager[21] data 2' ? null : w)))).toHaveLength(1);
    expect(fails(tweak((w) => w)).length).toBe(0);
    // The extra word at data 5's own slot (the one after data 4's), so it shares no slot with another word.
    const withExtra: ReviewedProgramRecord = {
      ...R,
      programs: R.programs.map((p) => (p.kind === 'evm-storage' && p.id === settingsId ? { ...p, words: [...p.words, { label: 'spokeAssetManager[21] data 5', slot: `0x${(BigInt(p.words.find((w) => w.label === 'spokeAssetManager[21] data 4')!.slot) + 1n).toString(16)}`, value: `0x${'0'.repeat(64)}` }] } : p)),
    };
    expect(fails(withExtra)).toEqual([`reviewed-programs ${settingsId}: spokeAssetManager[21]: data words past the text's end are recorded (spokeAssetManager[21] data 5)`]);
    // A Config whose type's package isn't its publisher's: nothing to derive from.
    const badConfig: ReviewedProgramRecord = { ...R, programs: R.programs.map((p) => (p.kind === 'sui-object' && p.object === ROW.config.objectId ? { ...p, type: `${ROW.assetManager.package}::asset_manager::Config` } : p)) };
    expect(fails(badConfig).some((x) => x.includes('no recorded Config of Sui'))).toBe(true);
  });

  it('with no Sui entry and no record of Sui named, nothing is asked of the hub for Sui', () => {
    expect(recordNetworkProblems(withoutSuiHub, undefined, undefined, [entry('base', ['sodax-asset-manager-base'])])).toEqual([]);
  });

  it('a Sui entry, or any entry naming a Sui record, fails without relayMode[21], spokeAssetManager[21], assets[21][…] and perChain[21]', () => {
    const want = [
      "reviewed-programs sodax-hub-asset-manager-settings: no relayMode[21] word for Sodax's Sui",
      `reviewed-programs sodax-hub-asset-manager-settings: spokeAssetManager[21] isn't recorded as Sodax's Sui asset manager ${ROW.assetManager.package}`,
    ];
    for (const e of [entry('sui'), entry('base', [CAP.id])]) {
      const p = recordNetworkProblems(withoutSuiHub, undefined, undefined, [e]);
      expect(p.slice(0, 2)).toEqual(want);
      expect(p.filter((x) => /no assets\[21\]\[…\] word names the hub asset 0x[0-9a-fA-F]{40} \(Sui /u.test(x))).toHaveLength(2);
      expect(p.at(-1)).toBe("reviewed-programs sodax-message-validators-sonic: no validator set for Sodax's Sui (perChain[21])");
    }
    // The build's own entries, on the record without them: the same.
    expect(recordNetworkProblems(withoutSuiHub)).toContain("reviewed-programs sodax-hub-asset-manager-settings: no relayMode[21] word for Sodax's Sui");
  });
});

describe('every token limit is recorded (security review of PR 562)', () => {
  const limits = sui.filter((p): p is SuiObjectRecord => p.kind === 'sui-object' && p.dynamicField?.parent === (RATE_STATE.fields.token_configs as { id: string }).id);
  const RL_CAP = sui.find((p): p is SuiObjectRecord => p.id === 'sodax-sui-rate-limits-admin-cap')!;
  const swap = (f: (p: (typeof R.programs)[number]) => (typeof R.programs)[number] | null): ReviewedProgramRecord => ({ ...R, programs: R.programs.map(f).filter((p): p is (typeof R.programs)[number] => p !== null) });

  it('as many as the table holds, each at the id its key makes, offline', () => {
    expect(limits).toHaveLength(Number((RATE_STATE.fields.token_configs as { size: string }).size));
    for (const p of limits) expect(suiDynamicFieldId(p.dynamicField!.parent, p.dynamicField!.keyType, p.dynamicField!.key), p.id).toBe(p.object);
    expect(new Set(limits.map((p) => p.object)).size).toBe(limits.length);
  });

  it('a raised limit on any token fails, not only SUI and USDC', async () => {
    for (const p of limits.filter((x) => x.id !== SUI_LIMIT.id).slice(0, 3)) {
      const r = await run(objectTweak(p.object, (o) => ({ ...o, json: { ...o.json, value: { ...(o.json!.value as object), rate_per_second: '999999999999' } } })));
      expect(r.failures.filter((f) => f.startsWith(`reviewed-programs ${p.id}: fields is`)), p.id).toHaveLength(2);
    }
  });

  it('one limit fewer than the table: the record fails unless a use of the rate limits’ AdminCap fails the check', () => {
    const fewer = swap((p) => (p.id === limits.at(-1)!.id ? null : p));
    expect(recordNetworkProblems(fewer)).toEqual([`reviewed-programs ${RL_CAP.id}: ${limits.length - 1} of the ${limits.length} token limits are recorded: record them all, or make a use of this cap fail the check (moveFails)`]);
    const strict = swap((p) => (p.id === limits.at(-1)!.id ? null : p.id === RL_CAP.id ? { ...RL_CAP, moveFails: true } : p));
    expect(recordNetworkProblems(strict)).toEqual([]);
  });

  it('with moveFails, a use of the rate limits’ AdminCap fails', async () => {
    const strict = swap((p) => (p.id === RL_CAP.id ? { ...RL_CAP, moveFails: true } : p));
    const r = await run(objectTweak(RL_CAP.object, (o) => ({ ...o, version: o.version + 1n })), strict);
    expect(r.failures).toHaveLength(2);
    for (const f of r.failures) expect(f).toMatch(new RegExp(`^reviewed-programs ${RL_CAP.id}: object version .* it was used since the record`, 'u'));
  });

  // One test per case: each runs the whole check.
  const strict = swap((p) => (p.id === RL_CAP.id ? { ...RL_CAP, moveFails: true } : p));
  const head = (f: (h: ReturnType<typeof parseSuiHead>) => ReturnType<typeof parseSuiHead>): SuiTweak => (o, m, _r, a) => (m === SUI_SERVICE_INFO && o === SUISCAN ? encodeHead(f(parseSuiHead(a))) : undefined);
  const FAIL_CLOSED: [string, Parameters<typeof run>, RegExp][] = [
    ['wrong chain', [head((h) => ({ ...h, chainId: '4c78adac' }))], /is on chain "4c78adac", the record says Sui/u],
    ['checkpoint gap', [head((h) => ({ ...h, checkpoint: h.checkpoint - 10_000n }))], /the providers' latest checkpoints are \d+ apart .*one is behind$/u],
    ['object version below the record', [objectTweak(CAP.cap, (o) => ({ ...o, version: 1_140_839_721n }), [SUISCAN])], /is below the record's .*a stale or replayed answer$/u],
    ['moveFails: a use of the cap', [objectTweak(RL_CAP.object, (o) => ({ ...o, version: o.version + 1n }), [SUISCAN]), strict], /it was used since the record/u],
    ['another SuiReadError (thrown)', [objectTweak(CAP.cap, () => new SuiReadError('GetObject: out of shape'), [SUISCAN])], /: GetObject: out of shape$/u],
    ['another SuiReadError (a head out of shape)', [(o, m) => (m === SUI_SERVICE_INFO && o === SUISCAN ? lenField(1, R.networks.sui.chainIdentifier) : undefined)], new RegExp(`^reviewed-programs Sui: ${HOST(SUISCAN)}: `, 'u')],
    ['a gRPC status 5 (NOT_FOUND)', [objectTweak(CAP.cap, () => new GrpcStatusError(5, 'not found'), [SUISCAN])], /: gRPC status 5: not found$/u],
    ['a gRPC status 13 (INTERNAL)', [objectTweak(CAP.cap, () => new GrpcStatusError(13, 'internal'), [SUISCAN])], /: gRPC status 13: internal$/u],
    ['an Error that only says "gRPC status 14"', [objectTweak(CAP.cap, () => new Error('gRPC status 14: unavailable'), [SUISCAN])], /: gRPC status 14: unavailable$/u],
    ['a SuiReadError that only says "gRPC status 8"', [objectTweak(CAP.cap, () => new SuiReadError('gRPC status 8: slow down'), [SUISCAN])], /: gRPC status 8: slow down$/u],
  ];
  it.each(FAIL_CLOSED)('fail-closed: each of these on its own is "failed" (exit 1), never "unavailable", even with a provider left unanswered: %s', async (what, args, want) => {
    const r = await run(...args);
    expect(r.failures.some((f) => want.test(f)), `${what}\n${r.failures.join('\n')}`).toBe(true);
    expect(r.verdict, `${what}\n${r.failures.join('\n')}`).toBe('failed');
    expect(r.down, what).toEqual([]);
  });
});

describe('a Sui call answered with gRPC status 8 or 14 is a provider down: asked once more, then the check couldn’t run (exit 2)', () => {
  /** Answers every call about `id` on `origin` with `status` the first `times` times it is asked; counts the asks. */
  const busy = (id: string, origin: string, status: number, times = Infinity) => {
    let asked = 0;
    const tweak: SuiTweak = (o, m, request) => {
      if (m !== SUI_GET_OBJECT || o !== origin || askedOf(request).id !== id) return undefined;
      asked += 1;
      return asked <= times ? new GrpcStatusError(status, `status ${status}`) : undefined;
    };
    return { tweak, asked: () => asked };
  };

  for (const status of [8, 14]) {
    it(`status ${status} twice on one provider: unavailable (exit 2), that provider named, never "ok"`, async () => {
      const b = busy(CAP.cap, SUISCAN, status);
      const r = await run(b.tweak);
      expect(b.asked()).toBe(2);
      expect(r.pauses).toEqual([PROGRAM_RETRY_PAUSE_MS]);
      expect(r.failures).toContain(`reviewed-programs ${CAP.id}: ${HOST(SUISCAN)}: gRPC status ${status}: status ${status}`);
      expect(r.verdict).toBe('unavailable');
      expect(r.down).toEqual([`${HOST(SUISCAN)} (Sui)`]);
      expect(r.at).toEqual({});
    });
  }

  it('the retry: status 14 (or 8) once, then the recorded answer, is a full pass after one 2 s pause', async () => {
    for (const status of [8, 14]) {
      const b = busy(CAP.cap, SUISCAN, status, 1);
      const r = await run(b.tweak);
      expect(b.asked(), String(status)).toBe(2);
      expect(r.pauses).toEqual([PROGRAM_RETRY_PAUSE_MS]);
      expect(r.failures, String(status)).toEqual([]);
      expect(r.verdict).toBe('ok');
      expect(r.at).toEqual({ sui: R.read.at.sui });
    }
  });

  it('a head (GetServiceInfo) and a listing page answered 14 twice are down too', async () => {
    const head = await run((o, m) => (m === SUI_SERVICE_INFO && o === SUISCAN ? new GrpcStatusError(14, 'unavailable') : undefined));
    expect(head.verdict).toBe('unavailable');
    expect(head.down).toEqual([`${HOST(SUISCAN)} (Sui)`]);
    const list = await run((o, m) => (m === SUI_LIST_DYNAMIC_FIELDS && o === SUISCAN ? new GrpcStatusError(8, 'slow down') : undefined));
    expect(list.verdict).toBe('unavailable');
    expect(list.pauses.length).toBeGreaterThan(0);
  });

  it('any other status is not asked again and stays failed (exit 1); 14 then another status is failed too', async () => {
    for (const status of [5, 13, 3, 9, 11]) {
      const b = busy(CAP.cap, SUISCAN, status);
      const r = await run(b.tweak);
      expect(b.asked(), String(status)).toBe(1);
      expect(r.pauses).toEqual([]);
      expect(r.verdict, String(status)).toBe('failed');
      expect(r.down).toEqual([]);
    }
    let asked = 0;
    const r = await run((o, m, request) => {
      if (m !== SUI_GET_OBJECT || o !== SUISCAN || askedOf(request).id !== CAP.cap) return undefined;
      asked += 1;
      return new GrpcStatusError(asked === 1 ? 14 : 13, 'x');
    });
    expect(asked).toBe(2);
    expect(r.verdict).toBe('failed');
    expect(r.down).toEqual([]);
  });

  it('the two-provider rule holds: one provider down never lets the other pass alone; with a difference on the other it is failed', async () => {
    const r = await run(busy(CAP.cap, SUISCAN, 14).tweak);
    expect(r.verdict).not.toBe('ok');
    expect(r.failures.length).toBeGreaterThan(0);
    const changed = await run((o, m, request) => {
      if (m !== SUI_GET_OBJECT || askedOf(request).id !== CAP.cap) return undefined;
      if (o === SUISCAN) return new GrpcStatusError(14, 'unavailable');
      const c = recordedObject(o, CAP.cap);
      return encodeObject({ ...c, version: c.version + 1n, json: { ...c.json, version: '12' } });
    });
    expect(changed.verdict).toBe('failed');
    expect(changed.down).toEqual([`${HOST(SUISCAN)} (Sui)`]);
    const both = await run((o, m) => (m === SUI_SERVICE_INFO ? new GrpcStatusError(8, 'slow down') : undefined));
    expect(both.verdict).toBe('unavailable');
    expect(both.down).toEqual([`${HOST(MYSTEN)} (Sui)`, `${HOST(SUISCAN)} (Sui)`]);
  });

  it('only the call’s own status counts: a gRPC-web answer’s trailer or header status 14 is down; a valid answer is read', async () => {
    const replay = suiReplay(NOW_S);
    let trailerAsks = 0;
    const stub: typeof fetch = async (input, init) => {
      const u = new URL(String(input));
      const method = u.pathname.slice(1);
      const request = (init!.body as Uint8Array).subarray(5);
      if (u.origin === SUISCAN && method === SUI_GET_OBJECT && askedOf(request).id === CAP.cap) {
        trailerAsks += 1;
        // Trailers-only: no data frame, the status in the HTTP headers.
        return new Response(new Uint8Array(0), { status: 200, headers: { 'content-type': 'application/grpc-web+proto', 'grpc-status': '14', 'grpc-message': 'unavailable' } });
      }
      return grpcWebResponse(await replay.transportOf(u.origin).unary(method, request, new AbortController().signal));
    };
    const pauses: number[] = [];
    const r = await checkSuiPrograms({ suiTransport: (url) => grpcWebTransport(url, stub), now: NOW, pause: async (ms) => void pauses.push(ms) });
    expect(trailerAsks).toBe(2);
    expect(pauses).toEqual([PROGRAM_RETRY_PAUSE_MS]);
    expect(r.verdict).toBe('unavailable');
    expect(r.down).toEqual([`${HOST(SUISCAN)} (Sui)`]);
    const ok = await checkSuiPrograms({ suiTransport: (url) => grpcWebTransport(url, async (input, init) => grpcWebResponse(await replay.transportOf(new URL(String(input)).origin).unary(new URL(String(input)).pathname.slice(1), (init!.body as Uint8Array).subarray(5), new AbortController().signal))), now: NOW, pause: async () => undefined });
    expect(ok.verdict).toBe('ok');
  });
});

describe('every dynamic field of a shared object is listed, on both providers', () => {
  const EXEC_KEY = EXECUTOR.dynamicField!.keyType;
  const executorField = (address: string): SuiDynamicFieldRead => ({ kind: 'field', fieldId: suiDynamicFieldId(CONFIG.object, EXEC_KEY, address.slice(2)), nameType: EXEC_KEY, name: address.slice(2), valueType: 'bool' });
  const SECOND = executorField(OTHER);
  const THIRD = executorField(NEW_PACKAGE);
  const recordedExecutor = recordedListing(MYSTEN, CONFIG.object)[0]!;
  const withConfigFields = (fields: readonly SuiDynamicFieldRecord[]): ReviewedProgramRecord => ({ ...R, programs: R.programs.map((p) => (p.id === CONFIG.id ? { ...CONFIG, dynamicFields: [...fields].sort((x, y) => (x.fieldId < y.fieldId ? -1 : 1)) } : p)) });
  const token = (i: number) => new TextEncoder().encode(`page-${i}`);
  const pageOf = (hex: string) => (hex === '' ? 0 : Number(Buffer.from(hex, 'hex').toString().slice(5)));
  /** Answers ListDynamicFields about `parent` on `origins` with `pages` (each page's fields; a next token on all but the last). */
  const listing =
    (parent: string, pages: readonly (readonly SuiDynamicFieldRead[])[] | ((page: number) => Uint8Array | Error), origins: readonly string[] = [MYSTEN, SUISCAN]): SuiTweak =>
    (origin, method, request) => {
      if (method !== SUI_LIST_DYNAMIC_FIELDS || !origins.includes(origin)) return undefined;
      const a = listingAskedOf(request);
      if (a.parent !== parent) return undefined;
      const i = pageOf(a.token);
      if (typeof pages === 'function') return pages(i);
      return encodeDynamicFieldsPage(parent, pages[i] ?? [], i + 1 < pages.length ? token(i + 1) : undefined);
    };
  const both =
    (...ts: SuiTweak[]): SuiTweak =>
    (o, m, r, a) =>
      ts.map((t) => t(o, m, r, a)).find((x) => x !== undefined);
  const mine = (r: { failures: string[] }, id: string) => r.failures.filter((f) => f.startsWith(`reviewed-programs ${id}:`));

  it('the recording lists the Config’s one field (the executor), none on the State or the rate limits’ state, as recorded', () => {
    for (const o of [MYSTEN, SUISCAN]) {
      expect(recordedListing(o, CONFIG.object)).toEqual(CONFIG.dynamicFields);
      expect(recordedListing(o, STATE.object)).toEqual([]);
      expect(recordedListing(o, RATE_STATE.object)).toEqual([]);
    }
    expect(CONFIG.dynamicFields!.map((f) => f.fieldId)).toEqual([EXECUTOR.object]);
    for (const p of sui) if (p.kind === 'sui-object' && p.owner.kind === 'shared') expect(p.dynamicFields, p.id).toBeDefined();
  });

  it('an added field (a second executor on the Config) fails on both providers, even with the AdminCap unmoved', async () => {
    const r = await run(listing(CONFIG.object, [[recordedExecutor, SECOND]]));
    expect(mine(r, CONFIG.id)).toEqual([MYSTEN, SUISCAN].map((o) => expect.stringContaining(`a dynamic field ${SECOND.fieldId} (field ${EXEC_KEY} ${OTHER.slice(2)} -> bool) on ${HOST(o)} isn't in the record: one was added since`)));
    expect(r.affects).toEqual([`${CONFIG.id} differs or wasn’t read: it carries ${readingsOn(CONFIG.id).join(', ')}`]);
    expect(readingsOn(CONFIG.id).length).toBeGreaterThan(0);
    expect(r.notices).toEqual([]);
  });

  it('a field added to the connection State fails (its AdminCap moving alone stays a notice)', async () => {
    const field: SuiDynamicFieldRead = { kind: 'object', fieldId: OTHER, nameType: STRING_TYPE_ID, name: suiStringKey('validator_set'), valueType: `${OTHER}::connectionv3::Validators`, childId: NEW_PACKAGE };
    const r = await run(listing(STATE.object, [[field]]));
    expect(mine(r, STATE.id)).toHaveLength(2);
    expect(mine(r, STATE.id)[0]).toContain(`a dynamic field ${OTHER} (object ${STRING_TYPE_ID}`);
    expect(mine(r, STATE.id)[0]).toContain(`child ${NEW_PACKAGE}`);
  });

  it('a removed field (the executor gone from the listing) fails on both providers', async () => {
    const r = await run(listing(CONFIG.object, [[]]));
    expect(mine(r, CONFIG.id)).toEqual([MYSTEN, SUISCAN].map((o) => `reviewed-programs ${CONFIG.id}: the recorded dynamic field ${EXECUTOR.object} (field ${EXEC_KEY} ${EXECUTOR.dynamicField!.key} -> bool) isn't listed on ${HOST(o)}: removed since, or the provider left it out`));
  });

  it('a changed field (the same id, another value type or kind) fails on both providers', async () => {
    const r = await run(listing(CONFIG.object, [[{ ...recordedExecutor, valueType: 'u64' }]]));
    expect(mine(r, CONFIG.id)).toEqual([MYSTEN, SUISCAN].map((o) => `reviewed-programs ${CONFIG.id}: the dynamic field ${EXECUTOR.object} is ${EXECUTOR.object} (field ${EXEC_KEY} ${EXECUTOR.dynamicField!.key} -> u64) on ${HOST(o)}, the record says ${EXECUTOR.object} (field ${EXEC_KEY} ${EXECUTOR.dynamicField!.key} -> bool)`));
    const asObject = await run(listing(CONFIG.object, [[{ ...recordedExecutor, kind: 'object', childId: OTHER }]]));
    expect(mine(asObject, CONFIG.id)).toHaveLength(2);
  });

  it('two providers disagreeing fails, naming both, even when one matches the record', async () => {
    const r = await run(listing(CONFIG.object, [[recordedExecutor, SECOND]], [SUISCAN]));
    expect(mine(r, CONFIG.id)).toEqual([
      expect.stringContaining(`a dynamic field ${SECOND.fieldId} (field ${EXEC_KEY} ${OTHER.slice(2)} -> bool) on ${HOST(SUISCAN)} isn't in the record`),
      `reviewed-programs ${CONFIG.id}: the two providers disagree on its dynamic fields (${EXECUTOR.object} on ${HOST(MYSTEN)}; ${[EXECUTOR.object, SECOND.fieldId].join(' ')} on ${HOST(SUISCAN)})`,
    ]);
  });

  it('pages: every page is asked with the token the last one gave, and the fields of all pages count', async () => {
    const asked: string[] = [];
    const pages = [[THIRD], [], [recordedExecutor, SECOND]];
    const tweak: SuiTweak = (o, m, r, a) => {
      if (m === SUI_LIST_DYNAMIC_FIELDS && o === MYSTEN) asked.push(`${listingAskedOf(r).parent} ${listingAskedOf(r).pageSize} ${listingAskedOf(r).token}`);
      return listing(CONFIG.object, pages)(o, m, r, a);
    };
    const r = await run(tweak, withConfigFields([recordedExecutor, SECOND, THIRD]));
    expect(r.failures).toEqual([]);
    expect(asked.filter((x) => x.startsWith(CONFIG.object))).toEqual([0, 1, 2].map((i) => `${CONFIG.object} ${SUI_DYNAMIC_FIELD_PAGE_SIZE} ${i === 0 ? '' : Buffer.from(token(i)).toString('hex')}`));
    expect(r.lines.some((l) => l.includes(`${CONFIG.name} on Sui via ${HOST(MYSTEN)}: 3 dynamic fields`))).toBe(true);
    // The recorded fields on the third page only: the first two pages' THIRD is an added field.
    const extra = await run(tweak);
    expect(mine(extra, CONFIG.id).filter((f) => f.includes(`a dynamic field ${THIRD.fieldId}`))).toHaveLength(2);
  });

  it('a provider omitting pages (stopping early, or failing on a later page) fails; it never reads as a shorter list', async () => {
    const record = withConfigFields([recordedExecutor, SECOND, THIRD]);
    const full = listing(CONFIG.object, [[THIRD], [recordedExecutor, SECOND]], [MYSTEN]);
    // Suiscan gives the first page and no token.
    const early = await run(both(full, listing(CONFIG.object, [[THIRD]], [SUISCAN])), record);
    expect(mine(early, CONFIG.id)).toEqual([
      expect.stringContaining(`the recorded dynamic field ${recordedExecutor.fieldId} `),
      expect.stringContaining(`the recorded dynamic field ${SECOND.fieldId} `),
      `reviewed-programs ${CONFIG.id}: the two providers disagree on its dynamic fields (${[recordedExecutor.fieldId, SECOND.fieldId, THIRD.fieldId].sort().join(' ')} on ${HOST(MYSTEN)}; ${THIRD.fieldId} on ${HOST(SUISCAN)})`,
    ]);
    for (const f of mine(early, CONFIG.id).slice(0, 2)) expect(f).toContain(`isn't listed on ${HOST(SUISCAN)}: removed since, or the provider left it out`);
    // Suiscan fails on the second page: nothing of its listing is used.
    const failing = await run(both(full, listing(CONFIG.object, (i) => (i === 0 ? encodeDynamicFieldsPage(CONFIG.object, [THIRD], token(1)) : new Error('UNAVAILABLE')), [SUISCAN])), record);
    expect(mine(failing, CONFIG.id)).toEqual([`reviewed-programs ${CONFIG.id}: ${HOST(SUISCAN)}: its dynamic fields couldn't be listed: UNAVAILABLE`, `reviewed-programs ${CONFIG.id}: only 1 of the 2 providers listed its dynamic fields: the check needs both`]);
    expect(failing.at).toEqual({});
  });

  it('a listing a provider doesn’t answer (an HTTP error, as the check’s fetch throws it): the check couldn’t run (unavailable), not "differs"; an error it doesn’t know stays failed', async () => {
    const down = await run((origin, method) => (method === SUI_LIST_DYNAMIC_FIELDS && origin === SUISCAN ? new ProviderDownError('HTTP 503', false) : undefined));
    expect(down.failures.length).toBeGreaterThan(0);
    expect(down.failures).toContain(`reviewed-programs ${CONFIG.id}: ${HOST(SUISCAN)}: its dynamic fields couldn't be listed: HTTP 503`);
    expect(down.verdict).toBe('unavailable');
    expect(down.down).toEqual([`${HOST(SUISCAN)} (Sui)`]);
    expect(down.affects.find((a) => a.startsWith(`${CONFIG.id} `))).toMatch(new RegExp(`^${CONFIG.id} wasn’t checked: a provider didn’t answer: `, 'u'));
    // Sorted by type only: an Error that only says "HTTP 503" is not a provider down.
    for (const e of [new Error('UNAVAILABLE'), new Error('HTTP 503')]) expect((await run((origin, method) => (method === SUI_LIST_DYNAMIC_FIELDS && origin === SUISCAN ? e : undefined))).verdict, e.message).toBe('failed');
  });

  it('a listing that never ends, gives a token twice, overfills a page or lists a field twice fails', async () => {
    const cases: [SuiTweak, RegExp][] = [
      [listing(CONFIG.object, (i) => encodeDynamicFieldsPage(CONFIG.object, [], token(i + 1))), new RegExp(`more than ${SUI_DYNAMIC_FIELD_MAX_PAGES} pages`, 'u')],
      [listing(CONFIG.object, () => encodeDynamicFieldsPage(CONFIG.object, [], token(1))), /a page token given twice/u],
      [listing(CONFIG.object, () => encodeDynamicFieldsPage(CONFIG.object, Array.from({ length: SUI_DYNAMIC_FIELD_PAGE_SIZE + 1 }, (_, i) => executorField(`0x${i.toString(16).padStart(64, '0')}`)))), /a page of 51, more than the 50 asked/u],
      [listing(CONFIG.object, [[recordedExecutor], [recordedExecutor]]), /listed twice/u],
      [listing(CONFIG.object, () => encodeDynamicFieldsPage(STATE.object, [recordedExecutor])), /a field of another parent/u],
      [listing(CONFIG.object, () => encodeDynamicFieldsPage(CONFIG.object, [{ ...recordedExecutor, kind: 'object' }])), /an object field without its child/u],
      [listing(CONFIG.object, () => encodeDynamicFieldsPage(CONFIG.object, [{ ...recordedExecutor, nameType: 'not a type' }])), /a field name or type out of shape/u],
      [listing(CONFIG.object, () => encodeDynamicFieldsPage(CONFIG.object, [{ ...recordedExecutor, childId: OTHER }])), /a value field with a child/u],
    ];
    for (const [tweak, why] of cases) {
      const r = await run(tweak);
      expect(mine(r, CONFIG.id).some((f) => why.test(f)), String(why)).toBe(true);
      expect(r.affects.some((a) => a.startsWith(CONFIG.id))).toBe(true);
    }
  });

  it('the record’s own rules: a shared object must list its fields, in order, at the ids their names make, holding the executor', () => {
    const swap = (f: (p: (typeof R.programs)[number]) => (typeof R.programs)[number]): ReviewedProgramRecord => ({ ...R, programs: R.programs.map(f) });
    const { dynamicFields: _gone, ...unlisted } = STATE;
    expect(suiRecordProblems(swap((p) => (p.id === STATE.id ? unlisted : p)))).toEqual([`reviewed-programs ${STATE.id}: a shared object must record its dynamic fields (\`dynamicFields\`, \`[]\` for none)`]);
    expect(suiRecordProblems(withConfigFields([]))).toEqual([`reviewed-programs ${CONFIG.id}: its listing doesn't hold ${EXECUTOR.id} (${EXECUTOR.object}) under the same name`]);
    expect(suiRecordProblems(withConfigFields([recordedExecutor, { ...SECOND, fieldId: OTHER }]))[0]).toBe(`reviewed-programs ${CONFIG.id}: its dynamic field's name makes the id ${SECOND.fieldId}, not ${OTHER}`);
    const unsorted = swap((p) => (p.id === CONFIG.id ? { ...CONFIG, dynamicFields: [recordedExecutor, SECOND, THIRD].sort((x, y) => (x.fieldId < y.fieldId ? 1 : -1)) } : p));
    expect(suiRecordProblems(unsorted)).toContain(`reviewed-programs ${CONFIG.id}: its dynamic fields aren't in field id order, or one is there twice`);
    expect(suiRecordProblems(swap((p) => (p.id === ADMIN.id ? { ...ADMIN, dynamicFields: [] } : p)))).toEqual([`reviewed-programs ${ADMIN.id}: only a shared object's dynamic fields are listed`]);
  });

  it('every listed field’s value is read by a record of its own, or the entry says in words why not', () => {
    const swap = (f: (p: (typeof R.programs)[number]) => (typeof R.programs)[number]): ReviewedProgramRecord => ({ ...R, programs: R.programs.map(f) });
    const noRecord = `reviewed-programs ${CONFIG.id}: its dynamic field ${SECOND.fieldId} has no record reading its value (a sui-object at that id, parent ${CONFIG.object}, the same key and key type), and no \`unread\` saying why none is needed`;
    // A second executor listed but no record reading it: only its name would be compared, not whether it is on.
    expect(suiRecordProblems(withConfigFields([recordedExecutor, SECOND]))).toEqual([noRecord]);
    // The executor's own record at another key, or gone: its listed field is unread (and the reverse rule fails too).
    const otherKey = swap((p) => (p.id === EXECUTOR.id ? { ...EXECUTOR, dynamicField: { ...EXECUTOR.dynamicField!, keyType: `${OTHER}::asset_manager::ExecutorKey` } } : p));
    expect(suiRecordProblems(otherKey)).toContain(`reviewed-programs ${CONFIG.id}: its dynamic field ${EXECUTOR.object} has no record reading its value (a sui-object at that id, parent ${CONFIG.object}, the same key and key type), and no \`unread\` saying why none is needed`);
    // A record of the second executor: passes.
    const secondRecord: SuiObjectRecord = { ...EXECUTOR, id: 'second-executor', object: SECOND.fieldId, fields: { ...EXECUTOR.fields, id: SECOND.fieldId, name: { executor: OTHER } }, dynamicField: { ...EXECUTOR.dynamicField!, key: OTHER.slice(2) } };
    const withSecond = withConfigFields([recordedExecutor, SECOND]);
    expect(suiRecordProblems({ ...withSecond, programs: [...withSecond.programs, secondRecord] })).toEqual([]);
    // A waiver in words passes; a blank one is out of shape.
    expect(suiRecordProblems(withConfigFields([recordedExecutor, { ...SECOND, unread: 'a test waiver: the name alone is the setting' }]))).toEqual([]);
    expect(suiRecordProblems(withConfigFields([recordedExecutor, { ...SECOND, unread: '  ' }]))).toEqual([`reviewed-programs ${CONFIG.id}: its dynamic field ${SECOND.fieldId} is out of shape`]);
  });

  it('an object field needs a record of its child, owned by the field', () => {
    const field: SuiDynamicFieldRead = { kind: 'object', fieldId: OTHER, nameType: STRING_TYPE_ID, name: suiStringKey('vault'), valueType: `${OTHER}::vault::Vault`, childId: NEW_PACKAGE };
    const listed = withConfigFields([recordedExecutor, field]);
    expect(suiRecordProblems(listed)).toEqual([`reviewed-programs ${CONFIG.id}: its object field ${OTHER} has no record of its child ${NEW_PACKAGE} (owned by the field), and no \`unread\` saying why none is needed`]);
    const child: SuiObjectRecord = { kind: 'sui-object', id: 'child', name: 'child', network: 'sui', object: NEW_PACKAGE, type: field.valueType, owner: { kind: 'object', address: OTHER }, fields: { id: NEW_PACKAGE }, moving: [], objectVersion: 1, watch: false };
    expect(suiRecordProblems({ ...listed, programs: [...listed.programs, child] })).toEqual([]);
    // A child owned by someone else is not the field's.
    expect(suiRecordProblems({ ...listed, programs: [...listed.programs, { ...child, owner: { kind: 'object', address: CONFIG.object } }] })).toHaveLength(1);
  });

  it('a recorded field out of shape (an id that is none, a value field with a child, an object field without one)', () => {
    for (const bad of [{ ...recordedExecutor, fieldId: 'not an id' }, { ...recordedExecutor, childId: OTHER }, { ...recordedExecutor, kind: 'object' as const }, { ...recordedExecutor, name: 'xyz' }]) {
      expect(suiRecordProblems(withConfigFields([bad as SuiDynamicFieldRead]))).toContain(`reviewed-programs ${CONFIG.id}: its dynamic field ${bad.fieldId} is out of shape`);
    }
  });
});
