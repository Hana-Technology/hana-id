// pack:check's bundler check (scripts/pack-check.ts): builds entry.mjs with Vite and with webpack where @mysten/sui is
// not installed. Both must build: Vite turns a missing optional peer into a chunk that throws when loaded; webpack
// reports it as a warning because sui-peer.ts imports it inside a `try` block. Any error fails the check.
//
//   node build.mjs      (writes dist-vite/entry.js and dist-webpack/entry.js)
import { resolve } from 'node:path';
import { build } from 'vite';
import webpack from 'webpack';

await build({
  logLevel: 'error',
  configFile: false,
  build: { outDir: 'dist-vite', emptyOutDir: true, target: 'es2022', minify: false, rollupOptions: { input: 'entry.mjs', output: { format: 'es', entryFileNames: 'entry.js' } } },
});

const stats = await new Promise((done, fail) => {
  const compiler = webpack({
    mode: 'production',
    entry: './entry.mjs',
    target: ['web', 'es2022'],
    experiments: { outputModule: true },
    output: { path: resolve('dist-webpack'), filename: 'entry.js', module: true, chunkFormat: 'module' },
    optimization: { minimize: false },
    performance: { hints: false },
  });
  compiler.run((err, s) => (err ? fail(err) : compiler.close(() => done(s))));
});
const { errors = [], warnings = [] } = stats.toJson({ all: false, errors: true, warnings: true });
if (errors.length > 0) throw new Error(`webpack failed:\n${errors.map((e) => e.message).join('\n')}`);
// The only warnings allowed: @mysten/sui itself not found (the optional peer, imported inside a try block).
const others = warnings.filter((w) => !/Module not found: Error: Can't resolve '@mysten\/sui\/(transactions|grpc)'/u.test(w.message));
if (others.length > 0) throw new Error(`webpack warned:\n${others.map((w) => w.message).join('\n')}`);
console.log(`vite ok, webpack ok (${warnings.length} missing-peer warnings)`);
