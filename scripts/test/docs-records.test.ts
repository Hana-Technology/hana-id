// The docs' records in this repository (D1015; scripts/lib/docs-records.mjs), run in the docs step of `pnpm verify`
// in every tier: the verification notes in docs/verified/ parse, every current-state doc carries its fixed "Last
// verified" line and none the old growing form, the decision files parse with unique numbers, every decision the
// code and the docs name exists, the frozen layout names every split decision once, and the frozen "Superseded or
// amended" table agrees with the files' link lines; and docs/mainnet-readiness.md's summary equals a recount of its
// rows, whose numbers are unique and in order.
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
    expect(POINTER_DOCS.length + PARTNER_DOCS.length).toBe(25);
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
  D407: "a number one branch wrote down and gave back (D406's and D409's notes)",
  D472: 'an early number of D474 on an unmerged branch (hana-home-h6-design.md)',
  D565: 'the second signer, on a local branch only (contract-interface.md, D998)',
  D993: "left for a branch that merged with no new number (D994's and D995's notes)",
  D1013: 'the passkey removal, on `feat/passkey-removal-contract` until it merges (D1014 notes it)',
  D1094: 'deploy console phase 2 and its strict rehearsal, on `docs/decisions-console-p2-chains` (PR 450) until it merges',
  D1162: 'the per-wallet cut-off follow-up (parts A and B), recorded on `feat/cutoff-shares-on-removal` until it merges (part B, `feat/cutoff-background-check`, names it)',
};
const KNOWN_GAP_RANGES: Record<string, string> = {
  'D630–D639': "the second signer's decisions, on a local branch only (contract-interface.md, D998)",
};

/** Files whose decision numbers are made up on purpose, or are the gap list itself: this file and the tooling's. */
const FIXTURE_FILES = new Set(['scripts/test/docs-records.test.ts', 'scripts/test/docs-records-tools.test.ts']);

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

/** Every file's text as the check reads it, once. */
const scanned = scannedFiles().map((f) => ({ f, text: f.endsWith('.md') ? outsideFences(read(f)) : read(f) }));

/**
 * What is wrong with the references, given a gap list: `missing`, a number (or a range with no decision in it) named
 * but neither given nor a known gap; `stale`, a known gap no file names any more and no decision has since taken.
 */
function referenceProblems(gaps: Record<string, string>, gapRanges: Record<string, string>): { missing: string[]; stale: string[] } {
  const missing = new Set<string>();
  const seen = new Set<string>();
  for (const { f, text: raw } of scanned) {
    // Ranges first: either end may be a number never used.
    const text = raw.replace(/(?<![\w-])D(\d{1,4})\s?[–-]\s?D(\d{1,4})(?![\w-])/gu, (_m, a: string, b: string) => {
      const range = `D${a}–D${b}`;
      let any = false;
      for (let n = Number(a); n <= Number(b); n++) if (ids.has(`D${n}`)) any = true;
      if (any) return ' ';
      if (range in gapRanges) seen.add(range);
      else missing.add(`${f}: ${range}`);
      return ' ';
    });
    for (const id of decisionRefs(text)) {
      if (ids.has(id)) continue;
      if (id in gaps) seen.add(id);
      else missing.add(`${f}: ${id}`);
    }
  }
  const stale = [...Object.keys(gaps), ...Object.keys(gapRanges)].filter((g) => !seen.has(g) && !ids.has(g));
  return { missing: [...missing], stale };
}

describe('decision references in the code and the docs', () => {
  it('every Dnnn named exists, a range D<a>–D<b> has a decision in it, and every known gap is still named', () => {
    expect(referenceProblems(KNOWN_GAPS, KNOWN_GAP_RANGES)).toEqual({ missing: [], stale: [] });
  });

  it('the check bites: a gap no file names is stale, and a named gap left off the list is missing', () => {
    expect(referenceProblems({ ...KNOWN_GAPS, D9998: 'named nowhere' }, { ...KNOWN_GAP_RANGES, 'D9990–D9991': 'named nowhere' }).stale).toEqual(['D9998', 'D9990–D9991']);
    const { D407: _named, ...withoutD407 } = KNOWN_GAPS;
    const r = referenceProblems(withoutD407, {});
    expect(r.missing).toEqual(expect.arrayContaining([expect.stringMatching(/: D407$/u), expect.stringMatching(/: D630–D639$/u)]));
    expect(r.stale).toEqual([]);
  });
});

// docs/mainnet-readiness.md's summary table, recounted from the rows (its note under the table states the rule):
// each row counts once under the column its Status starts with, closed and lettered rows included.
const READINESS = 'docs/mainnet-readiness.md';
const COLUMNS = ['done', 'built, not deployed', 'not built', 'decision needed', 'unclear: check'] as const;
type Column = (typeof COLUMNS)[number];
// Other first words, as the note under the summary maps them. Longest first, so `not built` never takes `not checked`.
const STATUS_ALIASES: [string, Column][] = [
  ['registry: decision needed', 'decision needed'],
  ['ready, not switched on', 'not built'],
  ['phase 1 built', 'not built'],
  ['partly built', 'not built'],
  ['not checked', 'not built'],
  ['open choice', 'decision needed'],
  ['closed', 'done'],
];

const statusColumn = (status: string): Column | undefined => {
  const s = status.replace(/\*\*/gu, '').trim();
  for (const [words, column] of STATUS_ALIASES) if (s.startsWith(words)) return column;
  return COLUMNS.find((c) => s.startsWith(c));
};

const cellsOf = (line: string) => line.trim().replace(/^\|/u, '').replace(/\|$/u, '').split('|').map((c) => c.trim());

// Row numbers compare as group, number, then letter: 7.1 < 7.1b < 7.1i < 7.2 < 7.4 < 7.4a < 7.5.
const rowKey = (n: string) => {
  const m = /^(\d+)\.(\d+)([a-z]?)$/u.exec(n)!;
  return [Number(m[1]), Number(m[2]), m[3] ? m[3].charCodeAt(0) - 96 : 0];
};
const before = (a: number[], b: number[]) => a[0]! < b[0]! || (a[0] === b[0] && (a[1]! < b[1]! || (a[1] === b[1] && a[2]! < b[2]!)));

function readinessProblems(text: string) {
  const problems: string[] = [];
  const counted = new Map<string, number[]>();
  const stated = new Map<string, number[]>();
  let total: number[] | undefined;
  let group: string | undefined;
  let last: number[] | undefined;
  let inSummary = false;
  for (const line of text.split('\n')) {
    const heading = /^## (?:(\d+)\. (.+)|(.+))$/u.exec(line);
    if (heading) {
      group = heading[1];
      inSummary = heading[3] === 'Summary';
      last = undefined;
      if (group) counted.set(group, [0, 0, 0, 0, 0, 0]);
      continue;
    }
    if (inSummary && line.startsWith('| ')) {
      const cells = cellsOf(line);
      const nums = cells.slice(1).map((c) => Number(c.replace(/\*\*/gu, '')));
      const g = /^(\d+)\. /u.exec(cells[0]!)?.[1];
      if (g) stated.set(g, nums);
      else if (cells[0] === '**Total**') total = nums;
      continue;
    }
    const row = /^\| (\d+\.\d+[a-z]?) \|/u.exec(line);
    if (!row || !group) continue;
    const n = row[1]!;
    if (!n.startsWith(`${group}.`)) problems.push(`row ${n} is under group ${group}`);
    const key = rowKey(n);
    if (last && !before(last, key)) problems.push(`row ${n} is out of order or repeated`);
    last = key;
    const cells = cellsOf(line);
    if (cells.length !== 6) problems.push(`row ${n} has ${cells.length} cells, not 6`);
    const column = statusColumn(cells[3] ?? '');
    if (!column) {
      problems.push(`row ${n}'s Status starts with words the summary's note doesn't map: "${(cells[3] ?? '').slice(0, 40)}"`);
      continue;
    }
    const c = counted.get(group)!;
    c[0]! += 1;
    c[1 + COLUMNS.indexOf(column)]! += 1;
  }
  for (const [g, c] of counted) {
    const s = stated.get(g);
    if (!s) problems.push(`the summary has no line for group ${g}`);
    else if (s.join() !== c.join()) problems.push(`group ${g}: the summary says ${s.join(' | ')}, the rows count ${c.join(' | ')}`);
  }
  for (const g of stated.keys()) if (!counted.has(g)) problems.push(`the summary's group ${g} has no section`);
  const sum = [...counted.values()].reduce((a, c) => a.map((x, i) => x + c[i]!), [0, 0, 0, 0, 0, 0]);
  if (!total) problems.push('the summary has no Total line');
  else if (total.join() !== sum.join()) problems.push(`Total: the summary says ${total.join(' | ')}, the rows count ${sum.join(' | ')}`);
  return { problems, total: sum };
}

describe('the mainnet readiness summary (docs/mainnet-readiness.md)', () => {
  const text = read(READINESS);
  const { problems, total } = readinessProblems(text);

  it('every group line and the Total equal a recount of the rows; row numbers are unique and in order', () => {
    expect(problems).toEqual([]);
    expect(total[0]).toBeGreaterThan(100);
  });

  it('system-overview.md and roadmap.md quote the same totals', () => {
    const [rows, done, built, notBuilt, decision] = total;
    expect(read('docs/system-overview.md')).toContain(
      `**${done! + built!} of ${rows}** checklist rows are done (${done}) or built (${built}). ${notBuilt} are not built, ${decision} need a decision.`,
    );
    expect(read('docs/roadmap.md')).toContain(`everything on the checklist (${rows} rows)`);
  });

  it('the check bites: a stale count, a repeated row number and unmapped first words are each reported', () => {
    const stale = text.replace('| 3. Governance | 9 |', '| 3. Governance | 8 |');
    expect(readinessProblems(stale).problems).toEqual([expect.stringMatching(/^group 3: /u)]);
    const repeated = text.replace('| 3.9 |', '| 3.8 |');
    expect(readinessProblems(repeated).problems).toEqual(['row 3.8 is out of order or repeated']);
    const unmapped = text.replace(/(\| 3\.8 \|[^|]+\|[^|]+\|) not built \|/u, '$1 half built |');
    const r = readinessProblems(unmapped).problems;
    expect(r).toEqual(expect.arrayContaining([expect.stringMatching(/^row 3\.8's Status starts with words/u), expect.stringMatching(/^group 3: /u)]));
  });
});
