#!/usr/bin/env node
// Writes artifacts.json (each fixture contract's runtime bytecode) from `forge build`'s out/:
//
//   forge build && node generate.mjs
//
// The anvil lane's artifacts.test.ts builds again into a temporary directory (when forge is installed) and fails if
// artifacts.json is stale. Test fixtures only: never deployed anywhere.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const CONTRACTS = ['PlainToken', 'FeeToken', 'LyingToken', 'RebasingToken', 'UnreadableToken', 'ClaimsUsdc', 'Router', 'RedPill', 'TimeBomb', 'Reverter', 'Collectible', 'MultiToken', 'OriginToken', 'NamedDrainer', 'Registry', 'WrappedCoin', 'OzV4Token', 'HidingApprover', 'MiniPermit2', 'PermitRouter', 'Marketplace', 'LyingCollectible', 'HidingCollectible', 'TwoForOne', 'GasHeavyCollectible', 'ClaimsUsdcCollectible', 'IndexedToken', 'PaddedDrainer', 'ReceivingDrainer', 'HonestReceiver', 'LoggingReceiver', 'PlainWeth'];

/** The artifacts from a forge out/ directory. */
export function artifacts(outDir) {
  const out = { source: 'packages/core/test-anvil/evm-preview/fixtures/src/Fixtures.sol', contracts: {} };
  for (const name of CONTRACTS) {
    const j = JSON.parse(readFileSync(join(outDir, 'Fixtures.sol', `${name}.json`), 'utf8'));
    out.compiler = j.metadata.compiler.version;
    out.contracts[name] = { abi: j.abi, runtime: j.deployedBytecode.object };
  }
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(join(HERE, 'artifacts.json'), `${JSON.stringify(artifacts(join(HERE, 'out')), null, 2)}\n`);
  console.log('wrote artifacts.json');
}
