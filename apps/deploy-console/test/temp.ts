// Temporary folders for the tests: one private parent per test file, removed when its tests end.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll } from 'vitest';

let parent: string | undefined;

/** A fresh folder inside this file's private temp folder. */
export function tempDir(): string {
  parent ??= mkdtempSync(join(tmpdir(), 'hana-dc-'));
  return mkdtempSync(join(parent, 't-'));
}

afterAll(() => {
  if (parent) rmSync(parent, { recursive: true, force: true });
  parent = undefined;
});
