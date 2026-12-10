// The docs' records in this repository (D1015; scripts/lib/docs-records.mjs), run in the docs step of `pnpm verify`
// in every tier: the verification notes in docs/verified/ parse, every current-state doc carries its fixed "Last
// verified" line and none the old growing form, the decision files parse with unique numbers, every decision the
// code and the docs name exists, the frozen layout names every split decision once, and the frozen "Superseded or
// amended" table agrees with the files' link lines.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PLACEHOLDERS } from '../decision-new.mjs';
import {
  DECISIONS_DIR,
  LAYOUT_PATH,
  PARTNER_DOCS,
  POINTER,
  POINTER_DOCS,
  VERIFIED_DIR,
  VERIFIED_HISTORY_DIR,
  decisionRefs,
  expectedHead,
  headProblems,
  historyPath,
  parseLayout,
  readDecisions,
  readVerifiedNotes,
  tableRowLinks,
  verifiedNoteFiles,
} from '../lib/docs-records.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (rel: string) => readFileSync(join(root, rel), 'utf8');
const sdkVersion = (JSON.parse(read('packages/core/package.json')) as { version: string }).version;
const { decisions, problems: decisionProblems } = readDecisions(root);
const ids = new Set(decisions.map((d) => d.id));

describe('verification notes (docs/verified/)', () => {
  it('every note parses: its name, its heading, one line per existing doc', () => {
    const { notes, problems } = readVerifiedNotes(root);
    expect(problems).toEqual([]);
    expect(notes.length).toBe(verifiedNoteFiles(root).length);
    expect(notes.length).toBeGreaterThan(0);
  });

  it('every tracked doc carries its fixed "Last verified" line once, and no line of the old growing form', () => {
    expect(POINTER_DOCS.length + PARTNER_DOCS.length).toBe(20);
    for (const doc of [...POINTER_DOCS, ...PARTNER_DOCS]) {
      const expected = expectedHead(doc, sdkVersion)!;
      expect(headProblems(doc, read(doc), expected), doc).toEqual([]);
    }
    // The partner-facing docs name no repository path (packages/core/test/integration-doc.test.ts checks them too).
    for (const doc of PARTNER_DOCS) expect(expectedHead(doc, sdkVersion)).not.toMatch(/docs\/|pnpm/u);
    expect(expectedHead('docs/api.md', sdkVersion)).toBe(POINTER);
  });

  it('docs/decisions.md is the short pointer, with no decision and no "Last verified" text', () => {
    const text = read('docs/decisions.md');
    expect(text.length).toBeLessThan(2000);
    expect(text).not.toMatch(/^### D\d/mu);
    expect(text).not.toContain('Last verified');
    expect(text).toContain('docs/decisions/D<number>-<slug>.md');
  });

  it('the frozen history: one file per tracked doc and decisions.md, and nothing else', () => {
    const want = [...POINTER_DOCS, ...PARTNER_DOCS, 'docs/decisions.md'].map(historyPath).sort();
    const have = readdirSync(join(root, VERIFIED_HISTORY_DIR)).map((f) => `${VERIFIED_HISTORY_DIR}/${f}`).sort();
    expect(have).toEqual(want);
    for (const p of have) expect(read(p), p).toMatch(/^# Verification history: `[^`]+`\n\nFrozen on 2026-12-10 \(D1015\)/u);
    expect(existsSync(join(root, VERIFIED_DIR, 'README.md'))).toBe(true);
  });
});

describe('decisions (docs/decisions/)', () => {
  it('every file parses: the name matches its heading, link lines after one empty line', () => {
    expect(decisionProblems).toEqual([]);
    expect(decisions.length).toBeGreaterThanOrEqual(874);
  });

  it('no two files share a decision number (D739a is the one lettered entry, beside D739)', () => {
    const byNum = new Map<number, string[]>();
    for (const d of decisions) byNum.set(d.num, [...(byNum.get(d.num) ?? []), d.id]);
    const shared = [...byNum.values()].filter((v) => v.length > 1);
    expect(shared).toEqual([['D739', 'D739a']]);
    expect(ids.size).toBe(decisions.length);
  });

  it('no file keeps a template placeholder of `decision:new`', () => {
    for (const d of decisions) for (const p of PLACEHOLDERS) expect(d.body.includes(p), `${d.file}: ${p}`).toBe(false);
  });

  it("every Amends line names decisions that exist; the index's links resolve", () => {
    for (const d of decisions) for (const l of d.links) if (l.kind === 'Amends') for (const id of l.ids) expect(ids.has(id), `${d.file}: Amends ${id}`).toBe(true);
  });

  it('the frozen layout names each split decision once, each with its file', () => {
    const segments = parseLayout(read(LAYOUT_PATH));
    const marked = segments.filter((s) => s.kind === 'decision').map((s) => (s as { id: string }).id);
    expect(marked.length).toBe(873);
    expect(new Set(marked).size).toBe(marked.length);
    for (const id of marked) expect(ids.has(id), id).toBe(true);
    expect(segments.filter((s) => s.kind === 'section').length).toBe(235);
  });

  it('the frozen "Superseded or amended" table agrees with the files: each row naming its old decision is a link line there', () => {
    const table = parseLayout(read(LAYOUT_PATH)).find((s) => s.kind === 'section' && s.text.startsWith('## Superseded or amended\n')) as { text: string };
    const rows = table.text.split('\n').filter((l) => l.startsWith('| ') && !l.startsWith('| Was |'));
    expect(rows.length).toBe(176);
    const byId = new Map(decisions.map((d) => [d.id, d]));
    let linked = 0;
    for (const row of rows) {
      const r = tableRowLinks(row, ids);
      if (r.old.length) linked++;
      for (const id of r.old) expect(byId.get(id)!.links.some((l) => l.kind === 'Superseded by' && l.text === r.supersededBy), `${id}: ${row.slice(0, 80)}`).toBe(true);
      for (const id of r.amending) for (const o of r.old) expect(byId.get(id)!.links.some((l) => l.kind === 'Amends' && l.ids.includes(o)), `${id} amends ${o}`).toBe(true);
    }
    expect(linked).toBe(131);
  });
});

// Numbers named but never given, each for a reason the text around it states.
const KNOWN_GAPS: Record<string, string> = {
  D407: 'a number one branch wrote down and gave back (D406 note)',
  D472: 'an early number of D474 on an unmerged branch (hana-home-h6-design.md)',
  D565: 'the second signer, on a local branch only (contract-interface.md)',
  D911: 'taken by a branch open beside D912, never merged',
  D933: 'unused (D935 says so)',
  D993: 'left for a branch that merged with no new number (D991 note)',
  D1013: 'the passkey removal, on `feat/passkey-removal-contract` until it merges',
};
const KNOWN_GAP_RANGES: Record<string, string> = {
  'D630–D639': "the second signer's decisions, on a local branch only (contract-interface.md, D998)",
};

/** Files whose decision numbers are made up on purpose: the tooling's own fixtures. */
const FIXTURE_FILES = new Set(['scripts/test/docs-records-tools.test.ts']);

/** Tracked and new files whose text names decisions (not the frozen history, not data files such as vectors). */
function scannedFiles(): string[] {
  const r = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return [...new Set(r.stdout.split('\0'))].filter(
    (f) =>
      f &&
      /\.(?:md|ts|tsx|mts|mjs|js|cjs|rs|sql|toml|ya?ml|html|css|sh)$/u.test(f) &&
      !f.startsWith('legacy/') &&
      !f.startsWith(`${VERIFIED_HISTORY_DIR}/`) &&
      !f.startsWith(`${DECISIONS_DIR}/history/`) &&
      !f.includes('node_modules/') &&
      !FIXTURE_FILES.has(f) &&
      existsSync(join(root, f)),
  );
}

/** A Markdown file's text outside its fenced code blocks (examples there name numbers that do not exist yet). */
const outsideFences = (text: string) => text.replace(/^```[^\n]*\n[\s\S]*?^```[^\n]*$/gmu, '');

describe('decision references in the code and the docs', () => {
  it('every Dnnn named exists, a range D<a>–D<b> has a decision in it, and the known gaps are named for a reason', () => {
    const missing: string[] = [];
    const gapsSeen = new Set<string>();
    for (const f of scannedFiles()) {
      let text = read(f);
      if (f.endsWith('.md')) text = outsideFences(text);
      // Ranges first: either end may be a number never used.
      text = text.replace(/(?<![\w-])D(\d{1,4})\s?[–-]\s?D(\d{1,4})(?![\w-])/gu, (_m, a: string, b: string) => {
        let any = false;
        for (let n = Number(a); n <= Number(b); n++) if (ids.has(`D${n}`)) any = true;
        if (!any && !(`D${a}–D${b}` in KNOWN_GAP_RANGES)) missing.push(`${f}: D${a}–D${b}`);
        return ' ';
      });
      for (const id of decisionRefs(text)) {
        if (ids.has(id)) continue;
        if (id in KNOWN_GAPS) gapsSeen.add(id);
        else missing.push(`${f}: ${id}`);
      }
    }
    expect([...new Set(missing)]).toEqual([]);
    // A gap no longer named anywhere leaves the list (one given since, such as D1013 once merged, may stay).
    for (const id of Object.keys(KNOWN_GAPS)) expect(gapsSeen.has(id) || ids.has(id), `${id} is no longer named`).toBe(true);
  });
});
