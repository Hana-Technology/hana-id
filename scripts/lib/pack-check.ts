// The checks `pnpm run pack:check` (scripts/pack-check.ts) runs on each SDK tarball before installing it: what may be
// in it, its packed package.json, and no internal wording. docs/operations.md "Releasing the SDK packages".
import { builtinModules } from 'node:module';
import { declarationComments, publishedJs } from './sdk-build.ts';

/**
 * The published packages, in dependency order (each one's @hana-id deps come before it): directory, build outDir and
 * the source file holding its `VERSION` constant (kept equal to package.json by each package's index test).
 */
export const SDK_PACKAGES = [
  { name: '@hana-id/core', dir: 'packages/core', out: 'dist', versionFile: 'src/index.ts' },
  { name: '@hana-id/web', dir: 'packages/web', out: 'dist/lib', versionFile: 'src/version.ts' },
  { name: '@hana-id/react', dir: 'packages/react', out: 'dist', versionFile: 'src/index.ts' },
  { name: '@hana-id/sodax', dir: 'packages/sodax', out: 'dist', versionFile: 'src/index.ts' },
] as const;

export type SdkPackage = (typeof SDK_PACKAGES)[number];

/** Files that must never be in a tarball, with the reason (checked before the allowlist, for a clearer message). */
const FORBIDDEN: readonly [RegExp, string][] = [
  [/(^|\/)\.secrets(\/|$)/u, 'a .secrets file'],
  [/(^|\/)\.env(\.|$)|(^|\/)\.dev\.vars$/u, 'an env/dev-vars file'],
  [/(^|\/)envs\/[^/]+\.json$/u, 'a raw envs/*.json manifest'],
  [/(^|\/)(test|tests|__tests__|fixtures?)\//u, 'a test or fixture file'],
  [/\.(test|spec)\.[cm]?[jt]sx?(\.map)?$/u, 'a test file'],
  [/(^|\/)src\//u, 'a source file'],
  [/(^|\/)dist\/pages\//u, 'a Hana page bundle (served by Hana, never packed)'],
  [/(^|\/)node_modules\//u, 'node_modules'],
  [/\.map$/u, 'a source map (it carries the sources, with their internal notes)'],
];

/** Problems with a tarball's file list (paths relative to `package/`): the build, package.json, README.md and LICENSE. */
export function fileListProblems(pkg: SdkPackage, files: readonly string[]): string[] {
  const problems: string[] = [];
  const allowed = new RegExp(`^${pkg.out.replaceAll('/', '\\/')}\\/.+\\.(js|d\\.ts)$`, 'u');
  for (const f of files) {
    const bad = FORBIDDEN.find(([re]) => re.test(f));
    if (bad) problems.push(`${pkg.name}: ${f} is ${bad[1]}`);
    else if (f !== 'package.json' && f !== 'README.md' && f !== 'LICENSE' && !allowed.test(f)) problems.push(`${pkg.name}: unexpected file ${f}`);
  }
  for (const required of ['package.json', 'README.md', `${pkg.out}/index.js`, `${pkg.out}/index.d.ts`]) {
    if (!files.includes(required)) problems.push(`${pkg.name}: ${required} is missing`);
  }
  return problems;
}

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
const isRecord = (v: unknown): v is Record<string, Json> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Every string target in an `exports` map. */
function exportTargets(exports: Json | undefined): string[] {
  if (typeof exports === 'string') return [exports];
  if (Array.isArray(exports)) return exports.flatMap(exportTargets);
  if (isRecord(exports)) return Object.values(exports).flatMap(exportTargets);
  return [];
}

/**
 * Problems with a packed package.json: workspace protocol left in, `exports` still at src/ or naming a file not in the
 * tarball, the version not the release version, an @hana-id dependency not `^<version>`, a missing publish field, or a
 * `license` that doesn't match the tarball's LICENSE file (present for a licence, absent for UNLICENSED).
 */
export function manifestProblems(pkg: SdkPackage, manifest: Record<string, Json>, files: readonly string[], version: string): string[] {
  const problems: string[] = [];
  const p = (m: string) => problems.push(`${pkg.name}: ${m}`);
  if (manifest.name !== pkg.name) p(`name is ${JSON.stringify(manifest.name)}`);
  if (manifest.version !== version) p(`version ${JSON.stringify(manifest.version)} is not the release version ${version}`);
  if (manifest.type !== 'module') p('type is not "module"');
  if (manifest.sideEffects !== false) p('sideEffects is not false');
  if (!isRecord(manifest.engines) || typeof manifest.engines.node !== 'string') p('engines.node is missing');
  if (JSON.stringify(manifest).includes('workspace:')) p('the workspace: protocol was not rewritten');
  const exports = manifest.exports;
  if (!isRecord(exports) || !isRecord(exports['.'])) p('exports["."] is not a conditions object');
  for (const [key, target] of isRecord(exports) ? Object.entries(exports) : []) {
    if (key === './package.json') continue;
    if (!isRecord(target) || typeof target.types !== 'string' || typeof target.import !== 'string') p(`exports["${key}"] lacks types/import`);
    else if (Object.keys(target)[0] !== 'types') p(`exports["${key}"]: "types" must come first`);
  }
  for (const t of exportTargets(exports)) {
    const path = t.replace(/^\.\//u, '');
    if (!files.includes(path)) p(`exports names ${t}, which is not in the tarball`);
  }
  // The licence (LICENSING.md at the repo root): a package under a licence ships its text as LICENSE; UNLICENSED ships none.
  const license = manifest.license;
  if (typeof license !== 'string' || license === '') p('license is missing');
  else if (license === 'UNLICENSED') {
    if (files.includes('LICENSE')) p('license is UNLICENSED but the tarball has a LICENSE file');
  } else if (!files.includes('LICENSE')) p(`license is ${JSON.stringify(license)} but LICENSE is not in the tarball`);
  for (const field of ['dependencies', 'peerDependencies'] as const) {
    const deps = manifest[field];
    for (const [dep, range] of isRecord(deps) ? Object.entries(deps) : []) {
      if (dep.startsWith('@hana-id/') && range !== `^${version}`) p(`${field}.${dep} is ${JSON.stringify(range)}, not ^${version}`);
    }
  }
  return problems;
}

/**
 * Internal references a partner can't follow, in the comments of a shipped type declaration (partners read them as
 * editor tooltips): a decision number, a repo doc, a batch or build plan, a build piece, a contract layout version, or a pointer to a source comment that isn't published.
 */
const INTERNAL_REFERENCE = /\bSECURITY (?:above|below)\b|\b(?:module|file) comment\b|\btop of this file\b|\bfile's head\b|\bin the header\)|\bD\d{2,4}\b|\bdocs\/[a-zA-Z]|[Bb]atch [A-C]\d{0,2}\b|batch-[a-c]|[Bb]uild plan|\b[a-z0-9-]+\.md\b|\bapps\/[a-z]|\bpackages\/[a-z]|\b[Pp]iece \d|\blayout v\d/u;

/** Problems in a `.d.ts`: a comment, on lines of its own or after code, that carries an internal reference (each line is named). */
export function typeCommentProblems(pkgName: string, file: string, text: string): string[] {
  if (!file.endsWith('.d.ts')) return [];
  const own = text.split('\n').filter((line) => /^\s*(\*|\/\*\*|\/\/)/u.test(line));
  // A comment after code, on the code's line: its first line (the rest start with `*` and are above).
  const trailing = declarationComments(text)
    .filter((c) => text.slice(text.lastIndexOf('\n', c.pos - 1) + 1, c.pos).trim() !== '')
    .map((c) => c.text.split('\n')[0] ?? '');
  return [...own, ...trailing]
    .filter((line) => INTERNAL_REFERENCE.test(line))
    .map((line) => `${pkgName}: ${file} has an internal reference in a comment: ${line.trim().slice(0, 100)}`);
}

/**
 * Internal process wording that must be in no file of a tarball: who checked what, decision numbers, and references to
 * our plans. The sources and docs keep it. `coded`: also matched in encoded data by chance, so looked for with
 * ENCODED_DATA blanked. `split`: also looked for with each line joined straight to the next, since a hyphen or a number
 * can be broken over two lines.
 */
const INTERNAL_WORDING: readonly { readonly re: RegExp; readonly what: string; readonly coded?: true; readonly split?: true }[] = [
  { re: /tech[\s_-]*lead/iu, what: 'the Tech Lead', split: true },
  { re: /\b(?:Mark Jones|Ting Tze Chuen)\b/iu, what: 'a staff name' },
  { re: /\bby a person\b/iu, what: 'who checked it' },
  { re: /\b(?:TODO|FIXME)\b/u, what: 'a to-do' },
  { re: /\bPRs? #?\d+\b/u, what: 'a pull request' },
  { re: /\bdecisions? #?\d+\b/iu, what: 'a decision number' },
  // Not "signed off-chain", "sign offline" or "raw signing off" (a setting).
  { re: /(?<![a-z])sign(?:ed|s)?[\s-]*offs?(?![a-z]|[\s-]*(?:chain|line)\b)/iu, what: 'a sign-off', split: true },
  { re: /\bD-?\d{2,4}\b/u, what: 'a decision number', coded: true, split: true },
  // A plan's milestones and pieces: "M5 plan", "M3c", "piece D", "piece F4"; not Apple's chips ("Apple M1", "M2 Pro").
  { re: /(?<!\bApple )\bM\d[a-z]?\b(?! (?:chips?|Macs?|Pro|Max|Ultra)\b)/u, what: 'a plan reference', coded: true },
  { re: /\bpieces? (?:[A-Z]\d{0,2}|\d+)\b|\bphases? \d|\bquestions? \d|\bplan section\b|\bbuild plan\b|\bplan['’]s (?:section|question|list|reading|wording)|\bthe plan['’]s\b/iu, what: 'a plan reference' },
];

/**
 * Exact text INTERNAL_WORDING would refuse that is part of the packages' code, blanked first. Not a place for notes: an
 * entry is a name or value that partners' code or a signed review can hold, and changing it would change behaviour.
 */
const ALLOWED_WORDING: readonly RegExp[] = [
  // An export of @hana-id/core.
  /\bKNOWN_TOKENS_AWAITING_TECH_LEAD\b/gu,
  // A value of core's ReviewedCallWait (reviewed-programs.ts `waitsOn`), as a whole string literal.
  /(['"])M5f\1/gu,
  // core's PROGRAM_SIGNER, the name a signed program review carries: this export's value only.
  /(?<=\bPROGRAM_SIGNER(?:: | = ))(['"])Ting Tze Chuen\1/gu,
];

/** Long unbroken base64, base58 or hex, and UUIDs: random text that can hold "D123" between two of its signs. */
const ENCODED_DATA = /[A-Za-z0-9+/=]{32,}|\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/giu;

/**
 * Internal wording in a packed file, whatever its kind (a source map's text included), each with the text around it.
 * Lines are joined first, their comment markers dropped, so a note broken over two lines is found.
 */
export function internalWordingProblems(pkgName: string, file: string, text: string): string[] {
  const joined = (by: string): { readonly flat: string; readonly plain: string } => {
    let flat = text.replace(/\s*(?:\r?\n|\\r|\\n)\s*(?:\*(?!\/)|\/\/)?\s*/gu, by);
    for (const re of ALLOWED_WORDING) flat = flat.replace(re, "''");
    return { flat, plain: flat.replace(ENCODED_DATA, '…') };
  };
  const [spaced, straight] = [joined(' '), joined('')];
  return INTERNAL_WORDING.flatMap(({ re, what, coded, split }) => {
    const texts = (split ? [spaced, straight] : [spaced]).map((t) => (coded ? t.plain : t.flat));
    const where = texts.find((t) => re.test(t));
    const m = where === undefined ? null : re.exec(where);
    return where !== undefined && m ? [`${pkgName}: ${file} names ${what}: ${where.slice(Math.max(0, m.index - 50), m.index + m[0].length + 50).trim()}`] : [];
  });
}

/** Problems in a packed `.js`: a comment the build should have taken out (sdk-build.ts publishedJs). */
export function scriptCommentProblems(pkgName: string, file: string, text: string): string[] {
  return file.endsWith('.js') && publishedJs(text) !== text ? [`${pkgName}: ${file} has a comment that is neither a licence notice nor a bundler annotation`] : [];
}

/** Problems in a packed README or package.json: a path in this repository's docs/, which isn't in the package. */
export function docPathProblems(pkgName: string, file: string, text: string): string[] {
  if (file !== 'README.md' && file !== 'package.json') return [];
  return text
    .split('\n')
    .filter((line) => /(?:^|[\s"'`([<])(?:\.{0,2}\/)*docs\/[a-zA-Z]/u.test(line))
    .map((line) => `${pkgName}: ${file} names a path in our docs: ${line.trim().slice(0, 100)}`);
}

/** Problems in a text file's contents: a local absolute path (the checkout, the home directory) baked in. */
export function localPathProblems(pkgName: string, file: string, text: string, localPaths: readonly string[]): string[] {
  return localPaths.filter((lp) => lp.length > 1 && text.includes(lp)).map((lp) => `${pkgName}: ${file} contains the local path ${lp}`);
}

/**
 * Secret-shaped text that must never be in a tarball: private keys (PEM, a NEAR ed25519 secret key, a Stellar secret
 * seed), registry, GitHub, Google, Slack and AWS credentials, and a signed JWT (a Google ID token).
 */
const SECRET_PATTERNS: readonly [RegExp, string][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/u, 'a PEM private key'],
  [/\bed25519:[1-9A-HJ-NP-Za-km-z]{80,}/u, 'a NEAR secret key'],
  [/\bS[A-Z2-7]{55}\b/u, 'a Stellar secret seed'],
  [/\bnpm_[A-Za-z0-9]{36}\b/u, 'an npm token'],
  [/\bgh[pousr]_[A-Za-z0-9]{36,}\b/u, 'a GitHub token'],
  [/\bAIza[0-9A-Za-z_-]{35}\b/u, 'a Google API key'],
  [/\bxox[abprs]-[0-9A-Za-z-]{10,}/u, 'a Slack token'],
  [/\bAKIA[0-9A-Z]{16}\b/u, 'an AWS access key'],
  [/\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{20,}/u, 'a signed JWT'],
];

/** Problems in a text file's contents: anything shaped like a secret (named by kind; the match itself is never shown). */
export function secretProblems(pkgName: string, file: string, text: string): string[] {
  return SECRET_PATTERNS.filter(([re]) => re.test(text)).map(([, what]) => `${pkgName}: ${file} contains what looks like ${what}`);
}

/** Import and export statements (a multi-line one ends on a `} from '…'` line), side-effect imports, `import()`, `require()`. */
const SPECIFIERS = [/^\s*(?:import|export|\})[^'"]*?\bfrom\s*['"]([^'"]+)['"]/gu, /^\s*import\s*['"]([^'"]+)['"]/gu, /\bimport\(\s*['"]([^'"]+)['"]\s*\)/gu, /\brequire\(\s*['"]([^'"]+)['"]\s*\)/gu];
const PACKAGE_SPECIFIER = /^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*(\/[\w.@/-]*)?$/u;

/** The package a bare specifier names (`@scope/name` or `name`), or null for a relative, absolute or `node:` one. */
export function bareImportPackage(specifier: string): string | null {
  if (!PACKAGE_SPECIFIER.test(specifier) || specifier.startsWith('node:')) return null;
  const parts = specifier.split('/');
  const name = specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
  return name && !builtinModules.includes(name) ? name : null;
}

/**
 * Problems in a packed `.js` or `.d.ts`: a bare import of a package the packed manifest doesn't list in `dependencies`
 * or `peerDependencies` (it would resolve only where something else installed it). Comment lines are skipped.
 */
export function bareImportProblems(pkgName: string, file: string, text: string, manifest: Record<string, Json>): string[] {
  if (!/\.(js|d\.ts)$/u.test(file)) return [];
  const listed = new Set([pkgName, ...['dependencies', 'peerDependencies'].flatMap((f) => (isRecord(manifest[f]) ? Object.keys(manifest[f]) : []))]);
  const missing = new Set<string>();
  for (const line of text.split('\n')) {
    if (/^\s*(\*|\/\*|\/\/)/u.test(line)) continue;
    for (const re of SPECIFIERS) {
      for (const m of line.matchAll(re)) {
        const name = bareImportPackage(m[1] ?? '');
        if (name && !listed.has(name)) missing.add(name);
      }
    }
  }
  return [...missing].map((name) => `${pkgName}: ${file} imports ${name}, which is not in its dependencies or peerDependencies`);
}

/** The repository every package names; npm provenance checks the package's `repository` against it. */
export const REPOSITORY_URL = 'git+https://github.com/Hana-Technology/hana-id.git';

/** Dependency protocols that only mean something inside this workspace; a published manifest must have none. */
const LOCAL_PROTOCOL = /^(workspace|catalog|link|file|portal):/u;

/**
 * Problems that stop a package from being published to public npm as intended, in its source or packed package.json:
 * `"private": true`, a `publishConfig.access` other than `public`, a `repository` other than this one at the package's
 * directory (npm provenance refuses a mismatch), no licence, or (`packed`) a workspace-only dependency protocol left in
 * or dependency keys out of order.
 */
export function publishableProblems(pkg: SdkPackage, manifest: Record<string, Json>, { packed = false } = {}): string[] {
  const problems: string[] = [];
  const p = (m: string) => problems.push(`${pkg.name}: ${m}`);
  if (manifest.name !== pkg.name) p(`name is ${JSON.stringify(manifest.name)}`);
  if (manifest.private !== undefined && manifest.private !== false) p('is private (npm refuses to publish it)');
  const publishConfig = manifest.publishConfig;
  if (!isRecord(publishConfig) || publishConfig.access !== 'public') p('publishConfig.access is not "public"');
  const repo = manifest.repository;
  if (!isRecord(repo) || repo.type !== 'git' || repo.url !== REPOSITORY_URL) p(`repository is not { type: "git", url: "${REPOSITORY_URL}" }`);
  else if (repo.directory !== pkg.dir) p(`repository.directory is ${JSON.stringify(repo.directory)}, not ${pkg.dir}`);
  if (typeof manifest.license !== 'string' || manifest.license === '' || manifest.license === 'UNLICENSED') p('has no licence');
  if (!Array.isArray(manifest.files) || manifest.files.length === 0) p('has no files list');
  if (packed) {
    for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies'] as const) {
      const deps = manifest[field];
      for (const [dep, range] of isRecord(deps) ? Object.entries(deps) : []) {
        if (typeof range === 'string' && LOCAL_PROTOCOL.test(range)) p(`${field}.${dep} is ${JSON.stringify(range)}, which only resolves inside this workspace`);
      }
    }
    // .pnpmfile.mjs sorts them at pack time, so the same tree always packs to the same bytes.
    for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'peerDependenciesMeta'] as const) {
      const keys = isRecord(manifest[field]) ? Object.keys(manifest[field]) : [];
      if (keys.join('\n') !== [...keys].sort().join('\n')) p(`${field} keys are not sorted (the tarball would not be reproducible)`);
    }
  }
  return problems;
}

// ---- the partner guide's code samples ----

/** The `ts` code blocks of one part of a Markdown file: from the line `start` to the line `end` (exclusive). */
export const codeBlocks = (markdown: string, start: string, end: string): string[] =>
  fencedBlocks(markdown, start, end)
    .filter((b) => b.lang === 'ts')
    .map((b) => b.text);

/** Every code block of the part with its language; one indented in a list loses that indent. */
export function fencedBlocks(markdown: string, start: string, end: string): { lang: string; text: string }[] {
  const lines = markdown.split('\n');
  const from = lines.indexOf(start);
  const to = lines.indexOf(end, from + 1);
  if (from < 0 || to < 0) throw new Error(`No part from ${JSON.stringify(start)} to ${JSON.stringify(end)}`);
  const blocks: { lang: string; text: string }[] = [];
  let open: { lang: string; indent: string; body: string[] } | null = null;
  for (const line of lines.slice(from + 1, to)) {
    if (open === null) {
      const m = /^( *)```([a-z]*)$/u.exec(line);
      if (m) open = { lang: m[2]!, indent: m[1]!, body: [] };
      continue;
    }
    if (line === `${open.indent}\`\`\``) {
      blocks.push({ lang: open.lang, text: open.body.join('\n') });
      open = null;
    } else {
      open.body.push(line.startsWith(open.indent) ? line.slice(open.indent.length) : line.trimStart());
    }
  }
  if (open !== null) throw new Error(`An unclosed code block after ${JSON.stringify(start)}`);
  return blocks;
}

/** One `import { a, type B } from 'm';` line, the only import form a sample may use. */
const NAMED_IMPORT = /^import (type )?\{([^}]*)\} from '([^']+)';$/u;

/**
 * One TypeScript module of a guide part's samples, for `tsc` in the pack check's project (type-checked against the
 * installed tarballs, never run): the samples' imports merged per module, then `prelude`, then each sample's code in
 * order at the top level, so a sample may use what an earlier one declared (as a reader going down the page would).
 * `preludeImports` adds imports the prelude needs. Throws on another import form or a part with no sample.
 */
export function sampleModule(blocks: readonly string[], prelude: string, preludeImports: Record<string, readonly string[]> = {}): string {
  if (blocks.length === 0) throw new Error('No code sample to check');
  const imports = new Map<string, Set<string>>();
  const add = (from: string, name: string) => {
    const names = imports.get(from) ?? new Set<string>();
    const bare = name.replace(/^type /u, '');
    // A value import covers the type import of the same name.
    if (name !== bare) {
      if (!names.has(bare)) names.add(name);
    } else {
      names.delete(`type ${bare}`);
      names.add(bare);
    }
    imports.set(from, names);
  };
  for (const [from, names] of Object.entries(preludeImports)) for (const n of names) add(from, n);
  const bodies = blocks.map((block, i) => {
    const body: string[] = [];
    for (const line of block.split('\n')) {
      if (!line.startsWith('import ')) {
        body.push(line);
        continue;
      }
      const m = NAMED_IMPORT.exec(line);
      if (!m) throw new Error(`Sample ${i + 1}: only \`import { … } from '…';\` on one line is supported: ${line}`);
      for (const raw of m[2]!.split(',')) {
        const name = raw.trim();
        if (name) add(m[3]!, m[1] && !name.startsWith('type ') ? `type ${name}` : name);
      }
    }
    return `// ---- sample ${i + 1} ----\n${body.join('\n').trim()}`;
  });
  const importLines = [...imports.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([from, names]) => `import { ${[...names].sort((a, b) => a.replace(/^type /u, '').localeCompare(b.replace(/^type /u, ''))).join(', ')} } from '${from}';`);
  return `${importLines.join('\n')}\n\n${prelude.trim()}\n\n${bodies.join('\n\n')}\n`;
}

/**
 * The partner guide's parts whose `ts` samples build on one another, type-checked as one module each (sampleModule;
 * the others: GUIDE_APP_PARTS below): from the line `start`
 * to the line `end` of docs/integration.md. Each prelude declares what the guide's earlier sections set up: the client
 * (`hana`, section 3), a button and the page's own functions.
 */
export const GUIDE_CLIENT = "const hana = createHana({ publishableKey: 'pk_test_example', environment: 'sandbox-dev', evm: { chains: [{ id: 84532, rpcUrl: 'https://sepolia.base.org' }], defaultChainId: 84532 } });";
export const GUIDE_PARTS = [
  {
    file: 'guide-login.ts',
    start: "### When sign-in doesn't finish",
    end: '## 5. Your page: origins, CSP, popups',
    prelude: ['declare const signInButton: HTMLButtonElement;', 'declare function onSignedIn(addresses: unknown): void;', 'declare function showNote(text: string): void;'],
  },
  {
    file: 'guide-early.ts',
    start: '### Addresses before sign-in finishes (opt-in)',
    end: "### When sign-in doesn't finish",
    prelude: ['declare function showDimmedAddress(text: string): void;', 'declare function prefetchBalance(attempt: string, address: string): Promise<void>;', 'declare function dropPrefetched(attempt: string): void;'],
  },
  {
    file: 'guide-gas-free.ts',
    start: '### Gas sponsorship (not live)',
    end: '### NEAR',
    prelude: [
      'declare const checkInButton: HTMLButtonElement;',
      'declare const sendButton: HTMLButtonElement;',
      'declare const note: HTMLElement;',
      'declare function showDone(transactionHash: string): void;',
      'declare function showQuiet(text: string): void;',
      'declare function showNote(text: string): void;',
      '/** Section 13. */',
      'declare function userText(e: unknown): string;',
    ],
  },
  {
    file: 'guide-near.ts',
    start: '### NEAR',
    end: '### Solana (off for now)',
    prelude: ['declare const button: HTMLButtonElement;', 'declare function onSent(transactionHash: string): void;', 'declare function onError(error: unknown): void;'],
  },
  {
    file: 'guide-solana.ts',
    start: '### Solana (off for now)',
    end: '### Sui (off for now)',
    // The sample's @solana/web3.js objects, as far as it uses them (the pack check installs no Solana package).
    prelude: [
      'declare const button: HTMLButtonElement;',
      'declare const tokenButton: HTMLButtonElement;',
      'declare const recipient: string;',
      'declare const tx: { serialize(o: { requireAllSignatures: boolean }): Uint8Array };',
      'declare const connection: { sendRawTransaction(raw: Uint8Array): Promise<string>; getLatestBlockhash(): Promise<{ blockhash: string }> };',
      'declare function verifyOnServer(signature: Uint8Array, signedMessage: Uint8Array, publicKey: Uint8Array): Promise<void>;',
    ],
  },
  {
    file: 'guide-sui.ts',
    start: '### Sui (off for now)',
    end: '### Raw signing',
    // The sample's @mysten/sui objects, as far as it uses them (the pack check installs no Sui package).
    prelude: [
      'declare const button: HTMLButtonElement;',
      'declare const tokenButton: HTMLButtonElement;',
      'declare const recipient: string;',
      'declare const bytes: Uint8Array;',
      'type Coin = { objectId: string; version: string; digest: string; balance: string };',
      'declare const client: { executeTransaction(o: { transaction: Uint8Array; signatures: string[] }): Promise<unknown>; listCoins(o: { owner: string; coinType?: string }): Promise<{ objects: Coin[] }>; getReferenceGasPrice(): Promise<{ referenceGasPrice: string }> };',
      'declare class Transaction { setSender(a: string): void; mergeCoins(destination: unknown, sources: unknown[]): unknown; moveCall(o: { target: string; typeArguments: string[]; arguments: unknown[] }): unknown; object(id: unknown): unknown; pure: { u64(v: bigint): unknown; address(a: string): unknown }; build(o: { client: unknown }): Promise<Uint8Array> }',
      'declare function verifyOnServer(bytes: string, signature: string, address: string): Promise<void>;',
    ],
  },
] as const;

/** One part of the guide (`guide`: docs/integration.md's text) as the module the pack check writes into its project. */
export function guideModule(part: (typeof GUIDE_PARTS)[number], guide: string): string {
  const prelude = [`// docs/integration.md "${part.start.replace(/^#+ /u, '')}": its \`ts\` samples, in order (scripts/pack-check.ts writes this file).`, GUIDE_CLIENT, ...part.prelude].join('\n');
  return sampleModule(codeBlocks(guide, part.start, part.end), prelude, { '@hana-id/web': ['createHana'] });
}

// ---- the partner guide's samples, each as written ----

/** The npm packages the guide's samples use beside Hana's and React, at the versions checked. */
export const GUIDE_APP_PACKAGES = {
  '@creit.tech/stellar-wallets-kit': '1.9.5',
  '@sodax/sdk': '2.4.0',
  '@vitejs/plugin-react': '5.2.0',
  buffer: '6.0.3',
  ethers: '6.17.0',
} as const;

const HANA = "import('@hana-id/web').HanaClient";
const BUTTON = 'HTMLButtonElement';
const DONE = '(result: unknown) => void';
/**
 * The guide's parts whose every `ts` and `tsx` block is a file of its own in the pack check's second project, unchanged:
 * a missing import, a name declared twice or an undefined name fails, as it would for a partner who copies it.
 * `given`: names a block may use without declaring them (the page's own, and `hana` of section 3), with their types.
 * Never add a name here that the guide should show.
 */
export const GUIDE_APP_PARTS: readonly { name: string; start: string; end: string; given: Readonly<Record<string, string>> }[] = [
  { name: 'quick-start', start: '### Testnet quick start (Sodax)', end: '## 3. Create the client', given: {} },
  { name: 'client', start: '## 3. Create the client', end: '### Turning the wallet off and on', given: { hana: HANA } },
  { name: 'login', start: '## 4. Log in, log out', end: '### Addresses before sign-in finishes (opt-in)', given: { hana: HANA, button: BUTTON, signButton: BUTTON, message: 'string' } },
  { name: 'signing', start: '## 8. Signing', end: '### What your users see', given: { hana: HANA, button: BUTTON, signButton: BUTTON, onSent: DONE, onError: DONE, getQuote: '() => Promise<{ xdr: string }>' } },
  { name: 'stellar', start: '### Stellar', end: '### EVM (EIP-1193)', given: { hana: HANA, xdr: 'string', preimageXdr: 'string' } },
  { name: 'evm', start: '### EVM (EIP-1193)', end: '### Gas sponsorship (not live)', given: { hana: HANA, sendButton: BUTTON, messageButton: BUTTON, onSent: DONE, onSigned: DONE, onError: DONE } },
  { name: 'react', start: '## 10. React', end: '## 11. Sodax adapter', given: {} },
  { name: 'sodax', start: '## 11. Sodax adapter', end: '## 12. Test and live keys', given: {} },
  { name: 'errors', start: '## 13. Errors', end: '## 14. Security notes for integrators', given: { hana: HANA, payButton: BUTTON, errorBox: 'HTMLElement', note: 'HTMLElement', tx: '{ to: string; value: string }', onSent: DONE, xdr: 'string' } },
];

/**
 * The files of those parts, under a folder per part: a block whose first line is a path (`// src/swap.ts`) is that
 * file, so the part's files can import each other; any other is `sample-<n>`. After the block come the `given` names it
 * uses and doesn't declare.
 */
export function guideAppFiles(guide: string): { path: string; text: string }[] {
  const files = GUIDE_APP_PARTS.flatMap((part) => {
    const blocks = fencedBlocks(guide, part.start, part.end).filter((b) => b.lang === 'ts' || b.lang === 'tsx');
    if (blocks.length === 0) throw new Error(`No code sample from ${JSON.stringify(part.start)}`);
    return blocks.map((b, i) => {
      const named = /^\/\/ ([\w.-]+(?:\/[\w.-]+)*\.tsx?)$/mu.exec(b.text.split('\n', 1)[0]!)?.[1];
      const given = Object.entries(part.given)
        .filter(([name]) => new RegExp(`\\b${name}\\b`, 'u').test(b.text) && !new RegExp(`^(?:export )?(?:const|let|function|class) ${name}\\b`, 'mu').test(b.text))
        .map(([name, type]) => `declare const ${name}: ${type};\n`);
      return { path: `${part.name}/${named ?? `sample-${i + 1}.${b.lang}`}`, text: `${b.text}\n\n${given.join('')}export {};\n` };
    });
  });
  const twice = files.find((f, i) => files.findIndex((g) => g.path === f.path) !== i);
  if (twice) throw new Error(`Two samples are ${twice.path}`);
  return files;
}
