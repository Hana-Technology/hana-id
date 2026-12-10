#!/usr/bin/env node
// `pnpm docs:migrate-branch [--dry-run] [--date YYYY-MM-DD] [--branch <name>]`: carries a branch started before D1015 over to the
// per-change docs records, in the middle of its merge of `next`:
//
//   git fetch origin && git merge origin/next      # stops on the old-form docs (and anything else)
//   node scripts/docs-migrate-branch.mjs           # (or pnpm docs:migrate-branch) resolves the old-form parts
//
// From the merge base and the branch (HEAD) it reads what the branch added in the old form, and writes it in the new:
//
// - entries the branch prepended to a doc's "Last verified" text (every doc in POINTER_DOCS and PARTNER_DOCS, the
//   specs still being built included, such as passkey-spec.md, whose old text starts inside its status paragraph;
//   and `LAST_VERIFIED` in packages/playbooks) become one note, docs/verified/<date>-<branch>.md; the doc itself is merged as if the branch had left that text
//   alone (git merge-file of the branch's version with the base's "Last verified" text, the base, and next's);
// - decisions it appended to docs/decisions.md become docs/decisions/D<n>-<slug>.md files (never over a file next
//   already has: a taken number is reported, to renumber with `pnpm decision:new`); decisions it changed are changed
//   in their files (a three-way merge when next changed them too); rows it added to "Superseded or amended" become
//   `Superseded by:` / `Amends:` lines; docs/decisions.md is next's pointer;
// - every file it resolves with no conflict left is staged. It never commits.
//
// No dependencies beyond Node's standard library (it runs before `pnpm install`). Exit 0 when everything it touched
// is resolved; 1 when conflicts or reports are left for a person; 2 when there is nothing to do or no merge.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  DECISIONS_DIR,
  DECISIONS_POINTER_DOC,
  LAYOUT_PATH,
  PARTNER_DOCS,
  POINTER_DOCS,
  VERIFIED_DIR,
  branchSlug,
  decisionFileName,
  decisionFiles,
  decisionRefs,
  lastVerifiedRegion,
  parseDecisionFile,
  parseDecisionLog,
  parseVerifiedNote,
  renderDecisionFile,
  renderVerifiedNote,
  tableRowLinks,
} from './lib/docs-records.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PLAYBOOKS_INDEX = 'packages/playbooks/src/index.ts';
const PLAYBOOKS_LINE = /^export const LAST_VERIFIED = '((?:[^'\\]|\\.)*)';$/mu;
const TABLE_HEADING = '## Superseded or amended';

function git(root, args, input) {
  return spawnSync('git', args, { cwd: root, encoding: 'utf8', input, maxBuffer: 256 * 1024 * 1024 });
}

/** A file's text at a commit, or null. */
function show(root, rev, path) {
  const r = git(root, ['show', `${rev}:${path}`]);
  return r.status === 0 ? r.stdout : null;
}

/** git merge-file -p: `{ text, conflicts }` (conflicts = how many). */
function mergeFile(ours, base, theirs, labels) {
  const dir = mkdtempSync(join(tmpdir(), 'hana-migrate-'));
  try {
    const p = (n, t) => {
      const f = join(dir, n);
      writeFileSync(f, t);
      return f;
    };
    const r = spawnSync('git', ['merge-file', '-p', '-L', labels[0], '-L', labels[1], '-L', labels[2], p('ours', ours), p('base', base), p('theirs', theirs)], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
    if (r.status < 0 || r.status === null || r.status > 127) throw new Error(`git merge-file failed: ${r.stderr}`);
    return { text: r.stdout, conflicts: r.status };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The text the branch added before the base's "Last verified" text (its prepended entries), whitespace collapsed. */
export function addedLastVerified(baseLv, oursLv) {
  const norm = (s) => s.replace(/\s+/gu, ' ').trim();
  const b = norm(baseLv);
  const o = norm(oursLv);
  if (o === b) return null;
  const label = /^Last verified[^:]*: */u;
  const bBody = b.replace(label, '');
  const oBody = o.replace(label, '');
  if (bBody && oBody.endsWith(bBody)) return oBody.slice(0, oBody.length - bBody.length).replace(/[;,\s]+$/u, '') || null;
  // Not a plain prepend (the branch also edited older entries): the whole new text, so nothing is lost.
  return oBody;
}

/**
 * Carries the branch's old-form docs over. `root` is a checkout in the middle of `git merge <next>`.
 * @returns {{ code: number, lines: string[] }}
 */
export function migrateBranch(root, { dryRun = false, date = new Date().toISOString().slice(0, 10), branch: branchArg } = {}) {
  const lines = [];
  const say = (...ls) => lines.push(...ls);
  const mergeHead = git(root, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']);
  if (mergeHead.status !== 0) {
    say('No merge in progress. Run `git fetch origin && git merge origin/next` first; when it stops, run this again.');
    return { code: 2, lines };
  }
  const theirs = mergeHead.stdout.trim();
  const base = git(root, ['merge-base', 'HEAD', theirs]).stdout.trim();
  const branch = branchArg ?? git(root, ['rev-parse', '--abbrev-ref', 'HEAD']).stdout.trim();
  if (!branch || branch === 'HEAD') {
    say('HEAD is detached: name the branch with --branch <name>.');
    return { code: 2, lines };
  }
  if (show(root, theirs, LAYOUT_PATH) === null) {
    say(`The commit being merged (${theirs.slice(0, 8)}) has no ${LAYOUT_PATH}: it is not on the per-change records yet.`);
    return { code: 2, lines };
  }
  if (show(root, base, LAYOUT_PATH) !== null) {
    say(`The merge base (${base.slice(0, 8)}) already has the per-change records: nothing to carry over.`);
    return { code: 2, lines };
  }
  const write = (rel, text) => {
    if (dryRun) return;
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  const toStage = [];
  const leftForPerson = [];
  const noteEntries = [];

  // --- 1. Docs: the branch's "Last verified" additions, and the docs merged without them.
  for (const doc of [...POINTER_DOCS, ...PARTNER_DOCS]) {
    const b = show(root, base, doc);
    const o = show(root, 'HEAD', doc);
    const t = show(root, theirs, doc);
    if (b === null || o === null || t === null || o === b) continue;
    const rb = lastVerifiedRegion(doc, b);
    const ro = lastVerifiedRegion(doc, o);
    let oursClean = o;
    if (rb && ro) {
      const added = addedLastVerified(b.slice(rb.start, rb.end), o.slice(ro.start, ro.end));
      if (added) noteEntries.push({ doc, text: added });
      oursClean = o.slice(0, ro.start) + b.slice(rb.start, rb.end) + o.slice(ro.end);
    }
    const m = mergeFile(oursClean, b, t, [`HEAD (${branch})`, 'merge base', 'next']);
    write(doc, m.text);
    if (m.conflicts) leftForPerson.push(`${doc}: ${m.conflicts} conflict(s) left in its text (not the "Last verified" line)`);
    else toStage.push(doc);
    say(`${doc}: ${m.conflicts ? `merged, ${m.conflicts} conflict(s) left` : 'merged'}${noteEntries.at(-1)?.doc === doc ? ', its "Last verified" addition moved to the note' : ''}`);
  }

  // --- 2. The playbooks' LAST_VERIFIED (docs/playbooks.md is generated from it).
  {
    const b = show(root, base, PLAYBOOKS_INDEX);
    const o = show(root, 'HEAD', PLAYBOOKS_INDEX);
    const t = show(root, theirs, PLAYBOOKS_INDEX);
    if (b !== null && o !== null && t !== null && o !== b) {
      const mb = PLAYBOOKS_LINE.exec(b);
      const mo = PLAYBOOKS_LINE.exec(o);
      let oursClean = o;
      if (mb && mo) {
        const unq = (s) => s.replace(/\\(.)/gu, '$1');
        const added = addedLastVerified(unq(mb[1]), unq(mo[1]));
        if (added) {
          const i = noteEntries.findIndex((e) => e.doc === 'docs/playbooks.md');
          if (i >= 0) noteEntries[i].text = `${noteEntries[i].text}; ${added}`;
          else noteEntries.push({ doc: 'docs/playbooks.md', text: added });
        }
        oursClean = o.replace(PLAYBOOKS_LINE, mb[0]);
      }
      const m = mergeFile(oursClean, b, t, [`HEAD (${branch})`, 'merge base', 'next']);
      write(PLAYBOOKS_INDEX, m.text);
      if (m.conflicts) leftForPerson.push(`${PLAYBOOKS_INDEX}: ${m.conflicts} conflict(s) left`);
      else toStage.push(PLAYBOOKS_INDEX);
      say(`${PLAYBOOKS_INDEX}: merged; then run \`corepack pnpm --filter @hana-id/playbooks gen-docs\` to regenerate docs/playbooks.md and its date`);
    }
  }

  // --- 3. Decisions.
  const bLogText = show(root, base, DECISIONS_POINTER_DOC);
  const oLogText = show(root, 'HEAD', DECISIONS_POINTER_DOC);
  if (bLogText !== null && oLogText !== null && bLogText !== oLogText) {
    const bLog = parseDecisionLog(bLogText);
    const oLog = parseDecisionLog(oLogText);
    const bDec = new Map(bLog.segments.filter((s) => s.kind === 'decision').map((s) => [s.id, s]));
    const oDec = new Map(oLog.segments.filter((s) => s.kind === 'decision').map((s) => [s.id, s]));
    // next's decision files, as the merge left them in the working tree (next's side: they are new files).
    const files = new Map();
    for (const name of decisionFiles(root)) {
      const r = parseDecisionFile(name, readFileSync(join(root, DECISIONS_DIR, name), 'utf8'));
      if (r.ok) files.set(r.decision.id, r.decision);
    }
    const linksToAdd = new Map();
    const addLink = (id, link) => {
      if (!linksToAdd.has(id)) linksToAdd.set(id, []);
      linksToAdd.get(id).push(link);
    };
    // Added decisions. A number next already uses is reported, and none of the branch's links go to next's file.
    const renumber = new Set();
    for (const [id, seg] of oDec) {
      if (bDec.has(id)) continue;
      if (files.has(id)) {
        renumber.add(id);
        leftForPerson.push(`${id}: next already has ${DECISIONS_DIR}/${files.get(id).file}; this branch's ${id} ("${seg.title}") needs a new number: run \`pnpm decision:new "${seg.title}"\` and move its text there`);
        say(`${id}: number taken on next, NOT written (its text is in HEAD's docs/decisions.md)`);
        continue;
      }
      const rel = `${DECISIONS_DIR}/${decisionFileName(id, seg.title)}`;
      write(rel, seg.text.endsWith('\n') ? seg.text : `${seg.text}\n`);
      files.set(id, { id, file: rel.slice(DECISIONS_DIR.length + 1), body: seg.text, links: [], fresh: true });
      toStage.push(rel);
      say(`${id}: written to ${rel}`);
    }
    // Changed decisions.
    for (const [id, seg] of oDec) {
      const was = bDec.get(id);
      if (!was || was.text === seg.text) continue;
      const f = files.get(id);
      if (!f || f.fresh) {
        leftForPerson.push(`${id}: changed on this branch but next has no file for it`);
        continue;
      }
      const m = f.body === was.text ? { text: seg.text, conflicts: 0 } : mergeFile(seg.text, was.text, f.body, [`HEAD (${branch})`, 'merge base', 'next']);
      const rel = `${DECISIONS_DIR}/${f.file}`;
      write(rel, renderDecisionFile(m.text, f.links));
      f.body = m.text;
      if (m.conflicts) leftForPerson.push(`${rel}: ${m.conflicts} conflict(s) left in ${id}'s text`);
      else toStage.push(rel);
      say(`${id}: its change written to ${rel}${m.conflicts ? ` (${m.conflicts} conflict(s) left)` : ''}`);
    }
    for (const id of bDec.keys()) if (!oDec.has(id)) leftForPerson.push(`${id}: removed from docs/decisions.md on this branch; its file is still there (remove it by hand if that was meant)`);
    // Sections: added rows of the table become link lines; other new section text is reported.
    const sections = (log) => new Map(log.segments.filter((s) => s.kind === 'section').map((s) => [s.heading, s.text]));
    const bSec = sections(bLog);
    const known = new Set([...files.keys()].filter((id) => !renumber.has(id)));
    for (const [heading, text] of sections(oLog)) {
      const before = bSec.get(heading);
      if (before === text) continue;
      if (heading === TABLE_HEADING) {
        const old = new Set((before ?? '').split('\n'));
        for (const row of text.split('\n').filter((l) => l.startsWith('| ') && !old.has(l) && !l.startsWith('| Was |'))) {
          const r = tableRowLinks(row, known);
          if (!r.old.length) {
            leftForPerson.push(`a new "Superseded or amended" row names no old decision; add a line by hand: ${row.slice(0, 120)}`);
            continue;
          }
          const blocked = [...new Set(decisionRefs(row))].filter((id) => renumber.has(id));
          if (blocked.length) leftForPerson.push(`a new "Superseded or amended" row names ${blocked.join(', ')}, to renumber first; add its lines by hand: ${row.slice(0, 120)}`);
          if (blocked.length) continue;
          for (const id of r.old) addLink(id, { kind: 'Superseded by', text: r.supersededBy });
          for (const id of r.amending) addLink(id, { kind: 'Amends', text: r.old.join(', ') });
        }
        continue;
      }
      leftForPerson.push(`section "${heading}" ${before === undefined ? 'added' : 'changed'} on this branch: its text is not a decision; put what matters into a decision file (HEAD's docs/decisions.md has it)`);
    }
    for (const [id, add] of linksToAdd) {
      const f = files.get(id);
      const rel = `${DECISIONS_DIR}/${f.file}`;
      const current = existsSync(join(root, rel)) ? readFileSync(join(root, rel), 'utf8') : '';
      const parsed = parseDecisionFile(f.file, current);
      if (!parsed.ok) {
        leftForPerson.push(`${rel}: cannot add its links (${parsed.problems.join('; ')})`);
        continue;
      }
      write(rel, renderDecisionFile(parsed.decision.body, [...parsed.decision.links, ...add]));
      if (!toStage.includes(rel)) toStage.push(rel);
      say(`${id}: ${add.length} link line(s) from the "Superseded or amended" table`);
    }
    // What the branch prepended to decisions.md's own "Last verified" text.
    const rb = lastVerifiedRegion(DECISIONS_POINTER_DOC, bLog.preamble);
    const ro = lastVerifiedRegion(DECISIONS_POINTER_DOC, oLog.preamble);
    if (rb && ro) {
      const added = addedLastVerified(bLog.preamble.slice(rb.start, rb.end), oLog.preamble.slice(ro.start, ro.end));
      if (added) noteEntries.push({ doc: DECISIONS_POINTER_DOC, text: added });
    }
    // docs/decisions.md is next's pointer.
    write(DECISIONS_POINTER_DOC, show(root, theirs, DECISIONS_POINTER_DOC));
    toStage.push(DECISIONS_POINTER_DOC);
    say(`${DECISIONS_POINTER_DOC}: next's pointer`);
  }

  // --- 4. The note.
  if (noteEntries.length) {
    const rel = `${VERIFIED_DIR}/${date}-${branchSlug(branch)}.md`;
    let entries = noteEntries;
    if (existsSync(join(root, rel))) {
      const r = parseVerifiedNote(rel.split('/').pop(), readFileSync(join(root, rel), 'utf8'));
      if (r.ok) {
        entries = [...r.note.entries];
        for (const e of noteEntries) {
          const i = entries.findIndex((x) => x.doc === e.doc);
          if (i >= 0) entries[i] = { doc: e.doc, text: `${entries[i].text}; ${e.text}` };
          else entries.push(e);
        }
      }
    }
    const text = renderVerifiedNote({ date, branch, entries });
    write(rel, text);
    const check = parseVerifiedNote(rel.split('/').pop(), text);
    if (!check.ok) leftForPerson.push(`${rel}: ${check.problems.join('; ')} (shorten the entry)`);
    else toStage.push(rel);
    say(`${rel}: ${entries.length} entr${entries.length === 1 ? 'y' : 'ies'}`);
  }

  if (!dryRun && toStage.length) {
    const r = git(root, ['add', '--', ...new Set(toStage)]);
    if (r.status !== 0) leftForPerson.push(`git add failed: ${r.stderr.trim()}`);
  }
  if (leftForPerson.length) say('', 'Left for a person:', ...leftForPerson.map((l) => `- ${l}`));
  say('', dryRun ? 'Dry run: nothing written.' : 'Next: resolve anything left, `node scripts/conflict-markers.mjs`, the docs-records test, then commit the merge.');
  return { code: leftForPerson.length ? 1 : 0, lines };
}

function main(argv) {
  let dryRun = false;
  let date;
  let branch;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dry-run') dryRun = true;
    else if (argv[i] === '--date') date = argv[++i];
    else if (argv[i] === '--branch') branch = argv[++i];
    else if (argv[i] === '--help' || argv[i] === '-h') {
      console.log('usage (in the middle of `git merge origin/next`): node scripts/docs-migrate-branch.mjs [--dry-run] [--date YYYY-MM-DD] [--branch <name>]');
      return 0;
    } else {
      console.error(`unknown argument ${argv[i]}`);
      return 2;
    }
  }
  if (date !== undefined && !/^\d{4}-\d{2}-\d{2}$/u.test(date)) {
    console.error('--date takes YYYY-MM-DD');
    return 2;
  }
  const top = git(process.cwd(), ['rev-parse', '--show-toplevel']);
  const root = top.status === 0 ? top.stdout.trim() : ROOT;
  const r = migrateBranch(root, { dryRun, ...(date ? { date } : {}), ...(branch ? { branch } : {}) });
  console.log(r.lines.join('\n'));
  return r.code;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main(process.argv.slice(2));
