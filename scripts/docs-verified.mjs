#!/usr/bin/env node
// `pnpm docs:verified [doc] [--count N]`: the newest verification notes (docs/verified/, D1015).
//
//   pnpm docs:verified                    every current-state doc's newest note
//   pnpm docs:verified api.md             docs/api.md's newest 5 entries (then its frozen history)
//   pnpm docs:verified apps/admin/README.md --count 20
//
// No dependencies beyond Node's standard library. Exit 0; 1 when a note does not parse or the doc is unknown.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PARTNER_DOCS, POINTER_DOCS, entriesFor, historyEntries, historyPath, readVerifiedNotes } from './lib/docs-records.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** A doc as named on the command line: a repo path, or a file name under docs/. */
export function resolveDoc(root, arg) {
  const plain = arg.replace(/^\.\//u, '');
  for (const p of [plain, `docs/${plain}`]) if (p.endsWith('.md') && existsSync(join(root, p))) return p;
  return null;
}

/** The report's lines. */
export function report(root, { doc = null, count = 5 } = {}) {
  const { notes, problems } = readVerifiedNotes(root);
  const out = [];
  if (!doc) {
    for (const d of [...POINTER_DOCS, ...PARTNER_DOCS]) {
      const e = entriesFor(notes, d)[0];
      out.push(e ? `${d}  ${e.date}  ${e.branch}: ${e.text}` : `${d}  (no note yet; before 2026-12-10: ${historyPath(d)})`);
    }
  } else {
    const entries = entriesFor(notes, doc).slice(0, count);
    for (const e of entries) out.push(`${e.date}  ${e.branch}: ${e.text}`);
    const left = count - entries.length;
    const hist = join(root, historyPath(doc));
    if (left > 0 && existsSync(hist)) {
      const old = historyEntries(readFileSync(hist, 'utf8')).slice(0, left);
      if (old.length) out.push(`before 2026-12-10 (${historyPath(doc)}):`, ...old.map((e) => `  ${e}`));
    }
    if (!out.length) out.push(`${doc}: no note names it`);
  }
  return { lines: out, problems };
}

function main(argv) {
  let doc = null;
  let count = 5;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--count') {
      count = Number(argv[++i]);
      if (!Number.isInteger(count) || count < 1) {
        console.error('--count takes a whole number of at least 1');
        return 1;
      }
    } else if (argv[i] === '--help' || argv[i] === '-h') {
      console.log('usage: pnpm docs:verified [doc] [--count N]');
      return 0;
    } else {
      doc = resolveDoc(ROOT, argv[i]);
      if (!doc) {
        console.error(`no such doc: ${argv[i]}`);
        return 1;
      }
    }
  }
  const { lines, problems } = report(ROOT, { doc, count });
  console.log(lines.join('\n'));
  if (problems.length) {
    console.error(`\n${problems.length} problem(s) in docs/verified/:\n${problems.join('\n')}`);
    return 1;
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main(process.argv.slice(2));
