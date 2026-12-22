// "One wallet per person" turned on for one app of the stack. The real switch (`one_wallet`, one row) is the whole env's,
// and the suite runs in parallel on one stack, so a test can't turn it on for itself. Here a test's app asks for it when
// it is created (`oneWallet`), and only that app's requests read the switch as `on`: the Workers' own SQL runs, with the
// switch's row read through this table. Every other app reads the real row, which stays `off`.
import type { D1Shim } from './d1.ts';

const TABLE = 'e2e_one_wallet';
const SWITCH_ROW = 'FROM one_wallet WHERE id = 1';
/** apps/api/src/issuer-apps.ts: the switch beside an app's row (`a`), as the issuer asks for it. */
const ISSUER_SWITCH = `(SELECT state ${SWITCH_ROW})`;

export const oneWalletTable = (d1: D1Shim): void => d1.db.exec(`CREATE TABLE IF NOT EXISTS ${TABLE} (scope_id TEXT PRIMARY KEY)`);

/** On for the apps of `scopeId`; `complete`: every wallet of the scope is known to the check. */
export function oneWalletOnFor(d1: D1Shim, scopeId: string, complete: boolean): void {
  d1.db.prepare(`INSERT OR IGNORE INTO ${TABLE} (scope_id) VALUES (?)`).run(scopeId);
  if (complete) d1.db.prepare("INSERT OR IGNORE INTO one_wallet_scopes (scope_id, at, how) VALUES (?, ?, 'created')").run(scopeId, Date.now());
}

export const isOneWalletKey = (d1: D1Shim, pk: string): boolean =>
  d1.db.prepare(`SELECT 1 FROM app_keys k JOIN apps a ON a.id = k.app_id JOIN ${TABLE} e ON e.scope_id = a.scope_id WHERE k.key = ?`).get(pk) !== undefined;

/** The database as such an app's request reads it. */
export function readsOn<T extends { prepare(sql: string): unknown }>(d1: T): T {
  return withSql(d1, (sql) => sql.replaceAll(SWITCH_ROW, "FROM (SELECT 1 AS id, 'on' AS state) WHERE id = 1"));
}

/** The database as the issuer's app lookup reads it: per app row. */
export function issuerReads<T extends { prepare(sql: string): unknown }>(d1: T): T {
  return withSql(d1, (sql) => sql.replaceAll(ISSUER_SWITCH, `(SELECT CASE WHEN a.scope_id IN (SELECT scope_id FROM ${TABLE}) THEN 'on' ELSE state END ${SWITCH_ROW})`));
}

function withSql<T extends { prepare(sql: string): unknown }>(d1: T, change: (sql: string) => string): T {
  return new Proxy(d1, {
    get(target, key) {
      if (key === 'prepare') return (sql: string) => target.prepare(change(sql));
      const v = Reflect.get(target, key, target) as unknown;
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
}
