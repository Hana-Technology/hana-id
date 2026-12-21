// The provider call budget (plan section 6): a cap per host per run, counted live, and a refusal that stops all use
// of that host for the rest of the run. Hosts not capped (ours, the page's own) are only counted.
import { readFileSync } from 'node:fs';
import type { SmokeOrigins } from './origins.ts';
import { AGENTMAIL_HOST } from './signin/agentmail.ts';

export interface BudgetFile {
  /** `inbox`: the sign-in helper's reads of the test inbox (`AGENTMAIL_HOST`). */
  caps: { evmPreviewProvider: number; nearRpc: number; inbox: number };
  cooldownMinutes: number;
}

export const BUDGET_FILE = new URL('./budget.json', import.meta.url);

export function readBudgetFile(url: URL = BUDGET_FILE): BudgetFile {
  const raw = JSON.parse(readFileSync(url, 'utf8')) as Partial<BudgetFile>;
  const caps = raw.caps;
  const positive = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n > 0;
  if (!caps || !positive(caps.evmPreviewProvider) || !positive(caps.nearRpc) || !positive(caps.inbox) || !positive(raw.cooldownMinutes)) throw new Error('runner/budget.json: caps.evmPreviewProvider, caps.nearRpc, caps.inbox and cooldownMinutes must be positive integers');
  return { caps: { evmPreviewProvider: caps.evmPreviewProvider, nearRpc: caps.nearRpc, inbox: caps.inbox }, cooldownMinutes: raw.cooldownMinutes };
}

/** The caps by host for this env: each preview provider and each NEAR RPC host of the manifest, and the test inbox. */
export function capsFor(origins: SmokeOrigins, file: BudgetFile): Map<string, number> {
  const caps = new Map<string, number>();
  for (const hosts of Object.values(origins.previewHosts)) for (const h of hosts) caps.set(h, file.caps.evmPreviewProvider);
  for (const h of origins.nearHosts) caps.set(h, Math.min(caps.get(h) ?? Infinity, file.caps.nearRpc));
  caps.set(AGENTMAIL_HOST, file.caps.inbox);
  return caps;
}

export type BudgetDenial = { host: string; why: 'cap' | 'refused'; detail: string };

export class Budget {
  readonly #caps: ReadonlyMap<string, number>;
  readonly #spent = new Map<string, number>();
  readonly #refused = new Map<string, string>();

  constructor(caps: ReadonlyMap<string, number>) {
    this.#caps = caps;
  }

  capOf(host: string): number | null {
    return this.#caps.get(host) ?? null;
  }

  spentOf(host: string): number {
    return this.#spent.get(host) ?? 0;
  }

  /** One request to `host` went out (the ledger calls this live, for every request). */
  spend(host: string): void {
    this.#spent.set(host, this.spentOf(host) + 1);
  }

  /**
   * One call to `host` from our own code (the sign-in helper's): counted and true when under its cap and not refused,
   * false (nothing counted) otherwise. An uncapped host is only counted.
   */
  take(host: string): boolean {
    if (this.refusedOf(host)) return false;
    const cap = this.capOf(host);
    if (cap !== null && this.spentOf(host) + 1 > cap) return false;
    this.spend(host);
    return true;
  }

  /** `host` refused us (429, 403, a JSON-RPC limit error): nothing more goes to it this run. The first reason stays. */
  refuse(host: string, reason: string): void {
    if (!this.#refused.has(host)) this.#refused.set(host, reason);
  }

  refusedOf(host: string): string | null {
    return this.#refused.get(host) ?? null;
  }

  /** Whether a check planning `uses` (calls per host) may start: null if so, else the first host that stops it. */
  deny(uses: Readonly<Record<string, number>>): BudgetDenial | null {
    for (const [host, calls] of Object.entries(uses)) {
      const refused = this.refusedOf(host);
      if (refused) return { host, why: 'refused', detail: `${host} refused earlier in this run (${refused})` };
      const cap = this.capOf(host);
      if (cap !== null && this.spentOf(host) + calls > cap) return { host, why: 'cap', detail: `${host}: ${this.spentOf(host)} of ${cap} calls spent, this check needs ${calls}` };
    }
    return null;
  }

  /** Each capped or used host: spent against cap, and its refusal if any. */
  table(): { host: string; spent: number; cap: number | null; refused: string | null }[] {
    const hosts = new Set([...this.#caps.keys(), ...this.#spent.keys()]);
    return [...hosts].sort().map((host) => ({ host, spent: this.spentOf(host), cap: this.capOf(host), refused: this.refusedOf(host) }));
  }

  /** The hosts whose spend went over their cap (a check that used more than it planned). */
  overCap(): string[] {
    return this.table().filter((r) => r.cap !== null && r.spent > r.cap).map((r) => r.host);
  }
}
