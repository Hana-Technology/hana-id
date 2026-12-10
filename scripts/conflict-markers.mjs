#!/usr/bin/env node
// Unresolved merge conflicts in tracked files (2026-12-10: a standard `pnpm verify` passed on a working tree with
// conflict markers left in five docs files, which no test reads as text). Fails on a line that starts with
// `<<<<<<< ` or `>>>>>>> ` (or is the bare marker), and on a bare `=======` or a `||||||| ` line between such a
// start and its end. A bare `=======` elsewhere is Markdown's heading underline and passes. The working tree's copy of
// every file `git ls-files` names is read (so an uncommitted conflict is found, as merge leaves it); a binary file (a
// NUL byte in its first 8 KiB) and a tracked file deleted from the tree are skipped.
//
//   node scripts/conflict-markers.mjs [repository]     (default: this checkout)
//
// No dependencies beyond Node's standard library. Exit 0 when no file has a marker, 1 otherwise (each `file:line`
// printed, at most 50), 2 when git can't list the files.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SEVEN = 7;
const START = '<'.repeat(SEVEN);
const END = '>'.repeat(SEVEN);
const MIDDLE = '='.repeat(SEVEN);
const BASE = '|'.repeat(SEVEN);
/** The most findings printed (the count is always given). */
export const PRINT_MAX = 50;

/** A line that is `marker` alone, or `marker` and a space and a label (as git writes them). */
const isMarker = (line, marker) => line === marker || line.startsWith(`${marker} `);

/**
 * The 1-based line numbers of conflict markers in `text`: every start and end marker, and a middle or base marker
 * only between a start and the next end (outside one it is ordinary text, such as a Markdown heading's underline).
 * @param {string} text
 * @returns {number[]}
 */
export function conflictLines(text) {
  const found = [];
  let open = false;
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].endsWith('\r') ? lines[i].slice(0, -1) : lines[i];
    if (isMarker(line, START)) {
      found.push(i + 1);
      open = true;
    } else if (isMarker(line, END)) {
      found.push(i + 1);
      open = false;
    } else if (open && (line === MIDDLE || isMarker(line, BASE))) {
      found.push(i + 1);
    }
  }
  return found;
}

/** Whether `bytes` look binary: a NUL byte in the first 8 KiB (git's own test). */
const isBinary = (bytes) => bytes.subarray(0, 8192).includes(0);

/**
 * Every `file:line` with a conflict marker among the files git tracks in `repo` (their working-tree copies).
 * @param {string} repo
 * @returns {string[]}
 */
export function findConflicts(repo) {
  const listed = spawnSync('git', ['ls-files', '-z'], { cwd: repo, encoding: 'buffer', maxBuffer: 256 * 1024 * 1024 });
  if (listed.status !== 0) throw new Error(`git ls-files failed: ${listed.stderr.toString().trim()}`);
  // An unmerged path is listed once per stage: each file is read once.
  const files = [...new Set(listed.stdout.toString('utf8').split('\0').filter(Boolean))];
  const out = [];
  for (const file of files) {
    let bytes;
    try {
      bytes = readFileSync(join(repo, file));
    } catch {
      continue; // Deleted from the working tree, or a directory (a submodule): nothing to read.
    }
    if (isBinary(bytes)) continue;
    for (const n of conflictLines(bytes.toString('utf8'))) out.push(`${file}:${n}`);
  }
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const repo = resolve(process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), '..'));
  let found;
  try {
    found = findConflicts(repo);
  } catch (e) {
    console.error(String(e instanceof Error ? e.message : e));
    process.exit(2);
  }
  if (found.length === 0) {
    console.log('No merge conflict markers in tracked files.');
    process.exit(0);
  }
  console.error(`Merge conflict markers in tracked files (${found.length}): resolve them before committing.`);
  for (const f of found.slice(0, PRINT_MAX)) console.error(`  ${f}`);
  if (found.length > PRINT_MAX) console.error(`  … and ${found.length - PRINT_MAX} more`);
  process.exit(1);
}
