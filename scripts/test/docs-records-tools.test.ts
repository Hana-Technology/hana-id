// The docs' records tooling (D1015): scripts/lib/docs-records.mjs's parsers and renderers, then the commands against
// throwaway git repositories (`decision:new`'s number across branches, `docs:verified`, `decision:index`, and
// `docs:migrate-branch` carrying an old-form branch over in the middle of its merge).
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PLACEHOLDERS, newDecision, template } from '../decision-new.mjs';
import { indexLines } from '../decision-index.mjs';
import { addedLastVerified, migrateBranch } from '../docs-migrate-branch.mjs';
import { report, resolveDoc } from '../docs-verified.mjs';
import {
  ENTRY_MAX,
  LAYOUT_PATH,
  LAYOUT_START,
  POINTER,
  branchSlug,
  compareIds,
  decisionFileName,
  decisionLinks,
  decisionRefs,
  decisionSlug,
  entriesFor,
  headProblems,
  historyEntries,
  lastVerifiedDate,
  lastVerifiedRegion,
  nextDecisionNumber,
  numbersInTree,
  numbersOnRefs,
  parseDecisionFile,
  parseDecisionLog,
  parseLayout,
  parseVerifiedNote,
  readDecisions,
  readVerifiedNotes,
  rebuildDecisionLog,
  renderDecisionFile,
  renderVerifiedNote,
  splitEntries,
  tableRowLinks,
} from '../lib/docs-records.mjs';
import { testTempDir } from './temp.ts';

const { findConflicts } = (await import('../conflict-markers.mjs' as string)) as { findConflicts(repo: string): string[] };

const NOTE = '2026-12-10-chore-docs-per-change.md';
const note = (lines: string[]) => `${lines.join('\n')}\n`;
const goodNote = note(['# Verified on 2026-12-10: `chore/docs-per-change`', '', '- `docs/api.md`: the routes (not merged)', '- `apps/admin/README.md`: the screens']);

describe('verification notes: the strict form', () => {
  it('a branch name as a slug', () => {
    expect(branchSlug('chore/docs-per-change')).toBe('chore-docs-per-change');
    expect(branchSlug('Feat/A__B..c/')).toBe('feat-a-b-c');
  });

  it('a good note parses into its date, branch and entries, and renders back byte for byte', () => {
    const r = parseVerifiedNote(NOTE, goodNote);
    expect(r).toEqual({
      ok: true,
      note: { file: NOTE, date: '2026-12-10', branch: 'chore/docs-per-change', entries: [{ doc: 'docs/api.md', text: 'the routes (not merged)' }, { doc: 'apps/admin/README.md', text: 'the screens' }] },
    });
    if (r.ok) expect(renderVerifiedNote(r.note)).toBe(goodNote);
  });

  it.each([
    ['a name without a date', 'notes.md', goodNote, 'the name is not'],
    ["a heading whose date is not the name's", NOTE, goodNote.replace('2026-12-10:', '2026-12-11:'), "is not the name's"],
    ["a branch whose slug is not the name's", NOTE, goodNote.replace('chore/docs-per-change', 'chore/other'), "is not the branch's"],
    ['an impossible date', '2026-02-30-x.md', note(['# Verified on 2026-02-30: `x`', '', '- `docs/api.md`: y']), 'is not a date'],
    ['no empty line 2', NOTE, goodNote.replace('`\n\n- ', '`\n- '), 'line 2 must be empty'],
    ['a line that is not an entry', NOTE, `${goodNote}more text\n`, 'not "- `<doc>`'],
    ['a doc twice', NOTE, `${goodNote}- \`docs/api.md\`: again\n`, 'twice'],
    ['a trailing space', NOTE, goodNote.replace('the screens', 'the screens '), 'trailing space'],
    ['an entry too long', NOTE, goodNote.replace('the screens', 'x'.repeat(ENTRY_MAX + 1)), 'characters (at most'],
    ['two newlines at the end', NOTE, `${goodNote}\n`, 'exactly one newline'],
    ['no newline at the end', NOTE, goodNote.slice(0, -1), 'exactly one newline'],
    ['a carriage return', NOTE, goodNote.replace(/\n/gu, '\r\n'), 'carriage return'],
    ['no entry', NOTE, '# Verified on 2026-12-10: `chore/docs-per-change`\n', 'no entry'],
    ['a heading of another form', NOTE, goodNote.replace('# Verified on', '# Checked on'), 'line 1 must be'],
  ])('refuses %s', (_what, name, text, problem) => {
    const r = parseVerifiedNote(name, text);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problems.join('\n')).toContain(problem);
  });

  it('refuses a doc that does not exist, when asked to check', () => {
    const r = parseVerifiedNote(NOTE, goodNote, (d) => d === 'docs/api.md');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problems).toEqual([`${NOTE}:4: apps/admin/README.md does not exist`]);
  });

  it("a doc's entries newest first, its newest date, and a history file's entries", () => {
    const a = { file: '2026-12-09-a.md', date: '2026-12-09', branch: 'a', entries: [{ doc: 'docs/api.md', text: 'older' }] };
    const b = { file: '2026-12-10-b.md', date: '2026-12-10', branch: 'b', entries: [{ doc: 'docs/api.md', text: 'newer' }, { doc: 'docs/x.md', text: 'x' }] };
    expect(entriesFor([b, a], 'docs/api.md').map((e) => e.text)).toEqual(['newer', 'older']);
    expect(lastVerifiedDate([b, a], 'docs/x.md')).toBe('2026-12-10');
    expect(lastVerifiedDate([b, a], 'docs/none.md')).toBeNull();
    expect(historyEntries('# H\n\nFrozen.\n\n- one;\n- two\n')).toEqual(['one;', 'two']);
  });
});

describe('the fixed "Last verified" line', () => {
  it('passes the fixed line once; refuses two, another text, none, and the old growing form anywhere', () => {
    const ok = `# Doc\n\n${POINTER}\n\nBody.\n`;
    expect(headProblems('d.md', ok, POINTER)).toEqual([]);
    expect(headProblems('d.md', `${ok}${POINTER}\n`, POINTER)[0]).toContain('2 lines start');
    expect(headProblems('d.md', '# Doc\n', POINTER)[0]).toContain('0 lines start');
    expect(headProblems('d.md', '# Doc\n\nLast verified: soon\n', POINTER)[0]).toContain('not the fixed one');
    expect(headProblems('d.md', `${ok}see: Last verified against code: 2026-12-01 (branch x)\n`, POINTER)).toEqual(['d.md:6: the old growing "Last verified" form']);
    expect(headProblems('d.md', `${ok}Intro. Last verified: for the rows 1 to 3\n`, POINTER)).toEqual(['d.md:6: the old growing "Last verified" form']);
  });

  it("finds a doc's old text: from a line's start or after a sentence, to its paragraph's end; the partner guide's line only", () => {
    const t = 'Intro and\nopen issues. Last verified: 2026-12-10 (a); 2026-12-09\n(b).\n\n## Next\n';
    const r = lastVerifiedRegion('docs/security.md', t)!;
    expect(t.slice(r.start, r.end)).toBe('Last verified: 2026-12-10 (a); 2026-12-09\n(b).');
    const g = 'Head.\n\nLast verified against code: 2026-12-10 (x), SDK 0.6.0.\n"SDK releases" marks it.\n';
    const rg = lastVerifiedRegion('docs/integration.md', g)!;
    expect(g.slice(rg.start, rg.end)).toBe('Last verified against code: 2026-12-10 (x), SDK 0.6.0.');
    const e = 'A\n\nLast verified: 2026-12-10 (end)\n';
    expect(e.slice(lastVerifiedRegion('apps/admin/README.md', e)!.start, lastVerifiedRegion('apps/admin/README.md', e)!.end)).toBe('Last verified: 2026-12-10 (end)');
    expect(lastVerifiedRegion('docs/x.md', 'nothing here')).toBeNull();
  });

  it('splits old text into entries at the top level, and before a date inside brackets left open', () => {
    expect(splitEntries('Last verified: 2026-12-10 (a; b); 2026-12-09\n(c)')).toEqual(['Last verified: 2026-12-10 (a; b);', '2026-12-09 (c)']);
    expect(splitEntries('2026-12-10 (open (1; 2026-12-09 (d); 2026-12-08 (e)')).toEqual(['2026-12-10 (open (1;', '2026-12-09 (d);', '2026-12-08 (e)']);
  });
});

describe('decision files', () => {
  it('a title as a slug: lower-case words, at most 60 characters, cut at a word', () => {
    expect(decisionSlug('`deploy-check --skip-head` no longer excuses a build')).toBe('deploy-check-skip-head-no-longer-excuses-a-build');
    expect(decisionSlug('Café “quotes” – and dashes')).toBe('cafe-quotes-and-dashes');
    const long = decisionSlug('word '.repeat(40));
    expect(long.length).toBeLessThanOrEqual(60);
    expect(long.endsWith('-')).toBe(false);
    expect(decisionSlug('…')).toBe('decision');
    expect(decisionFileName('D739a', 'After the review')).toBe('D739a-after-the-review.md');
  });

  it('orders ids by number, then letter', () => {
    expect(['D739a', 'D1000', 'D78', 'D739'].sort(compareIds)).toEqual(['D78', 'D739', 'D739a', 'D1000']);
  });

  it('a file with no links is its body; with links, one empty line then one per line; both read back byte for byte', () => {
    const body = '### D12. A title\n- Date 2026-12-10 · body\n\n';
    const plain = parseDecisionFile('D12-a-title.md', body);
    expect(plain.ok && plain.decision).toMatchObject({ id: 'D12', num: 12, suffix: '', title: 'A title', body, links: [] });
    const text = renderDecisionFile(body, [{ kind: 'Amends', text: 'D3, D739a' }, { kind: 'Superseded by', text: 'D20: the new rule' }]);
    expect(text).toBe(`${body}\nAmends: D3, D739a\nSuperseded by: D20: the new rule\n`);
    const r = parseDecisionFile('D12-a-title.md', text);
    expect(r.ok && r.decision.body).toBe(body);
    expect(r.ok && r.decision.links).toEqual([
      { kind: 'Amends', text: 'D3, D739a', ids: ['D3', 'D739a'] },
      { kind: 'Superseded by', text: 'D20: the new rule', ids: ['D20'] },
    ]);
    // A body that ends on a text line keeps it: the empty line before the links is the file's, not the body's.
    const tight = '### D13. T\n- last line\n';
    const r2 = parseDecisionFile('D13-t.md', renderDecisionFile(tight, [{ kind: 'Amends', text: 'D12' }]));
    expect(r2.ok && r2.decision.body).toBe(tight);
  });

  it.each([
    ['a name without a slug', 'D12.md', '### D12. T\n', 'the name is not'],
    ["a name whose number is not the heading's", 'D13-t.md', '### D12. T\n', "is not the heading's"],
    ['a first line that is not a heading', 'D12-t.md', 'D12. T\n', 'line 1 is not'],
    ['no newline at the end', 'D12-t.md', '### D12. T', 'no newline at the end'],
    ['links with no empty line before them', 'D12-t.md', '### D12. T\n- x\nAmends: D3\n', 'must follow one empty line'],
    ['an Amends line naming no decision', 'D12-t.md', '### D12. T\n\nAmends: nothing\n', 'names no decision'],
  ])('refuses %s', (_what, name, text, problem) => {
    const r = parseDecisionFile(name, text);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problems.join('\n')).toContain(problem);
  });

  it('decision references: D739a and both ends of a range; never D1s, a slug or a word part', () => {
    expect(decisionRefs('D78, (D739a) and D830–D848; the D1s, D78-slug, xD12, D12b, D12345')).toEqual(['D78', 'D739a', 'D830', 'D848']);
  });

  it('links both ways: what a file amends, what amends it, its own superseded lines', () => {
    const d = (id: string, links: { kind: 'Amends' | 'Superseded by'; text: string; ids: string[] }[]) => ({ file: `${id}-x.md`, id, num: Number(id.slice(1)), suffix: '', title: 'x', body: '', links });
    const m = decisionLinks([d('D1', [{ kind: 'Superseded by', text: 'D3: new', ids: ['D3'] }]), d('D2', []), d('D3', [{ kind: 'Amends', text: 'D1, D2', ids: ['D1', 'D2'] }])]);
    expect(m.get('D3')).toEqual({ amends: ['D1', 'D2'], amendedBy: [], supersededBy: [] });
    expect(m.get('D1')).toEqual({ amends: [], amendedBy: ['D3'], supersededBy: ['D3: new'] });
    expect(m.get('D2')!.amendedBy).toEqual(['D3']);
  });

  it('a table row as link lines: the old decisions from "Was", the amending ones from the source or else "Now"; D1 is the database', () => {
    const known = new Set(['D1', 'D5', 'D6', 'D9', 'D12']);
    expect(tableRowLinks('| D5 and D6: old | new (D12) | D9 |', known)).toEqual({ old: ['D5', 'D6'], amending: ['D9'], supersededBy: 'D9: new (D12) (was: D5 and D6: old)' });
    expect(tableRowLinks('| D5: old | new (D12) | `a/b.ts` |', known).amending).toEqual(['D12']);
    expect(tableRowLinks("| The API's D1 holds no sub | D12 | x |", known)).toEqual({ old: [], amending: [], supersededBy: "x: D12 (was: The API's D1 holds no sub)" });
    expect(tableRowLinks('| D5: old | new |', known).supersededBy).toBe('(no source named): new (was: D5: old)');
  });
});

describe('the old single file: its split and its rebuild', () => {
  const log = [
    '# Decision log',
    '',
    'Last verified: 2026-12-10 (x).',
    '',
    '## Group one',
    '',
    'Intro.',
    '',
    '### D1. First',
    '- one',
    '',
    '### D2. Second',
    '- two',
    '',
    '## Unnumbered',
    '',
    '### Not a decision',
    'text',
    '',
    '### D2a. Second, again',
    '- two a',
    '',
  ].join('\n');

  it('splits into its preamble, sections and decisions; joined they are the file', () => {
    const { preamble, segments } = parseDecisionLog(log);
    expect(preamble).toBe('# Decision log\n\nLast verified: 2026-12-10 (x).\n\n');
    expect(segments.map((s) => (s.kind === 'decision' ? s.id : s.heading))).toEqual(['## Group one', 'D1', 'D2', '## Unnumbered', 'D2a']);
    expect(segments[3]!.text).toBe('## Unnumbered\n\n### Not a decision\ntext\n\n');
    expect(preamble + segments.map((s) => s.text).join('')).toBe(log);
  });

  it('the layout and the bodies rebuild the text after the preamble, byte for byte; a missing body throws', () => {
    const { preamble, segments } = parseDecisionLog(log);
    const layout = `# Layout\n\n${LAYOUT_START}\n${segments.map((s) => (s.kind === 'decision' ? `<!-- ${s.id} -->\n` : `<!-- section -->\n${s.text}`)).join('')}`;
    const bodies = new Map(segments.flatMap((s) => (s.kind === 'decision' ? [[s.id, s.text] as [string, string]] : [])));
    expect(rebuildDecisionLog(layout, bodies)).toBe(log.slice(preamble.length));
    expect(parseLayout(layout).filter((s) => s.kind === 'decision')).toHaveLength(3);
    bodies.delete('D2');
    expect(() => rebuildDecisionLog(layout, bodies)).toThrow('D2 has no file');
    expect(() => parseLayout('no start line')).toThrow(LAYOUT_PATH);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Against git repositories.

function sh(cwd: string, args: string[]) {
  const r = spawnSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8' });
  if (r.status !== 0 && !(args[0] === 'merge' && r.status === 1)) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}
function put(root: string, files: Record<string, string>) {
  for (const [p, t] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), t);
  }
}
function repo(prefix: string) {
  const root = testTempDir(prefix);
  sh(root, ['init', '-q', '-b', 'main']);
  sh(root, ['config', 'user.email', 't@example.invalid']);
  sh(root, ['config', 'user.name', 'T']);
  return root;
}
const commit = (root: string, msg: string) => {
  sh(root, ['add', '-A']);
  sh(root, ['commit', '-q', '-m', msg]);
};

describe('decision:new', { timeout: 30_000 }, () => {
  it('takes one above the highest number in the tree, on local branches and on origin/* (old file and new files)', () => {
    const root = repo('dn-');
    put(root, { 'docs/decisions/D3-three.md': '### D3. Three\n- x\n', 'docs/decisions.md': '# Decision log\n' });
    commit(root, 'base');
    sh(root, ['checkout', '-q', '-b', 'old-form']);
    put(root, { 'docs/decisions.md': '# Decision log\n\n### D7. Seven\n- x\n' });
    commit(root, 'old form');
    sh(root, ['checkout', '-q', 'main']);
    sh(root, ['checkout', '-q', '-b', 'pushed']);
    put(root, { 'docs/decisions/D9-nine.md': '### D9. Nine\n- x\n' });
    commit(root, 'nine');
    sh(root, ['update-ref', 'refs/remotes/origin/pushed', 'HEAD']);
    sh(root, ['checkout', '-q', 'main']);
    sh(root, ['branch', '-q', '-D', 'pushed']);
    expect([...numbersOnRefs(root)].sort((a, b) => a - b)).toEqual([3, 7, 9]);
    expect([...numbersInTree(root)]).toEqual([3]);
    expect(nextDecisionNumber(numbersInTree(root), numbersOnRefs(root))).toBe(10);
    // An uncommitted file in the tree counts too.
    put(root, { 'docs/decisions/D11-eleven.md': '### D11. Eleven\n- x\n' });
    const r = newDecision(root, { title: 'The `new` rule: one line', fetch: false, date: '2026-12-10', amends: ['D3'] });
    expect(r).toEqual({ ok: true, path: 'docs/decisions/D12-the-new-rule-one-line.md', num: 12 });
    const text = readFileSync(join(root, 'docs/decisions/D12-the-new-rule-one-line.md'), 'utf8');
    expect(text).toBe(template({ num: 12, title: 'The `new` rule: one line', date: '2026-12-10', branch: 'main', amends: ['D3'] }));
    for (const p of PLACEHOLDERS) expect(text).toContain(p);
    const parsed = parseDecisionFile('D12-the-new-rule-one-line.md', text);
    expect(parsed.ok && parsed.decision.links).toEqual([{ kind: 'Amends', text: 'D3', ids: ['D3'] }]);
  });

  it('refuses no title, two lines, and an --amends that names no decision; --dry-run writes nothing', () => {
    const root = repo('dn2-');
    put(root, { 'docs/decisions/D1-one.md': '### D1. One\n- x\n' });
    commit(root, 'base');
    expect(newDecision(root, { title: ' ', fetch: false })).toEqual({ ok: false, message: 'a title is needed: pnpm decision:new "<title>"' });
    expect(newDecision(root, { title: 'a\nb', fetch: false }).ok).toBe(false);
    expect(newDecision(root, { title: 'x', amends: ['D5'], fetch: false })).toEqual({ ok: false, message: '--amends: no decision D5' });
    const dry = newDecision(root, { title: 'Two', fetch: false, dryRun: true });
    expect(dry).toEqual({ ok: true, path: 'docs/decisions/D2-two.md', num: 2 });
    expect(existsSync(join(root, 'docs/decisions/D2-two.md'))).toBe(false);
  });
});

describe('docs:verified and decision:index', { timeout: 30_000 }, () => {
  it("prints each doc's newest note, then its frozen history; resolves a doc by path or by name under docs/", () => {
    const root = repo('dv-');
    put(root, {
      'docs/api.md': `# API\n\n${POINTER}\n`,
      'docs/verified/2026-12-09-feat-a.md': note(['# Verified on 2026-12-09: `feat/a`', '', '- `docs/api.md`: older']),
      'docs/verified/2026-12-10-feat-b.md': note(['# Verified on 2026-12-10: `feat/b`', '', '- `docs/api.md`: newer']),
      'docs/verified/history/docs-api.md': '# Verification history: `docs/api.md`\n\nFrozen.\n\n- Last verified: 2026-12-01 (x);\n- 2026-11-30 (y)\n',
    });
    expect(resolveDoc(root, 'api.md')).toBe('docs/api.md');
    expect(resolveDoc(root, './docs/api.md')).toBe('docs/api.md');
    expect(resolveDoc(root, 'nope.md')).toBeNull();
    expect(report(root, { doc: 'docs/api.md', count: 3 })).toEqual({
      lines: ['2026-12-10  feat/b: newer', '2026-12-09  feat/a: older', 'before 2026-12-10 (docs/verified/history/docs-api.md):', '  Last verified: 2026-12-01 (x);'],
      problems: [],
    });
    const all = report(root);
    expect(all.lines).toContain('docs/api.md  2026-12-10  feat/b: newer');
    expect(all.lines).toContain('docs/security.md  (no note yet; before 2026-12-10: docs/verified/history/docs-security.md)');
    put(root, { 'docs/verified/2026-12-11-bad.md': 'nope\n' });
    expect(report(root).problems[0]).toContain('2026-12-11-bad.md');
    expect(readVerifiedNotes(root).notes.map((n) => n.file)).toEqual(['2026-12-10-feat-b.md', '2026-12-09-feat-a.md']);
  });

  it('the index: a table of every decision with its links both ways, or one decision in full', () => {
    const root = repo('di-');
    put(root, {
      'docs/decisions/D1-one.md': '### D1. One | pipe\n- x\n\nSuperseded by: D2: new\n',
      'docs/decisions/D2-two.md': '### D2. Two\n- y\n\nAmends: D1\n',
    });
    expect(indexLines(root).lines).toEqual([
      '| Decision | Title | Amends | Amended by | Superseded in part |',
      '|---|---|---|---|---|',
      '| [D1](D1-one.md) | One \\| pipe |  | D2 | 1× |',
      '| [D2](D2-two.md) | Two | D1 |  |  |',
    ]);
    expect(indexLines(root, 'D1').lines).toEqual(['D1. One | pipe', 'file: docs/decisions/D1-one.md', 'amends: -', 'amended by: D2', 'superseded by: D2: new']);
    expect(indexLines(root, 'D9').problems).toEqual(['no decision D9']);
    expect(readDecisions(root).problems).toEqual([]);
  });
});

describe('docs:migrate-branch', { timeout: 30_000 }, () => {
  const OLD_API = ['# API', '', 'Intro.', '', 'Last verified against code: 2026-12-01 (branch `a`: x); 2026-11-01', '(branch `b`: y).', '', '## Routes', '', 'Old route line.', '', '## Limits', '', 'Old limit line.', ''].join('\n');
  const OLD_LOG = [
    '# Decision log',
    '',
    'One entry per decision.',
    'Last verified against code: 2026-12-01 (D2 added).',
    '',
    '## Group',
    '',
    '### D1. First',
    '- body 1',
    '',
    '### D2. Second',
    '- body 2',
    '',
    '## Superseded or amended',
    '',
    '| Was | Now | Source |',
    '|---|---|---|',
    '| D1: old | new | D2 |',
    '',
  ].join('\n');
  const INDEX = (lv: string) => `export const X = 1;\n\nexport const LAST_VERIFIED = '${lv}';\n\nexport const Y = 2;\n`;

  /** A repository: the old form on main, a branch adding to it, and `next` carried over to the new form. */
  function scenario(nextTakesD3: boolean) {
    const root = repo('mb-');
    put(root, { 'docs/api.md': OLD_API, 'docs/decisions.md': OLD_LOG, 'packages/playbooks/src/index.ts': INDEX('2026-12-01 (branch `a`)') });
    commit(root, 'base, old form');
    sh(root, ['checkout', '-q', '-b', 'feat/x']);
    put(root, {
      'docs/api.md': OLD_API.replace('Last verified against code: 2026-12-01', 'Last verified against code: 2026-12-10 (branch `feat/x`: the new route); 2026-12-01').replace('Old route line.', 'New route line.'),
      'docs/decisions.md': `${OLD_LOG.replace('- body 1', '- body 1, with a note from the branch').replace('Last verified against code: 2026-12-01', 'Last verified against code: 2026-12-10 (D3 added); 2026-12-01').replace('|---|---|---|\n', '|---|---|---|\n| D2: old two | new two | D3 |\n')}\n### D3. Third\n- body 3\n`,
      'packages/playbooks/src/index.ts': INDEX('2026-12-10 (branch `feat/x`: a step); 2026-12-01 (branch `a`)'),
    });
    commit(root, 'branch, old form');
    sh(root, ['checkout', '-q', '-b', 'next', 'main']);
    put(root, {
      'docs/api.md': OLD_API.replace(/Last verified against code: 2026-12-01 \(branch `a`: x\); 2026-11-01\n\(branch `b`: y\)\./u, POINTER).replace('Old limit line.', 'New limit line from next.'),
      'docs/decisions.md': '# Decision log\n\nOne file per decision now.\n',
      'docs/decisions/D1-first.md': '### D1. First\n- body 1\n\n\nSuperseded by: D2: new (was: D1: old)\n',
      'docs/decisions/D2-second.md': '### D2. Second\n- body 2\n\n\nAmends: D1\n',
      [LAYOUT_PATH]: `# Layout\n\n${LAYOUT_START}\n<!-- section -->\n## Group\n\n<!-- D1 -->\n<!-- D2 -->\n`,
      'packages/playbooks/src/index.ts': INDEX('2026-12-05').replace("export const Y = 2;", "export const Y = 3;"),
      ...(nextTakesD3 ? { 'docs/decisions/D3-someone-else.md': '### D3. Someone else\n- theirs\n' } : {}),
    });
    commit(root, 'next, new form');
    sh(root, ['checkout', '-q', 'feat/x']);
    sh(root, ['merge', '-q', '--no-edit', 'next']);
    return root;
  }

  it("the prepended text of a doc's old line, or the whole new text when older entries were edited", () => {
    expect(addedLastVerified('Last verified: 2026-12-01 (a); 2026-11-01 (b)', 'Last verified: 2026-12-10 (c);\n2026-12-01 (a); 2026-11-01 (b)')).toBe('2026-12-10 (c)');
    expect(addedLastVerified('Last verified: 2026-12-01 (a)', 'Last verified: 2026-12-01 (a)')).toBeNull();
    expect(addedLastVerified('Last verified: 2026-12-01 (a)', 'Last verified: 2026-12-10 (c); 2026-12-01 (a, edited)')).toBe('2026-12-10 (c); 2026-12-01 (a, edited)');
  });

  it('carries everything over: the note, the docs merged without the old line, the decision files, the links, all staged', () => {
    const root = scenario(false);
    expect(sh(root, ['diff', '--name-only', '--diff-filter=U']).trim().split('\n').sort()).toEqual(['docs/api.md', 'docs/decisions.md', 'packages/playbooks/src/index.ts']);
    const r = migrateBranch(root, { date: '2026-12-11' });
    expect(r.code, r.lines.join('\n')).toBe(0);
    expect(readFileSync(join(root, 'docs/verified/2026-12-11-feat-x.md'), 'utf8')).toBe(
      note([
        '# Verified on 2026-12-11: `feat/x`',
        '',
        '- `docs/api.md`: 2026-12-10 (branch `feat/x`: the new route)',
        '- `docs/playbooks.md`: 2026-12-10 (branch `feat/x`: a step)',
        '- `docs/decisions.md`: 2026-12-10 (D3 added)',
      ]),
    );
    const api = readFileSync(join(root, 'docs/api.md'), 'utf8');
    expect(api).toBe(OLD_API.replace(/Last verified against code: 2026-12-01 \(branch `a`: x\); 2026-11-01\n\(branch `b`: y\)\./u, POINTER).replace('Old route line.', 'New route line.').replace('Old limit line.', 'New limit line from next.'));
    expect(readFileSync(join(root, 'packages/playbooks/src/index.ts'), 'utf8')).toBe(INDEX('2026-12-05').replace('export const Y = 2;', 'export const Y = 3;'));
    expect(readFileSync(join(root, 'docs/decisions.md'), 'utf8')).toBe('# Decision log\n\nOne file per decision now.\n');
    expect(readFileSync(join(root, 'docs/decisions/D3-third.md'), 'utf8')).toBe('### D3. Third\n- body 3\n\nAmends: D2\n');
    expect(readFileSync(join(root, 'docs/decisions/D1-first.md'), 'utf8')).toBe('### D1. First\n- body 1, with a note from the branch\n\n\nSuperseded by: D2: new (was: D1: old)\n');
    expect(readFileSync(join(root, 'docs/decisions/D2-second.md'), 'utf8')).toBe('### D2. Second\n- body 2\n\n\nAmends: D1\nSuperseded by: D3: new two (was: D2: old two)\n');
    expect(readDecisions(root).problems).toEqual([]);
    expect(findConflicts(root)).toEqual([]);
    expect(sh(root, ['diff', '--name-only', '--diff-filter=U']).trim()).toBe('');
    expect(sh(root, ['status', '--porcelain']).split('\n').filter((l) => l && !/^[AM] /u.test(l))).toEqual([]);
  });

  it("a spec whose old line starts inside its status paragraph and ends in standing text: next's pointer and kept text, the branch's entry in the note", () => {
    const status = '*(2026-12-09: piece 3 is built in part.)*';
    const standing = 'Designs D964. The code was read on `next` @ `437a6ecf`.';
    const spec = (lv: string, body: string) => ['# Passkey spec', '', status, lv, '', '## Body', '', body, ''].join('\n');
    const OLD_LV = `Last verified against code:\n2026-12-09 (branch \`p3\`: piece 3);\n2026-12-07 (branch \`p2\`: piece 2). ${standing}`;
    const root = repo('mb-spec-');
    put(root, { 'docs/passkey-spec.md': spec(OLD_LV, 'Old body line.') });
    commit(root, 'base, old form');
    sh(root, ['checkout', '-q', '-b', 'feat/removal']);
    put(root, { 'docs/passkey-spec.md': spec(OLD_LV.replace('code:\n', 'code:\n2026-12-10 (branch `feat/removal`: the removal built);\n'), 'New body line.') });
    commit(root, 'branch, old form');
    sh(root, ['checkout', '-q', '-b', 'next', 'main']);
    const nextSpec = (body: string) => ['# Passkey spec', '', status, '', POINTER, '', standing, '', '## Body', '', body, ''].join('\n');
    put(root, { 'docs/passkey-spec.md': nextSpec('Old body line.'), 'docs/decisions.md': '# Decision log\n', [LAYOUT_PATH]: `# Layout\n\n${LAYOUT_START}\n` });
    commit(root, 'next, new form');
    sh(root, ['checkout', '-q', 'feat/removal']);
    sh(root, ['merge', '-q', '--no-edit', 'next']);
    expect(sh(root, ['diff', '--name-only', '--diff-filter=U']).trim()).toBe('docs/passkey-spec.md');
    const r = migrateBranch(root, { date: '2026-12-11' });
    expect(r.code, r.lines.join('\n')).toBe(0);
    expect(readFileSync(join(root, 'docs/passkey-spec.md'), 'utf8')).toBe(nextSpec('New body line.'));
    expect(readFileSync(join(root, 'docs/verified/2026-12-11-feat-removal.md'), 'utf8')).toBe(
      note(['# Verified on 2026-12-11: `feat/removal`', '', '- `docs/passkey-spec.md`: 2026-12-10 (branch `feat/removal`: the removal built)']),
    );
    expect(sh(root, ['diff', '--name-only', '--diff-filter=U']).trim()).toBe('');
  });

  it("never writes over a number next already has: it reports the branch's decision to renumber", () => {
    const root = scenario(true);
    const r = migrateBranch(root, { date: '2026-12-11' });
    expect(r.code).toBe(1);
    expect(r.lines.join('\n')).toContain('D3: next already has docs/decisions/D3-someone-else.md; this branch\'s D3 ("Third") needs a new number');
    expect(readFileSync(join(root, 'docs/decisions/D3-someone-else.md'), 'utf8')).toBe('### D3. Someone else\n- theirs\n');
  });

  it('--dry-run writes nothing; with no merge, or a merge of a commit not on the new form, it does nothing', () => {
    const root = scenario(false);
    const before = sh(root, ['status', '--porcelain']);
    const r = migrateBranch(root, { dryRun: true, date: '2026-12-11' });
    expect(r.lines.at(-1)).toBe('Dry run: nothing written.');
    expect(sh(root, ['status', '--porcelain'])).toBe(before);
    expect(existsSync(join(root, 'docs/verified/2026-12-11-feat-x.md'))).toBe(false);
    sh(root, ['merge', '--abort']);
    const none = migrateBranch(root);
    expect(none.code).toBe(2);
    expect(none.lines[0]).toContain('No merge in progress');
    // A merge of a commit still on the old form: nothing to carry over.
    sh(root, ['checkout', '-q', '-b', 'other', 'main']);
    put(root, { 'docs/api.md': OLD_API.replace('Old route line.', 'Another route line.') });
    commit(root, 'other');
    sh(root, ['checkout', '-q', 'feat/x']);
    sh(root, ['merge', '-q', '--no-edit', 'other']);
    const old = migrateBranch(root);
    expect(old.code).toBe(2);
    expect(old.lines[0]).toContain('is not on the per-change records yet');
  });
});
