// pnpm hooks for this workspace. Only `beforePacking`: `pnpm pack` builds the published package.json's dependency maps
// in whatever order its workspace rewrite finishes, so two packs of the same commit could differ byte for byte. Sorting
// the keys makes a tarball reproducible (the publish workflow compares a re-run's tarball with what npm already has).
// Nothing else in the manifest changes.
const DEPENDENCY_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'peerDependenciesMeta'];

/** The same object with its keys in code-point order. */
const sortedKeys = (o) => Object.fromEntries(Object.keys(o).sort().map((k) => [k, o[k]]));

export function beforePacking(manifest) {
  for (const field of DEPENDENCY_FIELDS) {
    const value = manifest[field];
    if (value && typeof value === 'object' && !Array.isArray(value)) manifest[field] = sortedKeys(value);
  }
  return manifest;
}

export const hooks = { beforePacking };
