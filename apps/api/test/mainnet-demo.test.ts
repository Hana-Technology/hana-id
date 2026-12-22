// The mainnet demo's API side and the key export event (D428, D430; docs/mainnet-demo-and-key-export-spec.md): GET
// /v1/app serves `mainnetDemo` only for a test app with the switch on in a dev testnet env; migration 0013's triggers
// refuse the switch on a live app; POST /v1/mainnet-demo/events stores the vault's report (vault page only, the demo
// on, exact fields, within the cap); the export window's /v1/login records `key_exported` without key material.
import { env } from 'cloudflare:workers';
import { createExecutionContext } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import { AdminRpc } from '../src/rpc/admin.ts';
import { consoleRpc, hana, member, orgApp, system } from './rpc-helpers.ts';
import { STAFF_USER_EVENTS_MAX } from '@hana-id/console-core';
import { ed25519 } from '@noble/curves/ed25519';
import { blake2b } from '@noble/hashes/blake2b';
import { type ProofChain, SUI_PROOF_BYTES, identityMessage, mainnetDemoEventPayload, signWalletProof, verifyWalletProof, walletProofMessage } from '@hana-id/core/identity';
import { MAINNET_DEMO_EVENTS_PER_HOUR, MAINNET_DEMO_EVENT_MAX_BODY, toMainnetDemoEvent, toMainnetDemoReport } from '../src/mainnet-demo.ts';
import { appHeaders, bindingMember, call, chain, newKey, newSessionKey, seedApp, sessionKeyPair, staleMarkers, uid } from './helpers.ts';
import { randomPrk, walletProofs } from './identity-helpers.ts';
import { spentSession, vaultSetup } from './vault-helpers.ts';
import { AUTH, hanaHeaders, loginBody, withCombinedCall } from './login-helpers.ts';

const body = async (res: Response): Promise<Record<string, unknown>> => (await res.json()) as Record<string, unknown>;
const newAud = (): string => `${uid()}.apps.googleusercontent.com`;
const setDemo = (appId: string, on: boolean) => env.DB.prepare('UPDATE apps SET mainnet_demo = ?2 WHERE id = ?1').bind(appId, on ? 1 : 0).run();
const EVM = '0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826';

const SOLANA_EVENT = { chain: 'solana', network: 'mainnet', kind: 'solana_tx', usdMicros: '2400000' };
const SUI_EVENT = { chain: 'sui', network: 'mainnet', kind: 'sui_tx', usdMicros: '1250000' };
/** Both new chains' wallets on, as an env whose manifest has the `solana` and `sui` blocks. */
const BOTH_ON = { SOLANA_WALLETS: 'on', SUI_WALLETS: 'on' } as const;

// The two addresses as their chains define them (an independent spelling of core's addresses.ts, which the API's
// Worker types can't import whole): Solana's is the key in base58; Sui's "0x" and BLAKE2b-256(0x00 ‖ key) in hex.
const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function solanaAddress(pk: Uint8Array): string {
  let n = 0n;
  for (const b of pk) n = (n << 8n) | BigInt(b);
  let out = '';
  while (n > 0n) {
    out = BASE58[Number(n % 58n)]! + out;
    n /= 58n;
  }
  for (const b of pk) {
    if (b !== 0) break;
    out = `1${out}`;
  }
  return out;
}
const suiAddress = (pk: Uint8Array): string => `0x${[...blake2b(Uint8Array.of(0, ...pk), { dkLen: 32 })].map((b) => b.toString(16).padStart(2, '0')).join('')}`;

/** A Solana or Sui wallet proof by a fresh Ed25519 seed (as the vault's derived key signs it), for `ctx`. */
function ed25519Proof(chain: 'solana' | 'sui', ctx: { signer: string; appId: string; sessionPublicKey: Uint8Array }, seed = ed25519.utils.randomPrivateKey()): { address: string; signature: number[] } {
  const pk = ed25519.getPublicKey(seed);
  const address = chain === 'solana' ? solanaAddress(pk) : suiAddress(pk);
  return { address, signature: [...signWalletProof(chain, seed, walletProofMessage(ctx, chain, address))] };
}

/** A report as the vault signs it: the session key over the event, with the session's wallet proof of the address. */
async function reportBody(
  app: { id: string },
  spk: number[],
  o: {
    event?: Record<string, string>;
    signWith?: number[];
    proofSpk?: number[];
    proofApp?: string;
    issuedAtMs?: number;
    /** Changes the wallet proof before the session signs (a proof the session key vouches for, yet a bad one). */
    mutateProof?: (p: { address: string; signature: number[] }) => void;
    mutate?: (b: Record<string, unknown>) => void;
  } = {},
): Promise<{ body: Record<string, unknown>; address: string }> {
  const prk = randomPrk();
  const ctx = { signer: env.SIGNER_ACCOUNT, appId: o.proofApp ?? app.id, sessionPublicKey: Uint8Array.from(o.proofSpk ?? spk) };
  const ev = { chain: 'evm', network: '8453', kind: 'evm_tx', usdMicros: '8000001', ...o.event } as { chain: 'evm' | 'stellar' | 'solana' | 'sui'; network: string; kind: string; usdMicros: string };
  const proof = ev.chain === 'solana' || ev.chain === 'sui' ? ed25519Proof(ev.chain, ctx) : walletProofs(prk, ctx)[ev.chain];
  o.mutateProof?.(proof);
  const nonce = crypto.getRandomValues(new Uint8Array(16));
  const issuedAtMs = o.issuedAtMs ?? Date.now();
  const payload = mainnetDemoEventPayload({ ...ev, walletProof: { address: proof.address, signature: Uint8Array.from(proof.signature) } });
  const message = identityMessage({ signer: env.SIGNER_ACCOUNT, appId: app.id, sessionPublicKey: Uint8Array.from(spk), issuedAtMs, nonce, payload });
  const signature = [...sessionKeyPair(o.signWith ?? spk).sign(message).signature];
  const b: Record<string, unknown> = { sessionPublicKey: spk, issuedAtMs, nonce: [...nonce], signature, walletProof: proof, ...ev };
  o.mutate?.(b);
  return { body: b, address: proof.address };
}
const report = (app: { key: string }, b: unknown, headers: Record<string, string> = hanaHeaders(app), bindings?: Partial<typeof env>) =>
  call('/v1/mainnet-demo/events', { headers, body: b, env: bindings });
const rows = (appId: string) =>
  env.DB.prepare('SELECT kind, app_id, scope_id, user_id, chain, network, address, usd_micros FROM user_events WHERE app_id = ?1 ORDER BY id').bind(appId).all().then((r) => r.results);

/** A demo app on a mock chain whose sessions the test makes (spentSession). */
async function demoSession(on = true) {
  const { app, near } = await vaultSetup();
  if (on) await setDemo(app.id, true);
  return { app, near };
}

async function demoApp(on = true) {
  const app = await seedApp();
  const aud = newAud();
  chain({ [aud]: app.scope });
  if (on) await setDemo(app.id, true);
  return { app, aud };
}

describe('GET /v1/app: mainnetDemo (D428)', () => {
  const get = (app: { key: string }, bindings?: Partial<typeof env>) => call('/v1/app', { headers: appHeaders(app), env: bindings });

  it('is false by default and true once Hana staff set the switch, for a test app in a dev testnet env', async () => {
    const { app } = await demoApp(false);
    expect((await body(await get(app))).mainnetDemo).toBe(false);
    await setDemo(app.id, true);
    expect((await body(await get(app))).mainnetDemo).toBe(true);
    await setDemo(app.id, false);
    expect((await body(await get(app))).mainnetDemo).toBe(false);
  });

  it('is never true in a production env or on another network, whatever D1 says', async () => {
    const { app } = await demoApp();
    for (const bindings of [{ ENV_NAME: 'testnet' }, { ENV_NAME: 'production' }, { NETWORK: 'mainnet' }]) {
      expect((await body(await get(app, bindings))).mainnetDemo, JSON.stringify(bindings)).toBe(false);
    }
  });
});

describe('migration 0013', () => {
  it('refuses the switch on an app of a live scope, by insert or update', async () => {
    const live = await seedApp({ key: newKey('pk_live_') });
    await expect(setDemo(live.id, true)).rejects.toThrow(/mainnet_demo is for test apps only/u);
    await expect(
      env.DB.prepare("INSERT INTO apps (id, name, scope_id, publishable_key, status, plan, mainnet_demo) VALUES (?1, 'x', ?2, ?3, 'active', 'free', 1)").bind(`app_${uid()}`, live.scope, newKey('pk_live_')).run(),
    ).rejects.toThrow(/mainnet_demo is for test apps only/u);
    const test = await seedApp();
    await setDemo(test.id, true);
    // Moving a demo app into a live scope is refused too.
    await expect(env.DB.prepare('UPDATE apps SET scope_id = ?2 WHERE id = ?1').bind(test.id, live.scope).run()).rejects.toThrow(/mainnet_demo is for test apps only/u);
  });

  it('keeps key material out of user_events by shape: no column for a key, signature, token or path', async () => {
    const { results } = await env.DB.prepare("SELECT name FROM pragma_table_info('user_events')").all<{ name: string }>();
    expect(results.map((r) => r.name).sort()).toEqual(['address', 'app_id', 'at', 'chain', 'id', 'kind', 'network', 'request_id', 'scope_id', 'usd_micros', 'user_id']);
  });
});

describe('POST /v1/mainnet-demo/events (D428, as reviewed)', () => {
  it('stores a report proven by a live session and the address’s own wallet proof, naming the session’s user', async () => {
    const { app, near } = await demoSession();
    const spk = spentSession(near, app.scope, { sub: 'demo-user-1' });
    const { body: b, address } = await reportBody(app, spk);
    const res = await report(app, b);
    expect([res.status, (await body(res)).recorded]).toEqual([200, true]);
    const stellar = await reportBody(app, spk, { event: { chain: 'stellar', network: 'pubnet', kind: 'stellar_tx', usdMicros: '5010500' } });
    expect((await report(app, stellar.body)).status).toBe(200);
    const stored = (await rows(app.id)) as Record<string, unknown>[];
    expect(stored).toEqual([
      { kind: 'mainnet_signature', app_id: app.id, scope_id: app.scope, user_id: expect.stringMatching(/^hu_[0-9a-hjkmnp-tv-z]{26}$/u), chain: 'evm', network: '8453', address, usd_micros: 8000001 },
      { kind: 'mainnet_signature', app_id: app.id, scope_id: app.scope, user_id: stored[0]!.user_id, chain: 'stellar', network: 'pubnet', address: stellar.address, usd_micros: 5010500 },
    ]);
  });

  it('refuses a forged report: no or a wrong session signature, a session not on chain, a replayed proof', async () => {
    const { app, near } = await demoSession();
    const spk = spentSession(near, app.scope);
    // Not signed by the session key (another key signed it), or the signature altered.
    const other = newSessionKey();
    expect((await report(app, (await reportBody(app, spk, { signWith: other })).body)).status).toBe(401);
    expect((await report(app, (await reportBody(app, spk, { mutate: (b) => { const sig = b.signature as number[]; sig[0] = (sig[0] ?? 0) ^ 1; } })).body)).status).toBe(401);
    // The event changed after signing (a bigger value): the session signature covers every field.
    expect((await report(app, (await reportBody(app, spk, { mutate: (b) => (b.usdMicros = '9000000') })).body)).status).toBe(401);
    // A key with no session on chain (anyone can make a key pair).
    const res = await report(app, (await reportBody(app, other)).body);
    expect([res.status, (await body(res)).code]).toEqual([410, 'session_ended']);
    // The same proof twice.
    const once = (await reportBody(app, spk)).body;
    expect((await report(app, once)).status).toBe(200);
    expect([(await report(app, once)).status]).toEqual([409]);
    // Too old.
    expect((await report(app, (await reportBody(app, spk, { issuedAtMs: Date.now() - 120_000 })).body)).status).toBe(400);
    expect((await rows(app.id)).length).toBe(1);
  });

  it('a proof whose marker\'s object is already past the proof window: 400 stale_proof with serverTimeMs (D935: a stall after the check)', async () => {
    const { app, near } = await demoSession();
    const spk = spentSession(near, app.scope);
    const once = (await reportBody(app, spk)).body;
    staleMarkers();
    const r = await report(app, once);
    vi.restoreAllMocks();
    const j = await body(r);
    expect([r.status, j.code, typeof j.serverTimeMs]).toEqual([400, 'stale_proof', 'number']);
  });

  it('refuses another user’s address: a wallet proof made for another session, or for another app', async () => {
    const { app, near } = await demoSession();
    const mine = spentSession(near, app.scope, { sub: 'attacker' });
    const victim = spentSession(near, app.scope, { sub: 'victim' });
    // The victim's wallet proof (bound to the victim's session key), sent with the attacker's session.
    let res = await report(app, (await reportBody(app, mine, { proofSpk: victim })).body);
    expect([res.status, (await body(res)).code]).toEqual([400, 'bad_wallet_proof']);
    const otherApp = await seedApp({ scope: app.scope });
    res = await report(app, (await reportBody(app, mine, { proofApp: otherApp.id })).body);
    expect([res.status, (await body(res)).code]).toEqual([400, 'bad_wallet_proof']);
    expect(await rows(app.id)).toEqual([]);
  });

  it('is refused when the demo is off, outside a dev testnet env, or from anything but the vault page', async () => {
    const { app, near } = await demoSession(false);
    const spk = spentSession(near, app.scope);
    expect((await report(app, (await reportBody(app, spk)).body)).status).toBe(409);
    await setDemo(app.id, true);
    expect((await report(app, (await reportBody(app, spk)).body, hanaHeaders(app), { ENV_NAME: 'production' })).status).toBe(409);
    expect((await report(app, (await reportBody(app, spk)).body, appHeaders(app))).status).toBe(403);
    expect((await report(app, (await reportBody(app, spk)).body, hanaHeaders(app, AUTH))).status).toBe(403);
    expect(await rows(app.id)).toEqual([]);
  });

  it('takes a report on Arbitrum (piece F3, D1143) as on Base: proven, stored, naming network 42161', async () => {
    const { app, near } = await demoSession();
    const spk = spentSession(near, app.scope);
    const arbitrum = await reportBody(app, spk, { event: { chain: 'evm', network: '42161', kind: 'evm_tx', usdMicros: '8000001' } });
    expect((await report(app, arbitrum.body)).status).toBe(200);
    expect(await rows(app.id)).toEqual([expect.objectContaining({ kind: 'mainnet_signature', chain: 'evm', network: '42161', address: arbitrum.address, usd_micros: 8000001 })]);
  });

  it('Sonic (146): refused without the env\'s Sonic switch (every checked-in env but sandbox-dev), taken and stored with it, never with the demo off', async () => {
    expect(env.MAINNET_DEMO_SONIC).toBeUndefined();
    const { app, near } = await demoSession();
    const spk = spentSession(near, app.scope);
    const sonic = { event: { chain: 'evm', network: '146', kind: 'evm_tx', usdMicros: '8000001' } };
    expect((await report(app, (await reportBody(app, spk, sonic)).body)).status).toBe(400);
    // Only exactly "on" is on.
    for (const v of ['true', 'ON', '1', ' on']) expect((await report(app, (await reportBody(app, spk, sonic)).body, hanaHeaders(app), { MAINNET_DEMO_SONIC: v })).status, v).toBe(400);
    expect(await rows(app.id)).toEqual([]);
    const ok = await reportBody(app, spk, sonic);
    expect((await report(app, ok.body, hanaHeaders(app), { MAINNET_DEMO_SONIC: 'on' })).status).toBe(200);
    expect(await rows(app.id)).toEqual([expect.objectContaining({ kind: 'mainnet_signature', chain: 'evm', network: '146', address: ok.address, usd_micros: 8000001 })]);
    // The switch opens 146 alone: another mainnet is still refused; Base still taken.
    expect((await report(app, (await reportBody(app, spk, { event: { chain: 'evm', network: '1', kind: 'evm_tx', usdMicros: '1' } })).body, hanaHeaders(app), { MAINNET_DEMO_SONIC: 'on' })).status).toBe(400);
    expect((await report(app, (await reportBody(app, spk)).body, hanaHeaders(app), { MAINNET_DEMO_SONIC: 'on' })).status).toBe(200);
    // The demo off, or outside a dev testnet env: refused, switch or not.
    await setDemo(app.id, false);
    expect((await report(app, (await reportBody(app, spk, sonic)).body, hanaHeaders(app), { MAINNET_DEMO_SONIC: 'on' })).status).toBe(409);
    await setDemo(app.id, true);
    expect((await report(app, (await reportBody(app, spk, sonic)).body, hanaHeaders(app), { MAINNET_DEMO_SONIC: 'on', ENV_NAME: 'production' })).status).toBe(409);
  });

  it('accepts exactly its fields, a demo network and a value within the cap', async () => {
    const ev = { chain: 'evm', network: '8453', kind: 'evm_tx', usdMicros: '8000001' };
    expect(toMainnetDemoEvent(ev)).toEqual({ chain: 'evm', network: '8453', kind: 'evm_tx', usdMicros: 8000001 });
    expect(toMainnetDemoEvent({ ...ev, network: '42161' })).toEqual({ chain: 'evm', network: '42161', kind: 'evm_tx', usdMicros: 8000001 });
    for (const bad of [{ ...ev, network: '146' }, { ...ev, network: '1' }, { ...ev, network: '10' }, { ...ev, network: '56' }, { ...ev, network: '137' }, { ...ev, network: '43114' }, { ...ev, network: '42170' }, { ...ev, network: '421614' }, { ...ev, network: '042161' }, { ...ev, network: '08453' }, { ...ev, usdMicros: '9990001' }, { ...ev, usdMicros: '-1' }, { ...ev, usdMicros: 1 }, { ...ev, kind: 'eip712' }, { ...ev, chain: 'stellar', network: 'testnet', kind: 'stellar_tx' }]) {
      expect(toMainnetDemoEvent(bad), JSON.stringify(bad)).toBeNull();
    }
    const { app, near } = await demoSession();
    const spk = spentSession(near, app.scope);
    const good = (await reportBody(app, spk)).body;
    expect(toMainnetDemoReport(good)).not.toBeNull();
    for (const mutate of [(b: Record<string, unknown>) => (b.rawTx = '0x02'), (b: Record<string, unknown>) => (b.address = '0x1'), (b: Record<string, unknown>) => delete b.walletProof, (b: Record<string, unknown>) => (b.nonce = [1, 2])]) {
      const b = structuredClone(good);
      mutate(b);
      expect(toMainnetDemoReport(b)).toBeNull();
    }
    // With the Sonic switch: 146 in its one decimal form, and nothing else more.
    expect(toMainnetDemoEvent({ ...ev, network: '146' }, true)).toEqual({ chain: 'evm', network: '146', kind: 'evm_tx', usdMicros: 8000001 });
    for (const bad of [{ ...ev, network: '0146' }, { ...ev, network: '14601' }, { ...ev, network: '1' }, { ...ev, network: '146', usdMicros: '9990001' }, { ...ev, network: '146', kind: 'eip712' }]) expect(toMainnetDemoEvent(bad, true), JSON.stringify(bad)).toBeNull();
    expect(MAINNET_DEMO_EVENTS_PER_HOUR).toBe(120);
  });
});

describe('POST /v1/mainnet-demo/events: Solana and Sui mainnet (M3b)', () => {
  /** Ed25519's group order: S + L is the same point's other, non-canonical, encoding. */
  const L = 2n ** 252n + 27742317777372353535851937790883648493n;
  const nonCanonical = (sig: number[], at: number): void => {
    let s = 0n;
    for (let i = 31; i >= 0; i--) s = (s << 8n) | BigInt(sig[at + i]!);
    s += L;
    for (let i = 0; i < 32; i++) sig[at + i] = Number((s >> BigInt(8 * i)) & 0xffn);
  };
  const codeOf = async (res: Response) => [res.status, (await body(res)).code];

  it('records a Solana and a Sui report with chain, mainnet, the canonical address and the value; staff see both', async () => {
    const { app, aud } = await demoApp();
    const near = withCombinedCall(chain({ [aud]: app.scope }));
    // A login first, so the user is in the directory for the staff view (as the staff view test above).
    expect((await call('/v1/login', { headers: hanaHeaders(app, AUTH), body: await loginBody(app.scope, aud, {}, { sub: 'solsui-1' }) })).status).toBe(200);
    const spk = spentSession(near, app.scope, { sub: 'solsui-1' });
    const sol = await reportBody(app, spk, { event: SOLANA_EVENT });
    const sui = await reportBody(app, spk, { event: SUI_EVENT });
    expect(sol.address.length).toBeGreaterThanOrEqual(32);
    expect(sui.address).toMatch(/^0x[0-9a-f]{64}$/u);
    for (const r of [sol, sui]) {
      const res = await report(app, r.body, hanaHeaders(app), BOTH_ON);
      expect([res.status, (await body(res)).recorded]).toEqual([200, true]);
    }
    // The export window's login recorded its own key_exported row (an older window's: no chain).
    const stored = ((await rows(app.id)) as Record<string, unknown>[]).filter((r) => r.kind === 'mainnet_signature');
    expect(stored).toEqual([
      { kind: 'mainnet_signature', app_id: app.id, scope_id: app.scope, user_id: expect.stringMatching(/^hu_/u), chain: 'solana', network: 'mainnet', address: sol.address, usd_micros: 2400000 },
      { kind: 'mainnet_signature', app_id: app.id, scope_id: app.scope, user_id: stored[0]!.user_id, chain: 'sui', network: 'mainnet', address: sui.address, usd_micros: 1250000 },
    ]);
    const got = (await new AdminRpc(createExecutionContext(), env).getUser({ ...hana(), internalId: stored[0]!.user_id as string })) as unknown as { ok: true; user: { events: Record<string, unknown>[] } };
    expect(got.user.events).toEqual([
      { kind: 'mainnet_signature', appId: app.id, chain: 'sui', network: 'mainnet', address: sui.address, usdMicros: 1250000, at: expect.any(Number) },
      { kind: 'mainnet_signature', appId: app.id, chain: 'solana', network: 'mainnet', address: sol.address, usdMicros: 2400000, at: expect.any(Number) },
      expect.objectContaining({ kind: 'key_exported' }),
    ]);
  });

  it('is refused with the chain’s wallet switch off (every checked-in env), each switch opening only its own chain, and with the demo off', async () => {
    expect([env.SOLANA_WALLETS, env.SUI_WALLETS]).toEqual([undefined, undefined]);
    const { app, near } = await demoSession();
    const spk = spentSession(near, app.scope);
    expect(await codeOf(await report(app, (await reportBody(app, spk, { event: SOLANA_EVENT })).body))).toEqual([409, 'mainnet_demo_off']);
    expect(await codeOf(await report(app, (await reportBody(app, spk, { event: SUI_EVENT })).body))).toEqual([409, 'mainnet_demo_off']);
    expect(await codeOf(await report(app, (await reportBody(app, spk, { event: SOLANA_EVENT })).body, hanaHeaders(app), { SUI_WALLETS: 'on' }))).toEqual([409, 'mainnet_demo_off']);
    expect(await codeOf(await report(app, (await reportBody(app, spk, { event: SUI_EVENT })).body, hanaHeaders(app), { SOLANA_WALLETS: 'on' }))).toEqual([409, 'mainnet_demo_off']);
    // A value other than "on" is off.
    expect(await codeOf(await report(app, (await reportBody(app, spk, { event: SOLANA_EVENT })).body, hanaHeaders(app), { SOLANA_WALLETS: 'true' }))).toEqual([409, 'mainnet_demo_off']);
    await setDemo(app.id, false);
    expect(await codeOf(await report(app, (await reportBody(app, spk, { event: SOLANA_EVENT })).body, hanaHeaders(app), BOTH_ON))).toEqual([409, 'mainnet_demo_off']);
    expect(await codeOf(await report(app, (await reportBody(app, spk, { event: SUI_EVENT })).body, hanaHeaders(app), { ...BOTH_ON, ENV_NAME: 'production' }))).toEqual([409, 'mainnet_demo_off']);
    expect(await rows(app.id)).toEqual([]);
  });

  // A page on any SDK may now ask for Solana or Sui mainnet (`network: 'mainnet'`): the API still answers a live app
  // with the demo off, so its vault never signs one, and refuses its report, both wallet switches on.
  it('a live app: GET /v1/app says the demo is off and a Solana or Sui report is refused, both switches on', async () => {
    const app = await seedApp({ key: newKey('pk_live_') });
    const near = chain({ [newAud()]: app.scope });
    await expect(setDemo(app.id, true)).rejects.toThrow(/mainnet_demo is for test apps only/u);
    const got = await call('/v1/app', { headers: appHeaders(app), env: BOTH_ON });
    const answer = await body(got);
    expect([got.status, answer.mainnetDemo], JSON.stringify(answer)).toEqual([200, false]);
    const spk = spentSession(near, app.scope);
    for (const event of [SOLANA_EVENT, SUI_EVENT]) {
      expect(await codeOf(await report(app, (await reportBody(app, spk, { event })).body, hanaHeaders(app), BOTH_ON))).toEqual([409, 'mainnet_demo_off']);
    }
    expect(await rows(app.id)).toEqual([]);
  });

  it('refuses a test network, another chain’s kind, a value one above the cap, an address too long, and a proof of the wrong length', async () => {
    const { app, near } = await demoSession();
    const spk = spentSession(near, app.scope);
    const bad = async (o: Parameters<typeof reportBody>[2]) => codeOf(await report(app, (await reportBody(app, spk, o)).body, hanaHeaders(app), BOTH_ON));
    for (const event of [
      { ...SOLANA_EVENT, network: 'devnet' },
      { ...SOLANA_EVENT, network: 'testnet' },
      { ...SOLANA_EVENT, network: 'Mainnet' },
      { ...SUI_EVENT, network: 'testnet' },
      { ...SUI_EVENT, network: 'devnet' },
      { ...SOLANA_EVENT, kind: 'evm_tx' },
      { ...SOLANA_EVENT, kind: 'sui_tx' },
      { ...SUI_EVENT, kind: 'solana_tx' },
      { ...SUI_EVENT, kind: 'stellar_tx' },
      { ...SOLANA_EVENT, usdMicros: '9990001' },
      { ...SUI_EVENT, usdMicros: '9990001' },
    ]) expect(await bad({ event }), JSON.stringify(event)).toEqual([400, 'bad_request']);
    // The cap itself is within it.
    expect((await bad({ event: { ...SUI_EVENT, usdMicros: '9990000' } }))[0]).toBe(200);
    // A Solana proof 65 bytes long (an EVM proof's length) or 63; a Sui proof one byte short or long, or of 64 bytes.
    for (const [event, len] of [[SOLANA_EVENT, 65], [SOLANA_EVENT, 63], [SUI_EVENT, SUI_PROOF_BYTES - 1], [SUI_EVENT, SUI_PROOF_BYTES + 1], [SUI_EVENT, 64]] as const) {
      const fit = (p: { signature: number[] }) => (p.signature = len > p.signature.length ? [...p.signature, ...Array<number>(len - p.signature.length).fill(0)] : p.signature.slice(0, len));
      expect(await bad({ event, mutateProof: fit }), `${event.chain} ${len}`).toEqual([400, 'bad_request']);
    }
    // A 67-character address (one past a Sui address) never reaches the proof check.
    expect(await bad({ event: SUI_EVENT, mutateProof: (p) => (p.address = `${p.address}0`) })).toEqual([400, 'bad_request']);
    expect((await rows(app.id)).length).toBe(1);
  });

  it('refuses a proof that is not the address’s own: another key’s public key in a Sui proof, a wrong flag byte, a non-canonical signature', async () => {
    const { app, near } = await demoSession();
    const spk = spentSession(near, app.scope);
    const ctx = { signer: env.SIGNER_ACCOUNT, appId: app.id, sessionPublicKey: Uint8Array.from(spk) };
    const bad = async (event: Record<string, string>, mutateProof: (p: { address: string; signature: number[] }) => void) =>
      codeOf(await report(app, (await reportBody(app, spk, { event, mutateProof })).body, hanaHeaders(app), BOTH_ON));
    // Sui: the signature and the address stay, the key appended is another's (its address is not the reported one).
    const other = ed25519.getPublicKey(ed25519.utils.randomPrivateKey());
    expect(await bad(SUI_EVENT, (p) => p.signature.splice(65, 32, ...other))).toEqual([400, 'bad_wallet_proof']);
    // Sui: another key's whole proof (its own valid signature and key) for the reported address.
    expect(await bad(SUI_EVENT, (p) => (p.signature = ed25519Proof('sui', ctx).signature))).toEqual([400, 'bad_wallet_proof']);
    // Sui: a flag byte other than Ed25519's (0x01 is secp256k1, 0x02 secp256r1).
    for (const flag of [1, 2, 5]) expect(await bad(SUI_EVENT, (p) => (p.signature[0] = flag)), `flag ${flag}`).toEqual([400, 'bad_wallet_proof']);
    // Non-canonical S (S + L): a lax verifier takes it, strict RFC 8032 (zip215: false) does not.
    expect(await bad(SOLANA_EVENT, (p) => nonCanonical(p.signature, 32))).toEqual([400, 'bad_wallet_proof']);
    expect(await bad(SUI_EVENT, (p) => nonCanonical(p.signature, 33))).toEqual([400, 'bad_wallet_proof']);
    // A Solana address in another spelling is not its canonical form (a lowercase base58 is another address, or none).
    expect(await bad(SOLANA_EVENT, (p) => (p.address = p.address.toLowerCase()))).toEqual([400, 'bad_wallet_proof']);
    // A Sui address in upper case is not canonical.
    expect(await bad(SUI_EVENT, (p) => (p.address = `0x${p.address.slice(2).toUpperCase()}`))).toEqual([400, 'bad_wallet_proof']);
    expect(await rows(app.id)).toEqual([]);
    // The unmutated proofs verify (so each refusal above is the mutation's).
    for (const chain of ['solana', 'sui'] as const satisfies readonly ProofChain[]) {
      const p = ed25519Proof(chain, ctx);
      expect(verifyWalletProof(ctx, chain, { address: p.address, signature: Uint8Array.from(p.signature) })).toBe(p.address);
    }
  });

  it('refuses a proof made for another session key or another app, and a replayed proof', async () => {
    const { app, near } = await demoSession();
    const mine = spentSession(near, app.scope, { sub: 'solsui-attacker' });
    const victim = spentSession(near, app.scope, { sub: 'solsui-victim' });
    const otherApp = await seedApp({ scope: app.scope });
    for (const event of [SOLANA_EVENT, SUI_EVENT]) {
      expect(await codeOf(await report(app, (await reportBody(app, mine, { event, proofSpk: victim })).body, hanaHeaders(app), BOTH_ON))).toEqual([400, 'bad_wallet_proof']);
      expect(await codeOf(await report(app, (await reportBody(app, mine, { event, proofApp: otherApp.id })).body, hanaHeaders(app), BOTH_ON))).toEqual([400, 'bad_wallet_proof']);
      const once = (await reportBody(app, mine, { event })).body;
      expect((await report(app, once, hanaHeaders(app), BOTH_ON)).status).toBe(200);
      expect(await codeOf(await report(app, once, hanaHeaders(app), BOTH_ON))).toEqual([409, 'proof_replayed']);
    }
    expect((await rows(app.id)).map((r) => (r as { chain: string }).chain)).toEqual(['solana', 'sui']);
  });

  it('the largest valid body fits the limit: a Sui report with every byte at 255 and the longest fields', async () => {
    const { app, near } = await demoSession();
    const spk = spentSession(near, app.scope);
    const { body: b } = await reportBody(app, spk, { event: SUI_EVENT });
    expect((await report(app, b, hanaHeaders(app), BOTH_ON)).status).toBe(200);
    const widest = (v: unknown): unknown => (Array.isArray(v) ? v.map(() => 255) : v);
    const largest = {
      ...b,
      sessionPublicKey: widest(b.sessionPublicKey),
      nonce: widest(b.nonce),
      signature: widest(b.signature),
      issuedAtMs: Number.MAX_SAFE_INTEGER,
      usdMicros: '999999999',
      walletProof: { address: `0x${'f'.repeat(64)}`, signature: widest((b.walletProof as { signature: number[] }).signature) },
    };
    const size = new TextEncoder().encode(JSON.stringify(largest)).length;
    expect(size).toBeLessThanOrEqual(MAINNET_DEMO_EVENT_MAX_BODY);
    expect(MAINNET_DEMO_EVENT_MAX_BODY).toBe(2048);
  });

  it('checks each field of a Solana and a Sui event exactly', () => {
    expect(toMainnetDemoEvent(SOLANA_EVENT)).toEqual({ chain: 'solana', network: 'mainnet', kind: 'solana_tx', usdMicros: 2400000 });
    expect(toMainnetDemoEvent(SUI_EVENT)).toEqual({ chain: 'sui', network: 'mainnet', kind: 'sui_tx', usdMicros: 1250000 });
    for (const bad of [{ ...SOLANA_EVENT, network: 'mainnet-beta' }, { ...SOLANA_EVENT, network: '' }, { ...SUI_EVENT, network: 'pubnet' }, { ...SUI_EVENT, kind: 'sui' }, { ...SOLANA_EVENT, chain: 'near', kind: 'near_tx' }, { ...SOLANA_EVENT, chain: 'aptos' }]) {
      expect(toMainnetDemoEvent(bad), JSON.stringify(bad)).toBeNull();
    }
  });

  it('before migration 0061 a Solana or Sui report answers 503 event_unavailable and records nothing; an EVM report still records', async () => {
    const { app, near } = await demoSession();
    const spk = spentSession(near, app.scope);
    const section = (file: string) => {
      const queries = env.TEST_MIGRATIONS.find((m) => m.name === file)!.queries;
      return queries.slice(queries.findIndex((q) => q.includes('CREATE TABLE user_events_new')));
    };
    // The table as every deployed env has it before 0061: 0053's rebuild (no later migration touches it).
    const old = section('0053_sui_wallets.sql');
    expect(old.some((q) => q.includes("chain NOT IN ('near', 'solana', 'sui')"))).toBe(true);
    // The Solana and Sui signatures earlier tests in this file recorded: rows the old table can't hold.
    await env.DB.prepare("DELETE FROM user_events WHERE kind = 'mainnet_signature' AND chain IN ('solana', 'sui')").run();
    await env.DB.batch(old.map((q) => env.DB.prepare(q)));
    try {
      for (const event of [SOLANA_EVENT, SUI_EVENT]) {
        expect(await codeOf(await report(app, (await reportBody(app, spk, { event })).body, hanaHeaders(app), BOTH_ON)), event.chain).toEqual([503, 'event_unavailable']);
      }
      expect((await report(app, (await reportBody(app, spk)).body, hanaHeaders(app), BOTH_ON)).status).toBe(200);
      expect((await rows(app.id)).map((r) => (r as { chain: string }).chain)).toEqual(['evm']);
    } finally {
      // 0061's own statements put the table back as the rest of this file finds it.
      await env.DB.batch(section('0061_solana_sui_mainnet_signatures.sql').map((q) => env.DB.prepare(q)));
    }
    expect((await report(app, (await reportBody(app, spk, { event: SOLANA_EVENT })).body, hanaHeaders(app), BOTH_ON)).status).toBe(200);
    expect((await rows(app.id)).map((r) => (r as { chain: string }).chain)).toEqual(['evm', 'solana']);
  });
});

describe('AdminRpc.setMainnetDemo (D428)', () => {
  const staffRpc = (bindings: Partial<typeof env> = {}) => new AdminRpc(createExecutionContext(), { ...env, ...bindings });
  const version = async (appId: string) => (await env.DB.prepare('SELECT settings_version AS v FROM apps WHERE id = ?1').bind(appId).first<{ v: number }>())!.v;
  const stored = async (appId: string) => (await env.DB.prepare('SELECT mainnet_demo AS m FROM apps WHERE id = ?1').bind(appId).first<{ m: number }>())!.m;

  it('Hana staff turn it on and off at once, each a settings_version bump and an app_changes row; the staff view shows it', async () => {
    const app = await orgApp();
    const v = await version(app.id);
    expect(await staffRpc().setMainnetDemo({ ...hana(), orgId: app.org, appId: app.id, on: true, expectedVersion: v })).toEqual({ ok: true, version: v + 1 });
    expect(await stored(app.id)).toBe(1);
    // Already on: no write.
    expect(await staffRpc().setMainnetDemo({ ...hana(), orgId: app.org, appId: app.id, on: true, expectedVersion: v + 1 })).toEqual({ ok: true, version: v + 1 });
    const detail = (await staffRpc().getApp({ ...hana(), orgId: app.org, appId: app.id })) as { ok: true; app: { settings: Record<string, unknown> } };
    expect(detail.app.settings.mainnetDemo).toBe(true);
    // A partner's view of the same app leaves the switch out.
    const partner = (await consoleRpc().getApp({ ...member(), orgId: app.org, appId: app.id })) as { ok: boolean; app?: { settings: Record<string, unknown> } };
    if (partner.ok) expect(partner.app!.settings).not.toHaveProperty('mainnetDemo');
    expect(await staffRpc().setMainnetDemo({ ...hana(), orgId: app.org, appId: app.id, on: false, expectedVersion: v + 1 })).toEqual({ ok: true, version: v + 2 });
    expect(await stored(app.id)).toBe(0);
    const kinds = await env.DB.prepare("SELECT kind FROM app_changes WHERE app_id = ?1 AND kind LIKE 'mainnet_demo.%' ORDER BY seq").bind(app.id).all<{ kind: string }>();
    expect(kinds.results.map((r) => r.kind)).toEqual(['mainnet_demo.on', 'mainnet_demo.off']);
  });

  it('is refused in a production env, on another network, and for a live app', async () => {
    const app = await orgApp();
    for (const bindings of [{ ENV_NAME: 'testnet' }, { ENV_NAME: 'production' }, { NETWORK: 'mainnet' }]) {
      const r = (await staffRpc(bindings).setMainnetDemo({ ...hana(), orgId: app.org, appId: app.id, on: true, expectedVersion: await version(app.id) })) as { ok: boolean; code?: string };
      expect([r.ok, r.code], JSON.stringify(bindings)).toEqual([false, 'env_mismatch']);
    }
    const live = await orgApp({ live: true });
    const r = (await staffRpc().setMainnetDemo({ ...hana(), orgId: live.org, appId: live.id, on: true, expectedVersion: await version(live.id) })) as { ok: boolean; code?: string };
    expect([r.ok, r.code]).toEqual([false, 'env_mismatch']);
    expect(await stored(app.id)).toBe(0);
    expect(await stored(live.id)).toBe(0);
  });

  it('a partner has no way to set it: ConsoleRpc has no such method, and a member actor is refused by AdminRpc', async () => {
    expect('setMainnetDemo' in consoleRpc()).toBe(false);
    const app = await orgApp();
    const r = (await staffRpc().setMainnetDemo({ ...member(), orgId: app.org, appId: app.id, on: true, expectedVersion: await version(app.id) })) as { ok: boolean };
    expect(r.ok).toBe(false);
    expect(await stored(app.id)).toBe(0);
  });
});

describe('key_exported (D430)', () => {
  it('the export window’s login records the event for the account’s user, with its chain, and no key, token or path', async () => {
    const { app, aud } = await demoApp(false);
    withCombinedCall(chain({ [aud]: app.scope }));
    const res = await call('/v1/login', { headers: hanaHeaders(app, AUTH), body: { ...(await loginBody(app.scope, aud)), exportChain: 'stellar' } });
    expect(res.status).toBe(200);
    const [row, ...more] = (await rows(app.id)) as Record<string, unknown>[];
    expect(more).toEqual([]);
    expect(row).toMatchObject({ kind: 'key_exported', app_id: app.id, scope_id: app.scope, chain: 'stellar', network: null, address: null, usd_micros: null });
    expect(row!.user_id).toMatch(/^hu_[0-9a-hjkmnp-tv-z]{26}$/u);
    const all = JSON.stringify(await env.DB.prepare('SELECT * FROM user_events WHERE app_id = ?1').bind(app.id).all());
    expect(all).not.toMatch(/eyJ|#google#|bls12381/u);
  });

  it('staff see the export and the user’s demo signatures on the user’s detail and in a Support ID lookup', async () => {
    const { app, aud } = await demoApp();
    const near = withCombinedCall(chain({ [aud]: app.scope }));
    const login = await call('/v1/login', { headers: hanaHeaders(app, AUTH), body: { ...(await loginBody(app.scope, aud, {}, { sub: 'staff-view-1' })), exportChain: 'evm' } });
    expect(login.status).toBe(200);
    const supportId = (await body(login)).supportId as string;
    const internalId = ((await rows(app.id)) as { user_id: string }[])[0]!.user_id;
    // A demo signature from this user's session (the same account root), and one from another user's.
    const { body: mineBody, address } = await reportBody(app, spentSession(near, app.scope, { sub: 'staff-view-1' }));
    expect((await report(app, mineBody)).status).toBe(200);
    expect((await report(app, (await reportBody(app, spentSession(near, app.scope, { sub: 'someone-else' }))).body)).status).toBe(200);
    const staff = new AdminRpc(createExecutionContext(), env);
    const got = (await staff.getUser({ ...hana(), internalId })) as unknown as { ok: true; user: { events: Record<string, unknown>[] } };
    expect(got.user.events).toEqual([
      { kind: 'mainnet_signature', appId: app.id, chain: 'evm', network: '8453', address, usdMicros: 8000001, at: expect.any(Number) },
      { kind: 'key_exported', appId: app.id, chain: 'evm', network: null, address: null, usdMicros: null, at: expect.any(Number) },
    ]);
    const lookup = (await staff.supportLookup({ ...hana(), query: supportId })) as { ok: true; matches: { user: { events: unknown[] } }[] };
    expect(lookup.matches[0]!.user.events).toHaveLength(2);
  });

  it('a flood of signature rows never pushes a key export out of the staff view (each kind capped on its own)', async () => {
    const { app, aud } = await demoApp();
    withCombinedCall(chain({ [aud]: app.scope }));
    expect((await call('/v1/login', { headers: hanaHeaders(app, AUTH), body: { ...(await loginBody(app.scope, aud, {}, { sub: 'flooded-1' })), exportChain: 'stellar' } })).status).toBe(200);
    const internalId = ((await rows(app.id)) as { user_id: string }[])[0]!.user_id;
    const now = Date.now();
    const insert = env.DB.prepare(
      "INSERT INTO user_events (kind, app_id, scope_id, user_id, chain, network, address, usd_micros, request_id, at) VALUES ('mainnet_signature', ?1, ?2, ?3, 'evm', '8453', ?4, 1, ?5, ?6)",
    );
    await env.DB.batch(Array.from({ length: 60 }, (_, i) => insert.bind(app.id, app.scope, internalId, EVM, `rq_flood_${uid()}_${i}`, now + 1000 + i)));
    const got = (await new AdminRpc(createExecutionContext(), env).getUser({ ...hana(), internalId })) as unknown as { ok: true; user: { events: { kind: string }[] } };
    const kinds = got.user.events.map((e) => e.kind);
    expect(kinds.filter((k) => k === 'mainnet_signature')).toHaveLength(STAFF_USER_EVENTS_MAX);
    expect(kinds.filter((k) => k === 'key_exported')).toHaveLength(1);
  });

  it('after the retention purge (24 months, readiness 7.17) the user’s detail and the Support ID lookup show what is left, or nothing', async () => {
    const { app, aud } = await demoApp();
    withCombinedCall(chain({ [aud]: app.scope }));
    const login = await call('/v1/login', { headers: hanaHeaders(app, AUTH), body: { ...(await loginBody(app.scope, aud, {}, { sub: 'purged-1' })), exportChain: 'stellar' } });
    expect(login.status).toBe(200);
    const supportId = (await body(login)).supportId as string;
    const internalId = ((await rows(app.id)) as { user_id: string }[])[0]!.user_id;
    // An export and a demo signature from 25 months ago, besides today's export.
    const old = Date.now() - 25 * 30.44 * 86_400_000;
    const insert = env.DB.prepare('INSERT INTO user_events (kind, app_id, scope_id, user_id, chain, network, address, usd_micros, request_id, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)');
    await env.DB.batch([
      insert.bind('key_exported', app.id, app.scope, internalId, 'evm', null, null, null, `rq_old_${uid()}`, old),
      insert.bind('mainnet_signature', app.id, app.scope, internalId, 'evm', '8453', EVM, 1, `rq_old_${uid()}`, old + 1),
    ]);
    const staff = new AdminRpc(createExecutionContext(), env);
    const view = async () => ((await staff.getUser({ ...hana(), internalId })) as unknown as { ok: true; user: { events: { kind: string; at: number }[] } }).user.events;
    expect(await view()).toHaveLength(3);
    expect(await staff.purgeUserEvents({ ...system(), before: Date.now(), deletedBefore: Date.now(), limit: 500 })).toMatchObject({ ok: true, expired: 2 });
    expect(await view()).toEqual([expect.objectContaining({ kind: 'key_exported', chain: 'stellar' })]);
    const lookup = (await staff.supportLookup({ ...hana(), query: supportId })) as { ok: true; matches: { user: { internalId: string; events: unknown[] } }[] };
    expect(lookup.matches.map((m) => [m.user.internalId, m.user.events.length])).toEqual([[internalId, 1]]);
    // Every row gone: the user and the lookup still answer, with no events.
    await env.DB.prepare('DELETE FROM user_events WHERE user_id = ?1').bind(internalId).run();
    expect(await view()).toEqual([]);
    const after = (await staff.supportLookup({ ...hana(), query: supportId })) as { ok: true; matches: { user: { events: unknown[] } }[] };
    expect(after.matches.map((m) => m.user.events)).toEqual([[]]);
  });

  it('a plain login records nothing, and only the export window may label its login', async () => {
    const { app, aud } = await demoApp(false);
    withCombinedCall(chain({ [aud]: app.scope }));
    expect((await call('/v1/login', { headers: hanaHeaders(app), body: await loginBody(app.scope, aud) })).status).toBe(200);
    const labelled = await call('/v1/login', { headers: hanaHeaders(app), body: { ...(await loginBody(app.scope, aud)), exportChain: 'evm' } });
    expect([labelled.status, (await body(labelled)).code]).toEqual([400, 'bad_request']);
    const wrong = await call('/v1/login', { headers: hanaHeaders(app, AUTH), body: { ...(await loginBody(app.scope, aud)), exportChain: 'btc' } });
    expect(wrong.status).toBe(400);
    expect(await rows(app.id)).toEqual([]);
  });

  it('a NEAR export is labelled near (D755), and staff see it so', async () => {
    const { app, aud } = await demoApp(false);
    withCombinedCall(chain({ [aud]: app.scope }));
    const res = await call('/v1/login', { headers: hanaHeaders(app, AUTH), body: { ...(await loginBody(app.scope, aud, {}, { sub: 'near-export-1' })), exportChain: 'near' } });
    expect(res.status).toBe(200);
    const [row] = (await rows(app.id)) as { chain: string; user_id: string }[];
    expect(row).toMatchObject({ kind: 'key_exported', chain: 'near', network: null, address: null });
    const got = (await new AdminRpc(createExecutionContext(), env).getUser({ ...hana(), internalId: row!.user_id })) as unknown as { ok: true; user: { events: Record<string, unknown>[] } };
    expect(got.user.events).toEqual([expect.objectContaining({ kind: 'key_exported', chain: 'near' })]);
  });

  it('with the Solana switch off (every checked-in env), exportChain solana is refused (400) and nothing is recorded', async () => {
    expect(env.SOLANA_WALLETS).toBeUndefined();
    const { app, aud } = await demoApp(false);
    withCombinedCall(chain({ [aud]: app.scope }));
    const res = await call('/v1/login', { headers: hanaHeaders(app, AUTH), body: { ...(await loginBody(app.scope, aud, {}, { sub: 'solana-export-off' })), exportChain: 'solana' } });
    expect([res.status, ((await res.json()) as { code: string }).code]).toEqual([400, 'bad_request']);
    expect(await rows(app.id)).toEqual([]);
  });

  it('a Solana export is labelled solana (D1099), and staff see it so', async () => {
    const { app, aud } = await demoApp(false);
    withCombinedCall(chain({ [aud]: app.scope }));
    const res = await call('/v1/login', { headers: hanaHeaders(app, AUTH), body: { ...(await loginBody(app.scope, aud, {}, { sub: 'solana-export-1' })), exportChain: 'solana' }, env: { SOLANA_WALLETS: 'on' } });
    expect(res.status).toBe(200);
    const [row] = (await rows(app.id)) as { chain: string; user_id: string }[];
    expect(row).toMatchObject({ kind: 'key_exported', chain: 'solana', network: null, address: null });
    const got = (await new AdminRpc(createExecutionContext(), env).getUser({ ...hana(), internalId: row!.user_id })) as unknown as { ok: true; user: { events: Record<string, unknown>[] } };
    expect(got.user.events).toEqual([expect.objectContaining({ kind: 'key_exported', chain: 'solana' })]);
  });

  it('before migration 0052 a Solana export is still recorded, with no chain (key_export_chain_dropped), rather than not at all', async () => {
    const { app, aud } = await demoApp(false);
    withCombinedCall(chain({ [aud]: app.scope }));
    const logs = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const real = env.DB;
    // The table's CHECK before 0052: a row naming solana is refused.
    const before = new Proxy(real, {
      get(target, prop) {
        if (prop !== 'prepare') return bindingMember(target, prop);
        return (sql: string) => {
          const stmt = target.prepare(sql);
          if (!sql.includes('INSERT INTO user_events')) return stmt;
          return new Proxy(stmt, {
            get(t, p) {
              if (p !== 'bind') return bindingMember(t, p);
              return (...args: unknown[]) => (args[3] === 'solana' ? { run: () => Promise.reject(new Error('D1_ERROR: CHECK constraint failed')) } : t.bind(...args));
            },
          });
        };
      },
    });
    const res = await call('/v1/login', { headers: hanaHeaders(app, AUTH), body: { ...(await loginBody(app.scope, aud, {}, { sub: 'solana-export-2' })), exportChain: 'solana' }, env: { DB: before, SOLANA_WALLETS: 'on' } });
    expect(res.status).toBe(200);
    await vi.waitFor(async () => expect(await rows(app.id)).toMatchObject([{ kind: 'key_exported', chain: null }]));
    expect(logs.mock.calls.map((c) => String(c[0])).some((l) => l.includes('key_export_chain_dropped') && l.includes('solana_chain_unsupported'))).toBe(true);
  });

  it('with the Sui switch off (every checked-in env), exportChain sui is refused (400) and nothing is recorded; the Solana switch doesn’t open it', async () => {
    expect(env.SUI_WALLETS).toBeUndefined();
    const { app, aud } = await demoApp(false);
    withCombinedCall(chain({ [aud]: app.scope }));
    const res = await call('/v1/login', { headers: hanaHeaders(app, AUTH), body: { ...(await loginBody(app.scope, aud, {}, { sub: 'sui-export-off' })), exportChain: 'sui' }, env: { SOLANA_WALLETS: 'on' } });
    expect([res.status, ((await res.json()) as { code: string }).code]).toEqual([400, 'bad_request']);
    expect(await rows(app.id)).toEqual([]);
  });

  it('a Sui export is labelled sui, and staff see it so', async () => {
    const { app, aud } = await demoApp(false);
    withCombinedCall(chain({ [aud]: app.scope }));
    const res = await call('/v1/login', { headers: hanaHeaders(app, AUTH), body: { ...(await loginBody(app.scope, aud, {}, { sub: 'sui-export-1' })), exportChain: 'sui' }, env: { SUI_WALLETS: 'on' } });
    expect(res.status).toBe(200);
    const [row] = (await rows(app.id)) as { chain: string; user_id: string }[];
    expect(row).toMatchObject({ kind: 'key_exported', chain: 'sui', network: null, address: null });
  });

  it('before migration 0053 a Sui export is still recorded, with no chain (key_export_chain_dropped), rather than not at all', async () => {
    const { app, aud } = await demoApp(false);
    withCombinedCall(chain({ [aud]: app.scope }));
    const logs = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const real = env.DB;
    const before = new Proxy(real, {
      get(target, prop) {
        if (prop !== 'prepare') return bindingMember(target, prop);
        return (sql: string) => {
          const stmt = target.prepare(sql);
          if (!sql.includes('INSERT INTO user_events')) return stmt;
          return new Proxy(stmt, {
            get(t, p) {
              if (p !== 'bind') return bindingMember(t, p);
              return (...args: unknown[]) => (args[3] === 'sui' ? { run: () => Promise.reject(new Error('D1_ERROR: CHECK constraint failed')) } : t.bind(...args));
            },
          });
        };
      },
    });
    const res = await call('/v1/login', { headers: hanaHeaders(app, AUTH), body: { ...(await loginBody(app.scope, aud, {}, { sub: 'sui-export-2' })), exportChain: 'sui' }, env: { DB: before, SUI_WALLETS: 'on' } });
    expect(res.status).toBe(200);
    await vi.waitFor(async () => expect(await rows(app.id)).toMatchObject([{ kind: 'key_exported', chain: null }]));
    expect(logs.mock.calls.map((c) => String(c[0])).some((l) => l.includes('key_export_chain_dropped') && l.includes('sui_chain_unsupported'))).toBe(true);
  });

  const insertSignature = (app: { id: string; scope: string }, chain: string, address: string) =>
    env.DB.prepare("INSERT INTO user_events (kind, app_id, scope_id, user_id, chain, network, address, usd_micros, request_id, at) VALUES ('mainnet_signature', ?1, ?2, ?3, ?4, 'mainnet', ?5, 1, 'r', 1)")
      .bind(app.id, app.scope, `hu_${'a'.repeat(26)}`, chain, address)
      .run();

  it('the database takes a Sui mainnet demo signature of exactly 66 characters (migration 0061), and no other length', async () => {
    const { app } = await demoApp(false);
    await expect(insertSignature(app, 'sui', `0x${'5e'.repeat(32)}`)).resolves.toBeTruthy();
    for (const address of [`0x${'5e'.repeat(32)}`.slice(0, 65), `0x${'5e'.repeat(32)}0`, EVM]) await expect(insertSignature(app, 'sui', address), address).rejects.toThrow(/CHECK/u);
  });

  it('the database takes a Solana mainnet demo signature of 32 to 44 characters (migration 0061), and no other length', async () => {
    const { app } = await demoApp(false);
    for (const address of ['1'.repeat(32), '6iEafX7KU6j48kRGchA5AqvbFNHstqHfniMLCFnbkCFa']) await expect(insertSignature(app, 'solana', address), address).resolves.toBeTruthy();
    for (const address of ['1'.repeat(31), 'x'.repeat(45)]) await expect(insertSignature(app, 'solana', address), address).rejects.toThrow(/CHECK/u);
  });

  it('the database refuses near on a mainnet demo signature (D726: the demo never signs on NEAR)', async () => {
    const { app } = await demoApp(false);
    await expect(insertSignature(app, 'near', 'ab'.repeat(32))).rejects.toThrow(/CHECK/u);
    await expect(insertSignature(app, 'near', EVM)).rejects.toThrow(/CHECK/u);
  });

  it('an older export window without the label still records the event, with no chain', async () => {
    const { app, aud } = await demoApp(false);
    withCombinedCall(chain({ [aud]: app.scope }));
    expect((await call('/v1/login', { headers: hanaHeaders(app, AUTH), body: await loginBody(app.scope, aud) })).status).toBe(200);
    expect(await rows(app.id)).toMatchObject([{ kind: 'key_exported', chain: null }]);
  });
});
