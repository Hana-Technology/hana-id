// Runs deploy-contract and admin scope:register end to end against a stub RPC, a temp keychain and a temp .secrets
// root: checks the --yes gate (dry run sends nothing and writes nothing) and that no secret key reaches the output.
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { loadEnv } from '@hana-id/env';
import { KeyPair } from '@near-js/crypto';
import type { Action } from '@near-js/transactions';
import { parseCli } from '../lib/cli.ts';
import { scopeRegister, SCOPE_DRY_RUN_LINE } from '../lib/admin-scope.ts';
import { CARGO_NEAR_MISSING, CARGO_TARGET_DIR_VARS, cargoBuildWasm, cargoBuildWasmAsync, cargoNearProblem, DRY_RUN_LINE, type DeployRpc, deployMain } from '../lib/deploy-run.ts';
import { signerWasmProblem, wasmFunctionImports } from '../lib/wasm-imports.ts';
import { keysUpdaterFile, poolKeysFile, readKeysUpdater, readPoolKeys, readRelayerKeys, relayerKeysFile, writeRelayerKeys } from '../lib/keys.ts';
import { type AccessKeyListEntry, type AccountView, codeHashOf, type TxSigner } from '../lib/near.ts';
import { ACCOUNT_OWNER, GOVERNANCE_DEFAULT, NOW } from './sim-fixtures.ts';
import { testTempDir } from './temp.ts';
import { fakeSignerWasm, fakeWasm, importEntry, section, wasmOf } from './wasm-fixture.ts';

const m = {
  ...loadEnv('sandbox-dev'),
  ...ACCOUNT_OWNER,
  // The Google fields as an undeployed manifest has them; the real envs/sandbox-dev.json changes as it is deployed.
  googleClientIds: ['UNSET.apps.googleusercontent.com'],
  sharedGoogleClientIds: ['UNSET-shared.apps.googleusercontent.com'],
  consoleAudiences: [],
};
const NEAR = 10n ** 24n;
const mode = (p: string) => statSync(p).mode & 0o777;

interface SentTx {
  signer: string;
  receiver: string;
  actions: Action[];
}

let home: string;
let secretsRoot: string;
let wasm: string;
/** Full-access keys of signer/relayer/owner, written to the temp keychain. */
let fullKeys: Record<string, KeyPair>;

beforeEach(() => {
  const root = testTempDir('hana-id-deploy-');
  home = join(root, 'home');
  secretsRoot = join(root, 'repo');
  mkdirSync(secretsRoot);
  wasm = join(root, 'hana_signer.wasm');
  writeFileSync(wasm, fakeSignerWasm('deploy', 1000));
  const dir = join(home, '.near-credentials', 'testnet');
  mkdirSync(dir, { recursive: true });
  fullKeys = {};
  for (const account of [m.signer, m.relayer, m.owner]) {
    const k = KeyPair.fromRandom('ed25519');
    fullKeys[account] = k;
    writeFileSync(join(dir, `${account}.json`), JSON.stringify({ account_id: account, public_key: k.getPublicKey().toString(), private_key: k.toString() }), { mode: 0o600 });
  }
});

interface Chain {
  /** get_config result; null = not initialised (view fails like a code-less account). */
  config: object | null;
  codeHash: string;
  /** The signer's code doesn't change when the deploy goes through (a node lying, or someone else deploying). */
  deployedOther?: boolean;
  /** Extra access keys per account, on top of the full-access keychain key. */
  extraKeys?: Record<string, AccessKeyListEntry[]>;
}

function stubRpc(chain: Chain) {
  const sent: SentTx[] = [];
  const rpc: DeployRpc = {
    chainId: async () => 'testnet',
    account: async (id: string): Promise<AccountView> => ({ amount: (10n * NEAR).toString(), locked: '0', code_hash: id === m.signer ? chain.codeHash : '11111111111111111111111111111111', storage_usage: 0 }),
    accessKeys: async (id: string) => [
      ...(fullKeys[id] ? [{ public_key: fullKeys[id].getPublicKey().toString(), access_key: { nonce: 1, permission: 'FullAccess' as const } }] : []),
      ...(chain.extraKeys?.[id] ?? []),
    ],
    view: (async (_account: string, method: string) => {
      if (method === 'get_config') {
        if (!chain.config) throw new Error('CodeDoesNotExist');
        return chain.config;
      }
      // A governance contract with the manifest's watchdog and no updater key yet.
      if (method === 'get_governance' && chain.config) return { ...GOVERNANCE_DEFAULT, watchdogs: m.watchdogs!.map((account_id) => ({ account_id, confirm_from_ms: 0 })) };
      return null;
    }) as DeployRpc['view'],
    sendTx: async (signer: TxSigner, receiver: string, actions: Action[]) => {
      sent.push({ signer: signer.accountId, receiver, actions });
      for (const a of actions) if (a.deployContract && !chain.deployedOther) chain.codeHash = codeHashOf(a.deployContract.code);
      return { hash: `hash${sent.length}`, value: null };
    },
  };
  return { rpc, sent };
}

async function deploy(argv: string[], chain: Chain) {
  const { rpc, sent } = stubRpc(chain);
  const out: string[] = [];
  let built = 0;
  const code = await deployMain(argv, {
    loadManifest: () => m,
    rpc: () => rpc,
    log: (l) => out.push(l),
    home,
    secretsRoot,
    buildWasm: () => {
      built++;
      return wasm;
    },
    existingWasm: () => wasm,
    updateManifest: () => {
      throw new Error('no manifest edits in these tests');
    },
    now: () => NOW,
    sputnikCodeHash: 'AA4nA45vauiac3jdVwJTzSdUP3oj2r1fDaPAb2mHdgcH',
  });
  return { code, sent, out: out.join('\n'), built };
}

const initialised = {
  owner: m.owner,
  mpc: m.mpc,
  ckd_domain_id: m.ckdDomainId,
  change_delay_ms: m.changeDelayMs,
  sponsors: [],
  console_audiences: [],
  shared_clients: [],
  issuer_key_delay_ms: m.issuerKeyDelayMs,
  governance_delay_ms: m.governanceDelayMs,
  paused: false,
};

describe('deploy-contract --yes gate', () => {
  it('without --yes prints the plan, sends nothing, builds nothing and writes no .secrets', async () => {
    const r = await deploy([m.name], { config: null, codeHash: '11111111111111111111111111111111' });
    expect(r.code).toBe(0);
    expect(r.out).toContain('Plan:');
    expect(r.out).toContain(`Deploy wasm to ${m.signer}`);
    expect(r.out.trimEnd().endsWith(DRY_RUN_LINE)).toBe(true);
    expect(r.sent).toEqual([]);
    expect(r.built).toBe(0);
    expect(existsSync(join(secretsRoot, '.secrets'))).toBe(false);
  });

  it('a first deploy checks the code on chain against the wasm it sent', async () => {
    const r = await deploy([m.name, '--yes'], { config: null, codeHash: '11111111111111111111111111111111' });
    expect(r.code).toBe(0);
    expect(r.out).toMatch(new RegExp(`${m.signer} now runs [1-9A-HJ-NP-Za-km-z]+`, 'u'));
  });

  it('a first deploy stops when the chain runs other code than the wasm it sent', async () => {
    await expect(deploy([m.name, '--yes'], { config: null, codeHash: '11111111111111111111111111111111', deployedOther: true })).rejects.toThrow(/Deployed .* but .* runs 1{32}/u);
  });

  it('with --yes runs every planned step', async () => {
    const r = await deploy([m.name, '--yes'], { config: null, codeHash: '11111111111111111111111111111111' });
    expect(r.code).toBe(0);
    expect(r.built).toBe(1);
    expect(r.out).not.toContain(DRY_RUN_LINE);
    expect(r.sent.map((t) => `${t.signer}→${t.receiver}`)).toEqual([
      `${m.signer}→${m.signer}`, // deploy + new
      `${m.relayer}→${m.relayer}`, // session-pool relayer keys
      `${m.relayer}→${m.relayer}`, // owner-pool relayer keys
      `${m.relayer}→${m.relayer}`, // Home-pool relayer key
      `${m.owner}→${m.signer}`, // add_updater_key: the contract installs the keys-updater key
      `${m.owner}→${m.signer}`, // set_issuer
      `${m.owner}→${m.signer}`, // set_sponsors
    ]);
    expect(r.sent[0]?.actions.map((a) => a.enum)).toEqual(['deployContract', 'functionCall']);
    const init = JSON.parse(Buffer.from(r.sent[0]!.actions[1]!.functionCall!.args).toString()) as Record<string, unknown>;
    expect(init).toEqual({
      owner: m.owner,
      mpc: m.mpc,
      ckd_domain_id: m.ckdDomainId,
      change_delay_ms: m.changeDelayMs,
      issuer_key_delay_ms: 120_000,
      governance_delay_ms: 60_000,
      watchdogs: m.watchdogs,
      updater_keys: [],
    });
    const addUpdater = r.sent[4]!.actions[0]!.functionCall!;
    expect(addUpdater.methodName).toBe('add_updater_key');
    expect(JSON.parse(Buffer.from(addUpdater.args).toString())).toEqual({ public_key: readKeysUpdater(m.name, secretsRoot)!.publicKey });
    // No hand-made AddKey on the signer any more.
    expect(r.sent.filter((t) => t.receiver === m.signer).flatMap((t) => t.actions.map((a) => a.enum))).not.toContain('addKey');
    expect(r.sent[1]?.actions.map((a) => a.enum)).toEqual(['addKey', 'addKey', 'addKey']);
    expect(r.sent[2]?.actions.map((a) => a.enum)).toEqual(['addKey']);
  });

  it('adds each pool with its own method list, count and allowance', async () => {
    const r = await deploy([m.name, '--yes', '--relayer-keys', '2', '--relayer-allowance', '3', '--owner-relayer-keys', '2', '--owner-relayer-allowance', '0.25'], {
      config: initialised,
      codeHash: 'abc',
    });
    expect(r.code).toBe(0);
    const perm = (tx: SentTx | undefined) => tx?.actions.map((a) => a.addKey?.accessKey.permission.functionCall);
    const session = perm(r.sent[0]);
    const owner = perm(r.sent[1]);
    expect(session).toHaveLength(2);
    expect(owner).toHaveLength(2);
    expect(session?.[0]).toMatchObject({ receiverId: m.signer, methodNames: ['create_session', 'create_session_and_derive', 'derive_key', 'revoke_session', 'link_identity', 'cancel_link', 'unlink_identity', 'record_wallet_fingerprints', 'retire_root', 'cancel_retire_root'], allowance: 3n * NEAR });
    expect(owner?.[0]).toMatchObject({
      receiverId: m.signer,
      methodNames: ['propose_change', 'cancel_change', 'remove_client', 'disable_shared_login', 'execute_change'],
      allowance: NEAR / 4n,
    });
    // The two pools hold different keys, each in its own file.
    const sessionKeys = readPoolKeys(m.name, 'session', secretsRoot).map((k) => k.getPublicKey().toString());
    const ownerKeys = readPoolKeys(m.name, 'owner', secretsRoot).map((k) => k.getPublicKey().toString());
    expect(sessionKeys).toHaveLength(2);
    expect(ownerKeys).toHaveLength(2);
    expect(sessionKeys.filter((k) => ownerKeys.includes(k))).toEqual([]);
  });

  it('rejects bad pool flags', async () => {
    await expect(deploy([m.name, '--owner-relayer-keys', '0'], { config: initialised, codeHash: 'abc' })).rejects.toThrow('--owner-relayer-keys must be between 1 and 5');
    await expect(deploy([m.name, '--owner-relayer-allowance', '0'], { config: initialised, codeHash: 'abc' })).rejects.toThrow('--owner-relayer-allowance must be more than 0');
    await expect(deploy([m.name, '--relayer-allowance', 'lots'], { config: initialised, codeHash: 'abc' })).rejects.toThrow('--relayer-allowance must be a NEAR amount');
  });
});

// From near-sdk 5.27.0 on, near-sdk uses NEAR's host functions (sha256, panic_utf8) only when cargo-near builds it (`--cfg near`); a plain
// cargo build compiles to pure-Rust fallbacks not meant for on-chain use, so no such wasm may be deployed (D966).
describe('deploy-contract deploys only a cargo-near build of hana-signer', () => {
  const plainBuild = () => fakeWasm('plain cargo build', ['env.log_utf8', 'env.ed25519_verify'], 1000);

  it('wasm-imports reads the function imports and names what is missing', () => {
    expect(wasmFunctionImports(fakeSignerWasm('x'))).toEqual(['env.panic_utf8', 'env.sha256', 'env.log_utf8']);
    expect(signerWasmProblem(fakeSignerWasm('x'))).toBeNull();
    expect(signerWasmProblem(plainBuild())).toMatch(/does not import env\.panic_utf8 and env\.sha256: it was not built by cargo-near/u);
    expect(signerWasmProblem(fakeWasm('half', ['env.sha256']))).toMatch(/does not import env\.panic_utf8:/u);
    expect(signerWasmProblem(Buffer.alloc(1000))).toMatch(/not a readable wasm module/u);
  });

  it('refuses --wasm <path> without the host imports, before reading the chain', async () => {
    const bad = join(secretsRoot, 'plain.wasm');
    writeFileSync(bad, plainBuild());
    const r = deploy([m.name, '--wasm', bad, '--yes'], { config: null, codeHash: '11111111111111111111111111111111' });
    await expect(r).rejects.toThrow(/--wasm .*plain\.wasm: it does not import env\.panic_utf8 and env\.sha256/u);
  });

  it('refuses a built wasm without the host imports, and sends nothing', async () => {
    writeFileSync(wasm, plainBuild());
    const { rpc, sent } = stubRpc({ config: null, codeHash: '11111111111111111111111111111111' });
    const run = deployMain([m.name, '--yes'], {
      loadManifest: () => m,
      rpc: () => rpc,
      log: () => {},
      home,
      secretsRoot,
      buildWasm: () => wasm,
      existingWasm: () => wasm,
      updateManifest: () => {},
      now: () => NOW,
      sputnikCodeHash: 'AA4nA45vauiac3jdVwJTzSdUP3oj2r1fDaPAb2mHdgcH',
    });
    await expect(run).rejects.toThrow(/Refusing to deploy .*hana_signer\.wasm: it does not import env\.panic_utf8 and env\.sha256/u);
    expect(sent).toEqual([]);
  });

  it('refuses --skip-build when the built wasm lacks the host imports', async () => {
    writeFileSync(wasm, plainBuild());
    await expect(deploy([m.name, '--skip-build'], { config: null, codeHash: '11111111111111111111111111111111' })).rejects.toThrow(/--skip-build: .*it does not import/u);
  });

  it('fails the build when cargo-near is missing instead of falling back to plain cargo', () => {
    const lines: string[] = [];
    expect(() => cargoBuildWasm((l) => lines.push(l), () => null, { env: {} })).toThrow(CARGO_NEAR_MISSING);
    expect(CARGO_NEAR_MISSING).toContain('cargo install cargo-near --version 0.22.0 --locked');
    expect(lines).toEqual([]);
  });

  it('fails the build when cargo-near is not the pinned 0.22.0 (another version can build another code hash)', () => {
    expect(cargoNearProblem('cargo-near-near 0.22.0')).toBeNull();
    expect(cargoNearProblem('cargo-near-near 0.22.0\n')).toBeNull();
    expect(cargoNearProblem(null)).toBe(CARGO_NEAR_MISSING);
    expect(cargoNearProblem('cargo-near-near 0.23.0')).toBe(
      'cargo-near 0.23.0 is installed, but the contract must be built with cargo-near 0.22.0 (another version can build a different wasm). Install it: cargo install cargo-near --version 0.22.0 --locked',
    );
    expect(cargoNearProblem('cargo-near-near 0.22.0-rc.1')).toMatch(/^cargo-near 0\.22\.0-rc\.1 is installed, but/u);
    expect(cargoNearProblem('cargo-near')).toMatch(/^cargo-near's version could not be read \("cargo-near"\), but .* 0\.22\.0/u);
    const lines: string[] = [];
    expect(() => cargoBuildWasm((l) => lines.push(l), () => 'cargo-near-near 0.23.0', { env: {} })).toThrow(/cargo-near 0\.23\.0 is installed/u);
    expect(lines).toEqual([]);
  });

  describe('the build never hands back a wasm an earlier build left', () => {
    const PINNED = () => 'cargo-near-near 0.22.0';
    let out: string;
    beforeEach(() => {
      out = join(testTempDir('hana-cargo-'), 'hana_signer.wasm');
    });

    it('deletes the old wasm before building, and returns the one the build wrote', () => {
      writeFileSync(out, 'old build');
      const seen: (string | null)[] = [];
      const path = cargoBuildWasm(() => {}, PINNED, {
        env: {},
        wasm: out,
        run: (args) => {
          seen.push(existsSync(out) ? readFileSync(out, 'utf8') : null);
          expect(args).toEqual(['near', 'build', 'non-reproducible-wasm', '--no-abi']);
          writeFileSync(out, 'new build');
          return 0;
        },
      });
      expect(seen).toEqual([null]); // gone when cargo started
      expect(path).toBe(out);
      expect(readFileSync(out, 'utf8')).toBe('new build');
    });

    it('fails when the build leaves no wasm at the expected path (a target directory set in a cargo config), even if one was there before', () => {
      writeFileSync(out, 'old build');
      expect(() => cargoBuildWasm(() => {}, PINNED, { env: {}, wasm: out, run: () => 0 })).toThrow(/Build finished but .*hana_signer\.wasm is missing: is a target directory set elsewhere \(build\.target-dir in a cargo config\)\?/u);
      expect(existsSync(out)).toBe(false);
    });

    it.each(CARGO_TARGET_DIR_VARS.map((v) => [v]))('refuses with %s set, before building or deleting anything', (v) => {
      writeFileSync(out, 'old build');
      let ran = false;
      expect(() => cargoBuildWasm(() => {}, PINNED, { env: { [v]: '/elsewhere' }, wasm: out, run: () => { ran = true; return 0; } })).toThrow(`${v} is set: cargo would write the wasm somewhere else`);
      expect(ran).toBe(false);
      expect(readFileSync(out, 'utf8')).toBe('old build');
    });

    it('refuses with both set, naming both; an empty value is not set', () => {
      expect(() => cargoBuildWasm(() => {}, PINNED, { env: { CARGO_TARGET_DIR: '/a', CARGO_BUILD_TARGET_DIR: '/b' }, wasm: out, run: () => 0 })).toThrow('CARGO_TARGET_DIR and CARGO_BUILD_TARGET_DIR are set');
      expect(cargoBuildWasm(() => {}, PINNED, { env: { CARGO_TARGET_DIR: '' }, wasm: out, run: () => { writeFileSync(out, 'x'); return 0; } })).toBe(out);
    });

    it('fails on a failed build, with nothing left to mistake for it', () => {
      writeFileSync(out, 'old build');
      expect(() => cargoBuildWasm(() => {}, PINNED, { env: {}, wasm: out, run: () => 101 })).toThrow('Wasm build failed (exit 101)');
      expect(existsSync(out)).toBe(false);
    });

    // The deploy console's build (cargoBuildWasmAsync): the same checks before and after, the same command.
    it('the async build: the same command, the old wasm gone first, the one written returned', async () => {
      writeFileSync(out, 'old build');
      const lines: string[] = [];
      const seen: (string | null)[] = [];
      const path = await cargoBuildWasmAsync((l) => lines.push(l), {
        env: {},
        wasm: out,
        run: async (args) => {
          seen.push(existsSync(out) ? readFileSync(out, 'utf8') : null);
          expect(args).toEqual(['near', 'build', 'non-reproducible-wasm', '--no-abi']);
          writeFileSync(out, 'new build');
          return 0;
        },
      }, PINNED);
      expect(seen).toEqual([null]);
      expect(path).toBe(out);
      expect(lines).toEqual(['  $ cargo near build non-reproducible-wasm --no-abi']);
    });

    it('the async build refuses as the other does: another cargo-near, a moved target, a failed or stopped build, no wasm', async () => {
      let ran = 0;
      const run = (code: number | null, write = false) => async () => {
        ran++;
        if (write) writeFileSync(out, 'x');
        return code;
      };
      await expect(cargoBuildWasmAsync(() => {}, { env: {}, wasm: out, run: run(0, true) }, () => 'cargo-near-near 0.23.0')).rejects.toThrow(/cargo-near 0\.23\.0 is installed/u);
      await expect(cargoBuildWasmAsync(() => {}, { env: {}, wasm: out, run: run(0, true) }, () => null)).rejects.toThrow(CARGO_NEAR_MISSING);
      await expect(cargoBuildWasmAsync(() => {}, { env: { CARGO_TARGET_DIR: '/a' }, wasm: out, run: run(0, true) }, PINNED)).rejects.toThrow('CARGO_TARGET_DIR is set');
      expect(ran).toBe(0);
      writeFileSync(out, 'old build');
      await expect(cargoBuildWasmAsync(() => {}, { env: {}, wasm: out, run: run(101) }, PINNED)).rejects.toThrow('Wasm build failed (exit 101)');
      await expect(cargoBuildWasmAsync(() => {}, { env: {}, wasm: out, run: run(null) }, PINNED)).rejects.toThrow('Wasm build failed (exit null)');
      await expect(cargoBuildWasmAsync(() => {}, { env: {}, wasm: out, run: run(0) }, PINNED)).rejects.toThrow(/Build finished but .*hana_signer\.wasm is missing/u);
      expect(existsSync(out)).toBe(false);
    });
  });
});

// The guard's parser reads only what the import section holds, within its own length, so no bytes elsewhere in the
// file can pass for the imports a cargo-near build has.
describe('wasm-imports refuses a malformed import section', () => {
  const types = section(1, [1, 0x60, 0, 0]);
  const both = [...importEntry('env.panic_utf8'), ...importEntry('env.sha256')];

  it('accepts a well-formed one', () => {
    expect(wasmFunctionImports(wasmOf(types, section(2, [2, ...both])))).toEqual(['env.panic_utf8', 'env.sha256']);
  });

  it('refuses a version other than 1', () => {
    const bytes = fakeSignerWasm('v2');
    bytes[4] = 2;
    expect(signerWasmProblem(bytes)).toMatch(/not a readable wasm module \(not wasm version 1\)/u);
  });

  it('refuses an import section that declares two imports but holds none, with the names in the next section', () => {
    // Read past its end, the next bytes would parse as the two entries: a section of id 3 whose length byte is the
    // "e" of "env", padded so the rest of the file still parses.
    const next = [...both, ...new Array<number>(2 + 0x65 - both.length).fill(0)];
    const bytes = wasmOf(types, section(2, [2]), next);
    expect(signerWasmProblem(bytes)).toMatch(/not a readable wasm module \(truncated wasm\)/u);
  });

  it('refuses an import section with bytes left over after its entries', () => {
    const bytes = wasmOf(types, section(2, [2, ...both, 0]));
    expect(signerWasmProblem(bytes)).toMatch(/import section length does not match its entries/u);
  });

  it('refuses a second import section', () => {
    const bytes = wasmOf(types, section(2, [1, ...importEntry('env.panic_utf8')]), section(2, [1, ...importEntry('env.sha256')]));
    expect(signerWasmProblem(bytes)).toMatch(/more than one import section/u);
  });
});

describe('deploy-contract never prints secrets', () => {
  it('keeps generated relayer / keys-updater keys and keychain keys out of the output; files are 0600', async () => {
    const r = await deploy([m.name, '--yes'], { config: initialised, codeHash: 'abc' });
    expect(r.code).toBe(0);
    expect(r.sent.map((t) => t.receiver)).toEqual([m.relayer, m.relayer, m.relayer, m.signer, m.signer, m.signer]);

    const relayerKeys = readRelayerKeys(m.name, secretsRoot);
    expect(relayerKeys).toHaveLength(3);
    const ownerKeys = readPoolKeys(m.name, 'owner', secretsRoot);
    expect(ownerKeys).toHaveLength(1);
    const homeKeys = readPoolKeys(m.name, 'home', secretsRoot);
    expect(homeKeys).toHaveLength(1);
    expect(mode(poolKeysFile(m.name, 'home', secretsRoot))).toBe(0o600);
    expect(mode(poolKeysFile(m.name, 'owner', secretsRoot))).toBe(0o600);
    const updater = JSON.parse(readFileSync(keysUpdaterFile(m.name, secretsRoot), 'utf8')) as { private_key: string; public_key: string };
    expect(mode(relayerKeysFile(m.name, secretsRoot))).toBe(0o600);
    expect(mode(keysUpdaterFile(m.name, secretsRoot))).toBe(0o600);
    expect(mode(join(secretsRoot, '.secrets', m.name))).toBe(0o700);

    // Public keys are printed (so the output was captured) ...
    for (const k of [...relayerKeys, ...ownerKeys, ...homeKeys]) expect(r.out).toContain(k.getPublicKey().toString());
    expect(r.out).toContain(updater.public_key);
    // ... secret keys never are, nor any part of them.
    const secrets = [...relayerKeys.map((k) => k.toString()), ...ownerKeys.map((k) => k.toString()), ...homeKeys.map((k) => k.toString()), updater.private_key, ...Object.values(fullKeys).map((k) => k.toString())];
    for (const s of secrets) {
      expect(r.out).not.toContain(s);
      expect(r.out).not.toContain(s.slice('ed25519:'.length, 'ed25519:'.length + 20));
    }
  });
});

describe('deploy-contract replaces a relayer key whose permission is wrong', () => {
  const sessionMethods = 'create_session, create_session_and_derive, derive_key, revoke_session, link_identity, cancel_link, unlink_identity, record_wallet_fingerprints, retire_root, cancel_retire_root';

  it('swaps it in one transaction (DeleteKey then AddKey), with the keys from the file', async () => {
    const old = KeyPair.fromRandom('ed25519');
    writeRelayerKeys(m.name, [old], secretsRoot);
    const extraKeys = {
      [m.relayer]: [
        {
          public_key: old.getPublicKey().toString(),
          access_key: { nonce: 5, permission: { FunctionCall: { allowance: null, receiver_id: 'old-signer.testnet', method_names: [] } } },
        },
      ],
    };
    const r = await deploy([m.name, '--yes', '--relayer-keys', '1', '--owner-relayer-keys', '1'], { config: initialised, codeHash: 'abc', extraKeys });
    expect(r.code).toBe(0);
    expect(r.out).toContain(`${old.getPublicKey().toString()} on ${m.relayer} is a function-call key for old-signer.testnet (ANY method), not for ${m.signer}: replaced`);
    expect(r.out).toContain('replace 1 key(s) (DeleteKey and AddKey in one transaction, no gap)');
    expect(r.out).toContain(`replaced ${old.getPublicKey().toString()}`);
    expect(r.out).not.toContain(old.toString());
    const swap = r.sent.find((t) => t.receiver === m.relayer && t.actions.some((a) => a.enum === 'deleteKey'));
    expect(swap?.actions.map((a) => a.enum)).toEqual(['deleteKey', 'addKey']);
    expect(swap?.actions[0]?.deleteKey?.publicKey.toString()).toBe(old.getPublicKey().toString());
    expect(swap?.actions[1]?.addKey?.publicKey.toString()).toBe(old.getPublicKey().toString());
    expect(swap?.actions[1]?.addKey?.accessKey.permission.functionCall?.methodNames.join(', ')).toBe(sessionMethods);
  });

  it('replaces a key from an earlier allowlist in place, and states the new list', async () => {
    const old = KeyPair.fromRandom('ed25519');
    writeRelayerKeys(m.name, [old], secretsRoot);
    const a2 = ['create_session', 'derive_key', 'revoke_session', 'prune_sessions'];
    const extraKeys = {
      [m.relayer]: [{ public_key: old.getPublicKey().toString(), access_key: { nonce: 5, permission: { FunctionCall: { allowance: String(NEAR), receiver_id: m.signer, method_names: a2 } } } }],
    };
    const r = await deploy([m.name, '--yes', '--relayer-keys', '1', '--owner-relayer-keys', '1'], { config: initialised, codeHash: 'abc', extraKeys });
    expect(r.code).toBe(0);
    expect(r.out).toContain(`has methods ${a2.join(', ')}; expected ${sessionMethods}`);
    expect(r.out).not.toContain(old.toString());
    expect(r.sent.filter((t) => t.receiver === m.relayer).some((t) => t.actions.map((a) => a.enum).join() === 'deleteKey,addKey')).toBe(true);
  });

  it('still refuses a full-access key in a pool file: nothing is sent', async () => {
    const old = KeyPair.fromRandom('ed25519');
    writeRelayerKeys(m.name, [old], secretsRoot);
    const extraKeys = { [m.relayer]: [{ public_key: old.getPublicKey().toString(), access_key: { nonce: 5, permission: 'FullAccess' as const } }] };
    const r = await deploy([m.name, '--yes'], { config: initialised, codeHash: 'abc', extraKeys });
    expect(r.code).toBe(1);
    expect(r.out).toContain('with the wrong permission for the session pool');
    expect(r.out).toContain(`near account delete-keys ${m.relayer} public-keys ${old.getPublicKey().toString()}`);
    expect(r.out).not.toContain(old.toString());
    expect(r.sent).toEqual([]);
  });
});

describe('admin scope:register --yes gate', () => {
  const run = async (argv: string[]) => {
    const sent: SentTx[] = [];
    let rpcMade = 0;
    const out: string[] = [];
    await scopeRegister(m, parseCli(argv, { multiple: ['client', 'owner-near', 'owner-google'], booleans: ['yes', 'allow-shared'] }), {
      rpc: () => {
        rpcMade++;
        return {
          chainId: async () => 'testnet',
          view: (async () => null) as <T>() => Promise<T>,
          sendTx: async (signer: TxSigner, receiver: string, actions: Action[]) => {
            sent.push({ signer: signer.accountId, receiver, actions });
            return { hash: 'h', value: 's1' };
          },
        };
      },
      log: (l) => out.push(l),
      home,
    });
    return { sent, rpcMade, out: out.join('\n') };
  };
  const argv = ['--client', 'partner.apps.googleusercontent.com', '--owner-near', 'partner.testnet'];

  it('without --yes only prints the call', async () => {
    const r = await run(argv);
    expect(r.out).toContain('admin_register_scope({"owners":[{"Near":{"account_id":"partner.testnet"}}]');
    expect(r.out.trimEnd().endsWith(SCOPE_DRY_RUN_LINE)).toBe(true);
    expect(r.rpcMade).toBe(0);
    expect(r.sent).toEqual([]);
  });

  it('with --yes sends one admin_register_scope signed by the owner, without printing its key', async () => {
    const r = await run([...argv, '--yes']);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]).toMatchObject({ signer: m.owner, receiver: m.signer });
    expect(r.sent[0]?.actions[0]?.functionCall?.methodName).toBe('admin_register_scope');
    expect(r.out).toContain('Registered scope: s1');
    expect(r.out).not.toContain(fullKeys[m.owner]!.toString());
    const args = JSON.parse(Buffer.from(r.sent[0]!.actions[0]!.functionCall!.args).toString()) as unknown;
    expect(args).toEqual({ owners: [{ Near: { account_id: 'partner.testnet' } }], clients: [['google', 'partner.apps.googleusercontent.com']], scope_id: null, allow_shared: false });
  });

  it('--allow-shared with no --client registers a shared-only scope', async () => {
    const r = await run(['--allow-shared', '--owner-near', 'partner.testnet', '--yes']);
    const args = JSON.parse(Buffer.from(r.sent[0]!.actions[0]!.functionCall!.args).toString()) as unknown;
    expect(args).toEqual({ owners: [{ Near: { account_id: 'partner.testnet' } }], clients: [], scope_id: null, allow_shared: true });
    expect(r.out).toContain("through Hana's shared Google client only");
    expect(r.out).toContain('has no shared Google client yet'); // sandbox-dev's shared client is a placeholder
  });

  it('--allow-shared with --client keeps both login routes', async () => {
    const r = await run([...argv, '--allow-shared']);
    expect(r.out).toContain('"allow_shared":true');
    expect(r.out).toContain("and through Hana's shared client");
    expect(r.sent).toEqual([]);
  });

  it('refuses zero clients without --allow-shared, and the shared client as an own client', async () => {
    await expect(run(['--owner-near', 'partner.testnet'])).rejects.toThrow('--allow-shared');
    await expect(run(['--client', m.sharedGoogleClientIds[0]!, '--owner-near', 'partner.testnet'])).rejects.toThrow("is Hana's shared Google client");
  });
});
