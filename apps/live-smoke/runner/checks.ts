// The checks a run makes, registered by id. Each runs once per engine it names, on the signed-in test calls page,
// and returns one verdict. A check declares the provider calls it plans (`uses`): the budget refuses to start it when
// any of those hosts is over its cap or has refused us this run.
import type { Page } from '@playwright/test';
import type { Budget } from './budget.ts';
import type { EngineName } from './engines.ts';
import type { RequestLedger } from './ledger.ts';
import type { SmokeOrigins } from './origins.ts';
import type { Verdict } from './verdicts.ts';

export interface CheckContext {
  page: Page;
  engine: EngineName;
  origins: SmokeOrigins;
  ledger: RequestLedger;
  budget: Budget;
  log(line: string): void;
}

export interface SmokeCheck {
  /** Unique, lower-case words and dashes: the report's key. */
  id: string;
  title: string;
  /** The engines it runs in; all of them when unset. */
  engines?: readonly EngineName[];
  /** The provider calls it plans, per host (from the manifest's hosts). None: it calls no provider. */
  uses?(origins: SmokeOrigins): Readonly<Record<string, number>>;
  run(ctx: CheckContext): Promise<Verdict>;
}

const ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

export class CheckRegistry {
  readonly #checks = new Map<string, SmokeCheck>();

  register(check: SmokeCheck): this {
    if (!ID_RE.test(check.id)) throw new Error(`check id ${JSON.stringify(check.id)}: lower-case words and dashes only`);
    if (this.#checks.has(check.id)) throw new Error(`check ${check.id} is registered twice`);
    this.#checks.set(check.id, check);
    return this;
  }

  /** The checks in registration order, or only those named (an unknown name throws). */
  select(ids?: readonly string[]): SmokeCheck[] {
    if (!ids?.length) return [...this.#checks.values()];
    for (const id of ids) if (!this.#checks.has(id)) throw new Error(`unknown check ${JSON.stringify(id)}: registered are ${[...this.#checks.keys()].join(', ')}`);
    return [...this.#checks.values()].filter((c) => ids.includes(c.id));
  }
}
