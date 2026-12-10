// Types of docs-migrate-branch.mjs, for its tests.
export function addedLastVerified(baseLv: string, oursLv: string): string | null;
export function migrateBranch(root: string, o?: { dryRun?: boolean; date?: string; branch?: string }): { code: number; lines: string[] };
