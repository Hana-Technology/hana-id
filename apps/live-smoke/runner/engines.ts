// The browser engines the live smoke test runs in. Chromium only for now; Firefox and WebKit join at mainnet prep by
// adding their names here (and real Safari through its own driver, which is not a Playwright engine).
import { chromium, type BrowserType } from '@playwright/test';

export const ENGINES = Object.freeze(['chromium'] as const);
export type EngineName = (typeof ENGINES)[number];

const TYPES: Readonly<Record<EngineName, BrowserType>> = Object.freeze({ chromium });

export const browserTypeOf = (engine: EngineName): BrowserType => TYPES[engine];

export const isEngine = (v: string): v is EngineName => (ENGINES as readonly string[]).includes(v);

/** `--engine a,b` → the engines asked for, in ENGINES' order; an unknown name throws. Empty → all of them. */
export function parseEngines(arg: string | undefined): EngineName[] {
  const asked = (arg ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  for (const a of asked) if (!isEngine(a)) throw new Error(`unknown engine ${JSON.stringify(a)}: the runner knows ${ENGINES.join(', ')}`);
  return asked.length ? ENGINES.filter((e) => asked.includes(e)) : [...ENGINES];
}
