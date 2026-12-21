// The run's report: one Markdown file and the same as JSON, in reports/ (gitignored), plus one summary line. It holds
// verdicts, hosts with counts and timings, and the budget: never a URL path, a header, a body, a code or a key.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { HostTally } from './ledger.ts';
import { describeVerdict, exitCodeFor, type Verdict, type VerdictKind } from './verdicts.ts';

export const REPORTS_DIR = fileURLToPath(new URL('../reports/', import.meta.url));

export interface CheckResult {
  check: string;
  engine: string;
  verdict: Verdict;
  ms: number;
}

export interface RunReport {
  env: string;
  startedAt: string;
  durationMs: number;
  /** The cool-down was overridden (--force). */
  forced: boolean;
  engines: readonly string[];
  results: readonly CheckResult[];
  hosts: readonly HostTally[];
  budget: readonly { host: string; spent: number; cap: number | null; refused: string | null }[];
  notes: readonly string[];
}

const KIND_ORDER: readonly VerdictKind[] = ['passed', 'ours', 'provider', 'harness', 'wallet-low', 'not-run-budget', 'owed-by-hand'];

/** `live smoke sandbox-dev: 3 passed, 1 provider (sepolia.drpc.org quota), exit 2`. */
export function summaryLine(r: Pick<RunReport, 'env' | 'results'>): string {
  const counts = new Map<VerdictKind, number>();
  for (const x of r.results) counts.set(x.verdict.kind, (counts.get(x.verdict.kind) ?? 0) + 1);
  const providers = [...new Set(r.results.flatMap((x) => (x.verdict.kind === 'provider' ? [`${x.verdict.host} ${x.verdict.cause}`] : [])))];
  const parts = KIND_ORDER.filter((k) => counts.has(k)).map((k) => `${counts.get(k)} ${k.replaceAll('-', ' ')}${k === 'provider' && providers.length ? ` (${providers.join(', ')})` : ''}`);
  return `live smoke ${r.env}: ${parts.length ? parts.join(', ') : 'no checks ran'}, exit ${exitCodeFor(r.results.map((x) => x.verdict))}`;
}

const cell = (s: string): string => s.replaceAll('|', '\\|').replaceAll('\n', ' ');

export function reportMarkdown(r: RunReport): string {
  const lines = [
    `# Live smoke test: ${r.env}, ${r.startedAt}`,
    '',
    summaryLine(r),
    '',
    `Engines: ${r.engines.join(', ')}. Took ${(r.durationMs / 1000).toFixed(1)} s.${r.forced ? ' **Cool-down overridden (--force).**' : ''}`,
    '',
    '## Checks',
    '',
    '| Check | Engine | Verdict | Time |',
    '|---|---|---|---|',
    ...r.results.map((x) => `| ${cell(x.check)} | ${x.engine} | ${cell(describeVerdict(x.verdict))} | ${(x.ms / 1000).toFixed(1)} s |`),
    '',
    '## Requests by host',
    '',
    '| Host | Requests | Cap | Statuses | No response | Limit errors | Avg | Max |',
    '|---|---|---|---|---|---|---|---|',
    ...r.hosts.map((h) => {
      const b = r.budget.find((x) => x.host === h.host);
      const answered = Object.values(h.statuses).reduce((a, n) => a + n, 0) + Object.values(h.failures).reduce((a, n) => a + n, 0);
      const fmt = (o: Record<string, number>) => Object.entries(o).map(([k, n]) => `${k}×${n}`).join(', ') || '-';
      return `| ${h.host} | ${h.requests} | ${b?.cap ?? '-'}${b?.refused ? ` (refused: ${b.refused})` : ''} | ${fmt(h.statuses)} | ${fmt(h.failures)} | ${h.limitErrors} | ${answered ? Math.round(h.totalMs / answered) : 0} ms | ${h.maxMs} ms |`;
    }),
  ];
  if (r.notes.length) lines.push('', '## Notes', '', ...r.notes.map((n) => `- ${n}`));
  return `${lines.join('\n')}\n`;
}

/** Writes `<dir>/<time>.md` and `.json`; returns the Markdown file's path. */
export function writeReport(r: RunReport, dir = REPORTS_DIR): string {
  mkdirSync(dir, { recursive: true });
  const base = join(dir, `${r.env}-${r.startedAt.replace(/[:.]/gu, '-')}`);
  writeFileSync(`${base}.json`, `${JSON.stringify({ ...r, summary: summaryLine(r), exitCode: exitCodeFor(r.results.map((x) => x.verdict)) }, null, 2)}\n`);
  writeFileSync(`${base}.md`, reportMarkdown(r));
  return `${base}.md`;
}
