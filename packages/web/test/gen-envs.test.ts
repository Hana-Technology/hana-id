import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { TEST_EVM_CHAINS } from '@hana-id/core';
import { type Manifest, evmPreviewOrigins, evmPreviewPageChains, LOCAL_EVM_CHAIN_IDS, loadEnv, manifestSchema, OP_STACK_TEST_CHAIN_IDS, PREVIEW_MAINNET_DEMO_EVM_CHAIN_IDS, PREVIEW_TEST_EVM_CHAIN_IDS, SPONSOR_TEST_EVM_CHAIN_IDS, solanaPreviewOrigins, suiPreviewOrigins } from '@hana-id/env';
import { PERMIT2_CODE_HASHES, PERMIT2_PINS_AWAITING_TECH_LEAD, PREVIEW_CHAINS, PREVIEW_MAINNET_DEMO_CHAINS, isPreviewChain, isPreviewMainnetDemoChain } from '@hana-id/core/evm-preview';
import { afterEach, describe, expect, it } from 'vitest';
import { ckdKeyProblem } from '../scripts/ckd-key.ts';
import { GENERATED_PATH, awaitingPinProblems, envsModule, hanaEnv, loadManifests, main, mainnetPreviewProblems, nearReviewedOf, packageEnvsProblem, placeholderProblems, mainnetCheckProblems, previewProblems, solanaPreviewProblems, sponsorProblems, suiPreviewProblems, writeAtomically } from '../scripts/gen-envs.ts';
import { REVIEWED_NEAR_DEPLOYS } from '@hana-id/core';
import { FIXTURE_DELEGATE, FIXTURE_PINNED_DELEGATES, FIXTURE_PINNED_DELEGATES_SONIC, FIXTURE_RELAYER, fixtureAddress, sonicSponsorFixture, sponsorFixture } from '../../env/src/evm-sponsor.fixture.ts';
import { MAINNET_PREVIEW_STATES, inMainnetPreviewState, mainnetPreviewStateOf } from '../../env/src/mainnet-preview.fixture.ts';
import type { HanaEnv } from '../src/hana-env.ts';
import { connectSources, previewOrigins } from '../src/auth/pages.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/**
 * sandbox-dev's checked-in manifest (D1070: its `approvalWindow` block has `simplerConsent` and `queueLine` on; D1076:
 * its `evm` block has the EVM preview on).
 */
const checkedInSandbox = loadEnv('sandbox-dev');
/** sandbox-dev without its dev-env switches (`approvalWindow`, `evm`): the base the other cases are built on, so they test one thing each. */
const sandbox: Manifest = manifestSchema.parse(Object.fromEntries(Object.entries(checkedInSandbox).filter(([k]) => k !== 'approvalWindow' && k !== 'evm')));

/** A validated manifest: sandbox-dev with overrides (undefined drops a field). */
function manifest(overrides: Record<string, unknown>): Manifest {
  const m: Record<string, unknown> = { ...sandbox, ...overrides };
  // A moved apiUrl would no longer match sandbox-dev's identity issuer; this test isn't about the identity token.
  if ('apiUrl' in overrides && !('identityToken' in overrides)) delete m.identityToken;
  // A moved (or dropped) authOrigin would no longer match sandbox-dev's passkey domain (D1068); tested below.
  if ('authOrigin' in overrides && !('passkey' in overrides)) delete m.passkey;
  for (const [k, v] of Object.entries(overrides)) if (v === undefined) delete m[k];
  return manifestSchema.parse(m);
}

const prod = manifest({ name: 'prod', vaultOrigin: 'https://vault.hana.example', authOrigin: 'https://auth.hana-login.example', admin: { ...sandbox.admin!, accessSessionDuration: undefined } });
const noOrigins = manifest({ name: 'sandbox-old', vaultOrigin: undefined, authOrigin: undefined });

/** Writes the module for `manifests` to a temp file and imports it. */
async function generated(manifests: Manifest[]): Promise<Readonly<Record<string, HanaEnv>>> {
  const dir = mkdtempSync(join(tmpdir(), 'hana-gen-envs-'));
  dirs.push(dir);
  const out = join(dir, 'envs.generated.ts');
  main({ manifests, out });
  return ((await import(pathToFileURL(out).href)) as { HANA_ENVS: Readonly<Record<string, HanaEnv>> }).HANA_ENVS;
}

describe('hanaEnv', () => {
  it('takes exactly the page constants from the manifest', () => {
    // D1070: two of sandbox-dev's approval-window switches are on; "Reject" first stays off until piece 6 (D1049).
    // D1076: its EVM preview is on (both chains, the design's two providers each), and the staff mainnet demo's (Base, Sonic).
    expect(hanaEnv(checkedInSandbox)).toEqual({ ...hanaEnv(sandbox), simplerConsent: true, queueLine: true, evmPreview: evmPreviewPageChains(checkedInSandbox.evm!.preview!), evmMainnetPreview: checkedInSandbox.evm!.mainnet!.preview!.chains });
    expect(hanaEnv(sandbox)).toEqual({
      name: 'sandbox-dev',
      network: 'testnet',
      apiUrl: sandbox.apiUrl,
      vaultOrigin: sandbox.vaultOrigin,
      authOrigin: sandbox.authOrigin,
      signer: sandbox.signer,
      relayer: sandbox.relayer,
      rpc: sandbox.rpc,
      rpcFallback: sandbox.rpcFallback,
      rpcFallbackSpares: sandbox.rpcFallbackSpares,
      ckdNetworkKey: sandbox.ckdNetworkKey,
      devEnv: true,
      // Present exactly when the manifest has an emailIssuer block.
      ...(sandbox.emailIssuer ? { emailIssuerUrl: sandbox.emailIssuer.url, emailIss: sandbox.emailIssuer.iss } : {}),
      // Present exactly when the manifest has the dashboard blocks (batch C11).
      ...(sandbox.files ? { filesOrigin: sandbox.files.origin } : {}),
      // D885: the reviewed, locked demo contracts core records for sandbox-dev.
      nearReviewed: { stamps: sandbox.near?.demoStamps, guestbook: sandbox.near?.demoGuestbook },
      // Present exactly when the manifest has the passkey block (sandbox-dev since D1068).
      ...(sandbox.passkey ? { passkey: { rpId: sandbox.passkey.rpId } } : {}),
    });
  });

  it('passes files.origin through as filesOrigin with the dashboard blocks, and leaves it out otherwise (C11)', () => {
    const files = { workerName: 'hana-id-files-x', origin: 'https://files.example', logosBucket: 'logos-x', statementsBucket: 'statements-x', exportsBucket: 'exports-x' };
    expect(hanaEnv({ ...sandbox, files })?.filesOrigin).toBe('https://files.example');
    expect(hanaEnv({ ...sandbox, files: undefined })).not.toHaveProperty('filesOrigin');
  });

  it('passes rpcFallback through when the manifest sets it, and leaves it out otherwise', async () => {
    // D977: sandbox-dev's second provider is dRPC (rpc.testnet.near.org until 2026-12-08: about 3.3 s a read).
    expect(sandbox.rpcFallback).toBe('https://near-testnet.drpc.org');
    // With an emailIssuer block rpcFallback is required (D263), so the no-fallback case drops the block too (and the
    // passkey block, which needs both).
    expect(hanaEnv(manifest({ name: 'sandbox-nofb', rpcFallback: undefined, rpcFallbackSpares: undefined, emailIssuer: undefined, passkey: undefined }))).not.toHaveProperty('rpcFallback');
    const withFallback = manifest({ name: 'sandbox-fb', rpcFallback: 'https://rpc.fallback.example' });
    expect(hanaEnv(withFallback)?.rpcFallback).toBe('https://rpc.fallback.example');
    expect((await generated([withFallback]))['sandbox-fb']?.rpcFallback).toBe('https://rpc.fallback.example');
  });

  it('passes rpcFallbackSpares through in order when the manifest sets them, and leaves them out otherwise', async () => {
    expect(sandbox.rpcFallbackSpares).toEqual(['https://api.zan.top/near-testnet']);
    const two = manifest({ name: 'sandbox-sp', rpcFallbackSpares: ['https://rpc.b.example', 'https://rpc.a.example'] });
    expect(hanaEnv(two)?.rpcFallbackSpares).toEqual(['https://rpc.b.example', 'https://rpc.a.example']);
    expect((await generated([two]))['sandbox-sp']?.rpcFallbackSpares).toEqual(['https://rpc.b.example', 'https://rpc.a.example']);
    expect(hanaEnv(manifest({ name: 'sandbox-nosp', rpcFallbackSpares: undefined }))).not.toHaveProperty('rpcFallbackSpares');
  });

  it('mirrors isDevEnv as devEnv', () => {
    expect(hanaEnv(prod)?.devEnv).toBe(false);
    expect(hanaEnv(manifest({ name: 'local-dev', apiUrl: 'http://127.0.0.1:8790', vaultOrigin: 'http://localhost:8787', authOrigin: 'http://localhost:8788' }))?.devEnv).toBe(true);
  });

  it('skips a manifest without the Hana origins', () => {
    expect(hanaEnv(noOrigins)).toBeNull();
  });
});

describe('envs.generated.ts', () => {
  it('holds every env with both origins, frozen, with signer, relayer and origins pinned', async () => {
    const envs = await generated([prod, noOrigins, sandbox]);
    expect(Object.keys(envs)).toEqual(['prod', 'sandbox-dev']);
    expect(envs['sandbox-dev']).toEqual(hanaEnv(sandbox));
    expect(envs.prod).toMatchObject({ signer: prod.signer, relayer: prod.relayer, vaultOrigin: 'https://vault.hana.example', authOrigin: 'https://auth.hana-login.example', devEnv: false });
    expect(Object.isFrozen(envs)).toBe(true);
    expect(Object.isFrozen(envs.prod)).toBe(true);
  });

  it('is empty when no env sets the origins', async () => {
    expect(await generated([noOrigins])).toEqual({});
  });

  it('carries only public manifest fields', () => {
    const text = envsModule([sandbox]);
    for (const secretish of ['owner', 'mpc', 'googleClientIds', 'consoleAudiences', 'cloudflare', sandbox.owner]) expect(text).not.toContain(secretish);
  });

  it('fails the build when an included env has an unusable CKD key', () => {
    const unset = manifest({ name: 'sandbox-x', ckdNetworkKey: 'UNSET-run-scripts/fetch-ckd-key.ts' });
    expect(() => envsModule([sandbox, unset])).toThrow(/sandbox-x\.json ckdNetworkKey is still the UNSET placeholder/u);
    expect(() => envsModule([manifest({ name: 'sandbox-y', ckdNetworkKey: 'ed25519:abc' })])).toThrow(/sandbox-y\.json ckdNetworkKey is not a valid bls12381g2 point/u);
    // An env without origins gets no pages, so its key doesn't block the others.
    expect(() => envsModule([sandbox, manifest({ name: 'sandbox-z', vaultOrigin: undefined, authOrigin: undefined, ckdNetworkKey: 'UNSET' })])).not.toThrow();
  });

  it('fails the build when an included env still has an UNSET placeholder value', () => {
    const unsetApi = manifest({ name: 'sandbox-u', apiUrl: 'https://UNSET.example' });
    expect(placeholderProblems(hanaEnv(unsetApi)!)).toEqual(['envs/sandbox-u.json apiUrl is still an UNSET placeholder.']);
    expect(() => envsModule([sandbox, unsetApi])).toThrow(/sandbox-u\.json apiUrl is still an UNSET placeholder/u);
    const unsetFallback = manifest({ name: 'sandbox-v', rpcFallback: 'https://UNSET-rpc.example' });
    expect(() => envsModule([unsetFallback])).toThrow(/sandbox-v\.json rpcFallback is still an UNSET placeholder/u);
    // Lower-case "unset" is part of real names (sunset.testnet), not the placeholder convention.
    expect(placeholderProblems(hanaEnv(manifest({ name: 'sandbox-s', signer: 'sunset.testnet' }))!)).toEqual([]);
    expect(placeholderProblems(hanaEnv(sandbox)!)).toEqual([]);
    // An env without origins isn't built, so its placeholders don't block the others.
    expect(() => envsModule([sandbox, manifest({ name: 'sandbox-w', vaultOrigin: undefined, authOrigin: undefined, apiUrl: 'https://UNSET.example' })])).not.toThrow();
  });

  it('the package build (--package) refuses no envs and local envs, and accepts the deployed ones', async () => {
    const local = manifest({ name: 'local-dev', apiUrl: 'http://127.0.0.1:8790', vaultOrigin: 'http://localhost:8787', authOrigin: 'http://localhost:8788' });
    expect(() => envsModule([noOrigins], { forPackage: true })).toThrow(/Can't build the @hana-id\/web package: no envs\/<env>\.json sets both/u);
    expect(() => envsModule([sandbox, local], { forPackage: true })).toThrow(/local-dev is a local \(loopback\) env/u);
    expect(envsModule([sandbox, local])).toContain('"local-dev"'); // the dev build keeps it
    expect(packageEnvsProblem([hanaEnv(sandbox)!, hanaEnv(prod)!])).toBeNull();
    expect(envsModule([sandbox, noOrigins], { forPackage: true })).toBe(envsModule([sandbox, noOrigins]));
    const dir = mkdtempSync(join(tmpdir(), 'hana-gen-envs-'));
    dirs.push(dir);
    expect(main({ manifests: [prod, noOrigins, sandbox], out: join(dir, 'envs.generated.ts'), forPackage: true })).toEqual(['prod', 'sandbox-dev']);
  });

  it('is generated from the real manifests by build, typecheck and test', async () => {
    expect(loadManifests().map((m) => m.name)).toContain('sandbox-dev');
    expect(readFileSync(GENERATED_PATH, 'utf8')).toBe(envsModule(loadManifests()));
    const { HANA_ENVS } = (await import('../src/envs.generated.ts')) as { HANA_ENVS: Readonly<Record<string, HanaEnv>> };
    expect(HANA_ENVS['sandbox-dev']).toEqual(hanaEnv(checkedInSandbox));
  });
});

describe('ckdKeyProblem (@hana-id/core)', () => {
  it('accepts the pinned sandbox-dev key', () => {
    expect(ckdKeyProblem(sandbox)).toBeNull();
  });

  it('refuses a bls12381g2:<base58> key that is not a valid G2 point', () => {
    expect(ckdKeyProblem({ name: 'sandbox-w', ckdNetworkKey: 'bls12381g2:abc' })).toMatch(/sandbox-w\.json ckdNetworkKey is not a valid bls12381g2 point/u);
  });
});

describe('writeAtomically (several packages regenerate the module at once while others read it)', () => {
  it('writes through a temp file renamed over the target, leaves nothing else, and skips an unchanged file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hana-gen-envs-'));
    try {
      const out = join(dir, 'envs.generated.ts');
      writeAtomically(out, 'one');
      expect(readFileSync(out, 'utf8')).toBe('one');
      writeAtomically(out, 'two');
      expect(readFileSync(out, 'utf8')).toBe('two');
      expect(readdirSync(dir)).toEqual(['envs.generated.ts']);
      // The same text again: not rewritten (its inode and mtime stay), so no reader can catch a write in progress.
      const before = statSync(out);
      writeAtomically(out, 'two');
      const after = statSync(out);
      expect([after.ino, after.mtimeMs]).toEqual([before.ino, before.mtimeMs]);
      // A changed one is a new file put in place (a rename), never the old one truncated.
      writeFileSync(join(dir, 'probe'), '');
      writeAtomically(out, 'three');
      expect(statSync(out).ino).not.toBe(after.ino);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('EVM gas sponsorship in the vault build (D834)', () => {
  const sponsored = manifest({ name: 'sandbox-evm', evm: { sponsor: sponsorFixture() } });

  it('the schema’s sponsorship chains are exactly core’s TEST_EVM_CHAINS, local and OP Stack ones among them', () => {
    expect([...SPONSOR_TEST_EVM_CHAIN_IDS].sort((a, b) => a - b)).toEqual(Object.keys(TEST_EVM_CHAINS).map(Number).sort((a, b) => a - b));
    for (const id of [...LOCAL_EVM_CHAIN_IDS, ...OP_STACK_TEST_CHAIN_IDS]) expect(Object.hasOwn(TEST_EVM_CHAINS, id), String(id)).toBe(true);
  });

  it('puts { chainId: { delegate, relayer } } into the env, and nothing without the block', () => {
    expect(hanaEnv(sponsored)?.evmSponsor).toEqual({ '84532': { delegate: FIXTURE_DELEGATE, relayer: FIXTURE_RELAYER, rpc: 'https://sepolia.base.org', rpcFallback: 'https://base-sepolia-rpc.publicnode.com' } });
    expect(hanaEnv(sandbox)).not.toHaveProperty('evmSponsor');
  });

  it('generates it only after checking the delegates against the pinned table', async () => {
    expect(() => envsModule([sandbox, sponsored])).toThrow(/sandbox-evm\.json has evm\.sponsor, but gen-envs was given no pinned delegate table/u);
    expect(() => envsModule([sponsored], { sponsorDelegates: {} })).toThrow(/no pinned delegate for chain 84532/u);
    expect(() => envsModule([sponsored], { sponsorDelegates: { 84532: { address: fixtureAddress('0bad') } } })).toThrow(/is not the pinned delegate/u);
    expect(envsModule([sandbox])).toBe(envsModule([sandbox], { sponsorDelegates: FIXTURE_PINNED_DELEGATES }));
    const dir = mkdtempSync(join(tmpdir(), 'hana-gen-envs-evm-'));
    dirs.push(dir);
    const out = join(dir, 'envs.generated.ts');
    main({ manifests: [sandbox, sponsored], out, sponsorDelegates: FIXTURE_PINNED_DELEGATES });
    const envs = ((await import(pathToFileURL(out).href)) as { HANA_ENVS: Readonly<Record<string, HanaEnv>> }).HANA_ENVS;
    expect(envs['sandbox-evm']?.evmSponsor).toEqual({ '84532': { delegate: FIXTURE_DELEGATE, relayer: FIXTURE_RELAYER, rpc: 'https://sepolia.base.org', rpcFallback: 'https://base-sepolia-rpc.publicnode.com' } });
    expect(envs['sandbox-dev']).not.toHaveProperty('evmSponsor');
  });

  it('main checks against core’s pinned table by default (no Base Sepolia entry yet, so 84532 is refused)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hana-gen-envs-evm-'));
    dirs.push(dir);
    expect(() => main({ manifests: [sandbox, sponsored], out: join(dir, 'envs.generated.ts') })).toThrow(/no pinned delegate for chain 84532/u);
    expect(() => main({ manifests: [sandbox], out: join(dir, 'envs.generated.ts') })).not.toThrow();
  });

  it('Sonic testnet (14601): built into the env with a fixture pin; main refuses it with core’s real table, so it stays off', async () => {
    const sonic = manifest({ name: 'sandbox-sonic', evm: { sponsor: sonicSponsorFixture() } });
    const page = { '14601': { delegate: FIXTURE_DELEGATE, relayer: FIXTURE_RELAYER, rpc: 'https://rpc.testnet.soniclabs.com', rpcFallback: 'https://sonic-testnet-v2.drpc.org' } };
    expect(hanaEnv(sonic)?.evmSponsor).toEqual(page);
    expect(() => envsModule([sonic], { sponsorDelegates: FIXTURE_PINNED_DELEGATES })).toThrow(/no pinned delegate for chain 14601/u);
    const dir = mkdtempSync(join(tmpdir(), 'hana-gen-envs-evm-'));
    dirs.push(dir);
    const out = join(dir, 'envs.generated.ts');
    expect(() => main({ manifests: [sandbox, sonic], out })).toThrow(/no pinned delegate for chain 14601/u);
    main({ manifests: [sandbox, sonic], out, sponsorDelegates: FIXTURE_PINNED_DELEGATES_SONIC });
    const envs = ((await import(pathToFileURL(out).href)) as { HANA_ENVS: Readonly<Record<string, HanaEnv>> }).HANA_ENVS;
    expect(envs['sandbox-sonic']?.evmSponsor).toEqual(page);
  });

  it('skips the check for an env the pages aren’t built for', () => {
    const noPages = manifest({ name: 'sandbox-nopages', vaultOrigin: undefined, authOrigin: undefined, evm: { sponsor: sponsorFixture() } });
    expect(sponsorProblems(noPages, undefined)).toEqual([]);
    expect(sponsorProblems(manifest({ name: 'sandbox-ph', evm: { sponsor: sponsorFixture() } }), { 84532: { address: FIXTURE_DELEGATE, placeholder: true } })).toEqual([`envs/sandbox-ph.json evm.sponsor.chains.84532.delegate ${FIXTURE_DELEGATE} is a placeholder entry of the pinned table, only for local* envs.`]);
    expect(sponsorProblems(sponsored, FIXTURE_PINNED_DELEGATES)).toEqual([]);
  });
});

describe('the EVM transaction preview’s switch in the build (D976 phase 2)', () => {
  const block = { chains: { '84532': { rpc: 'https://sepolia.base.org', rpcFallback: 'https://base-sepolia-rpc.publicnode.com' } } };
  const on = manifest({ name: 'sandbox-preview', evm: { preview: block } });

  it('the schema’s preview chains are exactly the engine’s (core PREVIEW_CHAINS)', () => {
    expect([...PREVIEW_TEST_EVM_CHAIN_IDS].sort()).toEqual(Object.keys(PREVIEW_CHAINS).map(Number).sort());
  });

  it('off without the block: no `evmPreview` in the page constants', async () => {
    expect(hanaEnv(sandbox)).not.toHaveProperty('evmPreview');
    expect(JSON.stringify(await generated([sandbox]))).not.toContain('evmPreview');
  });

  it('D1076: on in sandbox-dev’s pages only, with both chains’ two providers, and its build passes every check', async () => {
    const want = {
      '84532': { rpc: 'https://sepolia.base.org', rpcFallback: 'https://base-sepolia-rpc.publicnode.com' },
      '11155111': { rpc: 'https://ethereum-sepolia-rpc.publicnode.com', rpcFallback: 'https://sepolia.drpc.org' },
    };
    expect(hanaEnv(checkedInSandbox)?.evmPreview).toEqual(want);
    expect(previewProblems(checkedInSandbox)).toEqual([]);
    const all = await generated(loadManifests());
    expect(Object.keys(all).filter((n) => all[n]?.evmPreview !== undefined)).toEqual(['sandbox-dev']);
    expect(all['sandbox-dev']?.evmPreview).toEqual(want);
  });

  it('D1076: refused in a testnet env not named local*/sandbox* (a manifest that skipped the schema), naming the decision', () => {
    const staging = { ...on, name: 'staging' } as Manifest;
    expect(previewProblems(staging)).toEqual(['envs/staging.json: evm.preview is for local*/sandbox* envs only (D1076): switching the EVM transaction preview on for staging needs its own decision first.']);
    expect(() => envsModule([staging])).toThrow(/evm\.preview is for local\*\/sandbox\* envs only \(D1076\)/u);
  });

  it('D1076: refused when a chain it names has no Permit2 pin, so the build and the deploy (which builds the pages) stop', () => {
    const both = { ...on, evm: { preview: checkedInSandbox.evm!.preview! } } as Manifest;
    // Core's table has both chains (re-derived by the Tech Lead, 2026-12-15), and candidates' (Arbitrum Sepolia and
    // Sonic testnet, probe only: the manifest's list refuses them, so no build can switch them on).
    for (const id of Object.keys(PREVIEW_CHAINS)) expect(Object.hasOwn(PERMIT2_CODE_HASHES, id), id).toBe(true);
    // And the staff mainnet demo's Base and Sonic mainnet (never in a manifest's `evm.preview`).
    expect(Object.keys(PERMIT2_CODE_HASHES).filter((id) => !Object.hasOwn(PREVIEW_CHAINS, id))).toEqual(['146', '8453', '14601', '421614']);
    expect(previewProblems(both)).toEqual([]);
    const missing = (id: number) => `envs/sandbox-preview.json evm.preview.chains.${id}: no Permit2 code hash is pinned for chain ${id} (PERMIT2_CODE_HASHES, docs/operations.md "Permit2 code hash pins"): pin it in a reviewed change before the preview is switched on for that chain.`;
    expect(previewProblems(both, {})).toEqual([missing(84532), missing(11155111)]);
    expect(previewProblems(both, { 84532: PERMIT2_CODE_HASHES[84532]! })).toEqual([missing(11155111)]);
    expect(() => envsModule([both], { permit2Pins: { 84532: PERMIT2_CODE_HASHES[84532]! } })).toThrow(/no Permit2 code hash is pinned for chain 11155111/u);
    expect(() => envsModule([checkedInSandbox], { permit2Pins: {} })).toThrow(/Can't build the Hana pages:\n.*chain 84532/u);
    // A manifest without the block needs no pin.
    expect(previewProblems(sandbox, {})).toEqual([]);
    expect(() => envsModule([sandbox], { permit2Pins: {} })).not.toThrow();
  });

  it('the staff mainnet demo’s chains (Base and Sonic mainnet) can’t be switched on by any manifest, in any env, with their real providers and core’s real pins', () => {
    expect(Object.keys(PREVIEW_MAINNET_DEMO_CHAINS)).toEqual(['146', '8453']);
    const demo = {
      '8453': { rpc: 'https://mainnet.base.org', rpcFallback: 'https://base-rpc.publicnode.com' },
      '146': { rpc: 'https://rpc.soniclabs.com', rpcFallback: 'https://sonic-rpc.publicnode.com' },
    };
    for (const [id, c] of Object.entries(demo)) {
      expect(isPreviewChain(Number(id)), id).toBe(false);
      // The schema refuses it in every env, sandbox-dev's name included.
      for (const name of ['sandbox-dev', 'local-dev']) expect(manifestSchema.safeParse({ ...checkedInSandbox, name, evm: { preview: { chains: { [id]: c } } } }).success, `${name} ${id}`).toBe(false);
      // A manifest that skipped the schema: the build refuses it (not a chain the engine runs on), though its pin is
      // re-derived (off the awaiting list since 2026-12-22).
      const m = { ...on, evm: { preview: { chains: { [id]: c } } } } as Manifest;
      expect(PERMIT2_PINS_AWAITING_TECH_LEAD, id).not.toContain(Number(id));
      expect(previewProblems(m)).toEqual([`envs/sandbox-preview.json evm.preview.chains.${id}: the preview's engine doesn't run on chain ${id}.`]);
      // With its pin awaiting, that refusal is added beside the engine's.
      expect(previewProblems(m, PERMIT2_CODE_HASHES, [Number(id)])).toEqual([
        `envs/sandbox-preview.json evm.preview.chains.${id}: the preview's engine doesn't run on chain ${id}.`,
        `envs/sandbox-preview.json evm.preview.chains.${id}: the Permit2 pin for chain ${id} awaits the Tech Lead's re-derive (PERMIT2_PINS_AWAITING_TECH_LEAD, docs/operations.md "Permit2 code hash pins"): the preview can't be switched on for that chain until then.`,
      ]);
      expect(() => envsModule([m])).toThrow(new RegExp(`the preview's engine doesn't run on chain ${id}`, 'u'));
    }
    // The checked-in manifests name none of them.
    for (const m of loadManifests()) for (const id of Object.keys(demo)) expect(Object.hasOwn(m.evm?.preview?.chains ?? {}, id), `${m.name} ${id}`).toBe(false);
  });

  it('a Permit2 pin awaiting the Tech Lead’s re-derive: refused for any chain the engine covers (every build), and for any env naming it', () => {
    // Today Arbitrum Sepolia alone, a candidate: nothing the engine covers, so every build goes ahead. (Sonic testnet's
    // pin left the list once the Tech Lead re-derived it, 2026-12-21; Base and Sonic mainnet's on 2026-12-22.)
    expect(PERMIT2_PINS_AWAITING_TECH_LEAD).toEqual([421614]);
    expect(Object.isFrozen(PERMIT2_PINS_AWAITING_TECH_LEAD)).toBe(true);
    expect(awaitingPinProblems()).toEqual([]);
    // Moved into PREVIEW_CHAINS while still awaiting: the build refuses, whatever the manifests.
    const refused = 'chain 421614 is in the preview\'s PREVIEW_CHAINS, but its Permit2 pin awaits the Tech Lead\'s re-derive (PERMIT2_PINS_AWAITING_TECH_LEAD, docs/operations.md "Permit2 code hash pins").';
    expect(awaitingPinProblems([11155111, 84532, 421614])).toEqual([refused]);
    expect(awaitingPinProblems([11155111, 84532], [84532])).toEqual([refused.replace('421614', '84532')]);
    expect(awaitingPinProblems([11155111, 84532, 14601])).toEqual([]);
    // An env naming a chain whose pin awaits: refused, as the build and deploy:env's pre-flight both check.
    const both = { ...on, evm: { preview: checkedInSandbox.evm!.preview! } } as Manifest;
    expect(previewProblems(both, PERMIT2_CODE_HASHES, [84532])).toEqual([`envs/sandbox-preview.json evm.preview.chains.84532: the Permit2 pin for chain 84532 awaits the Tech Lead's re-derive (PERMIT2_PINS_AWAITING_TECH_LEAD, docs/operations.md "Permit2 code hash pins"): the preview can't be switched on for that chain until then.`]);
    expect(previewProblems(both)).toEqual([]);
  });

  it('Sonic testnet (14601): its pin is re-derived, yet a manifest naming it (one that skipped the schema) is still refused, so the build stops', () => {
    expect(PERMIT2_CODE_HASHES[14601]).toBe('0x87480a3e373d1c2f4029c4a51f60206bd2113b2c18d437ce0a3047ca599cdfc7');
    expect(PERMIT2_PINS_AWAITING_TECH_LEAD).not.toContain(14601);
    expect(Object.hasOwn(PREVIEW_CHAINS, '14601')).toBe(false);
    const sonic = { ...on, evm: { preview: { chains: { '14601': { rpc: 'https://rpc.testnet.soniclabs.com', rpcFallback: 'https://sonic-testnet-v2.drpc.org' } } } } } as unknown as Manifest;
    expect(previewProblems(sonic)).toEqual(['envs/sandbox-preview.json evm.preview.chains.14601: the preview\'s engine doesn\'t run on chain 14601.']);
    expect(() => envsModule([sonic])).toThrow(/Can't build the Hana pages:\n.*engine doesn't run on chain 14601/u);
  });

  it('on: the two providers per chain, as written', async () => {
    expect(hanaEnv(on)?.evmPreview).toEqual({ '84532': block.chains['84532'] });
    expect((await generated([on]))['sandbox-preview']?.evmPreview).toEqual({ '84532': block.chains['84532'] });
    expect(previewProblems(on)).toEqual([]);
  });

  it('a block the engine couldn’t use never builds (checked against core, not only the manifest’s rules)', () => {
    // The manifest's rules already refuse these; the build checks again with the engine's own (a parsed manifest is
    // the input, so a hand-made one stands in for a schema that would drift).
    const bad = { ...on, evm: { preview: { chains: { '8453': { rpc: 'https://a.example', rpcFallback: 'http://b.example.net' } } } } } as unknown as Manifest;
    expect(previewProblems(bad)).toEqual([
      "envs/sandbox-preview.json evm.preview.chains.8453: the preview's engine doesn't run on chain 8453.",
      "envs/sandbox-preview.json evm.preview.chains.8453.rpcFallback is not an endpoint the preview's engine accepts.",
    ]);
    // Were its Permit2 pin awaiting the Tech Lead, refused for that too.
    expect(previewProblems(bad, PERMIT2_CODE_HASHES, [8453])).toContain(
      'envs/sandbox-preview.json evm.preview.chains.8453: the Permit2 pin for chain 8453 awaits the Tech Lead\'s re-derive (PERMIT2_PINS_AWAITING_TECH_LEAD, docs/operations.md "Permit2 code hash pins"): the preview can\'t be switched on for that chain until then.',
    );
    expect(() => envsModule([bad])).toThrow(/the preview's engine doesn't run on chain 8453/u);
    // No pages, nothing to check.
    expect(previewProblems({ ...bad, vaultOrigin: undefined, authOrigin: undefined } as unknown as Manifest)).toEqual([]);
  });
});

describe('Journear’s reviewed NEAR contracts in the build (D885)', () => {
  // Each deployment record in core was checked by a person against exactly these accounts: deployed from the reviewed
  // source and locked (no access key left). A manifest that names another account fails here until that account is
  // reviewed (docs/operations.md "Adding a reviewed NEAR call"): never move a record to an account nobody checked.
  const REVIEWED_ACCOUNTS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
    'sandbox-dev': { stamps: 'hana-id-stamps-dev1.testnet', guestbook: 'hana-id-guestbook-dev1.testnet' },
  };

  it('every record is pinned to the account its manifest names, which is the one that was checked', () => {
    expect(Object.keys(REVIEWED_NEAR_DEPLOYS).sort()).toEqual(Object.keys(REVIEWED_ACCOUNTS).sort());
    for (const [env, record] of Object.entries(REVIEWED_NEAR_DEPLOYS)) {
      const m = loadEnv(env);
      expect(m.near?.demoStamps, `${env} near.demoStamps`).toBe(record.stamps ? REVIEWED_ACCOUNTS[env]?.stamps : undefined);
      expect(m.near?.demoGuestbook, `${env} near.demoGuestbook`).toBe(record.guestbook ? REVIEWED_ACCOUNTS[env]?.guestbook : undefined);
      expect(hanaEnv(m)?.nearReviewed).toEqual(REVIEWED_ACCOUNTS[env]);
    }
  });

  it('only an env with a record gets them, and only the contracts its record names that its manifest has', () => {
    expect(nearReviewedOf(manifest({ name: 'sandbox-other' }))).toEqual({});
    expect(hanaEnv(prod)).not.toHaveProperty('nearReviewed');
    const near = sandbox.near!;
    expect(nearReviewedOf({ ...sandbox, near: { ...near, demoStamps: undefined } })).toEqual({ nearReviewed: { guestbook: near.demoGuestbook } });
    expect(nearReviewedOf({ ...sandbox, near: undefined })).toEqual({});
  });

  it('the build refuses a manifest that names another account than the one checked, or an env off testnet', () => {
    const near = sandbox.near!;
    const moved = { ...sandbox, near: { ...near, demoStamps: 'hana-id-stamps-dev2.testnet' } };
    expect(() => nearReviewedOf(moved)).toThrow(/near\.demoStamps hana-id-stamps-dev2\.testnet is not the account core's REVIEWED_NEAR_DEPLOYS was checked against/u);
    expect(() => hanaEnv(moved)).toThrow(/not the account/u);
    expect(() => nearReviewedOf({ ...sandbox, near: { ...near, demoGuestbook: 'hana-id-guestbook-dev1.testnet.evil.testnet' } })).toThrow(/near\.demoGuestbook/u);
    expect(() => nearReviewedOf({ ...sandbox, network: 'mainnet' as never })).toThrow(/reviewed calls are testnet only/u);
    // Each record holds the sha256 of the account it was checked against, never the name.
    for (const [env, record] of Object.entries(REVIEWED_NEAR_DEPLOYS)) {
      for (const [c, d] of Object.entries(record)) expect(d!.accountSha256, `${env} ${c}`).toBe(createHash('sha256').update(REVIEWED_ACCOUNTS[env]![c]!, 'utf8').digest('hex'));
    }
  });
});

describe('the passkey switch in the build (passkey-spec.md piece 6, P5-a)', () => {
  const rpId = new URL(sandbox.authOrigin!).hostname;
  // sandbox-dev has the block (D1068); its constants without it (its name kept: its reviewed NEAR contracts are
  // recorded by name).
  const on = sandbox;
  const off = manifest({ passkey: undefined });

  it('off: no `passkey` in the page constants of a manifest without the block, nor of any env in envs/ but sandbox-dev', async () => {
    expect(hanaEnv(off)).not.toHaveProperty('passkey');
    expect(JSON.stringify(await generated([off]))).not.toMatch(/"passkey"/u);
    for (const m of loadManifests()) if (m.name !== 'sandbox-dev') expect(hanaEnv(m) ?? {}, m.name).not.toHaveProperty('passkey');
  });

  it('on (sandbox-dev): the passkey domain, the auth origin’s exact host; every other constant as without it', async () => {
    expect(rpId).toBe('hana-id-auth-sandbox-dev.tingtc.workers.dev');
    expect(hanaEnv(on)?.passkey).toEqual({ rpId });
    expect(rpId).toBe(new URL(hanaEnv(on)!.authOrigin).hostname);
    const { passkey: _p, ...rest } = hanaEnv(on)!;
    expect(rest).toEqual(hanaEnv(off));
    expect((await generated([on]))['sandbox-dev']?.passkey).toEqual({ rpId });
    expect((await generated(loadManifests()))['sandbox-dev']?.passkey).toEqual({ rpId });
  });
});

describe('the reject-first switch in the build (D1049, simpler approvals piece 3)', () => {
  // sandbox-dev's own constants with the block added (its name kept: its reviewed NEAR contracts are recorded by name).
  const on = manifest({ approvalWindow: { rejectMainOnRed: true } });
  const explicitOff = manifest({ approvalWindow: { rejectMainOnRed: false } });

  it('off: no `rejectMainOnRed` in any env’s page constants (sandbox-dev and every manifest in envs/; off until piece 6, D1049 as kept by D1070)', async () => {
    expect(hanaEnv(sandbox)).not.toHaveProperty('rejectMainOnRed');
    expect(hanaEnv(checkedInSandbox)).not.toHaveProperty('rejectMainOnRed');
    for (const m of loadManifests()) expect(hanaEnv(m) ?? {}, m.name).not.toHaveProperty('rejectMainOnRed');
    expect(JSON.stringify(await generated(loadManifests()))).not.toContain('rejectMainOnRed');
  });

  it('explicitly off (false): the same constants as without the block', () => {
    expect(hanaEnv(explicitOff)).toEqual(hanaEnv(sandbox));
  });

  it('on: `rejectMainOnRed: true`; every other constant as without it', async () => {
    expect(hanaEnv(on)?.rejectMainOnRed).toBe(true);
    const { rejectMainOnRed: _r, ...rest } = hanaEnv(on)!;
    expect(rest).toEqual(hanaEnv(sandbox));
    expect((await generated([on]))['sandbox-dev']?.rejectMainOnRed).toBe(true);
  });
});

describe('the shorter automatic-approvals window’s switch in the build (D1058, simpler approvals piece 5)', () => {
  // sandbox-dev's own constants with the block added (its name kept: its reviewed NEAR contracts are recorded by name).
  const on = manifest({ approvalWindow: { simplerConsent: true } });
  const explicitOff = manifest({ approvalWindow: { simplerConsent: false } });
  const both = manifest({ approvalWindow: { rejectMainOnRed: true, simplerConsent: true } });

  it('on in sandbox-dev’s page constants only (D1070); off without the block and in every other manifest in envs/', async () => {
    expect(hanaEnv(sandbox)).not.toHaveProperty('simplerConsent');
    expect(hanaEnv(checkedInSandbox)?.simplerConsent).toBe(true);
    const manifests = loadManifests();
    expect(manifests.map((m) => m.name)).toContain('sandbox-dev');
    for (const m of manifests) {
      if (m.name === 'sandbox-dev') expect(hanaEnv(m)?.simplerConsent, m.name).toBe(true);
      else expect(hanaEnv(m) ?? {}, m.name).not.toHaveProperty('simplerConsent');
    }
    const built = await generated(manifests);
    for (const [name, env] of Object.entries(built)) {
      if (name === 'sandbox-dev') expect(env.simplerConsent, name).toBe(true);
      else expect(env, name).not.toHaveProperty('simplerConsent');
    }
  });

  it('explicitly off (false): the same constants as without the block', () => {
    expect(hanaEnv(explicitOff)).toEqual(hanaEnv(sandbox));
  });

  it('on: `simplerConsent: true`; every other constant as without it', async () => {
    expect(hanaEnv(on)?.simplerConsent).toBe(true);
    expect(hanaEnv(on)).not.toHaveProperty('rejectMainOnRed');
    const { simplerConsent: _s, ...rest } = hanaEnv(on)!;
    expect(rest).toEqual(hanaEnv(sandbox));
    expect((await generated([on]))['sandbox-dev']?.simplerConsent).toBe(true);
  });

  it('the two switches are independent: both on gives both constants and nothing else', () => {
    const { simplerConsent, rejectMainOnRed, ...rest } = hanaEnv(both)!;
    expect([simplerConsent, rejectMainOnRed]).toEqual([true, true]);
    expect(rest).toEqual(hanaEnv(sandbox));
  });
});

describe('the queue-line switch in the build (D1056, simpler approvals piece 7)', () => {
  const on = manifest({ approvalWindow: { queueLine: true } });
  const explicitOff = manifest({ approvalWindow: { queueLine: false } });
  const both = manifest({ approvalWindow: { rejectMainOnRed: true, queueLine: true } });

  it('on in sandbox-dev’s page constants only (D1070); off without the block and in every other manifest in envs/', async () => {
    expect(hanaEnv(sandbox)).not.toHaveProperty('queueLine');
    expect(hanaEnv(checkedInSandbox)?.queueLine).toBe(true);
    const manifests = loadManifests();
    expect(manifests.map((m) => m.name)).toContain('sandbox-dev');
    for (const m of manifests) {
      if (m.name === 'sandbox-dev') expect(hanaEnv(m)?.queueLine, m.name).toBe(true);
      else expect(hanaEnv(m) ?? {}, m.name).not.toHaveProperty('queueLine');
    }
    const built = await generated(manifests);
    for (const [name, env] of Object.entries(built)) {
      if (name === 'sandbox-dev') expect(env.queueLine, name).toBe(true);
      else expect(env, name).not.toHaveProperty('queueLine');
    }
  });

  it('explicitly off (false): the same constants as without the block', () => {
    expect(hanaEnv(explicitOff)).toEqual(hanaEnv(sandbox));
  });

  it('on: `queueLine: true`; every other constant as without it (reject-first untouched)', async () => {
    expect(hanaEnv(on)?.queueLine).toBe(true);
    expect(hanaEnv(on)).not.toHaveProperty('rejectMainOnRed');
    const { queueLine: _q, ...rest } = hanaEnv(on)!;
    expect(rest).toEqual(hanaEnv(sandbox));
    expect((await generated([on]))['sandbox-dev']?.queueLine).toBe(true);
  });

  it('with reject-first: both constants, independent of each other, through the written envs.generated.ts', async () => {
    const env = hanaEnv(both)!;
    expect(env.queueLine).toBe(true);
    expect(env.rejectMainOnRed).toBe(true);
    // The manifest (checked by the schema) → gen-envs' main → the module the pages import.
    const built = (await generated([both]))['sandbox-dev'];
    expect(built?.queueLine).toBe(true);
    expect(built?.rejectMainOnRed).toBe(true);
    expect((await generated([manifest({ approvalWindow: { rejectMainOnRed: true } })]))['sandbox-dev']).not.toHaveProperty('queueLine');
  });

  it('the schema refuses a non-boolean before it reaches the build', () => {
    expect(() => manifest({ approvalWindow: { queueLine: 'yes' } })).toThrow();
    expect(() => manifest({ approvalWindow: {} })).toThrow();
  });
});

describe('the reviewed-programs switch in the build (D1078, simpler approvals piece 6, piece C)', () => {
  const on = manifest({ approvalWindow: { reviewedPrograms: true } });
  const explicitOff = manifest({ approvalWindow: { reviewedPrograms: false } });

  it('off: no `reviewedPrograms` in any env’s page constants (sandbox-dev and every manifest in envs/; off at merge)', async () => {
    expect(hanaEnv(sandbox)).not.toHaveProperty('reviewedPrograms');
    expect(hanaEnv(checkedInSandbox)).not.toHaveProperty('reviewedPrograms');
    for (const m of loadManifests()) expect(hanaEnv(m) ?? {}, m.name).not.toHaveProperty('reviewedPrograms');
    expect(JSON.stringify(await generated(loadManifests()))).not.toContain('reviewedPrograms');
  });

  it('explicitly off (false): the same constants as without the block', () => {
    expect(hanaEnv(explicitOff)).toEqual(hanaEnv(sandbox));
  });

  it('on: `reviewedPrograms: true`; every other constant as without it', async () => {
    expect(hanaEnv(on)?.reviewedPrograms).toBe(true);
    const { reviewedPrograms: _r, ...rest } = hanaEnv(on)!;
    expect(rest).toEqual(hanaEnv(sandbox));
    expect((await generated([on]))['sandbox-dev']?.reviewedPrograms).toBe(true);
    expect(() => manifest({ approvalWindow: { reviewedPrograms: 'yes' } })).toThrow();
  });
});

describe('the early-layout switch in the build (D1245)', () => {
  const on = manifest({ approvalWindow: { earlyLayout: true } });
  const explicitOff = manifest({ approvalWindow: { earlyLayout: false } });

  it('off: no `earlyLayout` in any env’s page constants (sandbox-dev included, until Sodax’s testing period is over)', async () => {
    expect(hanaEnv(sandbox)).not.toHaveProperty('earlyLayout');
    expect(hanaEnv(checkedInSandbox)).not.toHaveProperty('earlyLayout');
    expect(JSON.stringify(await generated(loadManifests()))).not.toContain('earlyLayout');
  });

  it('explicitly off (false): the same constants as without the block', () => {
    expect(hanaEnv(explicitOff)).toEqual(hanaEnv(sandbox));
  });

  it('on: `earlyLayout: true`; every other constant as without it', async () => {
    const { earlyLayout, ...rest } = hanaEnv(on)!;
    expect(earlyLayout).toBe(true);
    expect(rest).toEqual(hanaEnv(sandbox));
    expect((await generated([on]))['sandbox-dev']?.earlyLayout).toBe(true);
    expect(() => manifest({ approvalWindow: { earlyLayout: 'yes' } })).toThrow();
  });
});

describe('the logos switch in the build (D1244)', () => {
  const on = manifest({ approvalWindow: { logos: true } });
  const explicitOff = manifest({ approvalWindow: { logos: false } });

  it('off: no `logos` in any env’s page constants (sandbox-dev included, until Sodax’s testing period is over)', async () => {
    expect(hanaEnv(sandbox)).not.toHaveProperty('logos');
    expect(hanaEnv(checkedInSandbox)).not.toHaveProperty('logos');
    expect(JSON.stringify(await generated(loadManifests()))).not.toContain('logos');
  });

  it('explicitly off (false): the same constants as without the block', () => {
    expect(hanaEnv(explicitOff)).toEqual(hanaEnv(sandbox));
  });

  it('on: `logos: true`; every other constant as without it', async () => {
    const { logos, ...rest } = hanaEnv(on)!;
    expect(logos).toBe(true);
    expect(rest).toEqual(hanaEnv(sandbox));
    expect((await generated([on]))['sandbox-dev']?.logos).toBe(true);
    expect(() => manifest({ approvalWindow: { logos: 'yes' } })).toThrow();
  });
});

describe('the Solana switch in the build (Solana phase 1)', () => {
  const block = { network: 'devnet', rpc: 'https://api.devnet.solana.com', rpcFallback: 'https://solana-devnet.gateway.tatum.io' } as const;
  const on = manifest({ solana: block });
  const onOne = manifest({ solana: { network: 'devnet', rpc: block.rpc } });

  it('off: no `solana` in any env’s page constants (every manifest in envs/; off at merge)', async () => {
    expect(hanaEnv(sandbox)).not.toHaveProperty('solana');
    for (const m of loadManifests()) expect(hanaEnv(m) ?? {}, m.name).not.toHaveProperty('solana');
    expect(JSON.stringify(await generated(loadManifests()))).not.toContain('"solana"');
  });

  it('on: the network and its providers; every other constant as without it', async () => {
    expect(hanaEnv(on)?.solana).toEqual(block);
    expect(hanaEnv(onOne)?.solana).toEqual({ network: 'devnet', rpc: block.rpc });
    const { solana: _s, ...rest } = hanaEnv(on)!;
    expect(rest).toEqual(hanaEnv(sandbox));
    expect((await generated([on]))['sandbox-dev']?.solana).toEqual(block);
  });

  it('refused outside local*/sandbox* even if a manifest skipped the schema', () => {
    const staging = { ...on, name: 'staging' } as Manifest;
    expect(() => envsModule([staging])).toThrow(/solana is for local\*\/sandbox\* envs only/u);
    expect(() => manifest({ name: 'staging', solana: block })).toThrow();
  });
});

describe('the Sui switch in the build (Sui phase 1)', () => {
  const block = { network: 'testnet', graphql: 'https://graphql.testnet.sui.io/graphql', graphqlFallback: 'https://sui-testnet.example.org/graphql' } as const;
  const on = manifest({ sui: block });
  const onOne = manifest({ sui: { network: 'testnet', graphql: block.graphql } });

  it('off: no `sui` in any env’s page constants (every manifest in envs/; off at merge)', async () => {
    expect(hanaEnv(sandbox)).not.toHaveProperty('sui');
    for (const m of loadManifests()) expect(hanaEnv(m) ?? {}, m.name).not.toHaveProperty('sui');
    expect(JSON.stringify(await generated(loadManifests()))).not.toContain('"sui"');
  });

  it('on: the network and its providers; every other constant as without it', async () => {
    expect(hanaEnv(on)?.sui).toEqual(block);
    expect(hanaEnv(onOne)?.sui).toEqual({ network: 'testnet', graphql: block.graphql });
    const { sui: _s, ...rest } = hanaEnv(on)!;
    expect(rest).toEqual(hanaEnv(sandbox));
    expect((await generated([on]))['sandbox-dev']?.sui).toEqual(block);
  });

  it('refused outside local*/sandbox* even if a manifest skipped the schema', () => {
    const staging = { ...on, name: 'staging' } as Manifest;
    expect(() => envsModule([staging])).toThrow(/sui is for local\*\/sandbox\* envs only/u);
    expect(() => manifest({ name: 'staging', sui: block })).toThrow();
  });
});

describe('the Solana test run in the build (Solana phase 2, `solana.preview`)', () => {
  const preview = { rpc: 'https://api.devnet.solana.com', rpcFallback: 'https://solana-devnet.api.onfinality.io/public' } as const;
  const on = manifest({ solana: { network: 'devnet', rpc: 'https://api.devnet.solana.com', preview } });

  it('off: no `solanaPreview` in any env’s page constants', async () => {
    for (const m of loadManifests()) expect(hanaEnv(m) ?? {}, m.name).not.toHaveProperty('solanaPreview');
    expect(hanaEnv(manifest({ solana: { network: 'devnet', rpc: preview.rpc } }))).not.toHaveProperty('solanaPreview');
    expect(JSON.stringify(await generated(loadManifests()))).not.toContain('solanaPreview');
  });

  it('on: its two providers as `solanaPreview`; the vault’s `solana` without them', async () => {
    expect(hanaEnv(on)?.solanaPreview).toEqual(preview);
    expect(hanaEnv(on)?.solana).toEqual({ network: 'devnet', rpc: preview.rpc });
    expect((await generated([on]))['sandbox-dev']?.solanaPreview).toEqual(preview);
  });

  it('an endpoint the test run’s transport refuses never builds, even if a manifest skipped the schema', () => {
    const bad = { ...on, solana: { ...on.solana, preview: { ...preview, rpcFallback: 'http://solana-devnet.example.org/public' } } } as Manifest;
    expect(solanaPreviewProblems(bad)).toEqual(['envs/sandbox-dev.json solana.preview.rpcFallback is not an endpoint the test run accepts.']);
    expect(() => envsModule([bad])).toThrow(/solana\.preview\.rpcFallback is not an endpoint/u);
    expect(solanaPreviewProblems(on)).toEqual([]);
  });
});

describe('the Sui test run in the build (Sui phase 2, `sui.preview`, D1112)', () => {
  const preview = { grpc: 'https://fullnode.testnet.sui.io', grpcFallback: 'https://testnet.sui.rpcpool.com' } as const;
  const on = manifest({ sui: { network: 'testnet', graphql: 'https://graphql.testnet.sui.io/graphql', preview } });

  it('off: no `suiPreview` in any env’s page constants', async () => {
    for (const m of loadManifests()) expect(hanaEnv(m) ?? {}, m.name).not.toHaveProperty('suiPreview');
    expect(hanaEnv(manifest({ sui: { network: 'testnet', graphql: 'https://graphql.testnet.sui.io/graphql' } }))).not.toHaveProperty('suiPreview');
    expect(JSON.stringify(await generated(loadManifests()))).not.toContain('suiPreview');
  });

  it('on: its two providers as `suiPreview`; the vault’s `sui` without them', async () => {
    expect(hanaEnv(on)?.suiPreview).toEqual(preview);
    expect(hanaEnv(on)?.sui).toEqual({ network: 'testnet', graphql: 'https://graphql.testnet.sui.io/graphql' });
    expect((await generated([on]))['sandbox-dev']?.suiPreview).toEqual(preview);
  });

  it('an endpoint the test run’s transport refuses never builds, even if a manifest skipped the schema', () => {
    for (const bad of ['http://fullnode.testnet.sui.io', 'https://fullnode.testnet.sui.io/v2']) {
      const m = { ...on, sui: { ...on.sui, preview: { ...preview, grpcFallback: bad } } } as Manifest;
      expect(suiPreviewProblems(m)).toEqual(['envs/sandbox-dev.json sui.preview.grpcFallback is not an endpoint the test run accepts.']);
      expect(() => envsModule([m])).toThrow(/sui\.preview\.grpcFallback is not an endpoint/u);
    }
    expect(suiPreviewProblems(on)).toEqual([]);
  });

  it('refused outside local*/sandbox* even if a manifest skipped the schema', () => {
    expect(() => envsModule([{ ...on, name: 'staging' } as Manifest])).toThrow(/sui is for local\*\/sandbox\* envs only/u);
  });
});

describe('the Solana and Sui mainnet providers in the build (M2b, D1164: `solana.mainnet`, `sui.mainnet`)', () => {
  const solMainnet = { rpc: 'https://solana-rpc.publicnode.com', rpcFallback: 'https://solana-mainnet.gateway.tatum.io' } as const;
  const suiMainnet = { grpc: 'https://fullnode.mainnet.sui.io', grpcFallback: 'https://rpc-mainnet.suiscan.xyz' } as const;
  const solana = { network: 'devnet', rpc: 'https://api.devnet.solana.com', mainnet: { ...solMainnet, preview: solMainnet } } as const;
  const sui = { network: 'testnet', graphql: 'https://graphql.testnet.sui.io/graphql', mainnet: { ...suiMainnet, preview: suiMainnet } } as const;
  const on = manifest({ solana, sui });
  const FIELDS = ['solanaMainnet', 'suiMainnet', 'solanaMainnetPreview', 'suiMainnetPreview'] as const;

  it('off: none of the four fields in any env’s page constants (every manifest in envs/; off at merge)', async () => {
    const all = JSON.stringify(await generated(loadManifests()));
    for (const f of FIELDS) {
      for (const m of loadManifests()) expect(hanaEnv(m) ?? {}, `${m.name} ${f}`).not.toHaveProperty(f);
      expect(all).not.toContain(f);
    }
    // The blocks without their sub-blocks give none either.
    const plain = hanaEnv(manifest({ solana: { network: 'devnet', rpc: solana.rpc }, sui: { network: 'testnet', graphql: sui.graphql } }))!;
    for (const f of FIELDS) expect(plain).not.toHaveProperty(f);
  });

  it('on: the four fields, each pair whole; every other constant as without the sub-blocks', async () => {
    const env = hanaEnv(on)!;
    expect(env.solanaMainnet).toEqual(solMainnet);
    expect(env.suiMainnet).toEqual(suiMainnet);
    expect(env.solanaMainnetPreview).toEqual(solMainnet);
    expect(env.suiMainnetPreview).toEqual(suiMainnet);
    // The test-network constants don't carry the mainnet ones.
    expect(env.solana).toEqual({ network: 'devnet', rpc: solana.rpc });
    expect(env.sui).toEqual({ network: 'testnet', graphql: sui.graphql });
    const { solanaMainnet: _a, suiMainnet: _b, solanaMainnetPreview: _c, suiMainnetPreview: _d, ...rest } = env;
    expect(rest).toEqual(hanaEnv(manifest({ solana: { network: 'devnet', rpc: solana.rpc }, sui: { network: 'testnet', graphql: sui.graphql } })));
    expect((await generated([on]))['sandbox-dev']?.solanaMainnet).toEqual(solMainnet);
    expect((await generated([on]))['sandbox-dev']?.suiMainnetPreview).toEqual(suiMainnet);
  });

  it('the vault pair without a test run gives no preview field', () => {
    const env = hanaEnv(manifest({ solana: { ...solana, mainnet: solMainnet }, sui: { ...sui, mainnet: suiMainnet } }))!;
    expect(env.solanaMainnet).toEqual(solMainnet);
    expect(env.suiMainnet).toEqual(suiMainnet);
    expect(env).not.toHaveProperty('solanaMainnetPreview');
    expect(env).not.toHaveProperty('suiMainnetPreview');
  });

  it('M3d: `demoSends` becomes solanaMainnetSends / suiMainnetSends, only when the manifest says true; no manifest in envs/ has it', async () => {
    const sends = manifest({ solana: { ...solana, mainnet: { ...solana.mainnet, demoSends: true } }, sui: { ...sui, mainnet: { ...sui.mainnet, demoSends: true } } });
    const env = hanaEnv(sends)!;
    expect(env.solanaMainnetSends).toBe(true);
    expect(env.suiMainnetSends).toBe(true);
    const { solanaMainnetSends: _s, suiMainnetSends: _u, ...rest } = env;
    expect(rest).toEqual(hanaEnv(on));
    expect(hanaEnv(on)).not.toHaveProperty('solanaMainnetSends');
    expect(hanaEnv(on)).not.toHaveProperty('suiMainnetSends');
    const all = JSON.stringify(await generated(loadManifests()));
    expect(all).not.toMatch(/MainnetSends|demoSends/u);
    for (const m of loadManifests()) expect(JSON.stringify(m)).not.toContain('demoSends');
    // Only `true`, only inside the mainnet block (which is itself dev-env only).
    expect(() => manifest({ solana: { ...solana, mainnet: { ...solana.mainnet, demoSends: false } } } as never)).toThrow();
    expect(() => manifest({ solana: { ...solana, demoSends: true } } as never)).toThrow();
    expect(() => manifest({ sui: { ...sui, mainnet: { ...sui.mainnet, demoSends: 'yes' } } } as never)).toThrow();
    expect(() => manifest({ name: 'staging', solana: { ...solana, mainnet: { ...solana.mainnet, demoSends: true } } } as never)).toThrow();
  });

  it('refused outside local*/sandbox* even if a manifest skipped the schema', () => {
    expect(() => envsModule([{ ...on, name: 'staging' } as Manifest])).toThrow(/solana is for local\*\/sandbox\* envs only/u);
    expect(() => envsModule([{ ...on, name: 'staging', solana: undefined } as Manifest])).toThrow(/sui is for local\*\/sandbox\* envs only/u);
    expect(() => envsModule([{ ...on, network: 'mainnet' } as unknown as Manifest])).toThrow(/testnet only/u);
    expect(() => manifest({ name: 'staging', solana })).toThrow();
    expect(() => manifest({ name: 'staging', sui })).toThrow();
  });

  it('/approve’s meta list from the page constants equals the auth Worker’s from the manifest (packages/env), with and without the sub-blocks', () => {
    const header = (m: Manifest) => [...new Set([...evmPreviewOrigins(m.evm?.preview), ...evmPreviewOrigins(m.evm?.mainnet?.preview), ...solanaPreviewOrigins(m.solana), ...suiPreviewOrigins(m.sui)])].sort();
    const testRuns = manifest({
      solana: { ...solana, preview: { rpc: 'https://api.devnet.solana.com', rpcFallback: 'https://solana-devnet.api.onfinality.io/public' } },
      sui: { ...sui, preview: { grpc: 'https://fullnode.testnet.sui.io', grpcFallback: 'https://testnet.sui.rpcpool.com' } },
    });
    const plain = manifest({ solana: { network: 'devnet', rpc: solana.rpc }, sui: { network: 'testnet', graphql: sui.graphql } });
    for (const m of [on, testRuns, plain, checkedInSandbox]) expect(previewOrigins(hanaEnv(m)!), m.name).toEqual(header(m));
    expect(previewOrigins(hanaEnv(on)!)).toEqual(['https://fullnode.mainnet.sui.io', 'https://rpc-mainnet.suiscan.xyz', 'https://solana-mainnet.gateway.tatum.io', 'https://solana-rpc.publicnode.com']);
    expect(previewOrigins(hanaEnv(plain)!)).toEqual([]);
    // In /approve's connect-src only, and only with the sub-blocks.
    expect(connectSources(hanaEnv(on)!, 'approve')).toEqual(expect.arrayContaining(previewOrigins(hanaEnv(on)!)));
    for (const page of ['login', 'email', 'export', 'home', 'share'] as const) expect(connectSources(hanaEnv(on)!, page).join(' '), page).not.toMatch(/publicnode|tatum|suiscan|mainnet\.sui/u);
    expect(connectSources(hanaEnv(plain)!, 'approve')).toEqual([]);
  });

  it('an endpoint the vault’s or the test run’s transport refuses never builds, even if a manifest skipped the schema', () => {
    const badSol = { ...on, solana: { ...on.solana, mainnet: { ...on.solana!.mainnet!, rpcFallback: 'http://solana-mainnet.example.org' } } } as Manifest;
    expect(mainnetCheckProblems(badSol)).toEqual(['envs/sandbox-dev.json solana.mainnet.rpcFallback is not an endpoint the vault accepts (https, no path or query).']);
    expect(() => envsModule([badSol])).toThrow(/solana\.mainnet\.rpcFallback is not an endpoint the vault accepts/u);
    // N3: a path or a query (where a key could ride) is refused as the schema refuses it.
    for (const bad of ['https://solana-mainnet.example.org/abc123', 'https://solana-mainnet.example.org/?api-key=x', 'https://solana-mainnet.example.org?', 'https://solana-mainnet.example.org/#k']) {
      const m = { ...on, solana: { ...on.solana, mainnet: { ...on.solana!.mainnet!, rpc: bad } } } as Manifest;
      expect(mainnetCheckProblems(m), bad).toEqual(['envs/sandbox-dev.json solana.mainnet.rpc is not an endpoint the vault accepts (https, no path or query).']);
    }
    expect(mainnetCheckProblems({ ...on, solana: { ...on.solana, mainnet: { ...on.solana!.mainnet!, rpc: 'https://solana-rpc.publicnode.com/' } } } as Manifest)).toEqual([]);
    for (const bad of ['http://fullnode.mainnet.sui.io', 'https://fullnode.mainnet.sui.io/v2']) {
      const m = { ...on, sui: { ...on.sui, mainnet: { ...on.sui!.mainnet!, grpc: bad } } } as Manifest;
      expect(mainnetCheckProblems(m)).toEqual(['envs/sandbox-dev.json sui.mainnet.grpc is not an endpoint the vault accepts.']);
      const p = { ...on, sui: { ...on.sui, mainnet: { ...on.sui!.mainnet!, preview: { ...suiMainnet, grpcFallback: bad } } } } as Manifest;
      expect(suiPreviewProblems(p)).toEqual(['envs/sandbox-dev.json sui.mainnet.preview.grpcFallback is not an endpoint the test run accepts.']);
      expect(() => envsModule([p])).toThrow(/sui\.mainnet\.preview\.grpcFallback/u);
    }
    const badPrev = { ...on, solana: { ...on.solana, mainnet: { ...on.solana!.mainnet!, preview: { ...solMainnet, rpc: 'http://solana-mainnet.example.org/public' } } } } as Manifest;
    expect(solanaPreviewProblems(badPrev)).toEqual(['envs/sandbox-dev.json solana.mainnet.preview.rpc is not an endpoint the test run accepts.']);
    expect(mainnetCheckProblems(on)).toEqual([]);
    expect(solanaPreviewProblems(on)).toEqual([]);
    expect(suiPreviewProblems(on)).toEqual([]);
  });

  it('D1173: the staff demo’s one Solana mainnet provider: no rpcFallback key at all in the pages, one origin, and its URL still checked', () => {
    const one = { rpc: solMainnet.rpc } as const;
    const m = manifest({ solana: { network: 'devnet', rpc: solana.rpc, mainnet: { ...one, preview: one } } });
    const env = hanaEnv(m)!;
    expect(env.solanaMainnet).toEqual(one);
    expect(env.solanaMainnetPreview).toEqual(one);
    expect(Object.keys(env.solanaMainnet!)).toEqual(['rpc']);
    expect(Object.keys(env.solanaMainnetPreview!)).toEqual(['rpc']);
    expect(previewOrigins(env)).toEqual([solMainnet.rpc]);
    expect(mainnetCheckProblems(m)).toEqual([]);
    expect(solanaPreviewProblems(m)).toEqual([]);
    // Past the schema (a manifest handed to the generators without it): the generators' own check still refuses them.
    const bad = { ...m, solana: { ...m.solana, mainnet: { rpc: 'https://solana-mainnet.example.org/?api-key=x', preview: { rpc: 'http://solana-mainnet.example.org/public' } } } } as Manifest;
    expect(mainnetCheckProblems(bad)).toEqual(['envs/sandbox-dev.json solana.mainnet.rpc is not an endpoint the vault accepts (https, no path or query).']);
    expect(solanaPreviewProblems(bad)).toEqual(['envs/sandbox-dev.json solana.mainnet.preview.rpc is not an endpoint the test run accepts.']);
  });
});

describe('the staff mainnet demo’s EVM preview in the build (`evm.mainnet.preview`)', () => {
  const base = { chains: { '8453': { rpc: 'https://mainnet.base.org', rpcFallback: 'https://base-rpc.publicnode.com' } } };
  const on = manifest({ evm: { mainnet: { preview: base } } });
  const PIN = `0x${'ab'.repeat(32)}`;
  const awaiting = (id: number) => `envs/sandbox-dev.json evm.mainnet.preview.chains.${id}: the Permit2 pin for chain ${id} awaits the Tech Lead's re-derive (PERMIT2_PINS_AWAITING_TECH_LEAD, docs/operations.md "Permit2 code hash pins"): the preview can't be switched on for that chain until then.`;

  it('the schema’s mainnet-demo chains are all in the engine’s table (core PREVIEW_MAINNET_DEMO_CHAINS), none a test network', () => {
    // A subset: the engine may run on a chain before the schema lets a manifest name it. Sonic mainnet (146) is in both
    // since the step that makes the block Sonic's one switch.
    expect(PREVIEW_MAINNET_DEMO_EVM_CHAIN_IDS).toEqual([8453, 146]);
    for (const id of PREVIEW_MAINNET_DEMO_EVM_CHAIN_IDS) expect(Object.hasOwn(PREVIEW_MAINNET_DEMO_CHAINS, id), String(id)).toBe(true);
    for (const id of PREVIEW_MAINNET_DEMO_EVM_CHAIN_IDS) expect(isPreviewChain(id), String(id)).toBe(false);
  });

  it('sandbox-dev alone names it, in one of its two reviewed states (Base alone, or Base and Sonic); the real build takes it and only its page has it', async () => {
    const { chains } = mainnetPreviewStateOf(checkedInSandbox);
    for (const m of loadManifests()) {
      if (m.name !== 'sandbox-dev') expect(m.evm?.mainnet, m.name).toBeUndefined();
      expect(mainnetPreviewProblems(m), m.name).toEqual([]);
    }
    expect(awaitingPinProblems(undefined, undefined, loadManifests())).toEqual([]);
    const all = await generated(loadManifests());
    expect(all['sandbox-dev']?.evmMainnetPreview).toEqual(chains);
    expect(Object.entries(all).filter(([, e]) => e.evmMainnetPreview !== undefined).map(([n]) => n)).toEqual(['sandbox-dev']);
  });

  it.each(MAINNET_PREVIEW_STATES)('the real manifests with sandbox-dev’s block as $name: built, exactly that block in its page alone; refused while a pin it names awaits the Tech Lead, or is missing', async (s) => {
    const manifests = loadManifests().map((m) => (m.name === 'sandbox-dev' ? manifestSchema.parse(inMainnetPreviewState(m, s)) : m));
    const all = await generated(manifests);
    expect(all['sandbox-dev']?.evmMainnetPreview).toEqual(s.chains);
    expect(Object.entries(all).filter(([, e]) => e.evmMainnetPreview !== undefined).map(([n]) => n)).toEqual(['sandbox-dev']);
    for (const id of s.ids) {
      expect(() => envsModule(manifests, { permit2Awaiting: [id] }), String(id)).toThrow(new RegExp(`envs/sandbox-dev\\.json evm\\.mainnet\\.preview\\.chains\\.${id}: the Permit2 pin for chain ${id} awaits the Tech Lead's re-derive`, 'u'));
      const { [id]: _gone, ...rest } = PERMIT2_CODE_HASHES;
      expect(() => envsModule(manifests, { permit2Pins: rest }), String(id)).toThrow(new RegExp(`evm\\.mainnet\\.preview\\.chains\\.${id}: no Permit2 code hash is pinned for chain ${id}`, 'u'));
    }
  });

  it('the page has `evmMainnetPreview` only with the block, exactly as written', () => {
    expect(hanaEnv(sandbox)).not.toHaveProperty('evmMainnetPreview');
    expect(hanaEnv(on)?.evmMainnetPreview).toEqual(base.chains);
    // The test networks' table is untouched by it.
    expect(hanaEnv(on)).not.toHaveProperty('evmPreview');
  });

  it('while Base mainnet’s pin awaits the Tech Lead, the block is refused (page build and the whole-build check)', () => {
    const held = [8453];
    expect(mainnetPreviewProblems(on, PERMIT2_CODE_HASHES, held)).toEqual([awaiting(8453)]);
    expect(() => envsModule([on], { permit2Awaiting: held })).toThrow(/evm\.mainnet\.preview\.chains\.8453: the Permit2 pin for chain 8453 awaits/u);
    // The whole-build check: an awaiting mainnet-demo chain any manifest names, with pages or not.
    const named = 'chain 8453 is in the preview\'s PREVIEW_MAINNET_DEMO_CHAINS and a manifest\'s evm.mainnet.preview names it, but its Permit2 pin awaits the Tech Lead\'s re-derive (PERMIT2_PINS_AWAITING_TECH_LEAD, docs/operations.md "Permit2 code hash pins").';
    expect(awaitingPinProblems(undefined, held, [on])).toEqual([named]);
    const noPages = { ...on, name: 'sandbox-old', vaultOrigin: undefined, authOrigin: undefined } as unknown as Manifest;
    expect(hanaEnv(noPages)).toBeNull();
    expect(mainnetPreviewProblems(noPages, PERMIT2_CODE_HASHES, held)).toEqual([]);
    expect(awaitingPinProblems(undefined, held, [noPages])).toEqual([named]);
    expect(() => envsModule([sandbox, noPages], { permit2Awaiting: held })).toThrow(/PREVIEW_MAINNET_DEMO_CHAINS and a manifest's evm\.mainnet\.preview names it/u);
    // Not named by any manifest: no refusal, though the pin awaits.
    expect(awaitingPinProblems(undefined, held, [sandbox])).toEqual([]);
    // Off the awaiting list: that check passes.
    expect(awaitingPinProblems(undefined, [], [on])).toEqual([]);
  });

  it('Sonic (146): while its pin awaits the Tech Lead, its block is refused by the page build and the whole-build check, alone or beside Base', () => {
    const sonicChains = { '146': { rpc: 'https://rpc.soniclabs.com', rpcFallback: 'https://sonic-rpc.publicnode.com' } };
    const sonic = { ...on, evm: { mainnet: { preview: { chains: sonicChains } } } } as unknown as Manifest;
    const held = [8453, 146];
    expect(mainnetPreviewProblems(sonic, PERMIT2_CODE_HASHES, held)).toEqual([awaiting(146)]);
    expect(() => envsModule([sonic], { permit2Awaiting: held })).toThrow(/evm\.mainnet\.preview\.chains\.146: the Permit2 pin for chain 146 awaits/u);
    expect(awaitingPinProblems(undefined, held, [sonic])).toEqual(['chain 146 is in the preview\'s PREVIEW_MAINNET_DEMO_CHAINS and a manifest\'s evm.mainnet.preview names it, but its Permit2 pin awaits the Tech Lead\'s re-derive (PERMIT2_PINS_AWAITING_TECH_LEAD, docs/operations.md "Permit2 code hash pins").']);
    const both = { ...on, evm: { mainnet: { preview: { chains: { ...base.chains, ...sonicChains } } } } } as unknown as Manifest;
    expect(mainnetPreviewProblems(both, PERMIT2_CODE_HASHES, held)).toEqual([awaiting(146), awaiting(8453)]);
    // Base's pin re-derived alone: Sonic's still refuses the build.
    expect(mainnetPreviewProblems(both, { ...PERMIT2_CODE_HASHES }, [146])).toEqual([awaiting(146)]);
  });

  it('with today’s pins (both re-derived by the Tech Lead on 2026-12-22) a block naming Base, Sonic or both builds', () => {
    expect(PERMIT2_PINS_AWAITING_TECH_LEAD).not.toContain(8453);
    expect(PERMIT2_PINS_AWAITING_TECH_LEAD).not.toContain(146);
    const sonicChains = { '146': { rpc: 'https://rpc.soniclabs.com', rpcFallback: 'https://sonic-rpc.publicnode.com' } };
    for (const chains of [base.chains, sonicChains, { ...base.chains, ...sonicChains }]) {
      const m = { ...on, evm: { mainnet: { preview: { chains } } } } as unknown as Manifest;
      expect(mainnetPreviewProblems(m)).toEqual([]);
      expect(awaitingPinProblems(undefined, undefined, [m])).toEqual([]);
    }
  });

  it('with the pin off the awaiting list (the Tech Lead’s later step), the block builds', () => {
    expect(mainnetPreviewProblems(on, { 8453: PIN }, [])).toEqual([]);
    expect(mainnetPreviewProblems(on, {}, [])).toEqual(['envs/sandbox-dev.json evm.mainnet.preview.chains.8453: no Permit2 code hash is pinned for chain 8453 (PERMIT2_CODE_HASHES, docs/operations.md "Permit2 code hash pins"): pin it in a reviewed change before the preview is switched on for that chain.']);
  });

  it('a manifest that skipped the schema: a chain off the engine’s mainnet-demo table, a test network, a URL the engine refuses, a non-dev env', () => {
    const chains = (c: Record<string, unknown>) => ({ ...on, evm: { mainnet: { preview: { chains: c } } } }) as unknown as Manifest;
    const pins = { 8453: PIN, 42161: PIN, 84532: PIN, 146: PIN };
    expect(mainnetPreviewProblems(chains({ '42161': base.chains['8453'] }), pins, [])).toEqual(['envs/sandbox-dev.json evm.mainnet.preview.chains.42161: chain 42161 is not in the preview\'s mainnet-demo table (PREVIEW_MAINNET_DEMO_CHAINS).']);
    // Sonic mainnet: the schema takes a block for it (the one Sonic switch), and with a pin off the awaiting list the
    // build would too; with today's awaiting list it is refused (below).
    expect(PREVIEW_MAINNET_DEMO_EVM_CHAIN_IDS).toContain(146);
    const sonicChains = { '146': { rpc: 'https://rpc.soniclabs.com', rpcFallback: 'https://sonic-rpc.publicnode.com' } };
    expect(manifestSchema.safeParse({ ...on, evm: { mainnet: { preview: { chains: sonicChains } } } }).success).toBe(true);
    expect(isPreviewMainnetDemoChain(146)).toBe(true);
    expect(mainnetPreviewProblems(chains(sonicChains), pins, [])).toEqual([]);
    expect(mainnetPreviewProblems(chains({ '84532': base.chains['8453'] }), pins, [])).toEqual(['envs/sandbox-dev.json evm.mainnet.preview.chains.84532: chain 84532 is not in the preview\'s mainnet-demo table (PREVIEW_MAINNET_DEMO_CHAINS).']);
    expect(mainnetPreviewProblems(chains({ '8453': { rpc: 'http://mainnet.base.org', rpcFallback: base.chains['8453'].rpcFallback } }), pins, [])).toEqual(['envs/sandbox-dev.json evm.mainnet.preview.chains.8453.rpc is not an endpoint the preview\'s engine accepts.']);
    expect(mainnetPreviewProblems({ ...on, name: 'staging' } as Manifest, pins, [])).toEqual([`envs/staging.json: evm.mainnet.preview is the staff mainnet demo's, for local*/sandbox* envs only: staging is not one.`]);
  });
});
