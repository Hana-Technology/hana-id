// Types of docs-verified.mjs, for its tests.
export function resolveDoc(root: string, arg: string): string | null;
export function report(root: string, opts?: { doc?: string | null; count?: number }): { lines: string[]; problems: string[] };
