// One version for the four SDK packages (lockstep): sets `version` in each package.json and the `VERSION` constant in
// its source (web's is sent to the vault as `sdk` in `hana:hello`). docs/operations.md "Releasing the SDK packages".
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sdkAtLeast } from '@hana-id/core';
import { MAINNET_DEMO_SOLSUI_PRICES_SDK_MIN, MAINNET_DEMO_SONIC_SDK_MIN } from '@hana-id/core/demo-config';
import { SDK_PACKAGES } from './pack-check.ts';

/** Plain semver, with an optional prerelease (`0.2.0`, `1.0.0-rc.1`); no build metadata, no leading `v`. */
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z.-]+)?$/u;

export function checkVersion(version: string): void {
  if (!SEMVER.test(version)) throw new Error(`${JSON.stringify(version)} is not a version (x.y.z or x.y.z-pre)`);
}

/**
 * The SDK minimums this source already carries the SDK side of, though no release has shipped it yet: a version set
 * from this source must be at least each, or the release would hold code the vault never uses for it (an SDK below
 * such a minimum is sent the older view, so its newer check would never see what it was built for). Add a constant
 * here when its SDK side lands before its release; move it out once its release is tagged (`sdk-v<min>`). Both 0.10.0
 * gates stay until `sdk-v0.10.0`: the SOL and SUI book, and Sonic (146 and the eight-asset book).
 */
export const UNRELEASED_SDK_MINIMUMS: Readonly<Record<string, string>> = Object.freeze({ MAINNET_DEMO_SOLSUI_PRICES_SDK_MIN, MAINNET_DEMO_SONIC_SDK_MIN });

/**
 * SDK versions that must not be tagged or packed yet, each with why (shown as the refusal). The deploy console's tag
 * and tarball steps refuse a version listed here (heldSdkVersionProblem), read from the console's own checkout when it
 * starts; the PR that ends a hold removes its line. Empty: 0.10.0's hold (Sonic swaps) ended with Sonic's switch-on on
 * sandbox-dev, in the same PR, so the commit that is deployed and then tagged carries it.
 */
export const HELD_SDK_VERSIONS: Readonly<Record<string, string>> = Object.freeze({});

/** Why `version` may not be tagged or packed (it is in `held`, exactly), or null. */
export function heldSdkVersionProblem(version: string, held: Readonly<Record<string, string>> = HELD_SDK_VERSIONS): string | null {
  if (!Object.hasOwn(held, version)) return null;
  return `SDK ${version} is held: ${held[version]}. It is tagged only once its line is removed from HELD_SDK_VERSIONS (scripts/lib/sdk-version.ts)`;
}

/**
 * Throws when `version` is below one of UNRELEASED_SDK_MINIMUMS, by the vault's own rule (`sdkAtLeast`): a pre-release
 * of the minimum (`0.10.0-rc.1`) is below it, as the vault sends it the older view.
 */
export function checkSdkMinimums(version: string, minimums: Readonly<Record<string, string>> = UNRELEASED_SDK_MINIMUMS): void {
  for (const [name, min] of Object.entries(minimums)) {
    if (!sdkAtLeast(version, min)) throw new Error(`${version} is below ${name} (${min}): this source carries that SDK side, so release it as ${min} or later`);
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

/** A release version: plain x.y.z (what an `sdk-v<x.y.z>` tag names; no prerelease). */
export const RELEASE_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;

/**
 * The one version the four SDK packages say, read through `read` (a path under the repository root, its text or null):
 * each package.json's `name` and `version`, and its `VERSION` constant. All must agree and be x.y.z; otherwise why not.
 */
export function readSdkVersion(read: (path: string) => string | null): { version: string } | { problem: string } {
  const seen: string[] = [];
  for (const pkg of SDK_PACKAGES) {
    const text = read(join(pkg.dir, 'package.json'));
    let json: { name?: unknown; version?: unknown } | null = null;
    try {
      json = text === null ? null : (JSON.parse(text) as { name?: unknown; version?: unknown });
    } catch {
      json = null;
    }
    if (!json || typeof json !== 'object') return { problem: `${pkg.dir}/package.json can't be read` };
    if (json.name !== pkg.name) return { problem: `${pkg.dir}/package.json is not ${pkg.name}` };
    if (typeof json.version !== 'string') return { problem: `${pkg.name} has no version` };
    seen.push(`${pkg.name} ${json.version}`);
    const src = read(join(pkg.dir, pkg.versionFile));
    const constant = src === null ? null : (/^export const VERSION = '([^']*)';$/mu.exec(src)?.[1] ?? null);
    if (constant !== json.version) return { problem: `${pkg.name}'s VERSION (${constant ?? 'none'}) is not its package.json's ${json.version}` };
  }
  const versions = [...new Set(seen.map((s) => s.split(' ')[1]!))];
  if (versions.length !== 1) return { problem: `The four packages' versions differ: ${seen.join(', ')}` };
  if (!RELEASE_VERSION.test(versions[0]!)) return { problem: `${versions[0]} is not a release version (x.y.z)` };
  return { version: versions[0]! };
}
