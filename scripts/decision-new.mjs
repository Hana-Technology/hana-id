#!/usr/bin/env node
// `pnpm decision:new "<title>" [--amends D12,D34] [--no-fetch] [--dry-run]`: a new decision file (D1015).
//
// The number is one above the highest in use anywhere: the working tree's docs/decisions/ (and any heading left in
// docs/decisions.md), and every local branch and every `origin/*` branch, old single file and new files alike, read
// with `git grep` (after `git fetch origin`, unless --no-fetch). Two branches can still race between their fetches:
// the test that refuses duplicate numbers catches it at the merge, and the later branch renumbers.
//
// No dependencies beyond Node's standard library. Prints the new file's path. Exit 0; 1 on a bad argument.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DECISIONS_DIR, decisionFileName, numbersInTree, numbersOnRefs, nextDecisionNumber, readDecisions, renderDecisionFile } from './lib/docs-records.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** The placeholders the template leaves; a test refuses a decision file that still has one. */
export const PLACEHOLDERS = ['<fill in: what was decided>', '<fill in: why>', '<fill in: what was rejected, and why>', '<fill in: the status>'];

/** A new decision's text. */
export function template({ num, title, date, branch, amends = [] }) {
  const body = [
    `### D${num}. ${title}`,
    `- Date ${date} · Status: **${PLACEHOLDERS[3]}** · Branch: \`${branch}\``,
    `- **Decision.** ${PLACEHOLDERS[0]}`,
    `- **Why.** ${PLACEHOLDERS[1]}`,
    `- **Rejected.** ${PLACEHOLDERS[2]}`,
    '- Address impact: **none**.',
    '',
  ].join('\n');
  return renderDecisionFile(body, amends.length ? [{ kind: 'Amends', text: amends.join(', ') }] : []);
}

function git(root, args) {
  return spawnSync('git', args, { cwd: root, encoding: 'utf8' });
}

/**
 * Writes the new decision.
 * @returns {{ ok: true, path: string, num: number } | { ok: false, message: string }}
 */
export function newDecision(root, { title, amends = [], fetch = true, dryRun = false, date = new Date().toISOString().slice(0, 10), log = () => {} }) {
  const t = (title ?? '').trim();
  if (!t) return { ok: false, message: 'a title is needed: pnpm decision:new "<title>"' };
  if (/[\r\n]/u.test(t)) return { ok: false, message: 'the title is one line' };
  const known = new Set(readDecisions(root).decisions.map((d) => d.id));
  for (const id of amends) if (!/^D\d+[a-z]?$/u.test(id) || !known.has(id)) return { ok: false, message: `--amends: no decision ${id}` };
  if (fetch) {
    const f = git(root, ['fetch', 'origin', '--quiet']);
    if (f.status !== 0) log(`warning: git fetch origin failed (${f.stderr.trim()}); numbers are from the refs as they are`);
  }
  const num = nextDecisionNumber(numbersInTree(root), numbersOnRefs(root));
  const branch = git(root, ['rev-parse', '--abbrev-ref', 'HEAD']).stdout.trim() || 'unknown';
  const rel = `${DECISIONS_DIR}/${decisionFileName(`D${num}`, t)}`;
  if (existsSync(join(root, rel))) return { ok: false, message: `${rel} exists` };
  if (!dryRun) {
    mkdirSync(join(root, DECISIONS_DIR), { recursive: true });
    writeFileSync(join(root, rel), template({ num, title: t, date, branch, amends }));
  }
  return { ok: true, path: rel, num };
}

function main(argv) {
  let title;
  let amends = [];
  let fetch = true;
  let dryRun = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--amends') amends = (argv[++i] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--no-fetch') fetch = false;
    else if (a === '--dry-run') dryRun = true;
    else if (a === '--help' || a === '-h') {
      console.log('usage: pnpm decision:new "<title>" [--amends D12,D34] [--no-fetch] [--dry-run]');
      return 0;
    } else if (a.startsWith('--')) {
      console.error(`unknown flag ${a}`);
      return 1;
    } else if (title === undefined) title = a;
    else {
      console.error('one title only (quote it)');
      return 1;
    }
  }
  const r = newDecision(ROOT, { title, amends, fetch, dryRun, log: (l) => console.error(l) });
  if (!r.ok) {
    console.error(r.message);
    return 1;
  }
  console.log(dryRun ? `would write ${r.path}` : `wrote ${r.path}: fill in the status, decision, why and rejected lines`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main(process.argv.slice(2));
