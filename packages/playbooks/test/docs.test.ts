// docs/playbooks.md is generated from the package: this fails when the committed file is stale. src/last-verified.ts
// is generated from docs/verified/ (D1015): this fails when it is not the newest note's date for docs/playbooks.md.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { POINTER, lastVerifiedDate, readVerifiedNotes } from '../../../scripts/lib/docs-records.mjs';
import { LAST_VERIFIED, PLAYBOOKS } from '../src/index.ts';
import { DOC_PATH, LAST_VERIFIED_LINE, lastVerifiedSource, renderMarkdown } from '../src/markdown.ts';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const committed = () => readFileSync(fileURLToPath(new URL(`../../../${DOC_PATH}`, import.meta.url)), 'utf8');

describe(DOC_PATH, () => {
  it('is up to date (run `corepack pnpm --filter @hana-id/playbooks gen-docs`)', () => {
    expect(committed()).toBe(renderMarkdown());
  });

  it('has an anchor, a heading and every step of every playbook', () => {
    const md = renderMarkdown();
    for (const p of PLAYBOOKS) {
      expect(md).toContain(`<a id="${p.id}"></a>`);
      expect(md).toContain(`### ${p.title}`);
      for (const s of p.steps) expect(md).toContain(`**${s.title}** (who: ${s.who})`);
    }
  });

  it('is deterministic', () => {
    expect(renderMarkdown()).toBe(renderMarkdown());
  });

  it('carries the fixed "Last verified" line of every current-state doc, once', () => {
    expect(LAST_VERIFIED_LINE).toBe(POINTER);
    expect(renderMarkdown().split('\n').filter((l) => l.startsWith('Last verified'))).toEqual([POINTER]);
  });
});

describe('LAST_VERIFIED (src/last-verified.ts)', () => {
  it("is the newest docs/verified/ note's date for docs/playbooks.md (run gen-docs after adding a note)", () => {
    const { notes, problems } = readVerifiedNotes(root);
    expect(problems).toEqual([]);
    const date = lastVerifiedDate(notes, DOC_PATH);
    expect(date).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
    expect(LAST_VERIFIED).toBe(date);
    expect(readFileSync(fileURLToPath(new URL('../src/last-verified.ts', import.meta.url)), 'utf8')).toBe(lastVerifiedSource(date!));
  });

  it('is a short date, not a changelog (the admin portal shows it in a subtitle)', () => {
    expect(LAST_VERIFIED).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
  });
});
