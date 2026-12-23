// admin <env> one-wallet:pairs : how many people already have two wallets in one scope, one opened with Google and one
// with email at the same address. Reads only: the email issuer's directory, NEAR, and the API's wallet directory.
//
// Two sign-ins are a pair when the issuer's user directory has both in the scope at one address (the email login's own
// rule, `normalizeEmail`), or when the issuer's match records (`email_hints`, and `google_addresses` where its migration
// has run) tie them. Those records also know an address the Google account has since changed. An address Google hasn't
// verified is only a claim and never makes a pair.
//
// The records only say whom to look at. Whether each sign-in has a wallet, and which, is read from the contract
// (`get_identity`). A pair that can't be read is said so, never guessed, and a count that isn't whole is labelled.
//
// Addresses and sign-in ids stay in this process: statements go through the private executor (lib/d1.ts), and no output
// or error here carries an address, a Google id, an account id or a key.
import { formatSupportId } from '@hana-id/console-core';
import { normalizeEmail } from '@hana-id/email';
import type { Manifest } from '@hana-id/env';
import { hasTable } from './admin-one-wallet.ts';
import { sql } from './sql.ts';

type Read = (statement: string) => Promise<Record<string, unknown>[]>;

export interface OneWalletPairsDeps {
  /** One read on the email issuer's D1, privately. */
  issuer: Read;
  /** The same on the API's D1. */
  api: Read;
  /** The contract's `get_identity` from NEAR; throws when it can't be read. */
  identity: (scopeId: string, provider: 'google' | 'email', sub: string) => Promise<unknown>;
  now: () => number;
  log: (line: string) => void;
}

export interface OneWalletPairsOptions {
  /** The most pairs looked up on NEAR, all scopes together. */
  limit: number;
  /** Also print the Support IDs of each pair with two wallets. */
  supportIds: boolean;
  where: string;
}

export const PAIRS_DEFAULT_LIMIT = 500;
export const PAIRS_MAX_LIMIT = 10_000;
/** Directory rows read in one statement. */
export const PAIRS_PAGE = 1000;
/** Pairs looked up at the same time (two reads each). */
export const PAIRS_BATCH = 5;
/** Batches in a row without a single answer after which NEAR isn't asked again. */
export const PAIRS_DEAD_BATCHES = 3;
/** Sign-ins looked up in the wallet directory in one statement (well under D1's 100 KB). */
const LOOKUP_PAGE = 200;
export const USED_DAYS = 30;

export const ONE_WALLET_PAIRS_USAGE = `  one-wallet:pairs [--limit ${PAIRS_DEFAULT_LIMIT}] [--support-ids]   how many people already have two wallets in a scope, one opened with
               Google and one with email at the same address, checked on NEAR. Totals per scope; --limit: the most
               pairs looked up on NEAR (up to ${PAIRS_MAX_LIMIT}), --support-ids: also the Support IDs of those with two. Reads only`;

interface Pair {
  scopeId: string;
  google: string;
  email: string;
}

type Outcome = 'two' | 'shared' | 'less' | 'unread';

/** Every row of a statement that takes the last row's key and ends in ORDER BY key LIMIT PAIRS_PAGE. */
async function allPages(read: Read, statement: (after: string[]) => string, key: readonly string[]): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  for (let after = key.map(() => ''); ; ) {
    const rows = await read(statement(after));
    out.push(...rows);
    if (rows.length < PAIRS_PAGE) return out;
    after = key.map((k) => String(rows.at(-1)![k]));
  }
}

/** A provider's sign-ins with a verified address, once per scope, in scopes where both providers were used. */
const signInsSql = (provider: 'google' | 'email', after: string[]): string =>
  `SELECT a.scope_id, a.sub, u.email FROM user_email_apps a JOIN user_emails u ON u.provider = a.provider AND u.sub = a.sub
 WHERE ${sql`a.provider = ${provider} AND u.email_verified = 1 AND (a.scope_id, a.sub) > (${after[0]!}, ${after[1]!})`}
   AND a.scope_id IN (SELECT scope_id FROM user_email_apps WHERE provider = ${provider === 'google' ? "'email'" : "'google'"})
 GROUP BY a.scope_id, a.sub ORDER BY a.scope_id, a.sub LIMIT ${PAIRS_PAGE}`;

/** The pairs the match records tie, where the email sign-in was really used in the scope. */
const matchedSql = (withAddresses: boolean, after: string[]): string =>
  `SELECT scope_id, google_sub, email_sub FROM (SELECT scope_id, google_sub, email_sub FROM email_hints${
    withAddresses ? "\n   UNION SELECT a.scope_id, g.google_sub, g.email_sub FROM google_addresses g JOIN user_email_apps a ON a.provider = 'google' AND a.sub = g.google_sub" : ''
  }) p
 WHERE EXISTS (SELECT 1 FROM user_email_apps e WHERE e.provider = 'email' AND e.sub = p.email_sub AND e.scope_id = p.scope_id)
   AND ${sql`(scope_id, google_sub, email_sub) > (${after[0]!}, ${after[1]!}, ${after[2]!})`}
 ORDER BY scope_id, google_sub, email_sub LIMIT ${PAIRS_PAGE}`;

const keyOf = (...parts: string[]): string => JSON.stringify(parts);

async function readPairs(issuer: Read): Promise<Pair[]> {
  const pairs = new Map<string, Pair>();
  const add = (p: Pair): void => void pairs.set(keyOf(p.scopeId, p.google, p.email), p);
  const byAddress = new Map<string, string[]>();
  const addressKey = (r: Record<string, unknown>): string | null => {
    const n = normalizeEmail(String(r.email));
    return n.ok ? keyOf(String(r.scope_id), n.email) : null;
  };
  for (const r of await allPages(issuer, (after) => signInsSql('email', after), ['scope_id', 'sub'])) {
    const k = addressKey(r);
    if (k !== null) byAddress.set(k, [...(byAddress.get(k) ?? []), String(r.sub)]);
  }
  for (const r of await allPages(issuer, (after) => signInsSql('google', after), ['scope_id', 'sub'])) {
    const k = addressKey(r);
    for (const email of (k === null ? undefined : byAddress.get(k)) ?? []) add({ scopeId: String(r.scope_id), google: String(r.sub), email });
  }
  const withAddresses = await hasTable(issuer, 'google_addresses');
  for (const r of await allPages(issuer, (after) => matchedSql(withAddresses, after), ['scope_id', 'google_sub', 'email_sub'])) add({ scopeId: String(r.scope_id), google: String(r.google_sub), email: String(r.email_sub) });
  return [...pairs.entries()].sort(([a, p], [b, q]) => p.scopeId.localeCompare(q.scopeId, 'en', { numeric: true }) || (a < b ? -1 : 1)).map(([, p]) => p);
}

/** The wallet a sign-in opens (its first sign-in), and whether it is there; null: an answer of another shape. */
function walletOf(provider: string, sub: string, raw: unknown): { root: string; has: boolean } | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const { status, opened, root } = raw as { status?: unknown; opened?: unknown; root?: { provider?: unknown; sub?: unknown } | null };
  if (status === 'own' && typeof opened === 'boolean') return { root: keyOf(provider, sub), has: opened };
  // Added to another sign-in's wallet; `pending`: added, and waiting out its time.
  if ((status === 'member' || status === 'pending') && typeof root?.provider === 'string' && typeof root.sub === 'string') return { root: keyOf(root.provider, root.sub), has: true };
  return null;
}

/** The first `limit` pairs, read on NEAR in batches; those left out are not in the answer. */
async function check(pairs: readonly Pair[], limit: number, deps: OneWalletPairsDeps): Promise<{ outcomes: Outcome[]; gaveUp: boolean }> {
  const outcomes: Outcome[] = [];
  const seen = new Map<string, Promise<ReturnType<typeof walletOf>>>();
  const wallet = (scopeId: string, provider: 'google' | 'email', sub: string): Promise<ReturnType<typeof walletOf>> => {
    const k = keyOf(scopeId, provider, sub);
    let w = seen.get(k);
    if (!w) {
      // The error is dropped: a node's own words can repeat what it was asked.
      w = (async () => walletOf(provider, sub, await deps.identity(scopeId, provider, sub)))().catch(() => null);
      seen.set(k, w);
    }
    return w;
  };
  const due = pairs.slice(0, limit);
  let dead = 0;
  for (let i = 0; i < due.length; i += PAIRS_BATCH) {
    const batch = due.slice(i, i + PAIRS_BATCH);
    if (dead >= PAIRS_DEAD_BATCHES) {
      outcomes.push(...due.slice(i).map((): Outcome => 'unread'));
      return { outcomes, gaveUp: true };
    }
    let answers = 0;
    outcomes.push(
      ...(await Promise.all(
        batch.map(async (p): Promise<Outcome> => {
          const [g, e] = await Promise.all([wallet(p.scopeId, 'google', p.google), wallet(p.scopeId, 'email', p.email)]);
          if (g || e) answers++;
          if (!g || !e) return 'unread';
          if (g.root === e.root) return 'shared';
          return g.has && e.has ? 'two' : 'less';
        }),
      )),
    );
    dead = answers === 0 ? dead + 1 : 0;
  }
  return { outcomes, gaveUp: false };
}

interface Person {
  userId: string;
  supportId: string;
  lastSeen: number;
}

/** The wallet directory's person behind each sign-in, by `keyOf(scope, provider, sub)`. */
async function people(pairs: readonly Pair[], api: Read): Promise<Map<string, Person>> {
  const signIns = pairs.flatMap((p) => [[p.scopeId, 'google', p.google], [p.scopeId, 'email', p.email]]);
  const out = new Map<string, Person>();
  for (let i = 0; i < signIns.length; i += LOOKUP_PAGE) {
    const rows = await api(sql`SELECT i.scope_id, i.provider, i.sub, u.user_id, u.support_code, u.last_seen_at FROM end_user_identities i JOIN end_users u ON u.user_id = i.user_id
 WHERE i.status IN ('active', 'pending') AND (i.scope_id, i.provider, i.sub) IN (SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]') FROM json_each(${JSON.stringify(signIns.slice(i, i + LOOKUP_PAGE))}))`);
    for (const r of rows) out.set(keyOf(String(r.scope_id), String(r.provider), String(r.sub)), { userId: String(r.user_id), supportId: formatSupportId(String(r.support_code)), lastSeen: Number(r.last_seen_at) });
  }
  return out;
}

const ALL = 'all scopes';
const pairsWord = (n: number): string => `${n} pair${n === 1 ? '' : 's'}`;

export async function oneWalletPairs(m: Pick<Manifest, 'name'>, o: OneWalletPairsOptions, deps: OneWalletPairsDeps): Promise<void> {
  const pairs = await readPairs(deps.issuer);
  const { outcomes, gaveUp } = await check(pairs, o.limit, deps);
  const two = pairs.filter((_, i) => outcomes[i] === 'two');
  const known = await people(two, deps.api);
  const usedSince = deps.now() - USED_DAYS * 86_400_000;

  const past = pairs.length - outcomes.length;
  const unread = outcomes.filter((x) => x === 'unread').length;
  const missing = [
    ...(past > 0 ? [`--limit ${o.limit} left out ${pairsWord(past)}${pairs.length <= PAIRS_MAX_LIMIT ? ` (--limit ${pairs.length} takes them all)` : ''}`] : []),
    ...(unread > 0 ? [`${pairsWord(unread)} couldn't be read on NEAR${gaveUp ? ', which stopped answering' : ''} (run it again)`] : []),
  ];
  const partial = missing.length === 0 ? null : `NOT COMPLETE: ${missing.join('; ')}. The real numbers can be higher.`;

  /** One block of counts, over the pairs at these places. */
  const counts = (title: string, at: readonly number[]): void => {
    const n = (x: Outcome): number => at.filter((i) => outcomes[i] === x).length;
    const left = at.filter((i) => outcomes[i] === undefined).length;
    const least = n('unread') + left > 0 ? 'at least ' : '';
    let [both, unknown] = [0, 0];
    const ids: string[] = [];
    for (const p of at.filter((i) => outcomes[i] === 'two').map((i) => pairs[i]!)) {
      const [g, e] = [known.get(keyOf(p.scopeId, 'google', p.google)), known.get(keyOf(p.scopeId, 'email', p.email))];
      // One person for two wallets: the directory hasn't caught up with the chain, so it can't say who used which.
      if (!g || !e || g.userId === e.userId) unknown++;
      else if (g.lastSeen >= usedSince && e.lastSeen >= usedSince) both++;
      ids.push(`      ${g?.supportId ?? 'not recorded'} (Google), ${e?.supportId ?? 'not recorded'} (email)`);
    }
    deps.log(`  ${title}: ${pairsWord(at.length)} of a Google and an email sign-in at one address`);
    deps.log(`    two wallets: ${least}${n('two')}${n('two') === 0 ? '' : ` (both used in the last ${USED_DAYS} days: ${both}${unknown > 0 ? `; not known: ${unknown}` : ''})`}`);
    if (o.supportIds && title !== ALL) for (const line of ids) deps.log(line);
    deps.log(`    one shared wallet: ${least}${n('shared')}`);
    deps.log(`    only one wallet, or none: ${least}${n('less')}`);
    deps.log(`    couldn't be checked: ${n('unread')}${left > 0 ? `; left out by --limit: ${left}` : ''}`);
  };

  deps.log(`people with two wallets in ${m.name} (${o.where}), read on NEAR`);
  if (partial) deps.log(partial);
  const scopes = new Map<string, number[]>();
  pairs.forEach((p, i) => scopes.set(p.scopeId, [...(scopes.get(p.scopeId) ?? []), i]));
  for (const [scope, at] of scopes) counts(`scope ${scope}`, at);
  if (pairs.length === 0) deps.log('  no scope has a Google and an email sign-in at one address');
  else counts(ALL, pairs.map((_, i) => i));
  deps.log(partial ?? 'Every pair our records know was checked. What they can miss: docs/operations.md "Counting people with two wallets".');
}
