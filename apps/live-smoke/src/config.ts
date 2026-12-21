// The page's build-time configuration, resolved once by vite.config.ts from two shell variables and baked into the
// bundle as __HANA_LIVE_SMOKE__:
//
//   HANA_LIVE_SMOKE_ENV               envs/<name>.json, default sandbox-dev
//   HANA_LIVE_SMOKE_PUBLISHABLE_KEY   the live smoke test app's pk_test_ key (required)
//
// It refuses to build for an env that is not a testnet dev env (`local*`, `sandbox*`), for a key that is not a test
// key, and for a call chain that is not in the manifest's `evm.preview.chains`. Everything it returns is public. It
// takes the manifest as data (loading one needs Node), so the tests can hand it any shape. It imports nothing: Vite
// loads it natively with the config, before any bundling.

/** The preview chains the page calls on, in the order the buttons show: Base Sepolia, then Sepolia. */
export const LIVE_SMOKE_CHAIN_IDS: readonly number[] = Object.freeze([84532, 11155111]);

export const DEFAULT_ENV = 'sandbox-dev';

/** The only web address the page is served at: the test app lists exactly this origin. */
export const LIVE_SMOKE_PORT = 5176;
export const LIVE_SMOKE_ORIGIN = `http://localhost:${LIVE_SMOKE_PORT}`;

/** The manifest fields read here (a structural slice of @hana-id/env's Manifest). */
export interface LiveSmokeManifest {
  name: string;
  network: string;
  vaultOrigin?: string | undefined;
  evm?: { preview?: { chains: Readonly<Record<string, { rpc: string; rpcFallback: string }>> } | undefined } | undefined;
}

export interface LiveSmokeChain {
  id: number;
  /** The manifest's preview `rpc` for the chain: the SDK's chain config (every call is filled, so none is read). */
  rpcUrl: string;
}

export interface LiveSmokeConfig {
  /** createHana({ environment }). */
  environment: string;
  publishableKey: string;
  vaultOrigin: string;
  chains: LiveSmokeChain[];
}

/** Same rule as @hana-id/env's isDevEnv (test/config.test.ts keeps them equal). */
export const isDevEnvName = (name: string): boolean => /^(local|sandbox)/u.test(name);

/** A test app's publishable key: @hana-id/core's isPublishableKey for `pk_test_` only (the test keeps them equal). */
export const isTestKey = (v: string): boolean => /^pk_test_[1-9A-HJ-NP-Za-km-z]{16,64}$/u.test(v);

/** The configuration, or a thrown Error naming why the page must not be built for this env. */
export function liveSmokeConfig(m: LiveSmokeManifest, publishableKey: string | undefined, chainIds: readonly number[] = LIVE_SMOKE_CHAIN_IDS): LiveSmokeConfig {
  if (m.network !== 'testnet' || !isDevEnvName(m.name)) {
    throw new Error(`live smoke page: ${m.name} on ${m.network} is refused; it builds only for a testnet local*/sandbox* env`);
  }
  if (!m.vaultOrigin) throw new Error(`live smoke page: envs/${m.name}.json has no vaultOrigin`);
  const key = publishableKey?.trim() ?? '';
  if (!key) throw new Error('live smoke page: set HANA_LIVE_SMOKE_PUBLISHABLE_KEY to the live smoke test app\'s pk_test_ key');
  if (!isTestKey(key)) throw new Error('live smoke page: HANA_LIVE_SMOKE_PUBLISHABLE_KEY must be a pk_test_ key');
  const preview = m.evm?.preview?.chains ?? {};
  const chains = chainIds.map((id) => {
    const c = Object.hasOwn(preview, String(id)) ? preview[String(id)] : undefined;
    if (!c) throw new Error(`live smoke page: chain ${id} is not in envs/${m.name}.json evm.preview.chains`);
    return { id, rpcUrl: c.rpc };
  });
  return { environment: m.name, publishableKey: key, vaultOrigin: m.vaultOrigin, chains };
}
