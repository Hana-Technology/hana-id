// Types of decision-new.mjs, for its tests.
export const PLACEHOLDERS: readonly string[];
export function template(o: { num: number; title: string; date: string; branch: string; amends?: string[] }): string;
export function newDecision(
  root: string,
  o: { title?: string; amends?: string[]; fetch?: boolean; dryRun?: boolean; date?: string; log?: (line: string) => void },
): { ok: true; path: string; num: number } | { ok: false; message: string };
