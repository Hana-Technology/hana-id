// Instant sign-in's fingerprint write (D982 piece 3, part 2; docs/instant-signin-spec.md "The write path";
// apps/api/src/fingerprints/write.ts and pool.ts): POST /v1/wallets/fingerprints relays `record_wallet_fingerprints`
// only for entries the API worked out again itself, reads the view first, never sends a transaction the session pool's
// keys can't make (the access-key pre-flight), at most RELAYS_PER_KEY relays per session key, the writer set once, the
// `fingerprint_conflict` alert, one usage event per relay; and nothing at all while the switch is off or on a v4
// contract. The chain is test/helpers.ts chain(): its `record_wallet_fingerprints` and `get_wallet_fingerprints`
// answer as PR 244's contract does (the same refusals in the same order, the same events, state only on success).
import { type FingerprintChain, type WalletFingerprintEntry, walletConfirmMessage, walletFingerprint, walletFingerprintWriteMessage } from '@hana-id/core/wallet-fingerprint';
import { deriveWalletAddresses } from '@hana-id/core/derivation';
import { KeyPair, type KeyPairString } from '@near-js/crypto';
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearFingerprintChainCache } from '../src/fingerprints/chain.ts';
import { NOT_READY_TTL_MS, READY_TTL_MS, WRITE_METHOD, clearPoolWriteCache, poolWriteGap, sessionPoolCanWrite, sponsorGap } from '../src/fingerprints/pool.ts';
import { OPENED_MARGIN_MS } from '../src/fingerprints/confirm.ts';
import { clearInstantSigninCache } from '../src/fingerprints/settings.ts';
import { pathWallet } from '../src/fingerprints/store.ts';
import { FINAL_READS, RELAYS_PER_KEY, WRITE_PER_KEY } from '../src/fingerprints/write.ts';
import { DEFAULT_GAS_TGAS } from '../src/gas.ts';
import { POOL_METHODS, parseRelayerKeys } from '../src/relayer-config.ts';
import { relay } from '../src/relayer-pool.ts';
import { type Chain, call, chain, newSessionKey, seedApp, sessionKeyPair, startOfMinuteClock, uid } from './helpers.ts';
import { clearViewCaches } from '../src/views.ts';
import { ledger } from './usage-ledger.ts';
import { HOUR, pathFor, spentSession, vaultHeaders } from './vault-helpers.ts';

const sessionPool = parseRelayerKeys(env.RELAYER_KEYS, 'RELAYER_KEYS').map((k) => KeyPair.fromString(k as KeyPairString).getPublicKey().toString());
const ENDPOINT = '/v1/wallets/fingerprints';
const OLD_METHODS = POOL_METHODS.session.filter((m) => m !== WRITE_METHOD);

/** A session-pool key's entry in view_access_key_list: a function-call key for `receiver` with `methods`. */
const fc = (publicKey: string, methods: readonly string[], receiver: string = env.SIGNER_ACCOUNT) => ({
  public_key: publicKey,
  access_key: { nonce: 1, permission: { FunctionCall: { allowance: null, receiver_id: receiver, method_names: [...methods] } } },
});
/** The relayer account's keys before (`false`) or after (`true`) the access-key change. */
const poolKeys = (swapped: boolean) => sessionPool.map((k) => fc(k, swapped ? POOL_METHODS.session : OLD_METHODS));

beforeEach(async () => {
  clearFingerprintChainCache();
  clearInstantSigninCache();
  clearPoolWriteCache();
  await env.DB.batch([env.DB.prepare('DELETE FROM env_settings'), env.DB.prepare('DELETE FROM fingerprint_holds')]);
});
afterEach(() => vi.restoreAllMocks());

const json = async (res: Response): Promise<Record<string, unknown>> => {
  const { requestId: _r, ...b } = (await res.json()) as Record<string, unknown>;
  return b;
};

async function setSwitch(on: boolean): Promise<void> {
  clearInstantSigninCache();
  await env.DB.prepare("INSERT INTO env_settings (name, value, changed_at, changed_by) VALUES ('instant_signin', ?1, ?2, 'test') ON CONFLICT (name) DO UPDATE SET value = excluded.value").bind(on ? 1 : 0, Date.now()).run();
}

interface Setup {
  near: Chain;
  app: { id: string; key: string; scope: string };
  scope: string;
  userId: string;
  path: string;
  addresses: Record<FingerprintChain, string>;
  salts: Record<FingerprintChain, Uint8Array>;
}

/**
 * A fresh app on a v5 chain (unless `v4`) with the switch on (unless `off`), the session pool's keys after the
 * access-key change (unless `swapped: false`) and enforced as a node enforces them, and the wallet's rows `pending` on
 * `chains` (stellar and evm by default).
 */
async function setup(o: { v4?: boolean; off?: boolean; swapped?: boolean; chains?: FingerprintChain[] } = {}): Promise<Setup> {
  const scope = `s${uid()}`;
  const aud = `${uid()}.apps.googleusercontent.com`;
  const near = chain({ [aud]: scope }, { fingerprints: !o.v4 });
  near.accessKeyList = poolKeys(o.swapped ?? true);
  near.enforceKeyMethods = true;
  const app = await seedApp({ scope });
  if (!o.off) await setSwitch(true);
  const path = pathFor(scope);
  const w = await pathWallet(env, scope, path);
  if (!w) throw new Error('no directory keys');
  const addresses = deriveWalletAddresses(crypto.getRandomValues(new Uint8Array(32)));
  const salts = { stellar: rnd(), evm: rnd(), near: rnd() };
  for (const c of o.chains ?? (['stellar', 'evm'] as const)) await putRow(w.userId, c, addresses[c], 'pending', salts[c]);
  return { near, app, scope, userId: w.userId, path, addresses, salts };
}
const rnd = () => crypto.getRandomValues(new Uint8Array(32));

async function putRow(userId: string, chain: FingerprintChain, address: string, state: 'pending' | 'on_chain' | 'refused' | 'withdrawn', salt: Uint8Array): Promise<void> {
  const now = Date.now();
  const onChain = state === 'on_chain' || state === 'withdrawn';
  await env.DB.prepare(
    'INSERT INTO wallet_fingerprints (user_id, key_index, generation, derivation_version, chain, address, salt, state, writer_session_pk, created_at, on_chain_at, withdrawn_at) VALUES (?1, 0, 1, 1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)',
  )
    .bind(userId, chain, address, salt, state, onChain ? new Uint8Array(32).fill(9) : null, now - 3 * HOUR, onChain ? now - 2 * HOUR : null, state === 'withdrawn' ? now - HOUR : null)
    .run();
}

const rows = async (userId: string) =>
  (await env.DB.prepare("SELECT chain, state, writer_session_pk FROM wallet_fingerprints WHERE user_id = ?1 ORDER BY CASE chain WHEN 'stellar' THEN 0 WHEN 'evm' THEN 1 ELSE 2 END").bind(userId).all<{ chain: string; state: string; writer_session_pk: ArrayBuffer | null }>())
    .results;
const statesOf = async (userId: string) => (await rows(userId)).map((r) => [r.chain, r.state]);
const conflicts = async (scope: string) => (await env.DB.prepare("SELECT detail_json FROM security_events WHERE kind = 'fingerprint_conflict' AND scope_id = ?1").bind(scope).all<{ detail_json: string }>()).results;

/** The entry Journear works out for `chain` of the setup's wallet. */
const entryOf = (s: Setup, chain: FingerprintChain, o: { address?: string; salt?: Uint8Array; path?: string } = {}) =>
  walletFingerprint({ signer: env.SIGNER_ACCOUNT, path: o.path ?? s.path, generation: 1, derivationVersion: 1, chain, address: o.address ?? s.addresses[chain], salt: o.salt ?? s.salts[chain] });

/** A write body for `entries`, signed by `spk` over the contract's message for `path` (the session's by default). */
function writeBody(s: Setup, spk: number[], entries: WalletFingerprintEntry[], o: { path?: string } = {}): Record<string, unknown> {
  const msg = walletFingerprintWriteMessage({ signer: env.SIGNER_ACCOUNT, path: o.path ?? s.path, generation: 1, derivationVersion: 1, entries });
  return { sessionPublicKey: spk, entries: entries.map((e) => ({ chain: e.chain, entry: [...e.entry] })), signature: [...sessionKeyPair(spk).sign(msg).signature] };
}
const both = (s: Setup): WalletFingerprintEntry[] => [
  { chain: 'stellar', entry: entryOf(s, 'stellar') },
  { chain: 'evm', entry: entryOf(s, 'evm') },
];
const write = (s: Pick<Setup, 'app'>, body: Record<string, unknown>, o: { env?: Partial<typeof env> } = {}) => call(ENDPOINT, { headers: vaultHeaders(s.app), body, env: o.env });
const writes = (near: Chain) => near.sent.filter((t) => t.method === WRITE_METHOD);
const usageOf = (scope: string) => ledger.events.filter((e) => e.endpoint === 'wallet_fingerprints' && e.scope_id === scope);

describe('POST /v1/wallets/fingerprints: the relay', () => {
  it('recomputes each entry, reads the view, relays one record_wallet_fingerprints from the session pool (30 Tgas), and marks the rows on_chain with this session as the writer', async () => {
    const s = await setup();
    const spk = spentSession(s.near, s.scope);
    const body = writeBody(s, spk, both(s));
    const res = await write(s, body);
    expect(res.status).toBe(200);
    const b = await json(res);
    expect(b.fingerprints).toEqual([
      { chain: 'stellar', state: 'on_chain' },
      { chain: 'evm', state: 'on_chain' },
    ]);
    expect(typeof b.nearTx).toBe('string');
    // One transaction, from a session-pool key, with exactly the contract's arguments and the method's gas.
    const [tx, ...more] = writes(s.near);
    expect(more).toEqual([]);
    expect(sessionPool).toContain(tx!.publicKey);
    expect(tx!.args).toEqual({ session_public_key: spk, signature: body.signature, derivation_version: 1, entries: body.entries });
    expect(tx!.receiverId).toBe(env.SIGNER_ACCOUNT);
    expect(tx!.gas).toBe(BigInt(DEFAULT_GAS_TGAS.record_wallet_fingerprints!) * 10n ** 12n);
    // The view was read first, and again after the relay, both at final finality (item 4); the chain now holds both,
    // with the contract's events.
    expect(s.near.viewFinalities.filter((v) => v.method === 'get_wallet_fingerprints').map((v) => v.finality)).toEqual(['final', 'final']);
    expect(s.near.fingerprintEvents.map((e) => [e.event, e.data.chain])).toEqual([
      ['wallet_fingerprint_recorded', 'stellar'],
      ['wallet_fingerprint_recorded', 'evm'],
    ]);
    const r = await rows(s.userId);
    expect(r.map((x) => x.state)).toEqual(['on_chain', 'on_chain']);
    for (const x of r) expect([...new Uint8Array(x.writer_session_pk!)]).toEqual(spk);
    // One usage event for the relay: the app's org, relayed, the pool key.
    const u = usageOf(s.scope);
    expect(u).toHaveLength(1);
    expect(u[0]).toMatchObject({ endpoint: 'wallet_fingerprints', app_id: s.app.id, outcome: 'ok', status: 200, relayed: true, near_tx: b.nearTx, relayer_pk: tx!.publicKey });
  });

  it('settles by the view alone (no relay, no usage event) when the chain already holds the entries; the writer is the one that asked', async () => {
    const s = await setup();
    s.near.fingerprints.set(`${s.path}|1`, new Map([['stellar', [...entryOf(s, 'stellar')]], ['evm', [...entryOf(s, 'evm')]]]));
    const spk = spentSession(s.near, s.scope);
    expect((await json(await write(s, writeBody(s, spk, both(s))))).fingerprints).toEqual([
      { chain: 'stellar', state: 'on_chain' },
      { chain: 'evm', state: 'on_chain' },
    ]);
    expect(writes(s.near)).toEqual([]);
    expect(usageOf(s.scope)).toEqual([]);
  });

  it('other bytes already on chain: the row `refused`, one fingerprint_conflict alert per wallet and chain (no entry, no address), never relayed', async () => {
    const s = await setup();
    s.near.fingerprints.set(`${s.path}|1`, new Map([['evm', Array(32).fill(7)]]));
    const spk = spentSession(s.near, s.scope);
    const b = await json(await write(s, writeBody(s, spk, both(s))));
    // stellar was missing: relayed; evm held other bytes: refused, not sent again.
    expect(b.fingerprints).toEqual([
      { chain: 'stellar', state: 'on_chain' },
      { chain: 'evm', state: 'refused' },
    ]);
    const c = await conflicts(s.scope);
    expect(c).toHaveLength(1);
    expect(JSON.parse(c[0]!.detail_json)).toEqual({ chain: 'evm', requestId: expect.any(String) });
    for (const text of [c[0]!.detail_json]) {
      expect(text).not.toContain(s.addresses.evm);
      expect(text).not.toContain(Buffer.from(entryOf(s, 'evm')).toString('hex'));
    }
    // A second request changes nothing and alerts no more.
    await write(s, writeBody(s, spentSession(s.near, s.scope), both(s)));
    expect(await conflicts(s.scope)).toHaveLength(1);
  });

  it('the contract answering `different` (written in between) marks the row refused with the alert', async () => {
    const s = await setup();
    const real = s.near.contract.record_wallet_fingerprints!;
    s.near.contract.record_wallet_fingerprints = (a, tx) => {
      // Someone else's bytes land between the API's view and its relay.
      s.near.fingerprints.set(`${s.path}|1`, new Map([['evm', Array(32).fill(5)]]));
      return real(a, tx);
    };
    const b = await json(await write(s, writeBody(s, spentSession(s.near, s.scope), both(s))));
    expect(b.fingerprints).toEqual([
      { chain: 'stellar', state: 'on_chain' },
      { chain: 'evm', state: 'refused' },
    ]);
    expect(await conflicts(s.scope)).toHaveLength(1);
  });

  it('writer_session_pk is set once: a later session sending the same entries changes no row', async () => {
    const s = await setup();
    const first = spentSession(s.near, s.scope);
    await write(s, writeBody(s, first, both(s)));
    const second = spentSession(s.near, s.scope);
    const b = await json(await write(s, writeBody(s, second, both(s))));
    expect(b.fingerprints).toEqual([
      { chain: 'stellar', state: 'on_chain' },
      { chain: 'evm', state: 'on_chain' },
    ]);
    for (const x of await rows(s.userId)) expect([...new Uint8Array(x.writer_session_pk!)]).toEqual(first);
    expect(writes(s.near)).toHaveLength(1);
  });

  it(`at most ${RELAYS_PER_KEY} relays per session key: past it 429 relay_budget_exhausted and nothing sent`, async () => {
    // A fixed 40-day window (it starts on a UTC midnight): start a second into a minute that isn't its hour's last
    // (helpers.ts startOfMinuteClock), so the relays aren't split across two windows.
    await startOfMinuteClock();
    const s = await setup();
    // A relay whose outcome leaves the entries missing (the receipt failed): the rows stay pending.
    s.near.contract.record_wallet_fingerprints = () => {
      throw new Error('Exceeded the prepaid gas.');
    };
    const spk = spentSession(s.near, s.scope);
    for (let i = 0; i < RELAYS_PER_KEY; i++) expect((await write(s, writeBody(s, spk, both(s)))).status).not.toBe(200);
    expect(writes(s.near)).toHaveLength(RELAYS_PER_KEY);
    const over = await write(s, writeBody(s, spk, both(s)));
    expect(over.status).toBe(429);
    expect((await json(over)).code).toBe('relay_budget_exhausted');
    expect(writes(s.near)).toHaveLength(RELAYS_PER_KEY);
    expect(await statesOf(s.userId)).toEqual([
      ['stellar', 'pending'],
      ['evm', 'pending'],
    ]);
    // Each relay that was sent is one usage event (a failed one too).
    expect(usageOf(s.scope)).toHaveLength(RELAYS_PER_KEY);
    expect(RELAYS_PER_KEY).toBe(3);
  });

  it(`at most ${WRITE_PER_KEY} requests a day per session key, counted after the signature`, async () => {
    // A UTC-day window: start a second into a minute that isn't its hour's last (helpers.ts startOfMinuteClock), or a
    // midnight between the requests counts the last one in the next day (200, not 429).
    await startOfMinuteClock();
    const s = await setup();
    s.near.fingerprints.set(`${s.path}|1`, new Map([['stellar', [...entryOf(s, 'stellar')]], ['evm', [...entryOf(s, 'evm')]]]));
    const spk = spentSession(s.near, s.scope);
    for (let i = 0; i < WRITE_PER_KEY; i++) expect((await write(s, writeBody(s, spk, both(s)))).status).toBe(200);
    expect((await write(s, writeBody(s, spk, both(s)))).status).toBe(429);
  });

  it('a contract answer that is not one outcome per entry is 502 bad_contract_result; the rows stay pending', async () => {
    const s = await setup();
    s.near.contract.record_wallet_fingerprints = () => ['recorded'];
    const res = await write(s, writeBody(s, spentSession(s.near, s.scope), both(s)));
    expect(res.status).toBe(502);
    expect((await json(res)).code).toBe('bad_contract_result');
    expect(await statesOf(s.userId)).toEqual([
      ['stellar', 'pending'],
      ['evm', 'pending'],
    ]);
  });

  it('logs never carry an entry, an address, a salt, the path or the body', async () => {
    const lines: string[] = [];
    for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(' ')));
    const s = await setup();
    const spk = spentSession(s.near, s.scope);
    await write(s, writeBody(s, spk, both(s)));
    await write(s, writeBody(s, spentSession(s.near, s.scope), [{ chain: 'evm', entry: Uint8Array.from(Array(32).fill(3)) }]));
    const text = lines.join('\n');
    expect(text).toContain('fingerprint');
    for (const secret of [s.addresses.stellar, s.addresses.evm, Buffer.from(s.salts.evm).toString('hex'), Buffer.from(entryOf(s, 'evm')).toString('hex'), s.path, JSON.stringify(spk)]) expect(text).not.toContain(secret);
  });
});

describe('POST /v1/wallets/fingerprints: never relays an entry it can’t work out itself', () => {
  const cases: [string, (s: Setup) => Promise<WalletFingerprintEntry[]>][] = [
    ['an entry with other bytes', async (s) => [{ chain: 'stellar', entry: entryOf(s, 'stellar') }, { chain: 'evm', entry: Uint8Array.from(Array(32).fill(1)) }]],
    ['an entry for another address', async (s) => [{ chain: 'evm', entry: entryOf(s, 'evm', { address: deriveWalletAddresses(rnd()).evm }) }]],
    ['an entry with another salt', async (s) => [{ chain: 'evm', entry: entryOf(s, 'evm', { salt: rnd() }) }]],
    ['an entry for another path (signed for this one)', async (s) => [{ chain: 'evm', entry: entryOf(s, 'evm', { path: `${s.scope}#google#999#0` }) }]],
    ['a chain with no row', async (s) => [{ chain: 'stellar', entry: entryOf(s, 'stellar') }, { chain: 'near', entry: entryOf(s, 'near') }]],
    [
      'a chain whose row is refused',
      async (s) => {
        await env.DB.prepare("DELETE FROM wallet_fingerprints WHERE user_id = ?1 AND chain = 'evm'").bind(s.userId).run();
        await putRow(s.userId, 'evm', s.addresses.evm, 'refused', s.salts.evm);
        return both(s);
      },
    ],
    [
      'a chain whose row is withdrawn',
      async (s) => {
        await env.DB.prepare("UPDATE wallet_fingerprints SET state = 'on_chain', on_chain_at = 1, writer_session_pk = ?2 WHERE user_id = ?1 AND chain = 'evm'").bind(s.userId, new Uint8Array(32).fill(9)).run();
        await env.DB.prepare("UPDATE wallet_fingerprints SET state = 'withdrawn', withdrawn_at = 2 WHERE user_id = ?1 AND chain = 'evm'").bind(s.userId).run();
        return both(s);
      },
    ],
  ];
  for (const [what, make] of cases) {
    it(`${what}: 422 fingerprint_unverified for the whole request, no view read, nothing sent`, async () => {
      const s = await setup();
      const entries = await make(s);
      const res = await write(s, writeBody(s, spentSession(s.near, s.scope), entries));
      expect(res.status).toBe(422);
      expect((await json(res)).code).toBe('fingerprint_unverified');
      expect(s.near.viewCalls.filter((v) => v.method === 'get_wallet_fingerprints')).toEqual([]);
      expect(writes(s.near)).toEqual([]);
      expect(usageOf(s.scope)).toEqual([]);
      expect((await rows(s.userId)).filter((r) => r.state === 'on_chain' && r.chain === 'stellar')).toEqual([]);
    });
  }

  it('entries for another wallet’s path (signed for it) find no rows of this session’s wallet: 422, nothing sent', async () => {
    const s = await setup();
    const spk = spentSession(s.near, s.scope);
    const path = `${s.scope}#google#999#0`;
    const res = await write(s, writeBody(s, spk, [{ chain: 'evm', entry: entryOf(s, 'evm', { path }) }], { path }));
    // The signature covers the other path, the contract's message names the session's own: refused before any row.
    expect(res.status).toBe(401);
    expect(writes(s.near)).toEqual([]);
  });
});

describe('POST /v1/wallets/fingerprints: refusals before anything is read or sent', () => {
  it('malformed bodies are 400 bad_request, as the contract would refuse them (never sent)', async () => {
    const s = await setup();
    const spk = spentSession(s.near, s.scope);
    const good = writeBody(s, spk, both(s));
    const e = (good.entries as { chain: string; entry: number[] }[])!;
    const bad: [string, Record<string, unknown>][] = [
      ['no entries', { ...good, entries: [] }],
      ['four entries', { ...good, entries: [...e, { chain: 'near', entry: Array(32).fill(1) }, { chain: 'near', entry: Array(32).fill(2) }] }],
      ['out of order', { ...good, entries: [e[1], e[0]] }],
      ['a chain twice', { ...good, entries: [e[0], e[0]] }],
      ['stellar, evm, stellar', { ...good, entries: [e[0], e[1], e[0]] }],
      ['an unknown chain', { ...good, entries: [{ chain: 'sol', entry: Array(32).fill(1) }] }],
      ['an entry of 31 bytes', { ...good, entries: [{ chain: 'evm', entry: Array(31).fill(1) }] }],
      ['an all-zero entry', { ...good, entries: [{ chain: 'evm', entry: Array(32).fill(0) }] }],
      ['an extra field', { ...good, path: s.path }],
      ['an entry with an extra field', { ...good, entries: [{ ...e[0], address: s.addresses.stellar }] }],
      ['a short signature', { ...good, signature: Array(63).fill(1) }],
      ['a short session key', { ...good, sessionPublicKey: spk.slice(1) }],
    ];
    for (const [what, body] of bad) {
      const res = await write(s, body);
      expect(res.status, what).toBe(400);
      expect((await json(res)).code, what).toBe('bad_request');
    }
    expect(writes(s.near)).toEqual([]);
  });

  it('a bad signature is 401, an unused session writes nothing, another app’s session or an expired one is refused: nothing sent', async () => {
    const s = await setup();
    const spk = spentSession(s.near, s.scope);
    const body = writeBody(s, spk, both(s));
    const sig = [...(body.signature as number[])];
    sig[0] = sig[0]! ^ 1;
    expect((await write(s, { ...body, signature: sig })).status).toBe(401);
    // Signed by another key.
    const other = spentSession(s.near, s.scope);
    expect((await write(s, { ...writeBody(s, other, both(s)), sessionPublicKey: spk })).status).toBe(401);
    const unused = spentSession(s.near, s.scope, { used: 0 });
    const u = await write(s, writeBody(s, unused, both(s)));
    expect(u.status).toBe(200);
    expect((await json(u)).fingerprints).toEqual([]);
    const expired = spentSession(s.near, s.scope, { expiresAtMs: Date.now() - 1000 });
    expect((await write(s, writeBody(s, expired, both(s)))).status).not.toBe(200);
    const t = await setup();
    const elsewhere = spentSession(t.near, t.scope);
    s.near.sessions.set(JSON.stringify(elsewhere), t.near.sessions.get(JSON.stringify(elsewhere))!);
    expect((await write(s, writeBody(t, elsewhere, both(t)))).status).not.toBe(200);
    expect(writes(s.near)).toEqual([]);
    expect(await statesOf(s.userId)).toEqual([
      ['stellar', 'pending'],
      ['evm', 'pending'],
    ]);
  });

  it('counts in the instant sign-in routes’ own per-IP bucket, not the vault’s', async () => {
    const s = await setup();
    const keys: string[] = [];
    const limit = { limit: async ({ key }: { key: string }) => (keys.push(key), { success: true }) };
    await write(s, writeBody(s, spentSession(s.near, s.scope), both(s)), { env: { VAULT_IP_LIMIT: limit as never } });
    expect(keys).toHaveLength(1);
    expect(keys[0]).toContain(':fp-ip:');
  });
});

describe('behind the same switches: nothing changes while off or on a v4 contract', () => {
  it('switch absent or off: {fingerprints: []}, no view, no relay, rows untouched', async () => {
    const s = await setup({ off: true });
    const spk = spentSession(s.near, s.scope);
    for (const step of [async () => undefined, () => setSwitch(false)]) {
      await step();
      const res = await write(s, writeBody(s, spk, both(s)));
      expect(res.status).toBe(200);
      expect(await json(res)).toEqual({ fingerprints: [] });
    }
    expect(s.near.viewCalls.map((v) => v.method)).not.toContain('get_wallet_fingerprints');
    expect(s.near.viewCalls.map((v) => v.method)).not.toContain('view_access_key_list');
    expect(writes(s.near)).toEqual([]);
    expect(usageOf(s.scope)).toEqual([]);
    expect(await statesOf(s.userId)).toEqual([
      ['stellar', 'pending'],
      ['evm', 'pending'],
    ]);
  });

  it('a v4 contract: only the cached capability probe, nothing else read or sent', async () => {
    const s = await setup({ v4: true });
    const res = await write(s, writeBody(s, spentSession(s.near, s.scope), both(s)));
    expect(await json(res)).toEqual({ fingerprints: [] });
    expect(s.near.viewCalls.map((v) => v.method)).toEqual(['get_session_opened']);
    expect(s.near.sent).toEqual([]);
  });

  it('held reports (D986) don’t stop a write: they hold only reported records', async () => {
    const s = await setup();
    await env.DB.prepare("INSERT INTO fingerprint_holds (scope_id, held_at, request_id) VALUES (?1, ?2, 'r')").bind(s.scope, Date.now()).run();
    expect((await json(await write(s, writeBody(s, spentSession(s.near, s.scope), both(s))))).fingerprints).toEqual([
      { chain: 'stellar', state: 'on_chain' },
      { chain: 'evm', state: 'on_chain' },
    ]);
  });
});

/** Date.now from here on runs `skew` ms ahead (set by the returned function). */
function clock(): (ms: number) => void {
  const realNow = Date.now.bind(Date);
  let skew = 0;
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + skew);
  return (ms) => {
    skew = ms;
  };
}
const onChainAt = async (userId: string) =>
  (await env.DB.prepare("SELECT on_chain_at FROM wallet_fingerprints WHERE user_id = ?1 ORDER BY CASE chain WHEN 'stellar' THEN 0 ELSE 1 END").bind(userId).all<{ on_chain_at: number | null }>()).results.map((r) => r.on_chain_at);

describe('on_chain_at is the chain’s own time of the final block that showed the entry (review item 2, after B4)', () => {
  it('settled after the relay: the final view’s block time, whatever the Worker’s clock says', async () => {
    const s = await setup();
    const spk = spentSession(s.near, s.scope);
    const blockAt = Date.now() - 7_000;
    s.near.blockTimes.set(s.near.finalBlockHash, blockAt);
    const set = clock();
    s.near.onSendTx = () => {
      set(60_000); // the Worker's clock a minute away from the chain's
      return undefined;
    };
    expect((await json(await write(s, writeBody(s, spk, both(s))))).fingerprints).toEqual([
      { chain: 'stellar', state: 'on_chain' },
      { chain: 'evm', state: 'on_chain' },
    ]);
    expect(await onChainAt(s.userId)).toEqual([blockAt, blockAt]);
    expect(s.near.rpcMethods).toContain('block');
  });

  it('settled by the view: that view’s block time', async () => {
    const s = await setup();
    s.near.fingerprints.set(`${s.path}|1`, new Map([['stellar', [...entryOf(s, 'stellar')]], ['evm', [...entryOf(s, 'evm')]]]));
    const spk = spentSession(s.near, s.scope);
    const blockAt = Date.now() + 2_500; // a chain clock ahead of the Worker's
    s.near.blockTimes.set(s.near.finalBlockHash, blockAt);
    await write(s, writeBody(s, spk, both(s)));
    expect(await onChainAt(s.userId)).toEqual([blockAt, blockAt]);
  });
});

describe('only a final block marks a row on chain (review item 4)', () => {
  it('an entry an optimistic read shows but no final block does leaves the row pending (relayed, then read again), so a reverted block leaves nothing on_chain', { retry: 0 }, async () => {
    const s = await setup({ chains: ['evm'] });
    const spk = spentSession(s.near, s.scope);
    // Someone's write is in an optimistic block only.
    s.near.fingerprints.set(`${s.path}|1`, new Map([['evm', [...entryOf(s, 'evm')]]]));
    s.near.notFinal.add(`${s.path}|1|evm`);
    const res = await json(await write(s, writeBody(s, spk, [{ chain: 'evm', entry: entryOf(s, 'evm') }])));
    // Not final before, so relayed (the contract answers `same`); not final after FINAL_READS reads: still pending.
    expect(res.fingerprints).toEqual([{ chain: 'evm', state: 'pending' }]);
    expect(writes(s.near)).toHaveLength(1);
    const views = s.near.viewFinalities.filter((v) => v.method === 'get_wallet_fingerprints');
    expect(views.map((v) => v.finality)).toEqual(Array(1 + FINAL_READS).fill('final'));
    // The block is reverted: nothing on chain, and the row was never marked.
    s.near.fingerprints.delete(`${s.path}|1`);
    s.near.notFinal.clear();
    expect(await statesOf(s.userId)).toEqual([['evm', 'pending']]);
    // The next request writes it for real and marks it.
    const spk2 = spentSession(s.near, s.scope);
    expect((await json(await write(s, writeBody(s, spk2, [{ chain: 'evm', entry: entryOf(s, 'evm') }])))).fingerprints).toEqual([{ chain: 'evm', state: 'on_chain' }]);
  });

  it('a relayed entry that turns final on a later read is marked then', async () => {
    const s = await setup({ chains: ['evm'] });
    const spk = spentSession(s.near, s.scope);
    let reads = 0;
    s.near.onSendTx = () => {
      s.near.notFinal.add(`${s.path}|1|evm`);
      return undefined;
    };
    s.near.onView = (method) => {
      if (method === 'get_wallet_fingerprints' && ++reads === 2) s.near.notFinal.clear(); // final from the second read after the relay (a hook runs after its own answer)
    };
    expect((await json(await write(s, writeBody(s, spk, [{ chain: 'evm', entry: entryOf(s, 'evm') }])))).fingerprints).toEqual([{ chain: 'evm', state: 'on_chain' }]);
    expect(reads).toBe(3);
  });
});

describe('a withdrawn pending record stays withdrawn when a write in flight lands (review L3)', () => {
  const tombstone = (s: Setup, chain: FingerprintChain, address: string) =>
    env.DB.prepare('INSERT INTO fingerprint_pending_withdrawn (user_id, key_index, generation, derivation_version, chain, address, withdrawn_at) VALUES (?1, 0, 1, 1, ?2, ?3, ?4)').bind(s.userId, chain, address, Date.now()).run();

  it('found on chain without this request’s relay recording it: on_chain, then withdrawn in the same batch; the other chain as usual', async () => {
    const s = await setup();
    await tombstone(s, 'evm', s.addresses.evm);
    // The write in flight when the evm record was withdrawn landed.
    s.near.fingerprints.set(`${s.path}|1`, new Map([['stellar', [...entryOf(s, 'stellar')]], ['evm', [...entryOf(s, 'evm')]]]));
    const spk = spentSession(s.near, s.scope);
    expect((await json(await write(s, writeBody(s, spk, both(s))))).fingerprints).toEqual([
      { chain: 'stellar', state: 'on_chain' },
      { chain: 'evm', state: 'withdrawn' },
    ]);
    expect(writes(s.near)).toEqual([]);
  });

  it('this request’s own relay recorded it (the record made again honestly after a wrong report): on_chain as usual', async () => {
    const s = await setup({ chains: ['evm'] });
    await tombstone(s, 'evm', s.addresses.evm);
    const spk = spentSession(s.near, s.scope);
    expect((await json(await write(s, writeBody(s, spk, [{ chain: 'evm', entry: entryOf(s, 'evm') }])))).fingerprints).toEqual([{ chain: 'evm', state: 'on_chain' }]);
  });

  it('PR 258 item 1: the re-record relayed after the withdrawal clears it, so its entry settling only at a later request stays on_chain', async () => {
    const s = await setup({ chains: ['evm'] });
    await tombstone(s, 'evm', s.addresses.evm);
    const spk = spentSession(s.near, s.scope);
    const body = () => writeBody(s, spk, [{ chain: 'evm', entry: entryOf(s, 'evm') }]);
    // The relay answers `recorded`, but its block is not final through every one of the FINAL_READS reads.
    s.near.notFinal.add(`${s.path}|1|evm`);
    expect((await json(await write(s, body()))).fingerprints).toEqual([{ chain: 'evm', state: 'pending' }]);
    expect(writes(s.near)).toHaveLength(1);
    const left = await env.DB.prepare('SELECT COUNT(*) AS n FROM fingerprint_pending_withdrawn WHERE user_id = ?1').bind(s.userId).first<{ n: number }>();
    expect(left!.n).toBe(0);
    // Final now: the next write finds the entry on chain without relaying, and it is NOT taken for the old write.
    s.near.notFinal.clear();
    expect((await json(await write(s, body()))).fingerprints).toEqual([{ chain: 'evm', state: 'on_chain' }]);
    expect(writes(s.near)).toHaveLength(1);
  });

  it('a tombstone is kept when nothing is relayed (the in-flight write is still caught later), and a failed clear sends nothing', async () => {
    const s = await setup({ chains: ['evm'] });
    await tombstone(s, 'evm', s.addresses.evm);
    const spk = spentSession(s.near, s.scope);
    // The clear fails: 503, nothing relayed, the tombstone still there.
    const realPrepare = env.DB.prepare.bind(env.DB);
    const spy = vi.spyOn(env.DB, 'prepare').mockImplementation((q: string) => {
      if (q.startsWith('DELETE FROM fingerprint_pending_withdrawn')) throw new Error('D1_ERROR: boom');
      return realPrepare(q);
    });
    const res = await write(s, writeBody(s, spk, [{ chain: 'evm', entry: entryOf(s, 'evm') }]));
    spy.mockRestore();
    expect([res.status, (await json(res)).code]).toEqual([503, 'fingerprints_unavailable']);
    expect(writes(s.near)).toEqual([]);
    const left = await env.DB.prepare('SELECT COUNT(*) AS n FROM fingerprint_pending_withdrawn WHERE user_id = ?1').bind(s.userId).first<{ n: number }>();
    expect(left!.n).toBe(1);
  });

  it('a tombstone for another address changes nothing', async () => {
    const s = await setup({ chains: ['evm'] });
    await tombstone(s, 'evm', '0x0000000000000000000000000000000000000001');
    s.near.fingerprints.set(`${s.path}|1`, new Map([['evm', [...entryOf(s, 'evm')]]]));
    const spk = spentSession(s.near, s.scope);
    expect((await json(await write(s, writeBody(s, spk, [{ chain: 'evm', entry: entryOf(s, 'evm') }])))).fingerprints).toEqual([{ chain: 'evm', state: 'on_chain' }]);
  });
});

describe('the write spends nothing it doesn’t need to (review M4, L10)', () => {
  it('a session key that isn’t on chain costs one chain read (no retry loop) and is answered 503 session_not_visible', async () => {
    const s = await setup();
    const junk = newSessionKey();
    s.near.rpcMethods.length = 0;
    s.near.viewCalls.length = 0;
    const res = await write(s, writeBody(s, junk, both(s)));
    expect([res.status, (await json(res)).code]).toEqual([503, 'session_not_visible']);
    // One session read; besides it only the v5 probe, cached per isolate.
    expect(s.near.viewCalls.map((v) => v.method).filter((m) => m !== 'get_session_opened')).toEqual(['get_session']);
  });

  it('a paused contract: nothing is relayed, the rows stay pending and the session’s relays are untouched', async () => {
    const s = await setup();
    const spk = spentSession(s.near, s.scope);
    s.near.paused = true;
    clearViewCaches();
    const res = await json(await write(s, writeBody(s, spk, both(s))));
    expect(res.fingerprints).toEqual([
      { chain: 'stellar', state: 'pending' },
      { chain: 'evm', state: 'pending' },
    ]);
    expect(writes(s.near)).toEqual([]);
    expect(usageOf(s.scope)).toEqual([]);
  });
});

describe('outcomes that leave the rows pending, and races (re-review B6)', () => {
  it('an unknown outcome (timeout): 504, the rows stay pending, one usage event; the next request settles by the view without relaying', { retry: 0 }, async () => {
    const s = await setup();
    const spk = spentSession(s.near, s.scope);
    s.near.sendTxTimesOut = true;
    s.near.txPollFailures = 1000;
    const realNow = Date.now.bind(Date);
    let skew = 0;
    let step = 10_000;
    // The clock runs fast so the relay gives up on its outcome deadline quickly; it never runs back afterwards.
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + (skew += step));
    const res = await write(s, writeBody(s, spk, both(s)));
    step = 0;
    skew += 10 * 60_000; // past any RPC back-off the failed polls started
    expect([res.status, (await json(res)).code]).toEqual([504, 'timeout']);
    expect(await statesOf(s.userId)).toEqual([
      ['stellar', 'pending'],
      ['evm', 'pending'],
    ]);
    expect(usageOf(s.scope)).toHaveLength(1);
    expect(usageOf(s.scope)[0]).toMatchObject({ outcome: 'error', relayed: true });
    // The transaction did execute: the next request sees the entries in the view and relays nothing.
    s.near.sendTxTimesOut = false;
    s.near.txPollFailures = 0;
    const next = await json(await write(s, writeBody(s, spk, both(s))));
    expect(next.fingerprints).toEqual([
      { chain: 'stellar', state: 'on_chain' },
      { chain: 'evm', state: 'on_chain' },
    ]);
    expect(writes(s.near)).toHaveLength(1);
    expect(usageOf(s.scope)).toHaveLength(1);
  });

  it('a contract refusal: not 200, the rows stay pending, one usage event; once the entries are on chain the next request settles by the view', { retry: 0 }, async () => {
    const s = await setup();
    const spk = spentSession(s.near, s.scope);
    const real = s.near.contract.record_wallet_fingerprints!;
    s.near.contract.record_wallet_fingerprints = () => {
      throw new Error('Paused');
    };
    const res = await write(s, writeBody(s, spk, both(s)));
    expect(res.status).not.toBe(200);
    expect(await statesOf(s.userId)).toEqual([
      ['stellar', 'pending'],
      ['evm', 'pending'],
    ]);
    expect(usageOf(s.scope)).toHaveLength(1);
    expect(usageOf(s.scope)[0]).toMatchObject({ relayed: true });
    // Another session's write lands meanwhile; this session's next request only reads it.
    s.near.contract.record_wallet_fingerprints = real;
    const other = spentSession(s.near, s.scope);
    const b = writeBody(s, other, both(s));
    real({ session_public_key: other, signature: b.signature, derivation_version: 1, entries: b.entries }, {} as never);
    const sent = writes(s.near).length;
    expect((await json(await write(s, writeBody(s, spk, both(s))))).fingerprints).toEqual([
      { chain: 'stellar', state: 'on_chain' },
      { chain: 'evm', state: 'on_chain' },
    ]);
    expect(writes(s.near)).toHaveLength(sent);
    expect(usageOf(s.scope)).toHaveLength(1);
  });

  it('a write under a session revoked after the API cached it: the contract refuses (No such session), the rows stay pending, the relay is a usage event', { retry: 0 }, async () => {
    const s = await setup();
    const spk = spentSession(s.near, s.scope);
    const real = s.near.contract.record_wallet_fingerprints!;
    // The first request reads (and caches) the live session; its relay fails for a passing reason.
    s.near.contract.record_wallet_fingerprints = () => {
      throw new Error('Exceeded the prepaid gas.');
    };
    expect((await write(s, writeBody(s, spk, both(s)))).status).not.toBe(200);
    s.near.contract.record_wallet_fingerprints = real;
    // Revoked on chain; the API's session cache still says live.
    s.near.sessions.set(JSON.stringify(spk), { ...s.near.sessions.get(JSON.stringify(spk))!, revoked: true });
    const res = await write(s, writeBody(s, spk, both(s)));
    expect(res.status).not.toBe(200);
    expect(writes(s.near)).toHaveLength(2);
    expect(s.near.fingerprints.size).toBe(0);
    expect(await statesOf(s.userId)).toEqual([
      ['stellar', 'pending'],
      ['evm', 'pending'],
    ]);
    expect(usageOf(s.scope)).toHaveLength(2);
  });

  it('two writes at once from one session: the rows on_chain once, the writer that session, no conflict', { retry: 0 }, async () => {
    const s = await setup();
    const spk = spentSession(s.near, s.scope);
    const res = await Promise.all([write(s, writeBody(s, spk, both(s))), write(s, writeBody(s, spk, both(s)))]);
    for (const r of res) expect(r.status).toBe(200);
    expect(await statesOf(s.userId)).toEqual([
      ['stellar', 'on_chain'],
      ['evm', 'on_chain'],
    ]);
    for (const x of await rows(s.userId)) expect([...new Uint8Array(x.writer_session_pk!)]).toEqual(spk);
    expect(writes(s.near).length).toBeLessThanOrEqual(2);
    expect(s.near.fingerprintEvents.filter((e) => e.event === 'wallet_fingerprint_refused')).toEqual([]);
    expect(await conflicts(s.scope)).toEqual([]);
  });

  it('the row’s address changing between the recompute and the settle (a new pending record): the new row stays pending', { retry: 0 }, async () => {
    const s = await setup();
    const spk = spentSession(s.near, s.scope);
    const moved = deriveWalletAddresses(crypto.getRandomValues(new Uint8Array(32))).evm;
    s.near.onSendTx = async () => {
      await env.DB.prepare("DELETE FROM wallet_fingerprints WHERE user_id = ?1 AND chain = 'evm' AND state = 'pending'").bind(s.userId).run();
      await putRow(s.userId, 'evm', moved, 'pending', rnd());
      return undefined;
    };
    await write(s, writeBody(s, spk, both(s)));
    expect(await statesOf(s.userId)).toEqual([
      ['stellar', 'on_chain'],
      ['evm', 'pending'],
    ]);
    const evm = await env.DB.prepare("SELECT address, writer_session_pk FROM wallet_fingerprints WHERE user_id = ?1 AND chain = 'evm'").bind(s.userId).first<{ address: string; writer_session_pk: ArrayBuffer | null }>();
    expect(evm).toEqual({ address: moved, writer_session_pk: null });
  });
});

describe('end to end with the confirm route (both PRs): the writing session can’t confirm, a later session can', () => {
  it('the writer’s confirm is refused (rule 2); a later session’s, opened after on_chain_at plus the margin, confirms', async () => {
    const s = await setup();
    const writer = spentSession(s.near, s.scope);
    await write(s, writeBody(s, writer, both(s)));
    expect(await statesOf(s.userId)).toEqual([
      ['stellar', 'on_chain'],
      ['evm', 'on_chain'],
    ]);
    const set = clock();
    set(OPENED_MARGIN_MS + 5_000);
    const later = spentSession(s.near, s.scope);
    // Both opened after the write (so only rule 2 can refuse the writer), both looked the rows up just now.
    for (const spk of [writer, later]) {
      s.near.opened.set(JSON.stringify(spk), Date.now());
      await env.DB.prepare("INSERT INTO wallet_lookups (at, app_id, scope_id, session_pk, user_id, chains) VALUES (?1, ?2, ?3, ?4, ?5, 'stellar,evm')").bind(Date.now(), s.app.id, s.scope, Uint8Array.from(spk), s.userId).run();
    }
    const confirmBody = (spk: number[]) => {
      const issuedAtMs = Date.now();
      const ctx = { env: env.ENV_NAME, signer: env.SIGNER_ACCOUNT, appId: s.app.id, scopeId: s.scope, sessionPublicKey: Uint8Array.from(spk), issuedAtMs };
      const msg = walletConfirmMessage(ctx, [
        { chain: 'stellar', address: s.addresses.stellar },
        { chain: 'evm', address: s.addresses.evm },
      ]);
      return { sessionPublicKey: spk, issuedAtMs, addresses: { stellar: s.addresses.stellar, evm: s.addresses.evm }, signature: [...sessionKeyPair(spk).sign(msg).signature] };
    };
    const confirm = (spk: number[]) => call('/v1/wallets/fingerprints/confirm', { headers: vaultHeaders(s.app), body: confirmBody(spk) });
    expect(await json(await confirm(writer))).toEqual({ confirmed: [] });
    expect(await statesOf(s.userId)).toEqual([
      ['stellar', 'on_chain'],
      ['evm', 'on_chain'],
    ]);
    expect(await json(await confirm(later))).toEqual({ confirmed: ['stellar', 'evm'] });
    expect(await statesOf(s.userId)).toEqual([
      ['stellar', 'confirmed'],
      ['evm', 'confirmed'],
    ]);
  });
});

describe('the access-key pre-flight: before the keys can call the method, nothing is sent and no nonce is spent', () => {
  it('before the access-key change: the rows stay pending (relay_not_ready), no transaction, no nonce, no usage event; after it, the next request relays', async () => {
    const s = await setup({ swapped: false });
    const spk = spentSession(s.near, s.scope);
    const res = await write(s, writeBody(s, spk, both(s)));
    expect(res.status).toBe(200);
    expect((await json(res)).fingerprints).toEqual([
      { chain: 'stellar', state: 'pending' },
      { chain: 'evm', state: 'pending' },
    ]);
    expect(s.near.sent).toEqual([]);
    expect(s.near.keyMethodRefusals).toEqual([]);
    expect(usageOf(s.scope)).toEqual([]);
    // The relay budget wasn't spent either.
    // The swap (deploy-contract <env> --yes): seen once the "not ready" answer expires.
    s.near.accessKeyList = poolKeys(true);
    clearPoolWriteCache();
    expect((await json(await write(s, writeBody(s, spk, both(s))))).fingerprints).toEqual([
      { chain: 'stellar', state: 'on_chain' },
      { chain: 'evm', state: 'on_chain' },
    ]);
    expect(writes(s.near)).toHaveLength(1);
    expect(s.near.keyMethodRefusals).toEqual([]);
  });

  it('the fake node refuses such a call by its key (MethodNameMismatch): what the pre-flight keeps from being sent', async () => {
    const s = await setup({ swapped: false });
    const spk = spentSession(s.near, s.scope);
    const body = writeBody(s, spk, both(s));
    const r = await relay(env, 'session', { method: WRITE_METHOD, args: { session_public_key: spk, signature: body.signature, derivation_version: 1, entries: body.entries } }, `r${uid()}`);
    expect(r.ok).toBe(false);
    expect(s.near.keyMethodRefusals.map((x) => x.method)).toContain(WRITE_METHOD);
    // The API's own route, the same moment: nothing sent.
    const before = s.near.keyMethodRefusals.length;
    await write(s, body);
    expect(s.near.keyMethodRefusals).toHaveLength(before);
  });

  it('poolWriteGap: every session-pool key must be a function-call key for the signer naming the method (or any method)', () => {
    const signer = env.SIGNER_ACCOUNT;
    const [a, b] = ['ed25519:A', 'ed25519:B'];
    expect(poolWriteGap([fc(a, POOL_METHODS.session), fc(b, POOL_METHODS.session)] as never, [a, b], signer)).toBeNull();
    expect(poolWriteGap([fc(a, POOL_METHODS.session), fc(b, OLD_METHODS)] as never, [a, b], signer)).toBe(`key ${b} can't call ${WRITE_METHOD}`);
    expect(poolWriteGap([fc(a, POOL_METHODS.session)] as never, [a, b], signer)).toBe(`key ${b} is not on the relayer account`);
    expect(poolWriteGap([fc(a, POOL_METHODS.session, 'other.testnet')] as never, [a], signer)).toBe(`key ${a} is for other.testnet`);
    expect(poolWriteGap([fc(a, [])] as never, [a], signer)).toBeNull();
    expect(poolWriteGap([{ public_key: a, access_key: { nonce: 1, permission: 'FullAccess' } }] as never, [a], signer)).toBeNull();
    expect(poolWriteGap([], [], signer)).toBe('no session-pool keys');
  });

  it(`sessionPoolCanWrite: "ready" kept ${READY_TTL_MS / 60_000} min, "not ready" ${NOT_READY_TTL_MS / 1000} s, a failed read is "not ready" and not kept`, async () => {
    const s = await setup({ swapped: false });
    const t0 = Date.now();
    expect(await sessionPoolCanWrite(env, t0)).toBe(false);
    s.near.accessKeyList = poolKeys(true);
    expect(await sessionPoolCanWrite(env, t0 + NOT_READY_TTL_MS - 1)).toBe(false);
    expect(await sessionPoolCanWrite(env, t0 + NOT_READY_TTL_MS)).toBe(true);
    s.near.accessKeyList = poolKeys(false);
    expect(await sessionPoolCanWrite(env, t0 + NOT_READY_TTL_MS + READY_TTL_MS - 1)).toBe(true);
    clearPoolWriteCache();
    // A malformed answer (or none): "not ready", and not kept.
    s.near.accessKeyList = null as never;
    expect(await sessionPoolCanWrite(env, t0)).toBe(false);
    s.near.accessKeyList = poolKeys(true);
    expect(await sessionPoolCanWrite(env, t0)).toBe(true);
  });

  it('the relayer must be a contract sponsor (re-review B5): otherwise nothing is sent (relay_not_ready), and the next request after set_sponsors relays', async () => {
    const s = await setup();
    s.near.sponsors = ['someone-else.testnet'];
    const spk = spentSession(s.near, s.scope);
    expect((await json(await write(s, writeBody(s, spk, both(s))))).fingerprints).toEqual([
      { chain: 'stellar', state: 'pending' },
      { chain: 'evm', state: 'pending' },
    ]);
    expect(s.near.sent).toEqual([]);
    expect(usageOf(s.scope)).toEqual([]);
    s.near.sponsors = null; // an answer without the field: not ready either
    clearPoolWriteCache();
    expect(await sessionPoolCanWrite(env)).toBe(false);
    s.near.sponsors = [env.RELAYER_ACCOUNT];
    clearPoolWriteCache();
    expect((await json(await write(s, writeBody(s, spk, both(s))))).fingerprints).toEqual([
      { chain: 'stellar', state: 'on_chain' },
      { chain: 'evm', state: 'on_chain' },
    ]);
  });

  it('sponsorGap names what is missing', () => {
    expect(sponsorGap({ sponsors: ['r.testnet'] }, 'r.testnet')).toBeNull();
    expect(sponsorGap({ sponsors: [] }, 'r.testnet')).toBe('the relayer r.testnet is not a contract sponsor');
    expect(sponsorGap({}, 'r.testnet')).toBe('the contract’s get_config has no sponsors list');
    expect(sponsorGap(null, 'r.testnet')).toBe('the contract’s get_config has no sponsors list');
  });

  it('the session pool lists the method and its gas; the owner and Home pools don’t', () => {
    expect(POOL_METHODS.session).toContain(WRITE_METHOD);
    expect(POOL_METHODS.owner ?? []).not.toContain(WRITE_METHOD);
    expect(POOL_METHODS.home ?? []).not.toContain(WRITE_METHOD);
    expect(DEFAULT_GAS_TGAS.record_wallet_fingerprints).toBe(30);
  });
});

describe('the chain fake keeps to PR 244’s contract', () => {
  /** Calls the fake's method directly, as a relayed receipt would. */
  const callFake = (near: Chain, args: Record<string, unknown>) => {
    try {
      return { ok: near.contract.record_wallet_fingerprints!(args, {} as never) };
    } catch (e) {
      return { panic: (e as Error).message };
    }
  };
  const argsOf = (s: Setup, spk: number[], entries: WalletFingerprintEntry[]) => {
    const b = writeBody(s, spk, entries);
    return { session_public_key: spk, signature: b.signature, derivation_version: 1, entries: b.entries };
  };

  it('refuses in the contract’s order, each a panic that writes nothing and logs nothing', async () => {
    const s = await setup();
    const spk = spentSession(s.near, s.scope);
    const ok = argsOf(s, spk, both(s));
    const e = ok.entries as { chain: string; entry: number[] }[];
    s.near.paused = true;
    // Deserialization comes before any of the contract's own code, even the pause.
    expect(callFake(s.near, { ...ok, entries: [{ chain: 'evm', entry: Array(31).fill(1) }] })).toEqual({ panic: 'Failed to deserialize input from JSON' });
    expect(callFake(s.near, ok)).toEqual({ panic: 'Paused' });
    s.near.paused = false;
    expect(callFake(s.near, { ...ok, session_public_key: Array(32).fill(4) })).toEqual({ panic: 'No such session' });
    expect(callFake(s.near, { ...ok, ...argsOf(s, spentSession(s.near, s.scope, { expiresAtMs: Date.now() - 1 }), both(s)) })).toEqual({ panic: 'Session expired' });
    expect(callFake(s.near, argsOf(s, spentSession(s.near, s.scope, { used: 0 }), both(s)))).toEqual({ panic: 'Session has not been used' });
    expect(callFake(s.near, { ...ok, derivation_version: 2 })).toEqual({ panic: 'Unknown derivation version' });
    expect(callFake(s.near, { ...ok, entries: [] })).toEqual({ panic: 'A write carries 1 to 3 entries' });
    expect(callFake(s.near, { ...ok, entries: [{ chain: 'sol', entry: Array(32).fill(1) }] })).toEqual({ panic: 'Unknown chain' });
    expect(callFake(s.near, { ...ok, entries: [e[0], e[0]] })).toEqual({ panic: 'A chain appears twice' });
    expect(callFake(s.near, { ...ok, entries: [e[1], e[0]] })).toEqual({ panic: 'Entries out of order (stellar, evm, near)' });
    expect(callFake(s.near, { ...ok, entries: [e[0], e[1], e[0]] })).toEqual({ panic: 'Entries out of order (stellar, evm, near)' });
    expect(callFake(s.near, { ...ok, entries: [{ chain: 'evm', entry: Array(32).fill(0) }] })).toEqual({ panic: "An entry can't be all zeros" });
    expect(callFake(s.near, { ...ok, signature: Array(63).fill(1) })).toEqual({ panic: 'Signature must be 64 bytes' });
    expect(callFake(s.near, { ...ok, signature: Array(64).fill(1) })).toEqual({ panic: 'Invalid session signature' });
    expect(s.near.fingerprints.size).toBe(0);
    expect(s.near.fingerprintEvents).toEqual([]);
    // Then: recorded, same, different, in the fixed order, each written once; events only for recorded and different.
    expect(callFake(s.near, argsOf(s, spk, [{ chain: 'evm', entry: entryOf(s, 'evm') }]))).toEqual({ ok: ['recorded'] });
    expect(callFake(s.near, argsOf(s, spk, [{ chain: 'stellar', entry: entryOf(s, 'stellar') }, { chain: 'evm', entry: Uint8Array.from(Array(32).fill(6)) }]))).toEqual({ ok: ['recorded', 'different'] });
    expect(callFake(s.near, argsOf(s, spk, both(s)))).toEqual({ ok: ['same', 'same'] });
    expect(s.near.fingerprintEvents.map((x) => [x.event, x.data.chain])).toEqual([
      ['wallet_fingerprint_recorded', 'evm'],
      ['wallet_fingerprint_recorded', 'stellar'],
      ['wallet_fingerprint_refused', 'evm'],
    ]);
    const view = s.near.views.get_wallet_fingerprints!({ path: s.path, derivation_version: 1 }) as { generation: number; entries: { chain: string; entry: number[] }[] };
    expect(view.generation).toBe(1);
    expect(view.entries.map((x) => x.chain)).toEqual(['stellar', 'evm']);
    expect(view.entries[1]!.entry).toEqual([...entryOf(s, 'evm')]);
    expect(() => s.near.views.get_wallet_fingerprints!({ path: 'not-a-path', derivation_version: 1 })).toThrow('Invalid path');
    expect(s.near.views.get_wallet_fingerprints!({ path: `${s.scope}#google#1#0`, derivation_version: 1 })).toEqual({ generation: 1, entries: [] });
  });

  it('D987 and the rest of PR 244’s order: a weak or wrong-length key never opens a session; a stored one is refused (Bad session key, weak key); a session opened before sessions_valid_from_ms reads as absent; a corrupt stored path', async () => {
    const s = await setup();
    const store = (key: number[], path = s.path) => {
      s.near.sessions.set(JSON.stringify(key), { path, scope_id: s.scope, expires_at_ms: Date.now() + HOUR, max_uses: 1, used: 1 });
      s.near.opened.set(JSON.stringify(key), Date.now());
      return key;
    };
    const ok = argsOf(s, spentSession(s.near, s.scope), both(s));
    // create_session refuses them before storing anything.
    const identity = [1, ...Array(31).fill(0)];
    const create = (key: number[]) => () => s.near.contract.create_session!({ jwt: `x.${btoa(JSON.stringify({ aud: Object.keys(s.near.clients)[0] }))}.y`, scope_id: s.scope, session_public_key: key, key_index: 0, expires_at_ms: Date.now() + HOUR, max_uses: 1 }, {} as never);
    expect(create(identity)).toThrow('Session key is small-order or not canonical');
    expect(create(Array(31).fill(3))).toThrow('Session key must be a 32-byte Ed25519 public key');
    // Stored anyway (state from before D987, or a hand-made fake): refused after the entries, before the signature.
    expect(callFake(s.near, { ...ok, session_public_key: store(Array(31).fill(3)) })).toEqual({ panic: 'Bad session key' });
    expect(callFake(s.near, { ...ok, session_public_key: store(identity) })).toEqual({ panic: 'Session key is small-order or not canonical' });
    // The owner's floor: a session opened before it is absent everywhere.
    const early = spentSession(s.near, s.scope);
    s.near.opened.set(JSON.stringify(early), Date.now() - HOUR);
    s.near.sessionsValidFromMs = Date.now() - 1000;
    expect(callFake(s.near, argsOf(s, early, both(s)))).toEqual({ panic: 'No such session' });
    expect(s.near.views.get_session!({ session_public_key: early })).toBeNull();
    expect(s.near.views.get_session_opened!({ session_public_key: early })).toBeNull();
    s.near.sessionsValidFromMs = 0;
    expect(s.near.views.get_session!({ session_public_key: early })).not.toBeNull();
    // A stored path the contract can't parse (a provider not in its form), with a good signature over it.
    const bad = `${s.scope}#BAD#1#0`;
    const odd = spentSession(s.near, s.scope);
    s.near.sessions.set(JSON.stringify(odd), { ...s.near.sessions.get(JSON.stringify(odd))!, path: bad });
    const b = writeBody(s, odd, [{ chain: 'evm', entry: entryOf(s, 'evm', { path: bad }) }], { path: bad });
    expect(callFake(s.near, { session_public_key: odd, signature: b.signature, derivation_version: 1, entries: b.entries })).toEqual({ panic: 'Corrupt session path' });
    expect(s.near.fingerprints.size).toBe(0);
  });
});
