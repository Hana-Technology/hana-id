// admin <env> instant-signin:* (D982): the switches with their audit lines, the checks before turning it on, the dry
// run, and what status shows. On an in-memory hot DB at every migration (hot-db.ts).
import type { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { CliError } from '../lib/cli.ts';
import { formatSupportId } from '@hana-id/console-core';
import { walletFingerprint } from '@hana-id/core/wallet-fingerprint';
import {
  type CheckRecordDeps,
  ONE_PROVIDER,
  instantSigninCheckRecord,
  type InstantSigninDeps,
  type RelayerKeyEntry,
  contractHasFingerprintViews,
  EARLY_CLOSE_REACH,
  LATE_MATCH_REACH,
  earlyCloseSet,
  lateMatchSet,
  instantSigninRelease,
  instantSigninReplay,
  instantSigninResolveDisputed,
  instantSigninSet,
  instantSigninStatus,
  instantSigninStopSending,
  parseOnOff,
  parseReason,
  sessionKeysMissingWrite,
  setSwitchSql,
} from '../lib/admin-instant-signin.ts';
import { assertCommandPositionals } from '../lib/admin-args.ts';
import { newHotDb } from './hot-db.ts';

const M = { name: 'sandbox-test', signer: 'signer.example', relayer: 'relayer.example' };
const NOW = Date.UTC(2026, 11, 8, 12);

let db: DatabaseSync;
let out: string[];
let views: boolean | Error;
let relayerKeys: RelayerKeyEntry[] | Error;
let sponsors: string[] | null | Error;
let saltKey: boolean | Error;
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
  contractSponsors: async () => {
    if (sponsors instanceof Error) throw sponsors;
    return sponsors;
  },
  saltKeySet: async () => {
    if (saltKey instanceof Error) throw saltKey;
    return saltKey;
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
  saltKey = true;
  relayerKeys = [fc('ed25519:s1', M.signer, SESSION_AFTER), fc('ed25519:s2', M.signer, SESSION_AFTER), fc('ed25519:o1', M.signer, ['propose_change', 'cancel_change'])];
  ids = 0;
  sponsors = ['other.example', M.relayer];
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
    db.exec("UPDATE wallet_fingerprints SET state = 'withdrawn', prior_state = NULL, withdrawn_at = 4");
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

  it('on is refused unless the relayer is a contract sponsor (re-review B5: a function-call key can’t attach the storage deposit), or when the sponsors can’t be read', async () => {
    sponsors = ['other.example'];
    await expect(instantSigninSet(M, 'instant_signin', true, { reason: 'r', yes: true, where: 'x' }, deps())).rejects.toThrow(/relayer\.example is not a contract sponsor/u);
    sponsors = null; // an answer without the field
    await expect(instantSigninSet(M, 'instant_signin', true, { reason: 'r', yes: true, where: 'x' }, deps())).rejects.toThrow(/not a contract sponsor/u);
    sponsors = new Error('rpc down');
    await expect(instantSigninSet(M, 'instant_signin', true, { reason: 'r', yes: false, where: 'x' }, deps())).rejects.toThrow(/Could not read the contract's sponsors/u);
    expect(value()).toBeUndefined();
    sponsors = [M.relayer];
    expect(await instantSigninSet(M, 'instant_signin', true, { reason: 'r', yes: true, where: 'x' }, deps())).toBe(true);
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
    await expect(instantSigninRelease(M, undefined, { reason: 'r', yes: true, where: 'x' }, deps())).rejects.toThrow(/takes a scope id/u);
    expect(() => assertCommandPositionals('instant-signin:release', [])).toThrow();
    expect(() => assertCommandPositionals('instant-signin:release', ['sa'])).not.toThrow();
  });

  it('on releases every hold, the env’s and the scopes’ (a scope hold left would set the env’s again at the next report), with its audit line', async () => {
    db.exec("INSERT INTO fingerprint_holds (scope_id, held_at, request_id) VALUES ('*', 1, 'r1'), ('sa', 1, 'r2')");
    // Three counted reports in the last hour (one before it, one not counted): the three are set aside (M1).
    const report = (at: number, scope: string, counted = 1) =>
      db.prepare("INSERT INTO fingerprint_withdrawals (at, held, source, scope_id, user_id, counted) VALUES (?, 0, 'vault', ?, ?, ?)").run(at, scope, `u${at}`, counted);
    for (const [t, sc, c] of [[NOW - 60_000, 'sa', 1], [NOW - 120_000, 'sb', 1], [NOW - 180_000, 'sa', 1], [NOW - 2 * 3_600_000, 'sa', 1], [NOW - 60_000, 'sa', 0]] as const) report(t, sc, c);
    // The dry run and the result both say which holds go, and how many reports are set aside.
    expect(await instantSigninSet(M, 'instant_signin', true, { reason: 'resolved', yes: false, where: 'x' }, deps())).toBe(false);
    expect(out.join('\n')).toContain('Dry run: instant sign-in in sandbox-test (x): off → on; held reports released (holds: *, sa; 3 report(s) of the last hour set aside: the hold rules count only later ones), reason: resolved');
    out = [];
    expect(await instantSigninSet(M, 'instant_signin', true, { reason: 'resolved', yes: true, where: 'x' }, deps())).toBe(true);
    expect(out.join('\n')).toMatch(/Z instant sign-in in sandbox-test \(x\): off → on; held reports released \(holds: \*, sa; 3 report\(s\) of the last hour set aside/u);
    expect(holds()).toEqual([]);
    // The release is remembered (M1), in the same transaction, at D1's clock (not the command's: NOW is a fixed past time here).
    const before = Date.now();
    const rel = db.prepare('SELECT scope_id, released_at FROM fingerprint_hold_releases').all() as { scope_id: string; released_at: number }[];
    expect(rel.map((r) => r.scope_id)).toEqual(['*']);
    expect(Math.abs(rel[0]!.released_at - before)).toBeLessThan(5_000);
    expect(audit()).toEqual([
      { name: 'withdrawal_hold', value: 0, actor: 'cli:tester', reason: 'environment and every scope (holds: *, sa): resolved' },
      { name: 'instant_signin', value: 1, actor: 'cli:tester', reason: 'resolved' },
    ]);
  });

  it('M1: a scope’s release is remembered (and says what it sets aside); nothing released, nothing remembered', async () => {
    db.exec(`INSERT INTO fingerprint_holds (scope_id, held_at, request_id) VALUES ('sa', 1, 'r1');
      INSERT INTO fingerprint_withdrawals (at, held, source, scope_id, user_id, counted) VALUES (${NOW - 60_000}, 0, 'vault', 'sa', 'u1', 1), (${NOW - 60_000}, 0, 'vault', 'sb', 'u2', 1)`);
    expect(await instantSigninRelease(M, 'sa', { reason: 'ok', yes: false, where: 'x' }, deps())).toBe(false);
    expect(out.join('\n')).toContain('released; 1 report(s) of the last hour set aside');
    expect(await instantSigninRelease(M, 'sa', { reason: 'ok', yes: true, where: 'x' }, deps())).toBe(true);
    const rel = db.prepare('SELECT scope_id, released_at FROM fingerprint_hold_releases').all() as { scope_id: string; released_at: number }[];
    expect(rel.map((r) => r.scope_id)).toEqual(['sa']);
    // D1's clock, whatever this machine's says (deps.now() is NOW, a fixed past time): a laptop clock ahead can't
    // make the following reports final.
    expect(rel[0]!.released_at).toBeGreaterThan(NOW + 3_600_000);
    expect(Math.abs(rel[0]!.released_at - Date.now())).toBeLessThan(5_000);
    // Released already: nothing written, nothing remembered again.
    expect(await instantSigninRelease(M, 'sb', { reason: 'ok', yes: true, where: 'x' }, deps())).toBe(false);
    expect(db.prepare('SELECT scope_id FROM fingerprint_hold_releases').all()).toEqual([{ scope_id: 'sa' }]);
  });

  it('L4: on refuses without FINGERPRINT_SALT_KEY, or when the secret names can’t be listed; status shows whether it is there', async () => {
    saltKey = false;
    await expect(instantSigninSet(M, 'instant_signin', true, { reason: 'r', yes: true, where: 'x' }, deps())).rejects.toThrow(/no FINGERPRINT_SALT_KEY/u);
    saltKey = new Error('wrangler');
    await expect(instantSigninSet(M, 'instant_signin', true, { reason: 'r', yes: true, where: 'x' }, deps())).rejects.toThrow(/Could not list the API Worker's secret names/u);
    expect(value()).toBeUndefined();
    await instantSigninStatus(M, 'x', deps());
    expect(out.join('\n')).toContain('the API has FINGERPRINT_SALT_KEY: unknown');
    out = [];
    saltKey = false;
    await instantSigninStatus(M, 'x', deps());
    expect(out.join('\n')).toContain('the API has FINGERPRINT_SALT_KEY: no');
    out = [];
    saltKey = true;
    await instantSigninStatus(M, 'x', deps());
    expect(out.join('\n')).toContain('the API has FINGERPRINT_SALT_KEY: yes (its name only: the value is never read)');
    // Turning it off never checks.
    saltKey = false;
    db.exec("INSERT INTO env_settings (name, value, changed_at, changed_by) VALUES ('instant_signin', 1, 1, 'x')");
    expect(await instantSigninSet(M, 'instant_signin', false, { reason: 'r', yes: true, where: 'x' }, deps())).toBe(true);
  });

  it('status lists the holds', async () => {
    db.exec("INSERT INTO fingerprint_holds (scope_id, held_at, request_id) VALUES ('*', 1, 'r1'), ('sa', 2, 'r2')");
    await instantSigninStatus(M, 'x', deps());
    expect(out.join('\n')).toContain('reports held (each later report disputes only its own record): the whole env (since 1970-01-01T00:00:00.001Z), scope sa (since 1970-01-01T00:00:00.002Z)');
  });
});

describe('the checks are in the writes (review of PR 246, item 11)', () => {
  const disputedRow = (user: string) =>
    db.exec(`INSERT INTO wallet_fingerprints (user_id, key_index, generation, derivation_version, chain, address, salt, state, writer_session_pk, prior_state, created_at, on_chain_at, disputed_at) VALUES ('${user}', 0, 1, 1, 'evm', '0xA', zeroblob(32), 'disputed', zeroblob(32), 'on_chain', 1, 2, 3)`);
  /** deps() whose d1 makes a record disputed just before the first statement that matches `before` runs. */
  const racing = (before: RegExp, user: string, scope?: string): InstantSigninDeps => {
    let done = false;
    return {
      ...deps(),
      d1: (statement) => {
        if (!done && before.test(statement)) {
          done = true;
          if (scope) db.exec(`INSERT INTO end_users (user_id, token_sub, support_code, scope_id, created_at, last_seen_at) VALUES ('${user}', 'u1_${'r'.repeat(22)}', 'ABCDEFGH', '${scope}', 1, 1)`);
          disputedRow(user);
        }
        return d1(statement);
      },
    };
  };

  it('on: a record disputed between the check and the write: nothing written, no audit line, the env’s hold kept', async () => {
    db.exec("INSERT INTO fingerprint_holds (scope_id, held_at, request_id) VALUES ('*', 1, 'r1')");
    await expect(instantSigninSet(M, 'instant_signin', true, { reason: 'go', yes: true, where: 'x' }, racing(/INSERT INTO env_setting_changes/u, `hu_${'q'.repeat(26)}`))).rejects.toThrow(/Nothing written: a record became disputed/u);
    expect(value()).toBeUndefined();
    expect(audit()).toEqual([]);
    expect(db.prepare('SELECT scope_id FROM fingerprint_holds').all()).toEqual([{ scope_id: '*' }]);
  });

  it('release: a record of the scope disputed between the check and the write keeps the hold, with no audit line', async () => {
    db.exec("INSERT INTO fingerprint_holds (scope_id, held_at, request_id) VALUES ('sr', 1, 'r1')");
    await expect(instantSigninRelease(M, 'sr', { reason: 'r', yes: true, where: 'x' }, racing(/DELETE FROM fingerprint_holds/u, `hu_${'r'.repeat(26)}`, 'sr'))).rejects.toThrow(/Nothing written/u);
    expect(db.prepare('SELECT scope_id FROM fingerprint_holds').all()).toEqual([{ scope_id: 'sr' }]);
    expect(audit()).toEqual([]);
  });
});

describe('staff changes to records, each with one audit line', () => {
  const user = (scope: string, tag: string) => {
    const id = `hu_${tag.padEnd(26, 'x')}`;
    db.exec(`INSERT INTO end_users (user_id, token_sub, support_code, scope_id, created_at, last_seen_at) VALUES ('${id}', 'u1_${tag.padEnd(22, 'x')}', '${tag.toUpperCase().padEnd(8, '2').slice(0, 8)}', '${scope}', 1, 1)`);
    return id;
  };
  const row = (id: string, chain: string, state: string, prior: string | null = null) => {
    const onChain = state === 'pending' || prior === 'pending' || state === 'refused' ? 'NULL' : '2';
    const writer = onChain === 'NULL' ? 'NULL' : 'zeroblob(32)';
    const confirmed = state === 'confirmed' || prior === 'confirmed';
    db.exec(
      `INSERT INTO wallet_fingerprints (user_id, key_index, generation, derivation_version, chain, address, salt, state, writer_session_pk, confirmed_by_pk, prior_state, created_at, on_chain_at, confirmed_at, disputed_at) VALUES ('${id}', 0, 1, 1, '${chain}', '0xA', zeroblob(32), '${state}', ${writer}, ${confirmed ? 'zeroblob(32)' : 'NULL'}, ${prior === null ? 'NULL' : `'${prior}'`}, 1, ${onChain}, ${confirmed ? '3' : 'NULL'}, ${state === 'disputed' ? '4' : 'NULL'})`,
    );
  };
  const states = (id: string) => db.prepare('SELECT chain, state, prior_state FROM wallet_fingerprints WHERE user_id = ? ORDER BY chain').all(id);

  it('resolve-disputed --as withdrawn: established ones withdrawn, a once-pending one deleted; another scope untouched; dry run first', async () => {
    const a = user('sa', 'aaaa');
    const b = user('sb', 'bbbb');
    row(a, 'evm', 'disputed', 'confirmed');
    row(a, 'near', 'disputed', 'pending');
    row(a, 'stellar', 'on_chain');
    row(b, 'evm', 'disputed', 'on_chain');
    expect(await instantSigninResolveDisputed(M, 'sa', 'withdrawn', { reason: 'reports right', yes: false, where: 'x' }, deps())).toBe(false);
    expect(out.join('\n')).toContain('Dry run: disputed records of scope sa withdrawn in sandbox-test (x): 2 record(s)');
    expect(await instantSigninResolveDisputed(M, 'sa', 'withdrawn', { reason: 'reports right', yes: true, where: 'x' }, deps())).toBe(true);
    expect(states(a)).toEqual([
      { chain: 'evm', state: 'withdrawn', prior_state: null },
      { chain: 'stellar', state: 'on_chain', prior_state: null },
    ]);
    expect(states(b)).toEqual([{ chain: 'evm', state: 'disputed', prior_state: 'on_chain' }]);
    expect(audit()).toEqual([{ name: 'resolve_disputed', value: 1, actor: 'cli:tester', reason: 'scope sa, 2 record(s) withdrawn: reports right' }]);
    // Nothing left: nothing written.
    expect(await instantSigninResolveDisputed(M, 'sa', 'withdrawn', { reason: 'r', yes: true, where: 'x' }, deps())).toBe(false);
  });

  it('resolve-disputed --as restored, for the whole env: back in service but never straight to confirmed (A2): confirmed → on_chain, pending stays pending', async () => {
    const a = user('sa', 'cccc');
    const b = user('sb', 'dddd');
    row(a, 'evm', 'disputed', 'confirmed');
    row(a, 'stellar', 'disputed', 'on_chain');
    row(b, 'near', 'disputed', 'pending');
    expect(await instantSigninResolveDisputed(M, '*', 'restored', { reason: 'faulty release, rolled back', yes: true, where: 'x' }, deps())).toBe(true);
    expect(states(a)).toEqual([
      { chain: 'evm', state: 'on_chain', prior_state: null },
      { chain: 'stellar', state: 'on_chain', prior_state: null },
    ]);
    expect(db.prepare('SELECT confirmed_at, confirmed_by_pk FROM wallet_fingerprints WHERE user_id = ? AND chain = ?').get(a, 'evm')).toEqual({ confirmed_at: null, confirmed_by_pk: null });
    expect(states(b)).toEqual([{ chain: 'near', state: 'pending', prior_state: null }]);
    expect(audit()[0]).toMatchObject({ name: 'resolve_disputed', value: 0, reason: 'the whole env, 3 record(s) restored: faulty release, rolled back' });
    await expect(instantSigninResolveDisputed(M, 'sa', 'maybe', { reason: 'r', yes: true, where: 'x' }, deps())).rejects.toThrow(/--as must be/u);
    await expect(instantSigninResolveDisputed(M, undefined, 'restored', { reason: 'r', yes: true, where: 'x' }, deps())).rejects.toThrow(/takes a scope id/u);
  });

  it('resolve-disputed --support-id: only that wallet’s disputed records, in that scope; a scope is required', async () => {
    const a = user('sa', 'hhhh');
    const b = user('sa', 'jjjj');
    row(a, 'evm', 'disputed', 'on_chain');
    row(b, 'evm', 'disputed', 'on_chain');
    const supportId = 'HANA-HHHH-2222';
    expect(await instantSigninResolveDisputed(M, 'sa', 'withdrawn', { reason: 'their report was right', yes: true, where: 'x', supportId }, deps())).toBe(true);
    expect(states(a)).toEqual([{ chain: 'evm', state: 'withdrawn', prior_state: null }]);
    expect(states(b)).toEqual([{ chain: 'evm', state: 'disputed', prior_state: 'on_chain' }]);
    expect(audit()[0]).toMatchObject({ reason: `${supportId} in scope sa, 1 record(s) withdrawn: their report was right` });
    await expect(instantSigninResolveDisputed(M, '*', 'withdrawn', { reason: 'r', yes: true, where: 'x', supportId }, deps())).rejects.toThrow(/takes a scope id/u);
    await expect(instantSigninResolveDisputed(M, 'sa', 'withdrawn', { reason: 'r', yes: true, where: 'x', supportId: 'nope' }, deps())).rejects.toThrow(/--support-id/u);
  });

  it('release \'*\': every hold, the env’s and every still-fresh scope’s (so the next report can’t set * again), refused while any record is disputed; the switch untouched', async () => {
    db.exec("INSERT INTO fingerprint_holds (scope_id, held_at, request_id) VALUES ('*', 1, 'r1'), ('sa', 1, 'r2'), ('sc', 1, 'r3')");
    const a = user('sb', 'kkkk');
    row(a, 'evm', 'disputed', 'on_chain');
    await expect(instantSigninRelease(M, '*', { reason: 'r', yes: true, where: 'x' }, deps())).rejects.toThrow(/1 record\(s\) of the whole env are disputed/u);
    db.exec("UPDATE wallet_fingerprints SET state = 'on_chain', prior_state = NULL, disputed_at = NULL");
    expect(await instantSigninRelease(M, '*', { reason: 'all clear', yes: false, where: 'x' }, deps())).toBe(false);
    expect(out.join('\n')).toMatch(/Dry run: held reports of every scope \(holds: [*, sacs]+\)/u);
    expect(await instantSigninRelease(M, '*', { reason: 'all clear', yes: true, where: 'x' }, deps())).toBe(true);
    expect(db.prepare('SELECT scope_id FROM fingerprint_holds').all()).toEqual([]);
    // The audit line names the holds removed, read in the same write.
    expect(audit()).toEqual([{ name: 'withdrawal_hold', value: 0, actor: 'cli:tester', reason: 'environment and every scope (holds: *, sa, sc): all clear' }]);
    expect(value()).toBeUndefined();
    // Only scope holds left (no *): '*' still releases them.
    db.exec("INSERT INTO fingerprint_holds (scope_id, held_at, request_id) VALUES ('sa', 2, 'r4')");
    expect(await instantSigninRelease(M, '*', { reason: 'again', yes: true, where: 'x' }, deps())).toBe(true);
    expect(db.prepare('SELECT scope_id FROM fingerprint_holds').all()).toEqual([]);
  });

  it('resolve-disputed --release: resolves and releases in one transaction with both audit lines; a scope, or every scope with *; refused with --support-id or with nothing disputed', async () => {
    db.exec("INSERT INTO fingerprint_holds (scope_id, held_at, request_id) VALUES ('*', 1, 'r1'), ('sa', 1, 'r2'), ('sb', 1, 'r3')");
    const a = user('sa', 'pppp');
    const b = user('sb', 'qqqq');
    row(a, 'evm', 'disputed', 'on_chain');
    row(b, 'evm', 'disputed', 'confirmed');
    // One scope: its records and its hold; the others stay.
    expect(await instantSigninResolveDisputed(M, 'sa', 'withdrawn', { reason: 'own wallets, on purpose', yes: true, where: 'x', release: true }, deps())).toBe(true);
    expect(states(a)).toEqual([{ chain: 'evm', state: 'withdrawn', prior_state: null }]);
    expect((db.prepare('SELECT scope_id FROM fingerprint_holds ORDER BY scope_id').all() as { scope_id: string }[]).map((h) => h.scope_id)).toEqual(['*', 'sb']);
    expect(audit().map((x) => (x as { name: string; reason: string }).reason)).toEqual(['scope sa, 1 record(s) withdrawn: own wallets, on purpose', 'scope sa: own wallets, on purpose']);
    // Every scope: the rest resolved, every hold gone, in the same write.
    const before = audit().length;
    expect(await instantSigninResolveDisputed(M, '*', 'restored', { reason: 'faulty release, rolled back', yes: true, where: 'x', release: true }, deps())).toBe(true);
    expect(states(b)).toEqual([{ chain: 'evm', state: 'on_chain', prior_state: null }]);
    expect(db.prepare('SELECT scope_id FROM fingerprint_holds').all()).toEqual([]);
    expect(audit().slice(before).map((x) => (x as { name: string }).name)).toEqual(['resolve_disputed', 'withdrawal_hold']);
    await expect(instantSigninResolveDisputed(M, 'sa', 'withdrawn', { reason: 'r', yes: true, where: 'x', release: true, supportId: 'HANA-PPPP-2222' }, deps())).rejects.toThrow(/not with --support-id/u);
    db.exec("INSERT INTO fingerprint_holds (scope_id, held_at, request_id) VALUES ('sa', 5, 'r9')");
    await expect(instantSigninResolveDisputed(M, 'sa', 'withdrawn', { reason: 'r', yes: true, where: 'x', release: true }, deps())).rejects.toThrow(/No disputed record.*instant-signin:release sa/u);
  });

  it('resolve-disputed <scope> --release when the scope has no hold of its own (only the env’s *): refused at the dry count, pointing to * --release; enforced in the write too', async () => {
    db.exec("INSERT INTO fingerprint_holds (scope_id, held_at, request_id) VALUES ('*', 1, 'r1')");
    const a = user('sa', 'tttt');
    row(a, 'evm', 'disputed', 'on_chain');
    await expect(instantSigninResolveDisputed(M, 'sa', 'withdrawn', { reason: 'r', yes: false, where: 'x', release: true }, deps())).rejects.toThrow(/Scope sa has no hold of its own, and the env's \(\*\) is still held: .*'\*' --as … --release/u);
    expect(states(a)).toEqual([{ chain: 'evm', state: 'disputed', prior_state: 'on_chain' }]);
    // Nothing held at all.
    db.exec('DELETE FROM fingerprint_holds');
    await expect(instantSigninResolveDisputed(M, 'sa', 'withdrawn', { reason: 'r', yes: true, where: 'x', release: true }, deps())).rejects.toThrow(/no hold of its own: run it without --release/u);
    await expect(instantSigninResolveDisputed(M, '*', 'withdrawn', { reason: 'r', yes: true, where: 'x', release: true }, deps())).rejects.toThrow(/Nothing is held/u);
    // In the write: the scope's hold released by someone else after the check: nothing is written, no audit line.
    db.exec("INSERT INTO fingerprint_holds (scope_id, held_at, request_id) VALUES ('sa', 1, 'r2')");
    const d = deps();
    const racing = { ...d, d1: (q: string) => {
      if (q.startsWith('INSERT INTO env_setting_changes')) db.exec("DELETE FROM fingerprint_holds WHERE scope_id = 'sa'");
      return d.d1(q);
    } };
    await expect(instantSigninResolveDisputed(M, 'sa', 'withdrawn', { reason: 'r', yes: true, where: 'x', release: true }, racing)).rejects.toThrow(/not changed/u);
    expect(states(a)).toEqual([{ chain: 'evm', state: 'disputed', prior_state: 'on_chain' }]);
    expect(audit()).toEqual([]);
  });

  it('resolve-disputed --release is one transaction: a record disputed after the dry count is resolved in the same write, counted in its audit line, and the hold goes', async () => {
    db.exec("INSERT INTO fingerprint_holds (scope_id, held_at, request_id) VALUES ('*', 1, 'r1')");
    const a = user('sa', 'rrrr');
    row(a, 'evm', 'disputed', 'on_chain');
    const d = deps();
    let done = false;
    const racing = { ...d, d1: (q: string) => {
      if (!done && q.includes('DELETE FROM fingerprint_holds')) {
        done = true;
        row(user('sb', 'ssss'), 'evm', 'disputed', 'on_chain');
      }
      return d.d1(q);
    } };
    expect(await instantSigninResolveDisputed(M, '*', 'withdrawn', { reason: 'r', yes: true, where: 'x', release: true }, racing)).toBe(true);
    expect(states(a)).toEqual([{ chain: 'evm', state: 'withdrawn', prior_state: null }]);
    expect(db.prepare("SELECT COUNT(*) AS n FROM wallet_fingerprints WHERE state = 'disputed'").get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT scope_id FROM fingerprint_holds').all()).toEqual([]);
    expect(audit()[0]).toMatchObject({ name: 'resolve_disputed', reason: 'the whole env, 2 record(s) withdrawn: r' });
  });

  it('the audit line’s count is taken inside the write: a record changed between the dry count and the write is counted as it is', async () => {
    const a = user('sa', 'mmmm');
    row(a, 'evm', 'disputed', 'on_chain');
    let done = false;
    const d = deps();
    const racing = { ...d, d1: (q: string) => {
      if (!done && q.startsWith('INSERT INTO env_setting_changes')) {
        done = true;
        row(user('sa', 'nnnn'), 'evm', 'disputed', 'on_chain');
      }
      return d.d1(q);
    } };
    expect(await instantSigninResolveDisputed(M, 'sa', 'withdrawn', { reason: 'r', yes: true, where: 'x' }, racing)).toBe(true);
    expect(audit()[0]).toMatchObject({ reason: 'scope sa, 2 record(s) withdrawn: r' });
  });

  it('stop-sending: confirmed → on_chain (and a disputed one’s prior state), in one scope or the env', async () => {
    const a = user('sa', 'eeee');
    const b = user('sb', 'ffff');
    row(a, 'evm', 'confirmed');
    row(a, 'near', 'disputed', 'confirmed');
    row(b, 'evm', 'confirmed');
    expect(await instantSigninStopSending(M, 'sa', { reason: 'restore', yes: true, where: 'x' }, deps())).toBe(true);
    expect(states(a)).toEqual([
      { chain: 'evm', state: 'on_chain', prior_state: null },
      { chain: 'near', state: 'disputed', prior_state: 'on_chain' },
    ]);
    expect(states(b)).toEqual([{ chain: 'evm', state: 'confirmed', prior_state: null }]);
    expect(db.prepare('SELECT confirmed_by_pk, confirmed_at FROM wallet_fingerprints WHERE user_id = ? AND chain = ?').get(a, 'evm')).toEqual({ confirmed_by_pk: null, confirmed_at: null });
    expect(await instantSigninStopSending(M, '*', { reason: 'restore', yes: true, where: 'x' }, deps())).toBe(true);
    expect(states(b)).toEqual([{ chain: 'evm', state: 'on_chain', prior_state: null }]);
    expect(audit().map((x) => (x as { name: string }).name)).toEqual(['stop_sending', 'stop_sending']);
  });

  it('replay: by scope, Support ID and chain, the record withdrawn again (a pending one deleted); a wrong Support ID or chain refused', async () => {
    const a = user('sa', 'gggg');
    row(a, 'evm', 'on_chain');
    row(a, 'near', 'pending');
    const supportId = `HANA-${'GGGG'}-${'2222'}`;
    expect(await instantSigninReplay(M, 'sa', supportId, 'evm', { reason: 'restore replay', yes: true, where: 'x' }, deps())).toBe(true);
    expect(await instantSigninReplay(M, 'sa', supportId, 'near', { reason: 'restore replay', yes: true, where: 'x' }, deps())).toBe(true);
    expect(states(a)).toEqual([{ chain: 'evm', state: 'withdrawn', prior_state: null }]);
    expect(audit().map((x) => (x as { reason: string }).reason)).toEqual([`scope sa, ${supportId}, evm: restore replay`, `scope sa, ${supportId}, near: restore replay`]);
    // Another scope's Support ID finds nothing.
    expect(await instantSigninReplay(M, 'sb', supportId, 'evm', { reason: 'r', yes: true, where: 'x' }, deps())).toBe(false);
    await expect(instantSigninReplay(M, 'sa', 'nope', 'evm', { reason: 'r', yes: true, where: 'x' }, deps())).rejects.toThrow(/--support-id/u);
    await expect(instantSigninReplay(M, 'sa', supportId, 'sol', { reason: 'r', yes: true, where: 'x' }, deps())).rejects.toThrow(/--chain/u);
    await expect(instantSigninReplay(M, '*', supportId, 'evm', { reason: 'r', yes: true, where: 'x' }, deps())).rejects.toThrow(/takes a scope id/u);
    for (const c of ['instant-signin:resolve-disputed', 'instant-signin:stop-sending', 'instant-signin:replay']) expect(() => assertCommandPositionals(c, [])).toThrow();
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
    expect(text).toContain('the relayer is a contract sponsor: yes');
    expect(text).toContain('instant_signin → on by cli:tester: go');
    // No address or salt is ever shown.
    expect(text).not.toContain('0xA');
  });

  it('says when the relayer is not a contract sponsor, or that the sponsors could not be read (B5)', async () => {
    sponsors = ['other.example'];
    await instantSigninStatus(M, 'x', deps());
    expect(out.join('\n')).toContain('the relayer is a contract sponsor: no (set_sponsors must list relayer.example');
    out = [];
    sponsors = new Error('down');
    await instantSigninStatus(M, 'x', deps());
    expect(out.join('\n')).toContain('the relayer is a contract sponsor: unknown (the RPC did not answer)');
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

describe('instant-signin:check-record (read only; the playbook fingerprint-record-unverified)', () => {
  const SCOPE = 's_check';
  const SUB = 'g-sub-1234567890';
  const PATH = `${SCOPE}#google#${SUB}#0`;
  const MF = { ...M, rpcFallback: 'https://second.example' };
  const ADDR = { stellar: 'GB6P4XKBY2HSYZIDPKWCH34ASTZUC3WW7NCAFWS72X2RJIO5JTPEMIKD', evm: '0x52908400098527886E0F7030069857D2E4169EE7', near: 'ab'.repeat(32) } as const;
  const SALT = { stellar: 'a1'.repeat(32), evm: 'b2'.repeat(32), near: 'c3'.repeat(32) } as const;
  type Ch = keyof typeof ADDR;
  const entryOf = (chain: Ch, address: string = ADDR[chain], salt: string = SALT[chain]) =>
    Array.from(walletFingerprint({ signer: M.signer, path: PATH, generation: 1, derivationVersion: 1, chain, address, salt: Uint8Array.from(Buffer.from(salt, 'hex')) }));
  const hex = (b: number[]) => Buffer.from(b).toString('hex');

  /** The wallet (support code ABCDEFGH) with a row per chain in `rows`, and what each provider answers. */
  function wallet(rows: Partial<Record<Ch, string>> = { stellar: 'on_chain', evm: 'confirmed', near: 'on_chain' }) {
    db.exec("INSERT INTO end_users (user_id, token_sub, support_code, scope_id, created_at, last_seen_at) VALUES ('hu_cccccccccccccccccccccccccc', 'u1_aaaaaaaaaaaaaaaaaaaaaa', 'ABCDEFGH', 's_check', 1, 2)");
    db.prepare("INSERT INTO end_user_identities (scope_id, identity_key, user_id, provider, sub, role, status, first_seen_at, observed_at) VALUES (?, ?, 'hu_cccccccccccccccccccccccccc', 'google', ?, 'root', 'active', 1, 2)").run(SCOPE, 'e'.repeat(64), SUB);
    for (const [chain, state] of Object.entries(rows) as [Ch, string][]) {
      db.prepare(
        "INSERT INTO wallet_fingerprints (user_id, key_index, generation, derivation_version, chain, address, salt, state, writer_session_pk, confirmed_by_pk, created_at, on_chain_at, confirmed_at) VALUES ('hu_cccccccccccccccccccccccccc', 0, 1, 1, ?, ?, unhex(?), ?, zeroblob(32), ?, 1, 2, ?)",
      ).run(chain, ADDR[chain], SALT[chain], state, state === 'confirmed' ? new Uint8Array(32).fill(3) : null, state === 'confirmed' ? 3 : null);
    }
  }
  const honest = () => ({ generation: 1, entries: (['stellar', 'evm', 'near'] as const).map((chain) => ({ chain, entry: entryOf(chain) })) });
  let primary: unknown;
  let second: unknown;
  let viewCalls: { which: string; method: string; args: Record<string, unknown> }[];
  const checkDeps = (): CheckRecordDeps => ({
    apiD1: async (statement) => d1(statement),
    views: {
      primary: async (method, args) => {
        viewCalls.push({ which: 'primary', method, args });
        if (primary instanceof Error) throw primary;
        return primary;
      },
      second: async (method, args) => {
        viewCalls.push({ which: 'second', method, args });
        if (second instanceof Error) throw second;
        return second;
      },
    },
    log: (line) => out.push(line),
    now: () => NOW,
  });
  const snapshot = () => JSON.stringify([db.prepare('SELECT * FROM wallet_fingerprints ORDER BY chain').all(), db.prepare('SELECT * FROM env_setting_changes').all(), db.prepare('SELECT * FROM env_settings').all()], (_k, v) => (v instanceof Uint8Array ? hex([...v]) : v));
  /** Nothing salt-, entry- or address-like in what it printed, nor the path or the sub. */
  const clean = () => {
    const text = out.join('\n');
    for (const c of ['stellar', 'evm', 'near'] as const) {
      expect(text).not.toContain(SALT[c]);
      expect(text).not.toContain(hex(entryOf(c)));
      expect(text.toLowerCase()).not.toContain(ADDR[c].toLowerCase());
    }
    expect(text).not.toContain(SUB);
    expect(text).not.toContain(PATH);
    expect(text).not.toMatch(/[0-9a-f]{32,}/u);
  };
  beforeEach(() => {
    primary = honest();
    second = honest();
    viewCalls = [];
  });

  it('every record matching: each chain’s state, providers agree, `matches`; both providers asked for the root’s path; works with the switch off; writes nothing', async () => {
    wallet();
    const before = snapshot();
    const r = await instantSigninCheckRecord(MF, 'HANA-ABCD-EFGH', undefined, 'local D1', checkDeps());
    expect(r).toEqual({ stellar: { state: 'on_chain', outcome: 'matches', real: false }, evm: { state: 'confirmed', outcome: 'matches', real: false }, near: { state: 'on_chain', outcome: 'matches', real: false } });
    expect(out.join('\n')).toContain('No real difference (none on a served record).');
    expect(viewCalls.map((c) => c.which).sort()).toEqual(['primary', 'second']);
    for (const c of viewCalls) expect(c).toMatchObject({ method: 'get_wallet_fingerprints', args: { path: PATH, derivation_version: 1 } });
    expect(out.join('\n')).toContain(`${formatSupportId('ABCDEFGH')} in scope ${SCOPE}`);
    expect(out.join('\n')).toContain('  evm: record confirmed; providers agree: yes; matches');
    expect(snapshot()).toBe(before);
    expect(value()).toBeUndefined();
    clean();
  });

  it('a row that doesn’t recompute to the entry both providers agree on: `differs` (another address or another salt)', async () => {
    wallet();
    primary = second = { generation: 1, entries: [{ chain: 'stellar', entry: entryOf('stellar', ADDR.stellar, 'ff'.repeat(32)) }, { chain: 'evm', entry: entryOf('evm', '0x0000000000000000000000000000000000000001') }, { chain: 'near', entry: entryOf('near') }] };
    const r = await instantSigninCheckRecord(MF, 'HANA-ABCD-EFGH', undefined, 'local D1', checkDeps());
    expect([r.stellar?.outcome, r.evm?.outcome, r.near?.outcome]).toEqual(['differs', 'differs', 'matches']);
    expect([r.stellar?.real, r.evm?.real, r.near?.real]).toEqual([true, true, false]);
    expect(out.join('\n')).toContain('  stellar: record on_chain; providers agree: yes; differs (a served record: a real difference)');
    expect(out.join('\n')).toContain('A real difference (a served record): stellar, evm.');
    clean();
  });

  it('`no entry on chain` and `providers disagree` (another entry, one missing, the providers at different generations); --chain narrows it', async () => {
    wallet();
    const h = honest();
    primary = { generation: 1, entries: h.entries.filter((e) => e.chain !== 'near') };
    second = { generation: 1, entries: h.entries.filter((e) => e.chain !== 'near').map((e) => (e.chain === 'evm' ? { chain: 'evm', entry: new Array(32).fill(1) } : e)) };
    let r = await instantSigninCheckRecord(MF, 'HANA-ABCD-EFGH', undefined, 'local D1', checkDeps());
    expect([r.stellar?.outcome, r.evm?.outcome, r.near?.outcome]).toEqual(['matches', 'providers disagree', 'no entry on chain']);
    expect(out.join('\n')).toContain('  evm: record confirmed; providers agree: no; providers disagree');
    expect(out.join('\n')).toContain('  near: record on_chain; providers agree: yes; no entry on chain (a served record: a real difference)');
    expect([r.evm?.real, r.near?.real]).toEqual([false, true]);
    second = { generation: 1, entries: h.entries.filter((e) => e.chain === 'stellar') };
    primary = h;
    r = await instantSigninCheckRecord(MF, 'HANA-ABCD-EFGH', 'near', 'local D1', checkDeps());
    expect(r).toEqual({ near: { state: 'on_chain', outcome: 'providers disagree', real: false } });
    second = { ...h, generation: 2 };
    r = await instantSigninCheckRecord(MF, 'hu_cccccccccccccccccccccccccc', 'evm', 'local D1', checkDeps());
    expect(r).toEqual({ evm: { state: 'confirmed', outcome: 'providers disagree', real: false } });
    clean();
  });

  it('`generation differs`, before any entry: the contract and the API at different generations (a release mismatch, never a real difference)', async () => {
    wallet();
    // Both providers agree on generation 2 (and on entries the API's generation-1 rows don't recompute to).
    primary = second = { generation: 2, entries: [{ chain: 'evm', entry: new Array(32).fill(7) }] };
    const r = await instantSigninCheckRecord(MF, 'HANA-ABCD-EFGH', undefined, 'local D1', checkDeps());
    expect(r).toEqual({ stellar: { state: 'on_chain', outcome: 'generation differs', real: false }, evm: { state: 'confirmed', outcome: 'generation differs', real: false }, near: { state: 'on_chain', outcome: 'generation differs', real: false } });
    expect(out.join('\n')).toContain('  evm: record confirmed; providers agree: yes; generation differs');
    expect(out.join('\n')).toContain('No real difference (none on a served record).');
    clean();
  });

  it('a record that isn’t served (refused, pending, disputed, withdrawn): its difference is printed as expected, never as a real one', async () => {
    wallet({ stellar: 'pending', evm: 'on_chain', near: 'on_chain' });
    db.exec("UPDATE wallet_fingerprints SET state = 'withdrawn', withdrawn_at = 9 WHERE chain = 'near'");
    // The chain holds another entry for each (an earlier direct write, as a refused record has).
    primary = second = { generation: 1, entries: (['stellar', 'evm', 'near'] as const).map((chain) => ({ chain, entry: entryOf(chain, ADDR[chain], 'dd'.repeat(32)) })) };
    const r = await instantSigninCheckRecord(MF, 'HANA-ABCD-EFGH', undefined, 'local D1', checkDeps());
    expect(r).toEqual({ stellar: { state: 'pending', outcome: 'differs', real: false }, evm: { state: 'on_chain', outcome: 'differs', real: true }, near: { state: 'withdrawn', outcome: 'differs', real: false } });
    const text = out.join('\n');
    expect(text).toContain('  stellar: record pending; providers agree: yes; differs (expected for a pending record: not a served record)');
    expect(text).toContain('  near: record withdrawn; providers agree: yes; differs (expected for a withdrawn record: not a served record)');
    expect(text).toContain('A real difference (a served record): evm.');
    clean();
  });

  it('a refused record (its chain entry written by someone else first): `differs (expected for a refused record)`, no real difference', async () => {
    wallet({ evm: 'pending' });
    db.exec("UPDATE wallet_fingerprints SET state = 'refused' WHERE chain = 'evm'");
    primary = second = { generation: 1, entries: [{ chain: 'evm', entry: entryOf('evm', '0x0000000000000000000000000000000000000002') }] };
    const r = await instantSigninCheckRecord(MF, 'HANA-ABCD-EFGH', 'evm', 'local D1', checkDeps());
    expect(r).toEqual({ evm: { state: 'refused', outcome: 'differs', real: false } });
    expect(out.join('\n')).toContain('  evm: record refused; providers agree: yes; differs (expected for a refused record: not a served record)');
    expect(out.join('\n')).toContain('No real difference (none on a served record).');
    clean();
  });

  it('a chain with no record at Journear says so (and what the chain holds)', async () => {
    wallet({ stellar: 'on_chain' });
    const r = await instantSigninCheckRecord(MF, 'HANA-ABCD-EFGH', undefined, 'local D1', checkDeps());
    expect(r.evm).toEqual({ state: null, outcome: 'differs', real: false });
    expect(out.join('\n')).toContain('  evm: no record at Journear; providers agree: yes; an entry on chain, no record here (not a served record)');
    clean();
  });

  it('refuses an env with one provider (before reading anything), a bad id, an unknown wallet, a bad --chain, and a provider that fails or answers malformed', async () => {
    wallet();
    await expect(instantSigninCheckRecord(M, 'HANA-ABCD-EFGH', undefined, 'x', checkDeps())).rejects.toThrow(ONE_PROVIDER);
    expect(viewCalls).toEqual([]);
    await expect(instantSigninCheckRecord(MF, 'nope', undefined, 'x', checkDeps())).rejects.toThrow(CliError);
    await expect(instantSigninCheckRecord(MF, 'HANA-ZZZZ-ZZZZ', undefined, 'x', checkDeps())).rejects.toThrow(/No wallet/u);
    await expect(instantSigninCheckRecord(MF, 'HANA-ABCD-EFGH', 'sol', 'x', checkDeps())).rejects.toThrow(/--chain/u);
    second = new Error('down');
    await expect(instantSigninCheckRecord(MF, 'HANA-ABCD-EFGH', undefined, 'x', checkDeps())).rejects.toThrow(/second \(rpcFallback\) provider didn't answer/u);
    second = { generation: 1, entries: [{ chain: 'evm', entry: [1, 2] }] };
    await expect(instantSigninCheckRecord(MF, 'HANA-ABCD-EFGH', undefined, 'x', checkDeps())).rejects.toThrow(/malformed/u);
    clean();
  });

  it('takes one positional', () => {
    expect(() => assertCommandPositionals('instant-signin:check-record', [])).toThrow();
    expect(() => assertCommandPositionals('instant-signin:check-record', ['HANA-ABCD-EFGH'])).not.toThrow();
  });
});

// D990 (the Tech Lead's option A): the early-close switch, on by default, off by staff with an audit line.
describe('early-close:on|off', () => {
  const O = { where: 'local D1' };
  it('on by default: off is a dry run without --yes, then one audit line and the row; again changes nothing', async () => {
    expect(value('early_close')).toBeUndefined();
    expect(await earlyCloseSet(M, false, { ...O, reason: 'window problem on a phone', yes: false }, deps())).toBe(false);
    expect(out).toEqual(['Dry run: early close in sandbox-test (local D1): on → off, reason: window problem on a phone', 'Run again with --yes to write it.']);
    expect(value('early_close')).toBeUndefined();
    expect(audit()).toEqual([]);
    out = [];
    expect(await earlyCloseSet(M, false, { ...O, reason: 'window problem on a phone', yes: true }, deps())).toBe(true);
    expect(value('early_close')).toBe(0);
    expect(audit()).toEqual([{ name: 'early_close', value: 0, actor: 'cli:tester', reason: 'window problem on a phone' }]);
    expect(out[0]).toBe(`${new Date(NOW).toISOString()} early close in sandbox-test (local D1): on → off, reason: window problem on a phone`);
    // What it reaches, exactly (the vault's re-read at a sign-in's start, the chain step's newest answer).
    expect(out[1]).toBe(`${EARLY_CLOSE_REACH} The window stays to the last word, as before D990. Instant sign-in’s own switch is unchanged.`);
    expect(EARLY_CLOSE_REACH).toContain('already past its chain step is unaffected');
    out = [];
    expect(await earlyCloseSet(M, false, { ...O, reason: 'again', yes: true }, deps())).toBe(false);
    expect(out).toEqual(['early close in sandbox-test: already off, nothing written']);
    expect(await earlyCloseSet(M, true, { ...O, reason: 'fixed', yes: true }, deps())).toBe(true);
    expect(value('early_close')).toBe(1);
    expect(audit()).toHaveLength(2);
  });

  it('on when never set: nothing written', async () => {
    expect(await earlyCloseSet(M, true, { ...O, reason: 'r', yes: true }, deps())).toBe(false);
    expect(out).toEqual(['early close in sandbox-test: already on, nothing written']);
    expect(audit()).toEqual([]);
  });

  it('instant sign-in’s switches are untouched', async () => {
    await instantSigninSet(M, 'instant_signin', true, { ...O, reason: 'on', yes: true }, deps());
    await earlyCloseSet(M, false, { ...O, reason: 'off', yes: true }, deps());
    expect(value('instant_signin')).toBe(1);
    expect(value('member_pin_rule')).toBeUndefined();
  });

  it('before migration 0043: refused with what to do, nothing written', async () => {
    db = newHotDb({ before: '0043' });
    await expect(earlyCloseSet(M, false, { ...O, reason: 'r', yes: true }, deps())).rejects.toThrow(/apply migration 0043 first/u);
    expect(audit()).toEqual([]);
  });

  it('status shows it: on by default, then off with who and when', async () => {
    await instantSigninStatus(M, 'local D1', deps());
    expect(out).toContain('  early close of the sign-in window (D990): on (never set: on by default)');
    await earlyCloseSet(M, false, { ...O, reason: 'r', yes: true }, deps());
    out = [];
    await instantSigninStatus(M, 'local D1', deps());
    expect(out).toContain(`  early close of the sign-in window (D990): off (since ${new Date(NOW).toISOString()}, by cli:tester)`);
    expect(out.some((l) => l.includes('early_close → off by cli:tester: r'))).toBe(true);
  });

  it('the setting SQL writes the audit line and the row in one command, with the value read back', () => {
    const q = setSwitchSql('early_close', false, { now: 1, actor: 'cli:a', reason: "it's off", requestId: 'cli_x' });
    expect(q.split(';\n')).toHaveLength(3);
    expect(q).toContain("'early_close'");
    expect(q).toContain("'it''s off'");
  });
});

// D995 (the Tech Lead's "Staff switch for 3"): sign-in step 4's switch, on by default, off by staff with an audit line.
describe('late-match:on|off', () => {
  const O = { where: 'local D1' };
  it('on by default: off is a dry run without --yes, then one audit line and the row; again changes nothing', async () => {
    expect(value('late_match')).toBeUndefined();
    expect(await lateMatchSet(M, false, { ...O, reason: 'the issuer disagrees too often', yes: false }, deps())).toBe(false);
    expect(out).toEqual(['Dry run: sign-in without waiting for the email match in sandbox-test (local D1): on → off, reason: the issuer disagrees too often', 'Run again with --yes to write it.']);
    expect(value('late_match')).toBeUndefined();
    expect(audit()).toEqual([]);
    out = [];
    expect(await lateMatchSet(M, false, { ...O, reason: 'the issuer disagrees too often', yes: true }, deps())).toBe(true);
    expect(value('late_match')).toBe(0);
    expect(audit()).toEqual([{ name: 'late_match', value: 0, actor: 'cli:tester', reason: 'the issuer disagrees too often' }]);
    expect(out[0]).toBe(`${new Date(NOW).toISOString()} sign-in without waiting for the email match in sandbox-test (local D1): on → off, reason: the issuer disagrees too often`);
    // What it reaches, exactly (the vault's re-read at a sign-in's start, the newest answer when Google's token arrives).
    expect(out[1]).toBe(`${LATE_MATCH_REACH} Every Google sign-in of an app with email login waits for the email match, as before D995. Instant sign-in’s and the early close’s switches are unchanged.`);
    expect(LATE_MATCH_REACH).toContain('one that has already decided is unaffected');
    out = [];
    expect(await lateMatchSet(M, false, { ...O, reason: 'again', yes: true }, deps())).toBe(false);
    expect(out).toEqual(['sign-in without waiting for the email match in sandbox-test: already off, nothing written']);
    out = [];
    expect(await lateMatchSet(M, true, { ...O, reason: 'fixed', yes: true }, deps())).toBe(true);
    expect(value('late_match')).toBe(1);
    expect(audit()).toHaveLength(2);
    expect(out[1]).toBe(`${LATE_MATCH_REACH} A returning Google user whose own wallet both NEAR providers confirm signs in without waiting for the email match again (it runs in the background).`);
  });

  it('on when never set: nothing written', async () => {
    expect(await lateMatchSet(M, true, { ...O, reason: 'r', yes: true }, deps())).toBe(false);
    expect(out).toEqual(['sign-in without waiting for the email match in sandbox-test: already on, nothing written']);
    expect(audit()).toEqual([]);
  });

  it('the other switches are untouched, and theirs leave this one alone', async () => {
    await instantSigninSet(M, 'instant_signin', true, { ...O, reason: 'on', yes: true }, deps());
    await earlyCloseSet(M, false, { ...O, reason: 'off', yes: true }, deps());
    expect(value('late_match')).toBeUndefined();
    await lateMatchSet(M, false, { ...O, reason: 'off', yes: true }, deps());
    expect(value('instant_signin')).toBe(1);
    expect(value('early_close')).toBe(0);
    expect(value('member_pin_rule')).toBeUndefined();
    expect(value('late_match')).toBe(0);
  });

  it('before migration 0045: refused with what to do, nothing written (the early close still works there)', async () => {
    db = newHotDb({ before: '0045' });
    await expect(lateMatchSet(M, false, { ...O, reason: 'r', yes: true }, deps())).rejects.toThrow(/apply migration 0045 first/u);
    expect(audit()).toEqual([]);
    expect(await earlyCloseSet(M, false, { ...O, reason: 'r', yes: true }, deps())).toBe(true);
  });

  it('status shows it: on by default, then off with who and when', async () => {
    await instantSigninStatus(M, 'local D1', deps());
    expect(out).toContain('  sign-in without waiting for the email match (D995): on (never set: on by default)');
    await lateMatchSet(M, false, { ...O, reason: 'r', yes: true }, deps());
    out = [];
    await instantSigninStatus(M, 'local D1', deps());
    expect(out).toContain(`  sign-in without waiting for the email match (D995): off (since ${new Date(NOW).toISOString()}, by cli:tester)`);
    expect(out.some((l) => l.includes('late_match → off by cli:tester: r'))).toBe(true);
  });

  it('the setting SQL writes the audit line and the row in one command, with the value read back', () => {
    const q = setSwitchSql('late_match', false, { now: 1, actor: 'cli:a', reason: "it's off", requestId: 'cli_x' });
    expect(q.split(';\n')).toHaveLength(3);
    expect(q).toContain("'late_match'");
    expect(q).toContain("'it''s off'");
  });
});
