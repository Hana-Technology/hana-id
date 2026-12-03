// D952: the Worker's route regexes that still spell an id's shape out keep to console-core's id-patterns.ts, the
// shapes the partner console's SPA checks an address against. A route looser than the SPA would let a link through
// that the server then refuses; one stricter would refuse ids the console makes. This catches a copy that drifts.
import { APP_ID_RE, CHANGE_ID_RE, GUARDED_CHANGE_ID_RE, ORG_ID_RE, OWNER_GRANT_ID_RE, PLATFORM_KEY_ID_RE, SCOPE_ID_RE, patternBody } from '@hana-id/console-core';
import { describe, expect, it } from 'vitest';
import { CHANGE_ID } from '../src/confirmations.ts';
import { LOGO_UPLOAD_PATH_RE } from '../src/csrf.ts';
import { PLATFORM_KEY_ID } from '../src/platform-keys.ts';
import { APP_PATTERN, ORG_PREFIX, ROUTE_TABLE } from '../src/writes.ts';

const sources = [...ROUTE_TABLE.map((r) => r.pattern), ORG_PREFIX.source, LOGO_UPLOAD_PATH_RE.source];
const n = String.raw`\[[^\]]+\]\{\d+,\d+\}`;

/** Each shape: how to find it in a route regex's source, and the shared pattern it must be. */
const shapes: [string, RegExp, RegExp][] = [
  ['org', new RegExp(String.raw`org_${n}`, 'gu'), ORG_ID_RE],
  ['app', new RegExp(String.raw`app_${n}`, 'gu'), APP_ID_RE],
  ['a change (gc_ or lc_)', new RegExp(String.raw`\(\?:gc\|lc\)_${n}`, 'gu'), CHANGE_ID_RE],
  ['a guarded change', new RegExp(String.raw`gc_${n}`, 'gu'), GUARDED_CHANGE_ID_RE],
  ['an owner grant', new RegExp(String.raw`og_${n}`, 'gu'), OWNER_GRANT_ID_RE],
  ['a platform key', new RegExp(String.raw`pkc_${n}`, 'gu'), PLATFORM_KEY_ID_RE],
  ['a scope', new RegExp(String.raw`\(global\|s${n}\)`, 'gu'), SCOPE_ID_RE],
];

describe('the route regexes keep to id-patterns.ts', () => {
  it.each(shapes)('%s: every route that takes one spells it exactly as the shared pattern', (_name, find, shared) => {
    const found = sources.flatMap((s) => s.match(find) ?? []);
    expect(found.length).toBeGreaterThan(0);
    for (const f of found) expect(f).toBe(patternBody(shared));
  });

  it('the parts built from the shared patterns are what the routes always took', () => {
    expect(APP_PATTERN).toBe('app_[A-Za-z0-9]{1,64}');
    expect(CHANGE_ID).toBe('gc_[A-Za-z0-9]{1,64}');
    expect(PLATFORM_KEY_ID).toBe('pkc_[1-9A-HJ-NP-Za-km-z]{12,17}');
  });

  it('the statement routes take any NNNN-NN on purpose (the page answers a month that isn’t one); the SPA is stricter', () => {
    const months = ROUTE_TABLE.filter((r) => /statements\\\/|ledger\\\//u.test(r.pattern)).map((r) => r.pattern);
    expect(months.length).toBeGreaterThan(1);
    for (const p of months) expect(p).toContain(String.raw`(\d{4}-\d{2})`);
  });
});
