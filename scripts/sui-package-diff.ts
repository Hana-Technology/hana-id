// sui-package-diff.ts <old package id> <new package id> [--out <dir>]
//
// Read-only (piece M5c): what changed between two versions of Sodax's Sui package, on both of the record's Sui
// mainnet providers. Run by a person when the upgrade watch fails on a new Sui package version (docs/operations.md
// "When Sodax upgrades its Sui package"). See lib/sui-package-diff.ts.
import { run } from './lib/cli.ts';
import { SUI_PACKAGE_DIFF_USAGE, suiPackageDiffMain } from './lib/sui-package-diff.ts';

run(async () => {
  process.exitCode = await suiPackageDiffMain(process.argv.slice(2));
}, SUI_PACKAGE_DIFF_USAGE);
