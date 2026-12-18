// The upgrade watch on Sui (piece M5c), against the recorded mainnet answers (fixtures/sui-programs.json, replayed:
// never the network). The record passes as recorded; everything hostile fails closed, naming the program and the
// provider: a new package version, the UpgradeCap changed, a provider disagreeing, a malformed answer, a replayed old
// answer. A missing or unreadable answer is never "unchanged". Plus the record's own Sui rules, offline.
import { describe, expect, it } from 'vitest';
import { SODAX_NETWORKS, type SodaxSuiNetwork } from '@hana-id/core/decode';
import { lenField, varintField } from '@hana-id/core/sui-preview';
import { checkSuiPrograms, recordNetworkProblems, suiRecordProblems } from '../lib/reviewed-programs-check.ts';
import { REVIEWED_PROGRAM_RECORD, type ReviewedProgramRecord, type SuiMultisigRecord, type SuiObjectRecord, type SuiPackageRecord, type SuiUpgradeCapRecord } from '../lib/reviewed-programs-record.ts';
import { SUI_GET_OBJECT, SUI_SERVICE_INFO, type SuiObjectRead, parseSuiHead, parseSuiObject, suiJsonValue, suiMultisigAddress } from '../lib/sui-program-read.ts';
import { SUI_FIXTURE, type SuiTweak, askedOf, encodeHead, encodeJson, encodeObject, recordedHead, recordedObject, suiReplay } from './sui-programs-fixture.ts';

const R = REVIEWED_PROGRAM_RECORD;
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
const MULTISIG = sui.find((p): p is SuiMultisigRecord => p.kind === 'sui-multisig')!;
const ROW = SODAX_NETWORKS.find((n): n is SodaxSuiNetwork => n.kind === 'sui')!;
const NEW_PACKAGE = `0x${'ab'.repeat(32)}`;
const OTHER = `0x${'cd'.repeat(32)}`;

const run = (tweak?: SuiTweak, record: ReviewedProgramRecord = R) => {
  const replay = suiReplay(NOW_S, tweak);
  return checkSuiPrograms({ suiTransport: replay.transportOf, now: NOW, record }).then((r) => ({ ...r, seen: replay.seen }));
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
  it('pass on both providers, reading only (GetServiceInfo, GetObject), with no notice', async () => {
    const r = await run();
    expect(r.failures).toEqual([]);
    expect(r.affects).toEqual([]);
    expect(r.notices).toEqual([]);
    expect(r.at).toEqual({ sui: R.read.at.sui });
    expect(new Set(r.seen.map((s) => s.method))).toEqual(new Set([SUI_SERVICE_INFO, SUI_GET_OBJECT]));
    for (const p of sui.filter((x) => x.kind !== 'sui-multisig')) for (const o of [MYSTEN, SUISCAN]) expect(r.lines.some((l) => l.includes(p.name) && l.includes(`via ${HOST(o)}:`)), `${p.id} ${o}`).toBe(true);
  });

  it('are what the encoders write again (so the hostile answers below have the real shape)', () => {
    for (const c of SUI_FIXTURE.calls) {
      const answer = Uint8Array.from(Buffer.from(c.answer, 'base64'));
      if (c.method === SUI_SERVICE_INFO) {
        expect(parseSuiHead(encodeHead(parseSuiHead(answer)))).toEqual(parseSuiHead(answer));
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
    expect(r.affects).toEqual([`${CAP.id} differs or wasn’t read: no reviewed reading names it`]);
    expect(r.notices).toHaveLength(1);
    expect(r.notices[0]).toMatch(/object version of Sodax Sui asset manager UpgradeCap .* has moved since the record: it was 1144922992, it is 1144922997/u);
    expect(r.notices[0]).toMatch(/The check fails on this program/u);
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
    const used = await run(objectTweak(ADMIN.object, (o) => ({ ...o, version: o.version + 3n })));
    expect(used.failures).toEqual([]);
    expect(used.notices).toHaveLength(1);
    expect(used.notices[0]).toMatch(/Not a failure: the check passes/u);
    expect(used.notices[0]).toContain(`change \`objectVersion: ${ADMIN.objectVersion}\` in the ${ADMIN.id} entry to \`objectVersion: ${ADMIN.objectVersion + 3}\``);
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
    const r = await run(objectTweak(ADMIN.object, () => new Error('no answer in 10000 ms'), [SUISCAN]));
    expect(r.failures).toEqual([`reviewed-programs ${ADMIN.id}: ${HOST(SUISCAN)}: no answer in 10000 ms`, `reviewed-programs ${ADMIN.id}: only 1 of the 2 providers answered: the check needs both`]);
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
    const owner = swap((p) => (p.kind === 'sui-upgrade-cap' ? { ...p, owner: OTHER } : p));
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
    const cap = swap((p) => (p.kind === 'sui-upgrade-cap' ? { ...p, version: '12' } : p));
    expect(recordNetworkProblems(cap)).toEqual([`reviewed-programs ${CAP.id}: version 12 isn't the reviewed package's 11`]);
    const none = { ...R, programs: R.programs.filter((p) => p.kind !== 'sui-upgrade-cap') };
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
