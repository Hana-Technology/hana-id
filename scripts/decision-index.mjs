#!/usr/bin/env node
// `pnpm decision:index [D<number>]`: the decision index, made on demand from docs/decisions/ (D1015), so no branch
// edits a shared index file.
//
//   pnpm decision:index          a Markdown table: every decision, its title, what it amends, what amends it, and
//                                whether a later change superseded part of it
//   pnpm decision:index D996     one decision: its file, its links both ways, its "Superseded by" lines in full
//
// No dependencies beyond Node's standard library. Exit 0; 1 when a decision file does not parse or the id is unknown.
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DECISIONS_DIR, decisionLinks, readDecisions } from './lib/docs-records.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const cell = (s) => s.replace(/\|/gu, '\\|');

/** The index's lines (all decisions, or one). */
export function indexLines(root, id = null) {
  const { decisions, problems } = readDecisions(root);
  const links = decisionLinks(decisions);
  if (id) {
    const d = decisions.find((x) => x.id === id);
    if (!d) return { lines: [], problems: [...problems, `no decision ${id}`] };
    const l = links.get(d.id);
    return {
      lines: [
        `${d.id}. ${d.title}`,
        `file: ${DECISIONS_DIR}/${d.file}`,
        `amends: ${l.amends.join(', ') || '-'}`,
        `amended by: ${l.amendedBy.join(', ') || '-'}`,
        ...l.supersededBy.map((s) => `superseded by: ${s}`),
      ],
      problems,
    };
  }
  const lines = ['| Decision | Title | Amends | Amended by | Superseded in part |', '|---|---|---|---|---|'];
  for (const d of decisions) {
    const l = links.get(d.id);
    lines.push(`| [${d.id}](${d.file}) | ${cell(d.title)} | ${l.amends.join(', ')} | ${l.amendedBy.join(', ')} | ${l.supersededBy.length ? `${l.supersededBy.length}×` : ''} |`);
  }
  return { lines, problems };
}

function main(argv) {
  if (argv[0] === '--help' || argv[0] === '-h') {
    console.log('usage: pnpm decision:index [D<number>]');
    return 0;
  }
  const { lines, problems } = indexLines(ROOT, argv[0] ?? null);
  if (lines.length) console.log(lines.join('\n'));
  if (problems.length) {
    console.error(problems.join('\n'));
    return 1;
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main(process.argv.slice(2));
