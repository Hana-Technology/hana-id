// Writes docs/playbooks.md from the playbooks, and src/last-verified.ts from docs/verified/ (the newest note that
// lists docs/playbooks.md, D1015): `corepack pnpm --filter @hana-id/playbooks gen-docs`.
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { lastVerifiedDate, readVerifiedNotes } from '../../../scripts/lib/docs-records.mjs';
import { DOC_PATH, lastVerifiedSource, renderMarkdown } from '../src/markdown.ts';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const { notes, problems } = readVerifiedNotes(root);
if (problems.length) throw new Error(`docs/verified/ has notes that do not parse:\n${problems.join('\n')}`);
const date = lastVerifiedDate(notes, DOC_PATH);
if (!date) throw new Error(`no note in docs/verified/ lists ${DOC_PATH}: add one for this branch first`);
writeFileSync(fileURLToPath(new URL('../src/last-verified.ts', import.meta.url)), lastVerifiedSource(date));
writeFileSync(fileURLToPath(new URL(`../../../${DOC_PATH}`, import.meta.url)), renderMarkdown());
console.log(`wrote ${DOC_PATH} and src/last-verified.ts (${date})`);
