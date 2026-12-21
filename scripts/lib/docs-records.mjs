// The docs' records, one file per change (D1015): verification notes in docs/verified/ (one per branch, replacing
// the "Last verified" lines every branch used to prepend to) and decisions in docs/decisions/ (one file each,
// replacing the 3.9 MB docs/decisions.md every branch appended to). New files never collide in a merge.
//
// Plain Node, no dependencies: the commands (`pnpm docs:verified`, `decision:new`, `decision:index`,
// `docs:migrate-branch`) run from a fresh checkout or in the middle of a merge, before `pnpm install`.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------------------------------------------
// Verification notes.

export const VERIFIED_DIR = 'docs/verified';
export const VERIFIED_HISTORY_DIR = 'docs/verified/history';
export const DECISIONS_DIR = 'docs/decisions';
export const DECISIONS_POINTER_DOC = 'docs/decisions.md';

/** The fixed "Last verified" line of every internal current-state doc. */
export const POINTER = 'Last verified: one note per branch in `docs/verified/`; `pnpm docs:verified <file>` prints the newest.';
/** The partner-facing docs' fixed line: they name no repository path (packages/core/test/integration-doc.test.ts). */
export const PARTNER_POINTER = 'Last verified against code with every change.';
/** The newest SDK release a partner can get: tagged, with tarballs. It is the packages' version except while a version
 * bump waits for its release (0.10.0 waits for the Sonic-start swaps); set it to the packages' version when that release
 * is tagged, with the steps in docs/operations.md "A release", step 4. */
export const RELEASED_SDK_VERSION = '0.9.0';
/** The partner guide's, which also names the current SDK release. */
export const integrationPointer = (releasedVersion) => `${PARTNER_POINTER} Current release: SDK ${releasedVersion}.`;

/** The docs whose "Last verified" line is the fixed pointer: the current-state docs docs/README.md lists, the app
 * READMEs, and the specs still being built. */
export const POINTER_DOCS = [
  'docs/README.md',
  'docs/system-overview.md',
  'docs/architecture.md',
  'docs/security.md',
  'docs/contract-interface.md',
  'docs/api.md',
  'docs/operations.md',
  'docs/go-live-after-freeze.md',
  'docs/playbooks.md',
  'docs/sodax-sdk-integration.md',
  'docs/context.md',
  'docs/mainnet-readiness.md',
  'docs/roadmap.md',
  'apps/admin/README.md',
  'apps/console/README.md',
  'apps/email-issuer/README.md',
  'apps/watchdog/README.md',
  // The specs still being built, whose status lines every branch of theirs used to prepend to.
  'docs/instant-signin-spec.md',
  'docs/passkey-spec.md',
  'docs/partner-platform-spec.md',
  'docs/quiet-signin-spec.md',
  'docs/simpler-approvals-spec.md',
];
/** The partner-facing current-state docs, with their own repository-free fixed line. */
export const PARTNER_DOCS = ['docs/integration.md', 'docs/partner-start-here.md', 'docs/platform-guide.md'];

/**
 * The one "Last verified" line a doc must carry.
 * @param {string} doc repo path
 * @returns {string | null} null for a doc that is not tracked
 */
export function expectedHead(doc) {
  if (POINTER_DOCS.includes(doc)) return POINTER;
  if (doc === 'docs/integration.md') return integrationPointer(RELEASED_SDK_VERSION);
  if (PARTNER_DOCS.includes(doc)) return PARTNER_POINTER;
  return null;
}

/** Where a doc's frozen "Last verified" text lives: `docs/verified/history/docs-api.md` for `docs/api.md`. */
export const historyPath = (doc) => `${VERIFIED_HISTORY_DIR}/${doc.replace(/\.md$/u, '').replace(/[^A-Za-z0-9_]+/gu, '-')}.md`;

/** A branch name as a file-name part: lower case, every run of other characters one `-`. */
export function branchSlug(branch) {
  return branch
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '');
}

export const NOTE_NAME = /^(\d{4}-\d{2}-\d{2})-([a-z0-9]+(?:-[a-z0-9]+)*)\.md$/u;
const NOTE_HEAD = /^# Verified on (\d{4}-\d{2}-\d{2}): `([^`\s]+)`$/u;
const NOTE_ENTRY = /^- `([^`\s]+\.md)`: (\S.*)$/u;
/** An entry's text stays one readable line. */
export const ENTRY_MAX = 1500;

/** The growing form this replaced: "Last verified…: 2026-…" (a date right after the colon). */
export const OLD_LINE = /Last verified[^\n:]{0,40}: *(?:\d{4}-\d{2}-\d{2}|for |against )/u;

const isDate = (s) => {
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

/**
 * Parses a note. Its whole form:
 *
 *     # Verified on 2026-12-10: `chore/docs-per-change`
 *
 *     - `docs/api.md`: what was checked, one line
 *     - `docs/operations.md`: …
 *
 * The file is `docs/verified/<date>-<branch slug>.md`; each doc once; nothing else in the file.
 * @param {string} name the file's name (no directory)
 * @param {string} text
 * @param {(doc: string) => boolean} [docExists] whether a named doc exists (default: no check)
 */
export function parseVerifiedNote(name, text, docExists = () => true) {
  const problems = [];
  const fail = (p) => ({ ok: false, problems: [...problems, p] });
  const nm = NOTE_NAME.exec(name);
  if (!nm) return fail(`${name}: the name is not <YYYY-MM-DD>-<branch slug>.md`);
  if (!text.endsWith('\n') || text.endsWith('\n\n')) return fail(`${name}: must end with exactly one newline`);
  if (text.includes('\r')) return fail(`${name}: carriage return`);
  const lines = text.slice(0, -1).split('\n');
  const head = NOTE_HEAD.exec(lines[0] ?? '');
  if (!head) return fail(`${name}: line 1 must be "# Verified on <YYYY-MM-DD>: \`<branch>\`"`);
  const [, date, branch] = head;
  if (!isDate(date)) problems.push(`${name}: ${date} is not a date`);
  if (date !== nm[1]) problems.push(`${name}: the heading's date ${date} is not the name's ${nm[1]}`);
  if (branchSlug(branch) !== nm[2]) problems.push(`${name}: the name's slug ${nm[2]} is not the branch's (${branchSlug(branch)})`);
  if (lines[1] !== '') problems.push(`${name}: line 2 must be empty`);
  const entries = [];
  const seen = new Set();
  for (const [i, line] of lines.slice(2).entries()) {
    const m = NOTE_ENTRY.exec(line);
    if (!m) {
      problems.push(`${name}:${i + 3}: not "- \`<doc>\`: <what was checked>"`);
      continue;
    }
    const [, doc, what] = m;
    if (seen.has(doc)) problems.push(`${name}:${i + 3}: ${doc} twice`);
    seen.add(doc);
    if (/\s$/u.test(what)) problems.push(`${name}:${i + 3}: trailing space`);
    if (what.length > ENTRY_MAX) problems.push(`${name}:${i + 3}: ${what.length} characters (at most ${ENTRY_MAX})`);
    if (!docExists(doc)) problems.push(`${name}:${i + 3}: ${doc} does not exist`);
    entries.push({ doc, text: what });
  }
  if (!entries.length) problems.push(`${name}: no entry`);
  return problems.length ? { ok: false, problems } : { ok: true, note: { file: name, date, branch, entries } };
}

/** A note's text (what `parseVerifiedNote` reads back). */
export function renderVerifiedNote({ date, branch, entries }) {
  return [`# Verified on ${date}: \`${branch}\``, '', ...entries.map((e) => `- \`${e.doc}\`: ${e.text}`)].join('\n') + '\n';
}

/** The note files in docs/verified (not its README or history). */
export function verifiedNoteFiles(root) {
  const dir = join(root, VERIFIED_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isFile() && d.name !== 'README.md' && d.name.endsWith('.md'))
    .map((d) => d.name)
    .sort();
}

/**
 * Every note, parsed, newest first (by date, then by name).
 * @returns {{ notes: object[], problems: string[] }}
 */
export function readVerifiedNotes(root) {
  const notes = [];
  const problems = [];
  const docExists = (doc) => existsSync(join(root, doc));
  for (const name of verifiedNoteFiles(root)) {
    const r = parseVerifiedNote(name, readFileSync(join(root, VERIFIED_DIR, name), 'utf8'), docExists);
    if (r.ok) notes.push(r.note);
    else problems.push(...r.problems);
  }
  notes.sort((a, b) => (a.date === b.date ? b.file.localeCompare(a.file) : b.date.localeCompare(a.date)));
  return { notes, problems };
}

/** A doc's entries, newest first: `{ date, branch, file, text }`. */
export function entriesFor(notes, doc) {
  return notes.flatMap((n) => n.entries.filter((e) => e.doc === doc).map((e) => ({ date: n.date, branch: n.branch, file: n.file, text: e.text })));
}

/** The date of a doc's newest note, or null. */
export const lastVerifiedDate = (notes, doc) => entriesFor(notes, doc)[0]?.date ?? null;

/** The frozen entries of a doc's history file (the lines after its header, `- ` removed), newest first. */
export function historyEntries(text) {
  return text
    .split('\n')
    .filter((l) => l.startsWith('- '))
    .map((l) => l.slice(2));
}

/**
 * Where a doc's "Last verified" text is: from "Last verified" (at a line's start, or after a sentence's ". ") to the
 * end of its paragraph; for the partner guide, to the end of its line. `null` when there is none.
 * @returns {{ start: number, end: number } | null}
 */
export function lastVerifiedRegion(doc, text) {
  const m = /(^|\. )Last verified/mu.exec(text);
  if (!m) return null;
  const start = m.index + m[1].length;
  let end = doc === 'docs/integration.md' ? text.indexOf('\n', start) : text.indexOf('\n\n', start);
  if (end < 0) end = text.replace(/\n+$/u, '').length;
  return { start, end };
}

/**
 * Splits a "Last verified" text into its entries: after a `;` and a space at the top level, or before a date at any
 * level; an entry's line breaks become spaces.
 */
export function splitEntries(text) {
  const out = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '(') depth++;
    else if (c === ')') depth = Math.max(0, depth - 1);
    else if (c === ';' && /\s/u.test(text[i + 1] ?? '') && (depth === 0 || /^\s+20\d\d-\d\d-\d\d\b/u.test(text.slice(i + 1, i + 20)))) {
      depth = 0;
      out.push(text.slice(start, i + 1));
      start = i + 1;
    }
  }
  out.push(text.slice(start));
  return out.map((e) => e.replace(/\s*\n\s*/gu, ' ').trim()).filter(Boolean);
}

/**
 * What is wrong with a tracked doc's "Last verified" lines: exactly one line starts with "Last verified" and it is
 * the expected fixed line, and no line carries the old growing form.
 */
export function headProblems(doc, text, expected) {
  const problems = [];
  const lines = text.split('\n');
  const heads = lines.filter((l) => l.startsWith('Last verified'));
  if (heads.length !== 1) problems.push(`${doc}: ${heads.length} lines start with "Last verified" (one expected)`);
  else if (heads[0] !== expected) problems.push(`${doc}: its "Last verified" line is not the fixed one: ${heads[0].slice(0, 120)}`);
  for (const [i, l] of lines.entries()) if (OLD_LINE.test(l)) problems.push(`${doc}:${i + 1}: the old growing "Last verified" form`);
  return problems;
}

// ---------------------------------------------------------------------------------------------------------------
// Decisions.

/** A decision's heading: `### D78. Title` (a letter after the number for the one split entry, D739a). */
export const DECISION_HEADING = /^### (D(\d+)([a-z]?))\. (.+)$/u;
/** A decision file's name: `D78-the-title-as-a-slug.md`. */
export const DECISION_FILE = /^(D(\d+)([a-z]?))-([a-z0-9]+(?:-[a-z0-9]+)*)\.md$/u;
/** A link line, at the end of a decision file after one empty line. */
export const LINK_LINE = /^(Amends|Superseded by): (\S.*)$/u;
/** A decision reference in text: D78, D739a (not D1s, the Cloudflare databases). */
export const DECISION_REF = /(?<![\w-])D(\d{1,4})(a)?(?![\w-])/gu;

/** Orders decision ids: by number, then by letter (D739 before D739a). */
export function compareIds(a, b) {
  const pa = /^D(\d+)([a-z]?)$/u.exec(a);
  const pb = /^D(\d+)([a-z]?)$/u.exec(b);
  if (!pa || !pb) return a.localeCompare(b);
  return Number(pa[1]) - Number(pb[1]) || pa[2].localeCompare(pb[2]);
}

/** A title as a file-name slug: lower-case words joined by `-`, at most 60 characters, cut at a word. */
export function decisionSlug(title) {
  const words = title
    .normalize('NFKD')
    .replace(/[̀-ͯ]/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '');
  if (!words) return 'decision';
  if (words.length <= 60) return words;
  const cut = words.slice(0, 61);
  const at = cut.lastIndexOf('-');
  return at > 0 ? cut.slice(0, at) : words.slice(0, 60);
}

export const decisionFileName = (id, title) => `${id}-${decisionSlug(title)}.md`;

/**
 * Splits the old single-file log into its preamble and its segments, in order. A decision runs from its heading to
 * the next decision heading or `## ` heading; a section runs from its `## ` heading to the next decision heading
 * (its intro and any unnumbered `###` blocks inside it). Concatenating preamble and segments gives the text back.
 * @param {string} text
 */
export function parseDecisionLog(text) {
  const lines = text.split(/(?<=\n)/u);
  const segments = [];
  let preamble = '';
  let cur = null;
  for (const line of lines) {
    const bare = line.replace(/\n$/u, '');
    const d = DECISION_HEADING.exec(bare);
    if (d) {
      cur = { kind: 'decision', id: d[1], num: Number(d[2]), suffix: d[3], title: d[4], text: line };
      segments.push(cur);
    } else if (bare.startsWith('## ')) {
      cur = { kind: 'section', heading: bare, text: line };
      segments.push(cur);
    } else if (cur) cur.text += line;
    else preamble += line;
  }
  return { preamble, segments };
}

/**
 * Parses a decision file: its heading line, its body (the heading included, byte for byte as written) and its link
 * lines. The links are the file's last lines matching `Amends: …` or `Superseded by: …`, after one empty line.
 * @param {string} name the file's name
 * @param {string} text
 */
export function parseDecisionFile(name, text) {
  const problems = [];
  const nm = DECISION_FILE.exec(name);
  if (!nm) problems.push(`${name}: the name is not D<number>-<slug>.md`);
  const first = text.slice(0, text.indexOf('\n') < 0 ? text.length : text.indexOf('\n'));
  const h = DECISION_HEADING.exec(first);
  if (!h) problems.push(`${name}: line 1 is not "### D<number>. <title>"`);
  if (nm && h && nm[1] !== h[1]) problems.push(`${name}: the name's ${nm[1]} is not the heading's ${h[1]}`);
  if (!text.endsWith('\n')) problems.push(`${name}: no newline at the end`);
  const lines = text.split(/(?<=\n)/u);
  let k = lines.length;
  while (k > 1 && LINK_LINE.test(lines[k - 1].replace(/\n$/u, ''))) k--;
  const links = [];
  let body = text;
  if (k < lines.length) {
    if (lines[k - 1] !== '\n') problems.push(`${name}: the Amends / Superseded by lines must follow one empty line`);
    else {
      body = lines.slice(0, k - 1).join('');
      for (const l of lines.slice(k)) {
        const m = LINK_LINE.exec(l.replace(/\n$/u, ''));
        links.push({ kind: m[1], text: m[2], ids: [...m[2].matchAll(DECISION_REF)].map((r) => `D${r[1]}${r[2] ?? ''}`) });
      }
    }
  }
  for (const l of links) if (l.kind === 'Amends' && !l.ids.length) problems.push(`${name}: "Amends:" names no decision`);
  if (problems.length) return { ok: false, problems };
  return { ok: true, decision: { file: name, id: h[1], num: Number(h[2]), suffix: h[3], title: h[4], body, links } };
}

/** A decision file's text from its body and link lines. */
export function renderDecisionFile(body, links = []) {
  if (!links.length) return body;
  return `${body}\n${links.map((l) => `${l.kind}: ${l.text}\n`).join('')}`;
}

/** The decision files in docs/decisions (names only), in decision order. */
export function decisionFiles(root) {
  const dir = join(root, DECISIONS_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isFile() && /^D\d/u.test(d.name))
    .map((d) => d.name)
    .sort((a, b) => compareIds(a.split('-')[0], b.split('-')[0]) || a.localeCompare(b));
}

/** Every decision, parsed, in order: `{ decisions, problems }`. */
export function readDecisions(root) {
  const decisions = [];
  const problems = [];
  for (const name of decisionFiles(root)) {
    const r = parseDecisionFile(name, readFileSync(join(root, DECISIONS_DIR, name), 'utf8'));
    if (r.ok) decisions.push(r.decision);
    else problems.push(...r.problems);
  }
  return { decisions, problems };
}

/** The old single file's layout, frozen at the split: its sections verbatim and where each decision stood. */
export const LAYOUT_PATH = `${DECISIONS_DIR}/history/layout.md`;
/** The line after the layout file's own header; the layout itself follows. */
export const LAYOUT_START = '<!-- the layout starts on the next line -->';
const LAYOUT_DECISION = /^<!-- (D\d+[a-z]?) -->$/u;
const LAYOUT_SECTION = '<!-- section -->';

/**
 * The layout's segments in order: `{ kind: 'decision', id }` or `{ kind: 'section', text }` (verbatim).
 * @param {string} text the layout file
 */
export function parseLayout(text) {
  const at = text.indexOf(`${LAYOUT_START}\n`);
  if (at < 0) throw new Error(`${LAYOUT_PATH}: no "${LAYOUT_START}" line`);
  const segments = [];
  let cur = null;
  for (const line of text.slice(at + LAYOUT_START.length + 1).split(/(?<=\n)/u)) {
    const bare = line.replace(/\n$/u, '');
    const d = LAYOUT_DECISION.exec(bare);
    if (d) {
      segments.push({ kind: 'decision', id: d[1] });
      cur = null;
    } else if (bare === LAYOUT_SECTION) {
      cur = { kind: 'section', text: '' };
      segments.push(cur);
    } else if (cur) cur.text += line;
    else if (line) throw new Error(`${LAYOUT_PATH}: text outside a section: ${bare.slice(0, 80)}`);
  }
  return segments;
}

/**
 * The old file's text after its preamble, rebuilt from the layout and the decisions' bodies (the proof that the
 * split lost nothing, while the bodies are unchanged).
 * @param {string} layoutText
 * @param {Map<string, string>} bodies decision id → body
 */
export function rebuildDecisionLog(layoutText, bodies) {
  return parseLayout(layoutText)
    .map((s) => {
      if (s.kind === 'section') return s.text;
      const body = bodies.get(s.id);
      if (body === undefined) throw new Error(`${LAYOUT_PATH}: ${s.id} has no file`);
      return body;
    })
    .join('');
}

/**
 * One row of the old "Superseded or amended" table (`| Was | Now | Source |`) as link lines: `Superseded by:` (the
 * row's three cells) in every decision the "Was" cell names, `Amends:` in the decisions the source names (or, with
 * none there, the "Now" cell). A row that names no old decision gives no link (it stays in the frozen table). "D1"
 * is never read as a decision here: in the table it is always Cloudflare's database ("the API's D1").
 * @param {string} row
 * @param {Set<string>} known the decision ids that exist
 * @returns {{ old: string[], amending: string[], supersededBy: string }}
 */
export function tableRowLinks(row, known) {
  const [was = '', now = '', source = ''] = row.replace(/^\| /u, '').replace(/ \|$/u, '').split(' | ');
  const refs = (text) => [...new Set(decisionRefs(text))].filter((id) => id !== 'D1' && known.has(id));
  const old = refs(was);
  let amending = refs(source);
  if (!amending.length) amending = refs(now);
  amending = amending.filter((id) => !old.includes(id));
  return { old, amending: old.length ? amending : [], supersededBy: `${source || '(no source named)'}: ${now} (was: ${was})` };
}

/** The decision ids a text refers to (a range `D830–D848` gives both ends). */
export const decisionRefs = (text) => [...text.matchAll(DECISION_REF)].map((m) => `D${m[1]}${m[2] ?? ''}`);

/**
 * Who amends whom, both ways, from every file's link lines: for each id, `amends` (what its own file says it
 * amends), `amendedBy` (files whose "Amends:" names it) and `supersededBy` (its own "Superseded by:" lines).
 */
export function decisionLinks(decisions) {
  const out = new Map(decisions.map((d) => [d.id, { amends: [], amendedBy: [], supersededBy: [] }]));
  for (const d of decisions) {
    for (const l of d.links) {
      if (l.kind === 'Amends') {
        for (const id of l.ids) {
          if (!out.get(d.id).amends.includes(id)) out.get(d.id).amends.push(id);
          if (out.has(id) && !out.get(id).amendedBy.includes(d.id)) out.get(id).amendedBy.push(d.id);
        }
      } else out.get(d.id).supersededBy.push(l.text);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Decision numbers in use anywhere: the working tree, every local branch and every `origin/*` branch, in both the
// old single file and the new files.

function git(root, args) {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 });
  return r;
}

/** The refs scanned for numbers: every local branch and every remote-tracking branch of `origin`. */
export function scannedRefs(root) {
  const r = git(root, ['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes/origin']);
  if (r.status !== 0) throw new Error(`git for-each-ref failed: ${r.stderr.trim()}`);
  return r.stdout.split('\n').filter((x) => x && !x.endsWith('/HEAD'));
}

/** Decision numbers on those refs: headings in docs/decisions.md and in docs/decisions/D*.md. */
export function numbersOnRefs(root, refs = scannedRefs(root)) {
  const nums = new Set();
  if (!refs.length) return nums;
  const r = git(root, ['grep', '-h', '-o', '-E', '^### D[0-9]+', ...refs, '--', DECISIONS_POINTER_DOC, `${DECISIONS_DIR}/D*.md`]);
  // git grep exits 1 when nothing matched.
  if (r.status !== 0 && r.status !== 1) throw new Error(`git grep failed: ${r.stderr.trim()}`);
  for (const m of r.stdout.matchAll(/### D(\d+)/gu)) nums.add(Number(m[1]));
  return nums;
}

/** Decision numbers in the working tree: the files, and any heading left in docs/decisions.md. */
export function numbersInTree(root) {
  const nums = new Set();
  for (const name of decisionFiles(root)) {
    const m = /^D(\d+)/u.exec(name);
    if (m) nums.add(Number(m[1]));
  }
  const old = join(root, DECISIONS_POINTER_DOC);
  if (existsSync(old)) for (const m of readFileSync(old, 'utf8').matchAll(/^### D(\d+)/gmu)) nums.add(Number(m[1]));
  return nums;
}

/** The next free number: one above the highest in use anywhere. */
export function nextDecisionNumber(...sets) {
  let max = 0;
  for (const s of sets) for (const n of s) if (n > max) max = n;
  return max + 1;
}
