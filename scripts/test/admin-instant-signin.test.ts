// admin <env> instant-signin:* (D982): the switches with their audit lines, the checks before turning it on, the dry
// run, and what status shows. On an in-memory hot DB at every migration (hot-db.ts).
import type { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { CliError } from '../lib/cli.ts';
import { type InstantSigninDeps, type RelayerKeyEntry, contractHasFingerprintViews, sessionKeysMissingWrite, instantSigninRelease, instantSigninSet, instantSigninStatus, parseOnOff, parseReason, setSwitchSql } from '../lib/admin-instant-signin.ts';
import { assertCommandPositionals } from '../lib/admin-args.ts';
import { newHotDb } from './hot-db.ts';

const M = { name: 'sandbox-test', signer: 'signer.example' };
const NOW = Date.UTC(2026, 11, 8, 12);

let db: DatabaseSync;
let out: string[];
let views: boolean | Error;
let relayerKeys: RelayerKeyEntry[] | Error;
const SESSION_BEFORE = ['create_session', 'create_session_and_derive', 'derive_key', 'revoke_session', 'link_identity', 'cancel_link', 'unlink_identity'];
const SESSION_AFTER = [...SESSION_BEFORE, 'record_wallet_fingerprints'];
const fc = (pk: string, receiver: string, methods: string[]): RelayerKeyEntry => ({ public_key: pk, access_key: { permission: { FunctionCall: { receiver_id: receiver, method_names: methods } } } });
let ids: number;

/** Runs a command as wrangler would: every statement in turn, the last one's rows back. */
const d1 = (command: string): Record<string, unknown>[] => {
  const parts = command.split(/;\n/u);
  const last = parts.pop()!;
  if (parts.length) db.exec(`${parts.join(';\n')};`);
  return /^\s*SELECT/iu.test(last) ? (db.prepare(last).all() as Record<string, unknown>[]) : (db.exec(last), []);
};
const deps = (): InstantSigninDeps => ({
  d1,
  contractHasViews: async () => {
    if (views instanceof Error) throw views;
    return views;
  },
  relayerKeys: async () => {
    if (relayerKeys instanceof Error) throw relayerKeys;
    return relayerKeys;
  },
  now: () => NOW,
  log: (line) => out.push(line),
  actor: { id: 'cli:tester' },
  newRequestId: () => `cli_${++ids}`,
});
const value = (name = 'instant_signin') => (db.prepare('SELECT value FROM env_settings WHERE name = ?').get(name) as { value: number } | undefined)?.value;
const audit = () => db.prepare('SELECT name, value, actor, reason FROM env_setting_changes ORDER BY seq').all();

beforeEach(() => {
  db = newHotDb();
  out = [];
  views = true;
  relayerKeys = [fc('ed25519:s1', M.signer, SESSION_AFTER), fc('ed25519:s2', M.signer, SESSION_AFTER), fc('ed25519:o1', M.signer, ['propose_change', 'cancel_change'])];
  ids = 0;
});

describe('instant-signin:on|off', () => {
  it('a dry run without --yes writes nothing; with --yes the switch and its audit line, in force at once', async () => {
    expect(await instantSigninSet(M, 'instant_signin', true, { reason: 'first partner test', yes: false, where: 'local D1' }, deps())).toBe(false);
    expect(value()).toBeUndefined();
    expect(out.join('\n')).toContain('Dry run: instant sign-in in sandbox-test (local D1): off → on, reason: first partner test');
    expect(await instantSigninSet(M, 'instant_signin', true, { reason: 'first partner test', yes: true, where: 'local D1' }, deps())).toBe(true);
    expect(value()).toBe(1);
    expect(audit()).toEqual([{ name: 'instant_signin', value: 1, actor: 'cli:tester', reason: 'first partner test' }]);
    expect(await instantSigninSet(M, 'instant_signin', true, { reason: 'again', yes: true, where: 'local D1' }, deps())).toBe(false);
    expect(out.join('\n')).toContain('already on, nothing written');
    expect(await instantSigninSet(M, 'instant_signin', false, { reason: 'pause', yes: true, where: 'local D1' }, deps())).toBe(true);
    expect(value()).toBe(0);
    expect(audit()).toHaveLength(2);
  });

  it('on is refused while a record is disputed, on a contract without the views, or when the contract can’t be read; off always works', async () => {
    db.exec("INSERT INTO wallet_fingerprints (user_id, key_index, generation, derivation_version, chain, address, salt, state, writer_session_pk, prior_state, created_at, on_chain_at, disputed_at) VALUES ('hu_a', 0, 1, 1, 'evm', '0xA', zeroblob(32), 'disputed', zeroblob(32), 'on_chain', 1, 2, 3)");
    await expect(instantSigninSet(M, 'instant_signin', true, { reason: 'r', yes: true, where: 'x' }, deps())).rejects.toThrow(/1 record\(s\) are disputed/u);
    db.exec('DELETE FROM wallet_fingerprints');
    views = false;
    await expect(instantSigninSet(M, 'instant_signin', true, { reason: 'r', yes: true, where: 'x' }, deps())).rejects.toThrow(/no fingerprint views/u);
    views = new Error('rpc down');
    await expect(instantSigninSet(M, 'instant_signin', true, { reason: 'r', yes: true, where: 'x' }, deps())).rejects.toThrow(/Could not read the env's contract/u);
    expect(value()).toBeUndefined();
    // Off, whatever the chain says.
    db.exec("INSERT INTO env_settings (name, value, changed_at, changed_by) VALUES ('instant_signin', 1, 1, 'api')");
    expect(await instantSigninSet(M, 'instant_signin', false, { reason: 'stop', yes: true, where: 'x' }, deps())).toBe(true);
    expect(value()).toBe(0);
  });

  it('on is refused until every session-pool key can relay record_wallet_fingerprints (the access-key change), or when the keys can’t be read', async () => {
    // One key swapped, one not: refused, naming the one left, with the command to run.
    relayerKeys = [fc('ed25519:s1', M.signer, SESSION_AFTER), fc('ed25519:s2', M.signer, SESSION_BEFORE), { public_key: 'ed25519:full', access_key: { permission: 'FullAccess' } }];
    await expect(instantSigninSet(M, 'instant_signin', true, { reason: 'r', yes: true, where: 'x' }, deps())).rejects.toThrow(/can't relay record_wallet_fingerprints yet \(ed25519:s2\): run deploy-contract sandbox-test/u);
    // No session-pool key at all (only owner and Home keys, or keys for another contract).
    relayerKeys = [fc('ed25519:o1', M.signer, ['propose_change']), fc('ed25519:h1', M.signer, ['create_session_and_derive']), fc('ed25519:x', 'other.example', SESSION_AFTER)];
    await expect(instantSigninSet(M, 'instant_signin', true, { reason: 'r', yes: true, where: 'x' }, deps())).rejects.toThrow(/no session-pool key/u);
    relayerKeys = new Error('rpc down');
    await expect(instantSigninSet(M, 'instant_signin', true, { reason: 'r', yes: true, where: 'x' }, deps())).rejects.toThrow(/Could not read the relayer account's keys/u);
    // A dry run is refused the same way (the checks come first).
    relayerKeys = [fc('ed25519:s1', M.signer, SESSION_BEFORE)];
    await expect(instantSigninSet(M, 'instant_signin', true, { reason: 'r', yes: false, where: 'x' }, deps())).rejects.toThrow(/can't relay/u);
    expect(value()).toBeUndefined();
    // Off and the member pin rule never look at the keys.
    expect(await instantSigninSet(M, 'member_pin_rule', true, { reason: 'r', yes: true, where: 'x' }, deps())).toBe(true);
    expect(await instantSigninSet(M, 'instant_signin', false, { reason: 'r', yes: true, where: 'x' }, deps())).toBe(false); // already off: no throw
    // After the swap: on.
    relayerKeys = [fc('ed25519:s1', M.signer, SESSION_AFTER)];
    expect(await instantSigninSet(M, 'instant_signin', true, { reason: 'r', yes: true, where: 'x' }, deps())).toBe(true);
    expect(value()).toBe(1);
  });

  it('sessionKeysMissingWrite classifies the session pool by derive_key, from the public list only', () => {
    expect(sessionKeysMissingWrite([fc('ed25519:s1', M.signer, SESSION_AFTER)], M.signer)).toBeNull();
    expect(sessionKeysMissingWrite([fc('ed25519:s1', M.signer, SESSION_BEFORE), fc('ed25519:s2', M.signer, SESSION_AFTER)], M.signer)).toEqual(['ed25519:s1']);
    expect(sessionKeysMissingWrite([], M.signer)).toEqual(['(no session-pool key on the relayer account)']);
    // A later allowlist state (no create_session) is still the session pool.
    expect(sessionKeysMissingWrite([fc('ed25519:s1', M.signer, SESSION_AFTER.filter((x) => x !== 'create_session'))], M.signer)).toBeNull();
  });

  it('the member pin rule has its own switch and audit line, with no checks', async () => {
    views = false;
    relayerKeys = new Error('never read');
    expect(await instantSigninSet(M, 'member_pin_rule', true, { reason: 'decision 16', yes: true, where: 'x' }, deps())).toBe(true);
    expect(value('member_pin_rule')).toBe(1);
    expect(value()).toBeUndefined();
    expect(audit()).toEqual([{ name: 'member_pin_rule', value: 1, actor: 'cli:tester', reason: 'decision 16' }]);
  });

  it('is refused before migration 0040', async () => {
    db = newHotDb({ before: '0040' });
    await expect(instantSigninSet(M, 'instant_signin', false, { reason: 'r', yes: true, where: 'x' }, deps())).rejects.toThrow(/apply migration 0040 first/u);
    await expect(instantSigninStatus(M, 'x', deps())).rejects.toThrow(/apply migration 0040 first/u);
  });

  it('quotes the reason safely (a quote in it is data)', async () => {
    expect(setSwitchSql('instant_signin', true, { now: 1, actor: 'cli:x', reason: "it's on", requestId: 'cli_1' })).toContain("'it''s on'");
    await instantSigninSet(M, 'instant_signin', true, { reason: "it's on'); DROP TABLE apps; --", yes: true, where: 'x' }, deps());
    expect(audit()).toEqual([{ name: 'instant_signin', value: 1, actor: 'cli:tester', reason: "it's on'); DROP TABLE apps; --" }]);
    expect(db.prepare("SELECT COUNT(*) AS n FROM sqlite_schema WHERE name = 'apps'").get()).toEqual({ n: 1 });
  });
});

describe('withdrawal holds (decision 19 as refined)', () => {
  const holds = () => db.prepare('SELECT scope_id FROM fingerprint_holds ORDER BY scope_id').all();
  const disputedIn = (scope: string) => {
    const user = `hu_${scope.padEnd(26, 'x')}`;
    db.exec(`INSERT INTO end_users (user_id, token_sub, support_code, scope_id, created_at, last_seen_at) VALUES ('${user}', 'u1_${scope.padEnd(22, 'x')}', 'ABCDEFGH', '${scope}', 1, 1)`);
    db.exec(`INSERT INTO wallet_fingerprints (user_id, key_index, generation, derivation_version, chain, address, salt, state, writer_session_pk, prior_state, created_at, on_chain_at, disputed_at) VALUES ('${user}', 0, 1, 1, 'evm', '0xA', zeroblob(32), 'disputed', zeroblob(32), 'on_chain', 1, 2, 3)`);
  };

  it('release: a dry run, then the scope’s hold removed with an audit line; refused while the scope has a disputed row; another scope’s disputed row doesn’t block it', async () => {
    db.exec("INSERT INTO fingerprint_holds (scope_id, held_at, request_id) VALUES ('sa', 1, 'r1'), ('sb', 1, 'r2')");
    disputedIn('sb');
    expect(await instantSigninRelease(M, 'sa', { reason: 'false reports, rolled back', yes: false, where: 'x' }, deps())).toBe(false);
    expect(holds()).toHaveLength(2);
    expect(await instantSigninRelease(M, 'sa', { reason: 'false reports, rolled back', yes: true, where: 'x' }, deps())).toBe(true);
    expect(holds()).toEqual([{ scope_id: 'sb' }]);
    expect(audit()).toEqual([{ name: 'withdrawal_hold', value: 0, actor: 'cli:tester', reason: 'scope sa: false reports, rolled back' }]);
    await expect(instantSigninRelease(M, 'sb', { reason: 'r', yes: true, where: 'x' }, deps())).rejects.toThrow(/1 record\(s\) of scope sb are disputed/u);
    expect(await instantSigninRelease(M, 'sc', { reason: 'r', yes: true, where: 'x' }, deps())).toBe(false);
    expect(out.join('\n')).toContain('scope sc in sandbox-test: not held, nothing written');
    await expect(instantSigninRelease(M, '*', { reason: 'r', yes: true, where: 'x' }, deps())).rejects.toThrow(/takes a scope id/u);
    await expect(instantSigninRelease(M, undefined, { reason: 'r', yes: true, where: 'x' }, deps())).rejects.toThrow(/takes a scope id/u);
    expect(() => assertCommandPositionals('instant-signin:release', [])).toThrow();
    expect(() => assertCommandPositionals('instant-signin:release', ['sa'])).not.toThrow();
  });

  it('on releases the env-wide hold with its audit line, and leaves scope holds', async () => {
    db.exec("INSERT INTO fingerprint_holds (scope_id, held_at, request_id) VALUES ('*', 1, 'r1'), ('sa', 1, 'r2')");
    expect(await instantSigninSet(M, 'instant_signin', true, { reason: 'resolved', yes: true, where: 'x' }, deps())).toBe(true);
    expect(holds()).toEqual([{ scope_id: 'sa' }]);
    expect(audit()).toEqual([
      { name: 'withdrawal_hold', value: 0, actor: 'cli:tester', reason: 'environment: resolved' },
      { name: 'instant_signin', value: 1, actor: 'cli:tester', reason: 'resolved' },
    ]);
  });

  it('status lists the holds', async () => {
    db.exec("INSERT INTO fingerprint_holds (scope_id, held_at, request_id) VALUES ('*', 1, 'r1'), ('sa', 2, 'r2')");
    await instantSigninStatus(M, 'x', deps());
    expect(out.join('\n')).toContain('withdrawal holds: the whole env (since 1970-01-01T00:00:00.001Z), scope sa (since 1970-01-01T00:00:00.002Z)');
  });
});

describe('instant-signin:status', () => {
  it('shows both switches, the records by state, the disputed count, the contract, and the latest changes', async () => {
    await instantSigninSet(M, 'instant_signin', true, { reason: 'go', yes: true, where: 'x' }, deps());
    db.exec("INSERT INTO wallet_fingerprints (user_id, key_index, generation, derivation_version, chain, address, salt, state, writer_session_pk, prior_state, created_at, on_chain_at, disputed_at) VALUES ('hu_a', 0, 1, 1, 'evm', '0xA', zeroblob(32), 'disputed', zeroblob(32), 'on_chain', 1, 2, 3)");
    out = [];
    await instantSigninStatus(M, 'local D1', deps());
    const text = out.join('\n');
    expect(text).toContain('switch (decision 17): on');
    expect(text).toContain('member pin rule (decision 16): off (never set)');
    expect(text).toContain('records: disputed 1');
    expect(text).toContain('1 disputed record(s)');
    expect(text).toContain('contract has the fingerprint views: yes (v5)');
    expect(text).toContain('session-pool keys can relay the write: yes');
    expect(text).toContain('instant_signin → on by cli:tester: go');
    // No address or salt is ever shown.
    expect(text).not.toContain('0xA');
  });

  it('shows which session-pool keys still need the access-key change, or that the keys could not be read', async () => {
    relayerKeys = [fc('ed25519:s1', M.signer, SESSION_BEFORE)];
    await instantSigninStatus(M, 'x', deps());
    expect(out.join('\n')).toContain('session-pool keys can relay the write: no (ed25519:s1: run deploy-contract sandbox-test --yes');
    out = [];
    relayerKeys = new Error('down');
    await instantSigninStatus(M, 'x', deps());
    expect(out.join('\n')).toContain('session-pool keys can relay the write: unknown (the RPC did not answer)');
  });
});

describe('arguments and the contract probe', () => {
  it('a reason is required, one line, at most 500 characters; --set takes on or off', () => {
    expect(() => parseReason(undefined)).toThrow(CliError);
    expect(() => parseReason('  ')).toThrow(CliError);
    expect(() => parseReason('a\nb')).toThrow(CliError);
    expect(() => parseReason('x'.repeat(501))).toThrow(CliError);
    expect(parseReason(' ok ')).toBe('ok');
    expect(parseOnOff('on', '--set')).toBe(true);
    expect(parseOnOff('off', '--set')).toBe(false);
    expect(() => parseOnOff('yes', '--set')).toThrow("--set must be 'on' or 'off'");
  });

  it('the probe reads get_session_opened: an answer is v5, MethodNotFound is before it, anything else throws', async () => {
    const calls: unknown[] = [];
    const rpc = (answer: () => unknown) => ({
      view: async <T>(account: string, method: string, args: unknown): Promise<T> => {
        calls.push([account, method, args]);
        return answer() as T;
      },
    });
    expect(await contractHasFingerprintViews(rpc(() => null), 'signer.example')).toBe(true);
    expect(calls[0]).toEqual(['signer.example', 'get_session_opened', { session_public_key: Array(32).fill(0) }]);
    expect(
      await contractHasFingerprintViews(
        rpc(() => {
          throw new Error('wasm execution failed with error: MethodResolveError(MethodNotFound)');
        }),
        's',
      ),
    ).toBe(false);
    await expect(
      contractHasFingerprintViews(
        rpc(() => {
          throw new Error('fetch failed');
        }),
        's',
      ),
    ).rejects.toThrow('fetch failed');
  });
});
