// One version for the four SDK packages (lockstep): sets `version` in each package.json and the `VERSION` constant in
// its source (web's is sent to the vault as `sdk` in `hana:hello`). docs/operations.md "Releasing the SDK packages".
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MAINNET_DEMO_SOLSUI_PRICES_SDK_MIN } from '@hana-id/core/demo-config';
import { SDK_PACKAGES } from './pack-check.ts';

/** Plain semver, with an optional prerelease (`0.2.0`, `1.0.0-rc.1`); no build metadata, no leading `v`. */
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z.-]+)?$/u;

export function checkVersion(version: string): void {
  if (!SEMVER.test(version)) throw new Error(`${JSON.stringify(version)} is not a version (x.y.z or x.y.z-pre)`);
}

/**
 * The SDK minimums this source already carries the SDK side of, though no release has shipped it yet: a version set
 * from this source must be at least each, or the release would hold code the vault never uses for it (an SDK below
 * MAINNET_DEMO_SOLSUI_PRICES_SDK_MIN is sent the four-asset price view, so its six-asset check would never see SOL or
 * SUI). Move a constant out of this list once a release at or above it is tagged.
 */
export const UNRELEASED_SDK_MINIMUMS: Readonly<Record<string, string>> = Object.freeze({ MAINNET_DEMO_SOLSUI_PRICES_SDK_MIN });

const release = (v: string): [number, number, number] => v.split('-')[0]!.split('.').map(Number) as [number, number, number];

/** Throws when `version` (its x.y.z, a pre-release included) is below one of UNRELEASED_SDK_MINIMUMS. */
export function checkSdkMinimums(version: string, minimums: Readonly<Record<string, string>> = UNRELEASED_SDK_MINIMUMS): void {
  const v = release(version);
  for (const [name, min] of Object.entries(minimums)) {
    const m = release(min);
    const below = v[0] !== m[0] ? v[0] < m[0] : v[1] !== m[1] ? v[1] < m[1] : v[2] < m[2];
    if (below) throw new Error(`${version} is below ${name} (${min}): this source carries that SDK side, so release it as ${min} or later`);
  }
}

/** package.json text with its top-level `"version"` set; the rest of the file is kept byte for byte. */
export function withPackageVersion(text: string, version: string): string {
  const re = /^(  "version": )"[^"]*"/mu;
  if (!re.test(text)) throw new Error('package.json has no top-level "version"');
  return text.replace(re, `$1${JSON.stringify(version)}`);
}

/** Source text with `export const VERSION = '…';` set. */
export function withVersionConstant(text: string, version: string): string {
  const re = /^export const VERSION = '[^']*';$/mu;
  if (!re.test(text)) throw new Error("no `export const VERSION = '…';` line");
  return text.replace(re, `export const VERSION = '${version}';`);
}

/** Sets the version everywhere under `root`; returns the files written. */
export function setSdkVersion(root: string, version: string): string[] {
  checkVersion(version);
  checkSdkMinimums(version);
  const written: string[] = [];
  for (const pkg of SDK_PACKAGES) {
    for (const [file, edit] of [
      [join(pkg.dir, 'package.json'), withPackageVersion],
      [join(pkg.dir, pkg.versionFile), withVersionConstant],
    ] as const) {
      const path = join(root, file);
      const before = readFileSync(path, 'utf8');
      const after = edit(before, version);
      if (after !== before) {
        writeFileSync(path, after);
        written.push(file);
      }
    }
  }
  return written;
}
