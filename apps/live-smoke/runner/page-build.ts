// Builds the test calls page into a folder for the page server. The run's build goes through the package's own
// vite.config.ts, so its refusals (a testnet local*/sandbox* env, a pk_test_ key, the manifest's preview chains)
// stop the run as they stop `pnpm dev`. The output folder is under dist/ (gitignored), never deployed.
import { fileURLToPath } from 'node:url';
import { build, type InlineConfig } from 'vite';

export const PACKAGE_DIR = fileURLToPath(new URL('../', import.meta.url));
/** Holds one build folder per run (page-server.ts openRunPage), so two runs never write into each other's page. */
export const RUN_PAGES_DIR = fileURLToPath(new URL('../dist/', import.meta.url));

/** Builds the page with `overrides` over the package's config (tests pass `configFile: false` and their own define). */
export async function buildPage(outDir: string, overrides: InlineConfig = {}): Promise<void> {
  await build({
    root: PACKAGE_DIR,
    configFile: fileURLToPath(new URL('../vite.config.ts', import.meta.url)),
    logLevel: 'warn',
    ...overrides,
    build: { outDir, emptyOutDir: true, reportCompressedSize: false, ...overrides.build },
  });
}

/** The run's page for `env`, with the key from the shell (HANA_LIVE_SMOKE_PUBLISHABLE_KEY). */
export async function buildRunPage(env: string, outDir: string): Promise<void> {
  process.env.HANA_LIVE_SMOKE_ENV = env;
  await buildPage(outDir);
}
