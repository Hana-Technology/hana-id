// The wallet directory (D310, D312–D315, D346): POST /v1/wallets/record (the vault's signed report, with the session
// signature over the whole request), the identities kept current after /v1/login and the link relays, and the
// AdminRpc / ConsoleRpc reads with their three ids. Migration 0011's tables.
import { internalIdOf, uid as uidOf, supportIdOf } from '@hana-id/console-core';
import { chainAddress, deriveAddresses, deriveWalletAddresses as walletAddresses, withChainKey } from '@hana-id/core/derivation';
import { identitySub } from '@hana-id/core/identity';
import { type WalletRecordChain, signWalletRecord, walletRecordSessionMessage, walletRecordStatement } from '@hana-id/core/wallet-record';
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fromHex } from '../src/bytes.ts';
import { nearAccountUser } from '../src/directory/near.ts';
import { syncAccount, syncAfterLogin } from '../src/directory/sync.ts';
import { linkChangeNonce, linkAccountNonce, linkNewNonce } from '../src/session-crypto.ts';
import { sessionStanding } from '../src/session-standing.ts';
import { emailAud, emailEnv, emailToken, ikSync, setLoginMethods, withEmail } from './email-helpers.ts';
import { bindingMember, bytes, call, chain, google, newSessionKey, seedApp, sessionKeyPair, uid } from './helpers.ts';
import { hanaHeaders, loginBody, withCombinedCall } from './login-helpers.ts';
import { adminRpc, consoleRpc, member, newOrg, orgApp, rid } from './rpc-helpers.ts';
import { mint, verifyToken } from './identity-helpers.ts';
import { HOUR, VAULT, createShare, pathFor, spentSession, vaultHeaders, vaultSetup } from './vault-helpers.ts';

afterEach(() => vi.restoreAllMocks());

/** The wallet's record addresses, Solana's and Sui's included. */
const deriveWalletAddresses = (prk: Uint8Array) => ({ ...walletAddresses(prk), solana: chainAddress(prk, 'solana'), sui: chainAddress(prk, 'sui') });

const G_SUB = '1234567890';
const body = async (res: Response): Promise<Record<string, unknown>> => (await res.json()) as Record<string, unknown>;
const randomPrk = (): Uint8Array => crypto.getRandomValues(new Uint8Array(32));

interface RecordOpts {
  prk?: Uint8Array;
  path?: string;
  /** Sign the records for this path / env / app / session key instead (the body still says `path`). */
  signPath?: string;
  signEnv?: string;
  signApp?: string;
  signSpk?: number[];
  issuedAtMs?: number;
  /** Swap one chain's address for another wallet's, keeping the signature. */
  otherAddress?: WalletRecordChain;
  /**
   * Who makes the session signature: the body's own session key (default), another test session key, or nobody
   * (`null`: the field left out). Signed over what the records were signed for.
   */
  sessionSigner?: number[] | null;
  /** Applied after every signature is made (a tampered body). */
  mutate?: (b: Record<string, unknown>) => void;
  /** Add the NEAR record (D755): signed by the NEAR key, the session signature over the v2 proofs hash. */
  near?: boolean;
  /** With `near`: the session signature over Stellar and EVM only (the v1 hash), as an older body's. */
  nearUnsigned?: boolean;
  /** Add the Solana record too (with `near`): signed by the Solana key, the session signature over the v3 proofs hash. */
  solana?: boolean;
  /** With `solana`: the session signature over the three chains before it (the v2 hash). */
  solanaUnsigned?: boolean;
  /** Add the Sui record too (with `near`): signed by the Sui key, the session signature over the v4 proofs hash. */
  sui?: boolean;
  /** With `sui`: the session signature over the chains before it. */
  suiUnsigned?: boolean;
}

/** A POST /v1/wallets/record body as the vault makes it: each address signed by its own key, the whole by the session key. */
function recordBody(app: { id: string; scope: string }, spk: number[], o: RecordOpts = {}): Record<string, unknown> {
  const prk = o.prk ?? randomPrk();
  const addresses = deriveWalletAddresses(prk);
  const path = o.path ?? pathFor(app.scope);
  const issuedAtMs = o.issuedAtMs ?? Date.now();
  const ctx = { env: o.signEnv ?? env.ENV_NAME, signer: env.SIGNER_ACCOUNT, appId: o.signApp ?? app.id, scopeId: app.scope, path: o.signPath ?? path, sessionPublicKey: Uint8Array.from(o.signSpk ?? spk), issuedAtMs };
  const wallets: Record<WalletRecordChain, { address: string; signature: number[] }> = {} as never;
  const chains: WalletRecordChain[] = ['stellar', 'evm', ...(o.near || o.solana || o.sui ? (['near'] as const) : []), ...(o.solana ? (['solana'] as const) : []), ...(o.sui ? (['sui'] as const) : [])];
  for (const c of chains) {
    wallets[c] = { address: addresses[c], signature: [...withChainKey(prk, c, 0, (k) => signWalletRecord(c, k, walletRecordStatement(ctx, c, addresses[c])))] };
  }
  if (o.otherAddress) wallets[o.otherAddress].address = deriveWalletAddresses(randomPrk())[o.otherAddress];
  const b: Record<string, unknown> = { sessionPublicKey: spk, issuedAtMs, path, wallets };
  const signer = o.sessionSigner === undefined ? spk : o.sessionSigner;
  if (signer !== null) {
    const nearProof = o.near && !o.nearUnsigned ? { near: { address: wallets.near.address, signature: Uint8Array.from(wallets.near.signature) } } : {};
    const solanaProof = o.solana && !o.solanaUnsigned && !o.nearUnsigned ? { solana: { address: wallets.solana.address, signature: Uint8Array.from(wallets.solana.signature) } } : {};
    const suiProof = o.sui && !o.suiUnsigned && !o.nearUnsigned ? { sui: { address: wallets.sui.address, signature: Uint8Array.from(wallets.sui.signature) } } : {};
    const proofs = { stellar: { address: wallets.stellar.address, signature: Uint8Array.from(wallets.stellar.signature) }, evm: { address: wallets.evm.address, signature: Uint8Array.from(wallets.evm.signature) }, ...nearProof, ...solanaProof, ...suiProof };
    b.sessionSignature = [...sessionKeyPair(signer).sign(walletRecordSessionMessage(ctx, proofs)).signature];
  }
  o.mutate?.(b);
  return b;
}

const record = (app: { id: string; key: string; scope: string }, spk: number[], o: RecordOpts & { headers?: Record<string, string>; env?: Partial<typeof env> } = {}) =>
  call('/v1/wallets/record', { headers: o.headers ?? vaultHeaders(app), body: recordBody(app, spk, o), env: o.env });

const b64Key = (v: string | undefined): Uint8Array => Uint8Array.from(atob(v!), (c) => c.charCodeAt(0));

/** The internal id (`hu_…`, end_users.user_id and the other tables' join column) of an account root. */
async function expectedInternalId(scope: string, provider: string, sub: string): Promise<string> {
  return internalIdOf(await uidOf(b64Key(env.USER_ID_KEY), { scopeId: scope, provider, sub }));
}

/** The User ID (`u1_…`): exactly the identity token's `sub` for that root (core identitySub, IDENTITY_SUB_KEY). */
const expectedUserId = (scope: string, provider: string, sub: string): string => identitySub(b64Key(env.IDENTITY_SUB_KEY), scope, { provider, sub });

const users = (scope: string) => env.DB.prepare('SELECT * FROM end_users WHERE scope_id = ?1').bind(scope).all<Record<string, unknown>>().then((r) => r.results);
const wallets = (userId: string) => env.DB.prepare('SELECT chain, address, key_index, first_seen_at, last_used_at FROM end_user_wallets WHERE user_id = ?1 ORDER BY chain DESC').bind(userId).all<Record<string, unknown>>().then((r) => r.results);
const identities = (scope: string) =>
  env.DB.prepare('SELECT identity_key, user_id, provider, sub, role, status, effective_at FROM end_user_identities WHERE scope_id = ?1 ORDER BY role DESC, provider').bind(scope).all<Record<string, unknown>>().then((r) => r.results);

async function recorded(o: { sub?: string } = {}) {
  const near = chain();
  const app = await seedApp();
  const spk = spentSession(near, app.scope, o.sub ? { sub: o.sub } : {});
  return { near, app, spk };
}

describe('POST /v1/wallets/record', () => {
  it('stores the user (its three ids), both wallets and the root identity, for the vault only', async () => {
    const { app, spk } = await recorded();
    const prk = randomPrk();
    const res = await record(app, spk, { prk });
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBe(VAULT);
    const b = await body(res);
    expect(Object.keys(b).sort()).toEqual(['recorded', 'requestId']);
    const userId = await expectedInternalId(app.scope, 'google', G_SUB);
    const tokenSub = expectedUserId(app.scope, 'google', G_SUB);
    const [u] = await users(app.scope);
    // The internal id is the ledger's uid; the User ID is the identity token's `sub`; the Support ID is its short form.
    expect(u).toMatchObject({ user_id: userId, token_sub: tokenSub, support_code: supportIdOf(tokenSub).replace(/HANA-|-/gu, '') });
    expect(tokenSub).toMatch(/^u1_[A-Za-z0-9_-]{22}$/u);
    const a = deriveAddresses(prk);
    expect((await wallets(userId)).map((w) => [w.chain, w.address, w.key_index])).toEqual([
      ['stellar', a.stellar, 0],
      ['evm', a.evm, 0],
    ]);
    expect(await identities(app.scope)).toEqual([expect.objectContaining({ user_id: userId, provider: 'google', sub: G_SUB, role: 'root', status: 'active', identity_key: ikSync(app.scope, 'google', G_SUB) })]);
  });

  it('D1047: a session on a passkey’s own path records as any other: the user, both wallets and the passkey as the root identity, its `sub` in clear', async () => {
    // The vault sends this record after every sign-in, whichever sign-in opened the session (the passkey itself or a
    // backup): the route reads the root from the session's path and knows no kind of sign-in. So a wallet made with a
    // passkey has its directory rows from the vault's record, though the passkey's own POST /v1/login writes none.
    const near = chain();
    const app = await seedApp();
    const pk = 'ab'.repeat(32);
    const path = `${app.scope}#passkey#${pk}#0`;
    const spk = newSessionKey();
    near.sessions.set(JSON.stringify(spk), { path, scope_id: app.scope, expires_at_ms: Date.now() + 12 * HOUR, max_uses: 1, used: 1 });
    const prk = randomPrk();
    const res = await record(app, spk, { prk, path });
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
    expect(Object.keys(await body(res)).sort()).toEqual(['recorded', 'requestId']);
    const userId = await expectedInternalId(app.scope, 'passkey', pk);
    const tokenSub = expectedUserId(app.scope, 'passkey', pk);
    expect(await users(app.scope)).toEqual([expect.objectContaining({ user_id: userId, token_sub: tokenSub })]);
    const a = deriveAddresses(prk);
    expect((await wallets(userId)).map((w) => [w.chain, w.address, w.key_index])).toEqual([
      ['stellar', a.stellar, 0],
      ['evm', a.evm, 0],
    ]);
    expect(await identities(app.scope)).toEqual([expect.objectContaining({ user_id: userId, provider: 'passkey', sub: pk, role: 'root', status: 'active', identity_key: ikSync(app.scope, 'passkey', pk) })]);
  });

  it('is idempotent and ordered: a replay changes nothing, an older record never moves last-used back', async () => {
    const { app, spk } = await recorded();
    const prk = randomPrk();
    const now = Date.now();
    expect((await record(app, spk, { prk, issuedAtMs: now })).status).toBe(200);
    expect((await record(app, spk, { prk, issuedAtMs: now })).status).toBe(200);
    expect((await record(app, spk, { prk, issuedAtMs: now - 60_000 })).status).toBe(200);
    expect((await record(app, spk, { prk, issuedAtMs: now - 30_000 })).status).toBe(200);
    const userId = await expectedInternalId(app.scope, 'google', G_SUB);
    const rows = await wallets(userId);
    expect(rows).toHaveLength(2);
    for (const w of rows) expect([w.first_seen_at, w.last_used_at]).toEqual([now - 60_000, now]);
    const [u] = await users(app.scope);
    expect([u!.created_at, u!.last_seen_at]).toEqual([now - 60_000, now]);
  });

  it('refuses a forged or mismatched record, writing nothing', async () => {
    const { app, spk } = await recorded();
    const cases: [string, RecordOpts][] = [
      ['another wallet’s address', { otherAddress: 'evm' }],
      ['another wallet’s Stellar address', { otherAddress: 'stellar' }],
      ['signed for another app', { signApp: 'app_Other' }],
      ['signed for another env', { signEnv: 'sandbox-dev' }],
      ['signed for another session', { signSpk: newSessionKey() }],
      ['signed for another path', { signPath: `${app.scope}#google#999#0` }],
      ['a flipped signature', { mutate: (b) => ((b.wallets as { stellar: { signature: number[] } }).stellar.signature[3]! ^= 1) }],
    ];
    for (const [what, o] of cases) {
      const res = await record(app, spk, o);
      expect([res.status, (await body(res)).code], what).toEqual([400, 'bad_wallet_record']);
    }
    expect(await users(app.scope)).toEqual([]);
  });

  it('refuses a record without the session’s own signature over it: someone else’s wallet can’t be listed as the user’s', async () => {
    const { app, spk } = await recorded();
    // The attack (security review): a genuine record by the attacker's own wallet key, naming the victim's live
    // session key (public on chain) and path, with no session signature, or with one by another session key.
    const attackerPrk = randomPrk();
    const attacker = newSessionKey();
    const forged: [string, RecordOpts, number, string][] = [
      ['no session signature', { prk: attackerPrk, sessionSigner: null }, 400, 'bad_request'],
      ['another key’s session signature', { prk: attackerPrk, sessionSigner: attacker }, 401, 'invalid_signature'],
      ['a zero signature', { prk: attackerPrk, mutate: (b) => (b.sessionSignature = new Array(64).fill(0)) }, 401, 'invalid_signature'],
      ['a short signature', { prk: attackerPrk, mutate: (b) => (b.sessionSignature = new Array(63).fill(1)) }, 400, 'bad_request'],
    ];
    for (const [what, o, status, code] of forged) {
      const res = await record(app, spk, o);
      expect([res.status, (await body(res)).code], what).toEqual([status, code]);
    }
    // A genuine vault body, changed after signing: refused by whichever signature covers the change first.
    const tampered: [string, (b: Record<string, unknown>) => void, number, string][] = [
      ['issuedAtMs', (b) => (b.issuedAtMs = (b.issuedAtMs as number) - 1), 400, 'bad_wallet_record'],
      ['path', (b) => (b.path = `${app.scope}#google#999#0`), 400, 'bad_wallet_record'],
      ['the session signature', (b) => ((b.sessionSignature as number[])[7]! ^= 1), 401, 'invalid_signature'],
    ];
    for (const [what, mutate, status, code] of tampered) {
      const res = await record(app, spk, { mutate });
      expect([res.status, (await body(res)).code], what).toEqual([status, code]);
    }
    // A swapped address (with its own valid record) under the vault's session signature: the session signature fails.
    const issuedAtMs = Date.now();
    const swapped = recordBody(app, spk, { issuedAtMs });
    const genuine = recordBody(app, spk, { issuedAtMs });
    (genuine.wallets as Record<string, unknown>).evm = (swapped.wallets as Record<string, unknown>).evm;
    const swap = await call('/v1/wallets/record', { headers: vaultHeaders(app), body: genuine });
    expect([swap.status, (await body(swap)).code]).toEqual([401, 'invalid_signature']);
    expect(await users(app.scope)).toEqual([]);
    // The vault's own record (both signatures genuine) is taken.
    expect((await record(app, spk)).status).toBe(200);
  });

  it('refuses a replay of a genuine record outside the ±5 min window', async () => {
    const { app, spk } = await recorded();
    const issuedAtMs = Date.now();
    const genuine = recordBody(app, spk, { issuedAtMs });
    expect((await call('/v1/wallets/record', { headers: vaultHeaders(app), body: genuine })).status).toBe(200);
    vi.spyOn(Date, 'now').mockReturnValue(issuedAtMs + 5 * 60_000 + 1);
    const replay = await call('/v1/wallets/record', { headers: vaultHeaders(app), body: genuine });
    expect([replay.status, (await body(replay)).code]).toEqual([400, 'stale_record']);
  });

  it('refuses another session’s path, a dead session and a session of another scope', async () => {
    const { near, app, spk } = await recorded();
    // The records are genuine for the body's path, but the session is on another path.
    const other = `${app.scope}#google#someone-else#0`;
    const mismatch = await record(app, spk, { path: other });
    expect([mismatch.status, (await body(mismatch)).code]).toEqual([403, 'session_mismatch']);
    const dead = await record(app, newSessionKey());
    expect([dead.status, (await body(dead)).code, (await body(await record(app, newSessionKey()))).reason]).toEqual([410, 'session_ended', 'no_session']);
    const elsewhere = await seedApp();
    const spk2 = spentSession(near, elsewhere.scope);
    const scoped = await record(app, spk2, { path: pathFor(app.scope) });
    expect([scoped.status, (await body(scoped)).code]).toEqual([403, 'scope_mismatch']);
    expect(await users(app.scope)).toEqual([]);
  });

  it('refuses a stale or future record, a path outside the scope and a malformed or oversized body', async () => {
    const { app, spk } = await recorded();
    const stale = await record(app, spk, { issuedAtMs: Date.now() - 6 * 60_000 });
    expect([stale.status, (await body(stale)).code]).toEqual([400, 'stale_record']);
    const future = await record(app, spk, { issuedAtMs: Date.now() + 6 * 60_000 });
    expect((await body(future)).code).toBe('stale_record');
    const outside = await record(app, spk, { path: `s999#google#${G_SUB}#0`, signPath: pathFor(app.scope) });
    expect([outside.status, (await body(outside)).code]).toEqual([400, 'bad_request']);
    for (const mutate of [(b: Record<string, unknown>) => (b.extra = 1), (b: Record<string, unknown>) => delete b.path, (b: Record<string, unknown>) => (b.sessionPublicKey = [1, 2])]) {
      const res = await record(app, spk, { mutate });
      expect([res.status, (await body(res)).code]).toEqual([400, 'bad_request']);
    }
    const big = await call('/v1/wallets/record', { headers: vaultHeaders(app), rawBody: JSON.stringify({ pad: 'x'.repeat(5000) }) });
    expect(big.status).toBe(413);
  });

  it('takes only the vault origin with an allowed parent', async () => {
    const { app, spk } = await recorded();
    for (const headers of [vaultHeaders(app, 'https://evil.example'), vaultHeaders(app, undefined, 'https://wallet.example.com'), { origin: VAULT }]) {
      const res = await record(app, spk, { headers });
      expect(res.status).toBeGreaterThanOrEqual(400);
    }
    const preflight = await call('/v1/wallets/record', { method: 'OPTIONS', headers: { origin: 'https://wallet.example.com' } });
    expect(preflight.status).toBe(403);
    expect(await users(app.scope)).toEqual([]);
  });

  it('without USER_ID_KEY or IDENTITY_SUB_KEY answers 503 directory_unavailable and writes nothing', async () => {
    const { app, spk } = await recorded();
    for (const missing of [{ USER_ID_KEY: undefined }, { IDENTITY_SUB_KEY: undefined }, { IDENTITY_SUB_KEY: 'not-a-key' }]) {
      const res = await record(app, spk, { env: missing });
      expect([res.status, (await body(res)).code], JSON.stringify(missing)).toEqual([503, 'directory_unavailable']);
    }
    expect(await users(app.scope)).toEqual([]);
  });

  it('records a linked member’s wallet under its account root (the session path is the root’s)', async () => {
    const { app, spk } = await recorded({ sub: 'root-sub' });
    expect((await record(app, spk, { path: pathFor(app.scope, 'root-sub') })).status).toBe(200);
    const [u] = await users(app.scope);
    expect(u!.user_id).toBe(await expectedInternalId(app.scope, 'google', 'root-sub'));
  });
});

// ---- identities kept current ----

async function linkSetup() {
  const app = await seedApp();
  const aud = `${uid()}.apps.googleusercontent.com`;
  const near = withEmail(withCombinedCall(chain({ [aud]: app.scope })), [app.scope]);
  await setLoginMethods(app.id, 'google,email');
  near.identities.set(`google#${G_SUB}`, { status: 'own', opened: true });
  return { app, aud, near };
}
const linkCall = (path: string, app: { key: string }, req: unknown) => call(path, { headers: hanaHeaders(app), body: req, env: emailEnv() });
const salt = bytes(16, 9);

describe('identities after /v1/login and the link relays', () => {
  it('a plain login writes the user and its root identity, from the login’s own chain read', async () => {
    const { app, aud } = await linkSetup();
    const res = await call('/v1/login', { headers: hanaHeaders(app), body: await loginBody(app.scope, aud) });
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
    const userId = await expectedInternalId(app.scope, 'google', G_SUB);
    expect((await users(app.scope)).map((u) => u.user_id)).toEqual([userId]);
    expect(await identities(app.scope)).toEqual([expect.objectContaining({ user_id: userId, sub: G_SUB, role: 'root', status: 'active' })]);
  });

  it('a login without IDENTITY_SUB_KEY still succeeds and writes nothing (no user without the id partners see)', async () => {
    const { app, aud } = await linkSetup();
    const res = await call('/v1/login', { headers: hanaHeaders(app), body: await loginBody(app.scope, aud), env: { IDENTITY_SUB_KEY: undefined } });
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
    expect(await users(app.scope)).toEqual([]);
  });

  it('a member’s login writes the member under its root’s user', async () => {
    const { app, aud, near } = await linkSetup();
    near.identities.set(`google#${G_SUB}`, { status: 'member', opened: false, root: { provider: 'email', sub: 'e1.root' } });
    near.accounts.set('email#e1.root', { root: { provider: 'email', sub: 'e1.root' }, members: [{ provider: 'google', sub: G_SUB, active: true }], epoch: 1 });
    // The mock opens the token's own path; the API only reads where the identity stands.
    expect((await call('/v1/login', { headers: hanaHeaders(app), body: await loginBody(app.scope, aud) })).status).toBe(200);
    const userId = await expectedInternalId(app.scope, 'email', 'e1.root');
    expect(await identities(app.scope)).toEqual([
      expect.objectContaining({ user_id: userId, provider: 'email', sub: 'e1.root', role: 'root' }),
      expect.objectContaining({ user_id: userId, provider: 'google', sub: G_SUB, role: 'member', status: 'active' }),
    ]);
  });

  it('D1045: a backup of a passkey’s wallet signs in as any member does: relayed with its own token, standing on the passkey’s path', async () => {
    const { app, aud, near } = await linkSetup();
    const pk = 'ab'.repeat(32);
    near.identities.set(`google#${G_SUB}`, { status: 'member', opened: false, root: { provider: 'passkey', sub: pk } });
    near.accounts.set(`passkey#${pk}`, { root: { provider: 'passkey', sub: pk }, members: [{ provider: 'google', sub: G_SUB, active: true }], epoch: 1 });
    // The path the export limit and the session's standing key on: the passkey's own, the one the contract derives.
    expect(await sessionStanding(env, app.scope, 'google', G_SUB, 0)).toMatchObject({ pending: false, path: `${app.scope}#passkey#${pk}#0`, confirmed: true, member: { root: { provider: 'passkey', sub: pk } } });
    const req = await loginBody(app.scope, aud);
    const res = await call('/v1/login', { headers: hanaHeaders(app), body: req });
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
    // The answer carries the wallet's Support ID (the passkey root's user), as any member's sign-in does (D1047); a
    // passkey's own sign-in carries none (passkey-login.test.ts).
    expect((await body(res.clone())).supportId).toBe(supportIdOf(expectedUserId(app.scope, 'passkey', pk)));
    // One relay, of the Google token as it came (never a passkey proof), to the session call.
    expect(near.sent).toHaveLength(1);
    expect(near.sent[0]!.method).toBe('create_session_and_derive');
    expect((near.sent[0]!.args as { jwt: string }).jwt).toBe((req as { jwt: string }).jwt);
    // The directory, by the rule for any member's sign-in (D314): the wallet's user, its root row and the backup's row.
    // So such a wallet gets its directory rows at a backup's first sign-in (the passkey's own sign-in writes none):
    // the root row's `sub` is the passkey's key id, the same text the path carries on chain. The Tech Lead's decision
    // (D1047); nothing in the API's code changed for it.
    const userId = await expectedInternalId(app.scope, 'passkey', pk);
    expect(await identities(app.scope)).toEqual([
      expect.objectContaining({ user_id: userId, provider: 'passkey', sub: pk, role: 'root', status: 'active' }),
      expect.objectContaining({ user_id: userId, provider: 'google', sub: G_SUB, role: 'member', status: 'active' }),
    ]);
  });

  it('a failed login writes nothing', async () => {
    const { app, aud, near } = await linkSetup();
    near.contract.create_session_and_derive = () => {
      throw new Error('Token is for another app');
    };
    expect((await call('/v1/login', { headers: hanaHeaders(app), body: await loginBody(app.scope, aud) })).status).toBe(422);
    expect(await users(app.scope)).toEqual([]);
  });

  it('a link adds the new identity as pending, from the account the chain reports after the relay', async () => {
    const { app, aud, near } = await linkSetup();
    const root = fromHex(ikSync(app.scope, 'google', G_SUB));
    const nSub = 'e1.new';
    const newJwt = await emailToken({ aud: emailAud(app.scope), sub: nSub, nonce: await linkNewNonce(env.SIGNER_ACCOUNT, app.scope, root, 'email', 0, Uint8Array.from(salt)) });
    const accountJwt = await google.sign({ iss: 'https://accounts.google.com', aud, sub: G_SUB, nonce: await linkAccountNonce(env.SIGNER_ACCOUNT, app.scope, root, fromHex(ikSync(app.scope, 'email', nSub)), 0, Uint8Array.from(salt)), exp: Math.floor(Date.now() / 1000) + 600 });
    const effective = Date.now() + HOUR;
    near.contract.link_identity = () => {
      near.accounts.set(`google#${G_SUB}`, { root: { provider: 'google', sub: G_SUB }, members: [{ provider: 'email', sub: nSub, active: false, effectiveAtMs: effective }], epoch: 1 });
      near.identities.set(`email#${nSub}`, { status: 'pending', opened: false, root: { provider: 'google', sub: G_SUB } });
      return effective;
    };
    const res = await linkCall('/v1/link', app, { accountJwt, newJwt, epoch: 0, salt });
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
    const userId = await expectedInternalId(app.scope, 'google', G_SUB);
    expect(await identities(app.scope)).toEqual([
      expect.objectContaining({ user_id: userId, provider: 'google', role: 'root' }),
      expect.objectContaining({ user_id: userId, provider: 'email', sub: nSub, role: 'member', status: 'pending', effective_at: effective }),
    ]);
  });

  it('cancel marks the member cancelled and unlink marks it unlinked, as confirmed on chain', async () => {
    for (const action of ['cancel', 'unlink'] as const) {
      const { app, aud, near } = await linkSetup();
      const e = `e1.m-${action}`;
      const active = action === 'unlink';
      near.identities.set(`email#${e}`, { status: active ? 'member' : 'pending', opened: false, root: { provider: 'google', sub: G_SUB } });
      near.accounts.set(`google#${G_SUB}`, { root: { provider: 'google', sub: G_SUB }, members: [{ provider: 'email', sub: e, active, effectiveAtMs: active ? 1 : Date.now() + HOUR }], epoch: 1 });
      // The directory already knows the member (an earlier sync).
      expect(await syncAccount(env, app.scope, { provider: 'google', sub: G_SUB }, [{ provider: 'email', sub: e }], { requestId: rid(), endpoint: 'test' })).toBe(true);
      expect((await identities(app.scope))[1]).toMatchObject({ sub: e, status: active ? 'active' : 'pending' });
      const removeOnChain = () => {
        near.accounts.set(`google#${G_SUB}`, { root: { provider: 'google', sub: G_SUB }, members: [], epoch: 2, unlinked: active ? [ikSync(app.scope, 'email', e)] : [] });
        near.identities.delete(`email#${e}`);
        return null;
      };
      near.contract.cancel_link = removeOnChain;
      near.contract.unlink_identity = removeOnChain;
      const member = ikSync(app.scope, 'email', e);
      const jwt = await google.sign({ iss: 'https://accounts.google.com', aud, sub: G_SUB, nonce: await linkChangeNonce(env.SIGNER_ACCOUNT, app.scope, action, fromHex(ikSync(app.scope, 'google', G_SUB)), fromHex(member), 1, Uint8Array.from(salt)), exp: Math.floor(Date.now() / 1000) + 600 });
      const res = await linkCall(`/v1/link/${action}`, app, { jwt, memberKey: member, epoch: 1, salt });
      expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
      expect((await identities(app.scope))[1], action).toMatchObject({ sub: e, role: 'member', status: action === 'cancel' ? 'cancelled' : 'unlinked' });
    }
  });

  it('a member that leaves one account and joins another moves cleanly; an older sync never undoes a newer one', async () => {
    const { app, near } = await linkSetup();
    const m = { provider: 'email', sub: 'e1.mover' };
    near.accounts.set(`google#${G_SUB}`, { root: { provider: 'google', sub: G_SUB }, members: [{ ...m, active: true }], epoch: 1 });
    near.identities.set('email#e1.mover', { status: 'member', opened: false, root: { provider: 'google', sub: G_SUB } });
    const at = { requestId: rid(), endpoint: 'test' };
    await syncAccount(env, app.scope, { provider: 'google', sub: G_SUB }, [m], at);
    // Unlinked from A, then linked to B.
    near.accounts.set(`google#${G_SUB}`, { root: { provider: 'google', sub: G_SUB }, members: [], epoch: 2, unlinked: [ikSync(app.scope, 'email', 'e1.mover')] });
    near.accounts.set('google#other-root', { root: { provider: 'google', sub: 'other-root' }, members: [{ ...m, active: true }], epoch: 1 });
    near.identities.set('email#e1.mover', { status: 'member', opened: false, root: { provider: 'google', sub: 'other-root' } });
    await syncAccount(env, app.scope, { provider: 'google', sub: G_SUB }, [], at);
    expect((await identities(app.scope)).find((r) => r.sub === 'e1.mover')).toMatchObject({ status: 'unlinked', user_id: await expectedInternalId(app.scope, 'google', G_SUB) });
    await syncAccount(env, app.scope, { provider: 'google', sub: 'other-root' }, [m], at);
    const userB = await expectedInternalId(app.scope, 'google', 'other-root');
    expect((await identities(app.scope)).filter((r) => r.sub === 'e1.mover')).toEqual([expect.objectContaining({ user_id: userB, role: 'member', status: 'active' })]);
    // A late write from before the move (an older chain read) changes nothing.
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() - 10 * 60_000);
    near.accounts.set(`google#${G_SUB}`, { root: { provider: 'google', sub: G_SUB }, members: [{ ...m, active: true }], epoch: 1 });
    await syncAccount(env, app.scope, { provider: 'google', sub: G_SUB }, [m], at);
    vi.restoreAllMocks();
    expect((await identities(app.scope)).filter((r) => r.sub === 'e1.mover')).toEqual([expect.objectContaining({ user_id: userB, status: 'active' })]);
  });

  it('an unlink or cancel the API relayed marks that member out even when the account can’t be read afresh (D661)', async () => {
    const { app, near } = await linkSetup();
    const at = { requestId: rid(), endpoint: 'test' };
    for (const action of ['unlink', 'cancel'] as const) {
      const m = { provider: 'email', sub: `e1.${action}` };
      near.accounts.set(`google#${G_SUB}`, { root: { provider: 'google', sub: G_SUB }, members: [{ ...m, active: true }], epoch: 1 });
      near.identities.set(`email#${m.sub}`, { status: 'member', opened: false, root: { provider: 'google', sub: G_SUB } });
      await syncAccount(env, app.scope, { provider: 'google', sub: G_SUB }, [m], at);
      expect((await identities(app.scope)).find((r) => r.sub === m.sub)).toMatchObject({ status: 'active' });
      // The relay succeeded, then the background read of the account fails.
      const getAccount = near.views.get_account!;
      near.views.get_account = () => {
        throw new Error('rpc down');
      };
      expect(await syncAccount(env, app.scope, { provider: 'google', sub: G_SUB }, [], at, { hint: { memberKey: ikSync(app.scope, 'email', m.sub), action } })).toBe(false);
      near.views.get_account = getAccount;
      expect((await identities(app.scope)).find((r) => r.sub === m.sub)).toMatchObject({ role: 'member', status: action === 'cancel' ? 'cancelled' : 'unlinked' });
    }
    // The root's row is untouched.
    expect((await identities(app.scope)).find((r) => r.sub === G_SUB)).toMatchObject({ role: 'root', status: 'active' });
  });

  it('a login whose standing read failed writes nothing (the fail-open guess is never stored)', async () => {
    const app = await seedApp();
    expect(await syncAfterLogin(env, app.scope, { provider: 'google', sub: G_SUB }, null, { pending: false, path: pathFor(app.scope), confirmed: false }, { requestId: rid(), endpoint: 'test' })).toBe(false);
    expect(await users(app.scope)).toEqual([]);
  });
});

// ---- reads ----

async function populated(org: string, o: { near?: boolean; solana?: boolean; sui?: boolean } = {}) {
  const near = chain();
  const app = await orgApp({ org });
  const sub = `sub-${uid()}`;
  const spk = spentSession(near, app.scope, { sub });
  const prk = randomPrk();
  expect((await record(app, spk, { prk, path: pathFor(app.scope, sub), near: o.near || o.solana || o.sui, solana: o.solana, sui: o.sui })).status).toBe(200);
  const internalId = await expectedInternalId(app.scope, 'google', sub);
  const userId = expectedUserId(app.scope, 'google', sub);
  return { app, sub, prk, userId, internalId, addresses: deriveWalletAddresses(prk), near };
}

describe('AdminRpc: users for staff', () => {
  it('lists, gets and finds users by wallet address, User ID, internal id, Support ID and sub, with all three ids', async () => {
    const org = newOrg();
    const a = await populated(org);
    const staff = { actor: { kind: 'hana' as const, id: 'staff-1', email: 'staff@hana.example' }, requestId: rid(), clientIp: '203.0.113.1' };
    const got = (await adminRpc().getUser({ ...staff, userId: a.userId })) as unknown as { ok: true; user: Record<string, unknown> };
    expect(got.ok).toBe(true);
    expect(got.user).toMatchObject({ userId: a.userId, supportId: supportIdOf(a.userId), internalId: a.internalId, scopeId: a.app.scope, orgId: org });
    expect(a.userId).toMatch(/^u1_/u);
    expect(a.internalId).toMatch(/^hu_/u);
    const byInternal = (await adminRpc().getUser({ ...staff, internalId: a.internalId })) as unknown as { ok: true; user: Record<string, unknown> };
    expect(byInternal.user).toEqual(got.user);
    expect(((await adminRpc().getUser({ ...staff })) as unknown as { code: string }).code).toBe('bad_request');
    expect(got.user.identities).toEqual([expect.objectContaining({ provider: 'google', sub: a.sub, role: 'root', status: 'active', directoryKey: { provider: 'google', sub: a.sub } })]);
    expect(got.user.wallets).toEqual([
      expect.objectContaining({ chain: 'stellar', address: a.addresses.stellar, keyIndex: 0, sharedWith: 0 }),
      expect.objectContaining({ chain: 'evm', address: a.addresses.evm, keyIndex: 0, sharedWith: 0 }),
    ]);
    for (const query of [a.addresses.stellar, a.addresses.evm, a.addresses.evm.toLowerCase(), a.userId, a.internalId, a.internalId.toUpperCase().replace('HU_', 'hu_'), supportIdOf(a.userId), supportIdOf(a.userId).toLowerCase(), a.sub]) {
      const found = (await adminRpc().findUsers({ ...staff, query })) as unknown as { ok: true; users: { userId: string }[] };
      expect(found.users.map((u) => u.userId), query).toEqual([a.userId]);
    }
    const bySub = (await adminRpc().findUsers({ ...staff, query: a.sub, provider: 'email' })) as unknown as { ok: true; users: unknown[] };
    expect(bySub.users).toEqual([]);
    const listed = (await adminRpc().listUsers({ ...staff, orgId: org })) as unknown as { ok: true; users: { userId: string }[]; nextCursor: string | null };
    expect([listed.users.map((u) => u.userId), listed.nextCursor]).toEqual([[a.userId], null]);
    expect(((await adminRpc().getUser({ ...staff, internalId: `hu_${'0'.repeat(26)}` })) as unknown as { code: string }).code).toBe('not_found');
    expect(((await adminRpc().getUser({ ...staff, userId: `u1_${'A'.repeat(22)}` })) as unknown as { code: string }).code).toBe('not_found');
    expect(((await consoleRpc().listUsers({ ...staff, orgId: org })) as unknown as { code: string }).code).toBe('forbidden');
  });

  it('the User ID is the `sub` of the identity token the same session mints', async () => {
    // The partner's backend stores the token's `sub`; the directory's User ID is that same string (D346).
    const { app, near } = await vaultSetup();
    const sub = `tok-${uid()}`;
    const share = await createShare(app, near, { sub });
    expect((await record(app, share.spk, { path: pathFor(app.scope, sub) })).status).toBe(200);
    const minted = (await (await mint(app, share.spk)).json()) as { identityToken: string };
    const { claims } = await verifyToken(minted.identityToken);
    const staff = { actor: { kind: 'hana' as const, id: 'staff-1', email: 'staff@hana.example' }, requestId: rid(), clientIp: '203.0.113.1' };
    const found = (await adminRpc().findUsers({ ...staff, query: claims.sub as string })) as unknown as { users: { userId: string; supportId: string }[] };
    expect(found.users).toEqual([expect.objectContaining({ userId: claims.sub, supportId: supportIdOf(claims.sub as string) })]);
  });

  it('pages newest first with a cursor', async () => {
    const org = newOrg();
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) ids.push((await populated(org)).userId);
    const staff = { actor: { kind: 'hana' as const, id: 'staff-1', email: 'staff@hana.example' }, requestId: rid(), clientIp: '203.0.113.1' };
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 3; page++) {
      const r = (await adminRpc().listUsers({ ...staff, orgId: org, limit: 2, ...(cursor ? { cursor } : {}) })) as unknown as { users: { userId: string }[]; nextCursor: string | null };
      seen.push(...r.users.map((u) => u.userId));
      if (!r.nextCursor) break;
      cursor = r.nextCursor;
    }
    expect(seen.sort()).toEqual([...ids].sort());
  });

  it('appNames (C8b): names, orgs, scopes and environments of the ids given, deleted apps too; staff only; bounded', async () => {
    const staff = { actor: { kind: 'hana' as const, id: 'staff-1', email: 'staff@hana.example' }, requestId: rid(), clientIp: '203.0.113.1' };
    const a = await orgApp();
    const b = await orgApp({ live: true });
    await env.DB.prepare('UPDATE apps SET deleted_at = 1234 WHERE id = ?1').bind(b.id).run();
    const r = (await adminRpc().appNames({ ...staff, appIds: [b.id, a.id, 'app_unknown', a.id] })) as unknown as { ok: true; apps: Record<string, unknown>[] };
    expect(r.ok).toBe(true);
    expect(r.apps.map((x) => x.id)).toEqual([a.id, b.id].sort());
    expect(r.apps.find((x) => x.id === a.id)).toMatchObject({ orgId: a.org, scopeId: a.scope, environment: 'test', deletedAt: null });
    expect(r.apps.find((x) => x.id === b.id)).toMatchObject({ orgId: b.org, scopeId: b.scope, deletedAt: 1234 });
    expect(Object.keys(r.apps[0]!).sort()).toEqual(['deletedAt', 'environment', 'id', 'name', 'orgId', 'scopeId']);
    expect(await adminRpc().appNames({ ...member(), appIds: [a.id] })).toMatchObject({ ok: false, code: 'forbidden' });
    expect(await adminRpc().appNames({ ...staff, requestId: rid(), appIds: [] })).toMatchObject({ ok: false, code: 'bad_request' });
    expect(await adminRpc().appNames({ ...staff, requestId: rid(), appIds: Array.from({ length: 51 }, (_, k) => `app_${k}`) })).toMatchObject({ ok: false, code: 'bad_request' });
  });
});

describe('ConsoleRpc: users for partners', () => {
  it('sees its own org’s users only, with account kinds and wallets but never a sub, identity key or email', async () => {
    const orgA = newOrg();
    const orgB = newOrg();
    const a = await populated(orgA);
    const b = await populated(orgB);
    const asA = { ...member(), requestId: rid(), clientIp: '203.0.113.2', orgId: orgA };
    const list = (await consoleRpc().listUsers(asA)) as unknown as { ok: true; users: Record<string, unknown>[] };
    expect(list.ok).toBe(true);
    expect(list.users.map((u) => u.userId)).toEqual([a.userId]);
    const [u] = list.users;
    expect(Object.keys(u!).sort()).toEqual(['accounts', 'createdAt', 'email', 'lastSeenAt', 'name', 'scopeId', 'sharedScope', 'supportId', 'userId', 'wallets']);
    expect(u!.email).toBeNull();
    expect(u!.name).toBeNull();
    expect(u!.accounts).toEqual([{ kind: 'google', status: 'active' }]);
    expect((u!.wallets as { address: string }[]).map((w) => w.address)).toEqual([a.addresses.stellar, a.addresses.evm]);
    expect(u!.userId).toBe(a.userId);
    expect(u!.userId).toMatch(/^u1_/u);
    expect(u!.supportId).toBe(supportIdOf(a.userId));
    const text = JSON.stringify(list);
    // Never the internal id (D346), a sub, an identity key or an email.
    expect(text).not.toContain(a.internalId);
    expect(text).not.toContain(b.internalId);
    // Any internal id: "hu_" and 26 Crockford base32 digits, standing alone. Not a bare "hu_": a User ID (base64url,
    // which has "_") holds one by chance now and then.
    expect(text).not.toMatch(/(?<![\w-])hu_[0-9a-z]{26}(?![\w-])/u);
    expect(text).not.toContain(a.sub);
    expect(text).not.toContain(ikSync(a.app.scope, 'google', a.sub));
    expect(text).not.toContain('@');
    expect(text).not.toContain(b.userId);
    // Another org's user: not found, by id, by address and by Support ID.
    expect(((await consoleRpc().getUser({ ...asA, userId: b.userId })) as unknown as { code: string }).code).toBe('not_found');
    for (const search of [b.addresses.stellar, b.addresses.evm, b.userId, supportIdOf(b.userId)]) {
      expect(((await consoleRpc().listUsers({ ...asA, search })) as unknown as { users: unknown[] }).users, search).toEqual([]);
    }
    // Its own, by each.
    for (const search of [a.addresses.evm, a.userId, supportIdOf(a.userId)]) {
      expect(((await consoleRpc().listUsers({ ...asA, search })) as unknown as { users: { userId: string }[] }).users.map((x) => x.userId), search).toEqual([a.userId]);
    }
    const got = (await consoleRpc().getUser({ ...asA, userId: a.userId })) as unknown as { ok: true; user: Record<string, unknown> };
    expect(got.user).toMatchObject({ userId: a.userId, supportId: supportIdOf(a.userId) });
    expect(JSON.stringify(got)).not.toContain(a.sub);
    expect(JSON.stringify(got)).not.toContain(a.internalId);
  });

  it('pages with a cursor that names the User ID, never the internal id', async () => {
    const org = newOrg();
    const ids: string[] = [];
    const internal: string[] = [];
    for (let i = 0; i < 3; i++) {
      const p = await populated(org);
      ids.push(p.userId);
      internal.push(p.internalId);
    }
    const asA = { ...member(), requestId: rid(), clientIp: '203.0.113.2', orgId: org };
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 3; page++) {
      const r = (await consoleRpc().listUsers({ ...asA, requestId: rid(), limit: 2, ...(cursor ? { cursor } : {}) })) as unknown as { users: { userId: string }[]; nextCursor: string | null };
      seen.push(...r.users.map((u) => u.userId));
      if (!r.nextCursor) break;
      expect(r.nextCursor).toMatch(/^\d+:u1_/u);
      for (const h of internal) expect(r.nextCursor).not.toContain(h);
      cursor = r.nextCursor;
    }
    expect(seen.sort()).toEqual([...ids].sort());
  });

  it('refuses a search by sub or by internal id, and a get by internal id (partners never see or use `hu_…`)', async () => {
    const orgA = newOrg();
    const a = await populated(orgA);
    const asA = { ...member(), requestId: rid(), clientIp: '203.0.113.2', orgId: orgA };
    for (const search of [a.sub, a.internalId, a.internalId.toUpperCase()]) {
      const r = (await consoleRpc().listUsers({ ...asA, requestId: rid(), search })) as unknown as { ok: false; code: string };
      expect([r.ok, r.code], search).toEqual([false, 'bad_request']);
    }
    const byInternal = (await consoleRpc().getUser({ ...asA, requestId: rid(), userId: a.internalId })) as unknown as { ok: false; code: string };
    expect([byInternal.ok, byInternal.code]).toEqual([false, 'bad_request']);
    const internalField = (await consoleRpc().getUser({ ...asA, requestId: rid(), internalId: a.internalId } as never)) as unknown as { ok: false; code: string };
    expect([internalField.ok, internalField.code]).toEqual([false, 'bad_request']);
  });

  it('shows a pending member as pending, and active once its activation time passes', async () => {
    const orgA = newOrg();
    const a = await populated(orgA);
    const near = withEmail(a.near, [a.app.scope]);
    near.accounts.set(`google#${a.sub}`, { root: { provider: 'google', sub: a.sub }, members: [{ provider: 'email', sub: 'e1.p', active: false, effectiveAtMs: Date.now() + HOUR }], epoch: 1 });
    await syncAccount(env, a.app.scope, { provider: 'google', sub: a.sub }, [{ provider: 'email', sub: 'e1.p' }], { requestId: rid(), endpoint: 'test' });
    const asA = { ...member(), requestId: rid(), clientIp: '203.0.113.2', orgId: orgA };
    const before = (await consoleRpc().getUser({ ...asA, userId: a.userId })) as unknown as { user: { accounts: unknown[] } };
    expect(before.user.accounts).toEqual([{ kind: 'google', status: 'active' }, { kind: 'email', status: 'pending' }]);
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 2 * HOUR);
    const after = (await consoleRpc().getUser({ ...asA, requestId: rid(), userId: a.userId })) as unknown as { user: { accounts: unknown[] } };
    vi.restoreAllMocks();
    expect(after.user.accounts).toEqual([{ kind: 'google', status: 'active' }, { kind: 'email', status: 'active' }]);
  });
});

// ---- NEAR (D755–D757): the third record, its migration fallback, the relayer's lookup and both consoles' reads ----

/** env.DB, except that the NEAR wallet upsert fails as migration 0011's CHECK would (no migration 0019 yet). */
function dbWithoutNear(): D1Database {
  return dbRefusing('near', "D1_ERROR: CHECK constraint failed: chain IN ('stellar', 'evm')");
}

/** The database as before migration 0052: its CHECK refuses a Solana wallet row (the API ahead of the migration). */
function dbWithoutSolana(): D1Database {
  return dbRefusing('solana', "D1_ERROR: CHECK constraint failed: chain IN ('stellar', 'evm', 'near')");
}

function dbRefusing(chainName: string, error: string): D1Database {
  const real = env.DB;
  return new Proxy(real, {
    get(target, prop) {
      if (prop !== 'prepare') return bindingMember(target, prop);
      return (sql: string) => {
        const stmt = target.prepare(sql);
        return new Proxy(stmt, {
          get(t, p) {
            if (p !== 'bind') return bindingMember(t, p);
            return (...args: unknown[]) => {
              const bound = t.bind(...args);
              if (!sql.includes('INSERT INTO end_user_wallets') || args[1] !== chainName) return bound;
              return { run: () => Promise.reject(new Error(error)) };
            };
          },
        });
      };
    },
  });
}

describe('NEAR in the wallet directory', () => {
  it('records the NEAR account beside Stellar and EVM when the body carries it, and says so', async () => {
    const { app, spk } = await recorded();
    const prk = randomPrk();
    const res = await record(app, spk, { prk, near: true });
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
    const b = await body(res);
    expect([b.recorded, b.near]).toEqual([true, true]);
    const a = deriveWalletAddresses(prk);
    const userId = await expectedInternalId(app.scope, 'google', G_SUB);
    expect((await wallets(userId)).map((w) => [w.chain, w.address, w.key_index])).toEqual([
      ['stellar', a.stellar, 0],
      ['near', a.near, 0],
      ['evm', a.evm, 0],
    ]);
    // The relayer's lookup: this scope's user, by the implicit account id, and nobody else's.
    expect(await nearAccountUser(env.DB, app.scope, a.near)).toBe(userId);
    expect(await nearAccountUser(env.DB, `${app.scope}-other`, a.near)).toBeNull();
    expect(await nearAccountUser(env.DB, app.scope, a.near.toUpperCase())).toBeNull();
    expect(await nearAccountUser(env.DB, app.scope, deriveWalletAddresses(randomPrk()).near)).toBeNull();
    expect(await nearAccountUser(env.DB, app.scope, 'alice.testnet')).toBeNull();
    // A Stellar or EVM address is never a NEAR account (the chain is part of the lookup).
    expect(await nearAccountUser(env.DB, app.scope, a.stellar)).toBeNull();
  });

  it('a two-chain body (an older vault, an SDK before 0.4.0) still answers exactly as before', async () => {
    const { app, spk } = await recorded();
    const b = await body(await record(app, spk));
    expect(Object.keys(b).sort()).toEqual(['recorded', 'requestId']);
  });

  it('refuses a NEAR record the session didn’t sign, another key’s, a non-canonical id or an unknown chain, writing nothing', async () => {
    const { app, spk } = await recorded();
    type W = Record<string, { address: string; signature: number[] }>;
    const cases: [string, RecordOpts, number, string][] = [
      // A NEAR record added to a body whose session signature covers Stellar and EVM only (v1 hash).
      ['added after the session signed', { near: true, nearUnsigned: true }, 401, 'invalid_signature'],
      ['another account, this key’s signature', { near: true, otherAddress: 'near' }, 400, 'bad_wallet_record'],
      ['uppercase id', { near: true, mutate: (b) => ((b.wallets as W).near!.address = (b.wallets as W).near!.address.toUpperCase()) }, 400, 'bad_wallet_record'],
      ['an unknown chain', { near: true, mutate: (b) => ((b.wallets as W).aptos = { address: 'x', signature: [] }) }, 400, 'bad_request'],
      ['NEAR without EVM', { near: true, mutate: (b) => delete (b.wallets as W).evm }, 400, 'bad_request'],
      ['a 65-byte NEAR signature', { near: true, mutate: (b) => (b.wallets as W).near!.signature.push(0) }, 400, 'bad_request'],
    ];
    for (const [what, o, status, code] of cases) {
      const res = await record(app, spk, o);
      expect([res.status, (await body(res)).code], what).toEqual([status, code]);
    }
    expect(await users(app.scope)).toEqual([]);
  });

  it('before migration 0019 (the CHECK refuses near) still records Stellar and EVM, answers near: false, and the next login adds it', async () => {
    const { app, spk } = await recorded();
    const prk = randomPrk();
    const res = await record(app, spk, { prk, near: true, env: { DB: dbWithoutNear() } });
    expect(res.status).toBe(200);
    expect((await body(res)).near).toBe(false);
    const userId = await expectedInternalId(app.scope, 'google', G_SUB);
    expect((await wallets(userId)).map((w) => w.chain)).toEqual(['stellar', 'evm']);
    expect((await body(await record(app, spk, { prk, near: true }))).near).toBe(true);
    expect((await wallets(userId)).map((w) => w.chain)).toEqual(['stellar', 'near', 'evm']);
  });

  it('staff find a user by the NEAR account (any case) and see it among the wallets', async () => {
    const org = newOrg();
    const a = await populated(org, { near: true });
    const staff = { actor: { kind: 'hana' as const, id: 'staff-1', email: 'staff@hana.example' }, requestId: rid(), clientIp: '203.0.113.1' };
    for (const query of [a.addresses.near, a.addresses.near.toUpperCase()]) {
      const found = (await adminRpc().findUsers({ ...staff, query })) as unknown as { ok: true; users: { userId: string; wallets: { chain: string; address: string }[] }[] };
      expect(found.users.map((u) => u.userId), query).toEqual([a.userId]);
      expect(found.users[0]!.wallets.map((w) => [w.chain, w.address])).toEqual([
        ['stellar', a.addresses.stellar],
        ['evm', a.addresses.evm],
        ['near', a.addresses.near],
      ]);
    }
  });

  it('partners see their own users’ NEAR account (the other chains’ rules), search by it, and never another org’s', async () => {
    const orgA = newOrg();
    const orgB = newOrg();
    const a = await populated(orgA, { near: true });
    const b = await populated(orgB, { near: true });
    const old = await populated(orgA);
    const asA = { ...member(), requestId: rid(), clientIp: '203.0.113.2', orgId: orgA };
    const list = (await consoleRpc().listUsers(asA)) as unknown as { ok: true; users: { userId: string; wallets: { chain: string; address: string }[] }[] };
    const byId = new Map(list.users.map((u) => [u.userId, u.wallets.map((w) => w.chain)]));
    expect(byId.get(a.userId)).toEqual(['stellar', 'evm', 'near']);
    // A user recorded by an older SDK or before the change has no NEAR row: just the two.
    expect(byId.get(old.userId)).toEqual(['stellar', 'evm']);
    expect(JSON.stringify(list)).not.toContain(b.addresses.near);
    const search = async (q: string) => ((await consoleRpc().listUsers({ ...asA, search: q })) as unknown as { users: { userId: string }[] }).users.map((u) => u.userId);
    expect(await search(a.addresses.near)).toEqual([a.userId]);
    expect(await search(b.addresses.near)).toEqual([]);
    const got = (await consoleRpc().getUser({ ...asA, userId: a.userId })) as unknown as { ok: true; user: { wallets: { chain: string; address: string }[] } };
    expect(got.user.wallets.find((w) => w.chain === 'near')?.address).toBe(a.addresses.near);
  });
});

// ---- NEAR's rules (D762): one NEAR account per user and key index, one user per account in a scope ----

describe('NEAR accounts: what a client can list (D762)', () => {
  it('a second, different NEAR account for the same user and key index is refused whole (409 near_account_mismatch), nothing written', async () => {
    const { app, spk } = await recorded();
    const first = randomPrk();
    expect((await body(await record(app, spk, { prk: first, near: true }))).near).toBe(true);
    const userId = await expectedInternalId(app.scope, 'google', G_SUB);
    const before = await wallets(userId);
    const res = await record(app, spk, { prk: randomPrk(), near: true });
    expect([res.status, (await body(res)).code]).toEqual([409, 'near_account_mismatch']);
    expect(await wallets(userId)).toEqual(before);
    // The same account again is fine (an honest vault's every login).
    expect((await body(await record(app, spk, { prk: first, near: true }))).near).toBe(true);
    // Without NEAR in the body, another key's Stellar and EVM are still taken (unchanged behaviour, D762's note).
    expect((await record(app, spk, { prk: randomPrk() })).status).toBe(200);
  });

  it('an account another user of the scope lists is not listed again: the user’s other rows are written, near: false, near_account_taken', async () => {
    const chainMock = chain();
    const app = await seedApp();
    const prk = randomPrk();
    const spkA = spentSession(chainMock, app.scope, { sub: 'owner-a' });
    const spkB = spentSession(chainMock, app.scope, { sub: 'other-b' });
    expect((await body(await record(app, spkA, { prk, path: pathFor(app.scope, 'owner-a'), near: true }))).near).toBe(true);
    const res = await record(app, spkB, { prk, path: pathFor(app.scope, 'other-b'), near: true });
    expect(res.status).toBe(200);
    expect(await body(res)).toMatchObject({ recorded: true, near: false, nearCode: 'near_account_taken' });
    const a = await expectedInternalId(app.scope, 'google', 'owner-a');
    const b = await expectedInternalId(app.scope, 'google', 'other-b');
    expect((await wallets(b)).map((w) => w.chain)).toEqual(['stellar', 'evm']);
    expect(await nearAccountUser(env.DB, app.scope, deriveWalletAddresses(prk).near)).toBe(a);
  });

  it('the same account in two scopes: each scope’s lookup finds its own user (an exported key; scopes never mix)', async () => {
    const prk = randomPrk();
    const near = deriveWalletAddresses(prk).near;
    const one = await recorded({ sub: 'two-scopes' });
    expect((await body(await record(one.app, one.spk, { prk, path: pathFor(one.app.scope, 'two-scopes'), near: true }))).near).toBe(true);
    const two = await recorded({ sub: 'two-scopes' });
    expect((await body(await record(two.app, two.spk, { prk, path: pathFor(two.app.scope, 'two-scopes'), near: true }))).near).toBe(true);
    expect(await nearAccountUser(env.DB, one.app.scope, near)).toBe(await expectedInternalId(one.app.scope, 'google', 'two-scopes'));
    expect(await nearAccountUser(env.DB, two.app.scope, near)).toBe(await expectedInternalId(two.app.scope, 'google', 'two-scopes'));
  });

  it('nearAccountUser: two users of a scope listing one account is ambiguous (null), whatever their times; a failed read throws', async () => {
    const { app } = await recorded();
    const near = deriveWalletAddresses(randomPrk()).near;
    const ids = [`hu_${'c'.repeat(26)}`, `hu_${'d'.repeat(26)}`];
    for (const [i, id] of ids.entries()) {
      await env.DB.prepare("INSERT INTO end_users (user_id, token_sub, support_code, scope_id, created_at, last_seen_at) VALUES (?1, ?2, 'ABCDEFGH', ?3, 1, 1)").bind(id, `u1_${String(i).repeat(21)}A`, app.scope).run();
    }
    const add = (id: string, first: number, last: number) =>
      env.DB.prepare("INSERT INTO end_user_wallets (user_id, chain, address, key_index, first_seen_at, last_used_at) VALUES (?1, 'near', ?2, 0, ?3, ?4)").bind(id, near, first, last).run();
    await add(ids[0]!, 10, 10);
    expect(await nearAccountUser(env.DB, app.scope, near)).toBe(ids[0]);
    // A second user's row (a race past the write path's check, or a direct write) with a later last-used time that a
    // client could choose: the answer is null, never the one with the newest time.
    await add(ids[1]!, 20, Date.now() + 300_000);
    expect(await nearAccountUser(env.DB, app.scope, near)).toBeNull();
    const broken = { prepare: () => ({ bind: () => ({ all: () => Promise.reject(new Error('D1_ERROR: network')) }) }) } as unknown as D1Database;
    await expect(nearAccountUser(broken, app.scope, near)).rejects.toThrow(/D1_ERROR/u);
  });
});

// ---- Solana in the wallet directory (D1099): the fourth chain, NEAR's rules ----

// D1099 (PR 454 review): the API takes Solana only where the env's manifest has the `solana` block.
describe('Solana in the wallet directory: the switch off (every checked-in env)', () => {
  it('a body with a Solana record is refused whole (400), nothing written; the same login without it is recorded', async () => {
    expect(env.SOLANA_WALLETS).toBeUndefined();
    const { app, spk } = await recorded();
    const prk = randomPrk();
    const res = await record(app, spk, { prk, near: true, solana: true });
    expect([res.status, (await body(res)).code]).toEqual([400, 'bad_request']);
    expect(await users(app.scope)).toEqual([]);
    expect(await body(await record(app, spk, { prk, near: true }))).toMatchObject({ recorded: true, near: true });
    const userId = await expectedInternalId(app.scope, 'google', G_SUB);
    expect((await wallets(userId)).map((w) => w.chain).sort()).toEqual(['evm', 'near', 'stellar']);
  });

  it('any value but "on" is off', async () => {
    const { app, spk } = await recorded();
    for (const v of ['ON', 'true', '1', '']) {
      const res = await record(app, spk, { near: true, solana: true, env: { SOLANA_WALLETS: v } });
      expect(res.status, v).toBe(400);
    }
  });
});

describe('Solana in the wallet directory', () => {
  beforeEach(() => {
    env.SOLANA_WALLETS = 'on';
  });
  afterEach(() => {
    delete env.SOLANA_WALLETS;
  });

  it('records the Solana address beside the other three when the body carries it (v3), and says so', async () => {
    const { app, spk } = await recorded();
    const prk = randomPrk();
    const res = await record(app, spk, { prk, near: true, solana: true });
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
    expect(await body(res)).toMatchObject({ recorded: true, near: true, solana: true });
    const a = deriveWalletAddresses(prk);
    const userId = await expectedInternalId(app.scope, 'google', G_SUB);
    expect((await wallets(userId)).map((w) => [w.chain, w.address, w.key_index])).toEqual([
      ['stellar', a.stellar, 0],
      ['solana', a.solana, 0],
      ['near', a.near, 0],
      ['evm', a.evm, 0],
    ]);
  });

  it('two- and three-chain bodies (v1, v2: older vaults, the switch off) answer exactly as before, with no Solana field', async () => {
    const { app, spk } = await recorded();
    expect(Object.keys(await body(await record(app, spk))).sort()).toEqual(['recorded', 'requestId']);
    expect(Object.keys(await body(await record(app, spk, { near: true }))).sort()).toEqual(['near', 'recorded', 'requestId']);
  });

  it('refuses a Solana record the session didn’t sign, another key’s, another spelling, Solana without NEAR, or a wrong length, writing nothing', async () => {
    const { app, spk } = await recorded();
    type W = Record<string, { address: string; signature: number[] }>;
    const cases: [string, RecordOpts, number, string][] = [
      // A Solana record added to a body whose session signature covers the three chains only (v2 hash).
      ['added after the session signed', { near: true, solana: true, solanaUnsigned: true }, 401, 'invalid_signature'],
      ['another address, this key’s signature', { near: true, solana: true, otherAddress: 'solana' }, 400, 'bad_wallet_record'],
      ['a leading 1 (another spelling)', { near: true, solana: true, mutate: (b) => ((b.wallets as W).solana!.address = `1${(b.wallets as W).solana!.address}`) }, 400, 'bad_wallet_record'],
      ['Solana without NEAR', { near: true, solana: true, mutate: (b) => delete (b.wallets as W).near }, 400, 'bad_request'],
      ['a 65-byte Solana signature', { near: true, solana: true, mutate: (b) => (b.wallets as W).solana!.signature.push(0) }, 400, 'bad_request'],
      ['an address over 64 characters', { near: true, solana: true, mutate: (b) => ((b.wallets as W).solana!.address = '1'.repeat(65)) }, 400, 'bad_request'],
    ];
    for (const [what, o, status, code] of cases) {
      const res = await record(app, spk, o);
      expect([res.status, (await body(res)).code], what).toEqual([status, code]);
    }
    expect(await users(app.scope)).toEqual([]);
  });

  it('before migration 0052 (the CHECK refuses solana) still records the other three, answers solana: false, and the next login adds it', async () => {
    const { app, spk } = await recorded();
    const prk = randomPrk();
    const res = await record(app, spk, { prk, near: true, solana: true, env: { DB: dbWithoutSolana() } });
    expect(res.status).toBe(200);
    expect(await body(res)).toMatchObject({ recorded: true, near: true, solana: false, solanaCode: 'no_migration_0052' });
    const userId = await expectedInternalId(app.scope, 'google', G_SUB);
    expect((await wallets(userId)).map((w) => w.chain)).toEqual(['stellar', 'near', 'evm']);
    expect((await body(await record(app, spk, { prk, near: true, solana: true }))).solana).toBe(true);
    expect((await wallets(userId)).map((w) => w.chain)).toEqual(['stellar', 'solana', 'near', 'evm']);
  });

  it('a NEAR refusal doesn’t stop the Solana row, and the other way round', async () => {
    const { app, spk } = await recorded();
    const prk = randomPrk();
    const res = await record(app, spk, { prk, near: true, solana: true, env: { DB: dbWithoutNear() } });
    expect(await body(res)).toMatchObject({ recorded: true, near: false, nearCode: 'no_migration_0019', solana: true });
    const userId = await expectedInternalId(app.scope, 'google', G_SUB);
    expect((await wallets(userId)).map((w) => w.chain)).toEqual(['stellar', 'solana', 'evm']);
  });

  it('a second, different Solana address for the same user and key index is refused whole (409 solana_address_mismatch), nothing written', async () => {
    const { app, spk } = await recorded();
    const first = randomPrk();
    expect((await body(await record(app, spk, { prk: first, near: true, solana: true }))).solana).toBe(true);
    const userId = await expectedInternalId(app.scope, 'google', G_SUB);
    const before = await wallets(userId);
    // Another key's Solana address beside this user's own NEAR account (so the NEAR rule passes, only Solana's trips).
    const mixed = await call('/v1/wallets/record', { headers: vaultHeaders(app), body: mixedBody(app, spk, first, randomPrk()) });
    expect([mixed.status, (await body(mixed)).code]).toEqual([409, 'solana_address_mismatch']);
    expect(await wallets(userId)).toEqual(before);
    // The same address again is fine (an honest vault's every login).
    expect((await body(await record(app, spk, { prk: first, near: true, solana: true }))).solana).toBe(true);
  });

  it('an address another user of the scope lists is not listed again: the user’s other rows are written, solana: false, solana_address_taken', async () => {
    const chainMock = chain();
    const app = await seedApp();
    const spkA = spentSession(chainMock, app.scope, { sub: 'sol-owner-a' });
    const spkB = spentSession(chainMock, app.scope, { sub: 'sol-other-b' });
    const prkA = randomPrk();
    expect((await body(await record(app, spkA, { prk: prkA, path: pathFor(app.scope, 'sol-owner-a'), near: true, solana: true }))).solana).toBe(true);
    // B's own Stellar, EVM and NEAR, with A's Solana key (an exported key).
    const res = await call('/v1/wallets/record', { headers: vaultHeaders(app), body: mixedBody(app, spkB, randomPrk(), prkA, pathFor(app.scope, 'sol-other-b')) });
    expect(res.status).toBe(200);
    expect(await body(res)).toMatchObject({ recorded: true, near: true, solana: false, solanaCode: 'solana_address_taken' });
    const b = await expectedInternalId(app.scope, 'google', 'sol-other-b');
    expect((await wallets(b)).map((w) => w.chain)).toEqual(['stellar', 'near', 'evm']);
  });

  it('staff and partners see the Solana address among the wallets, in the fixed order, and find the user by it', async () => {
    const org = newOrg();
    const a = await populated(org, { solana: true });
    const staff = { actor: { kind: 'hana' as const, id: 'staff-1', email: 'staff@hana.example' }, requestId: rid(), clientIp: '203.0.113.1' };
    const found = (await adminRpc().findUsers({ ...staff, query: a.addresses.solana })) as unknown as { ok: true; users: { userId: string; wallets: { chain: string; address: string }[] }[] };
    expect(found.users.map((u) => u.userId)).toEqual([a.userId]);
    expect(found.users[0]!.wallets.map((w) => [w.chain, w.address])).toEqual([
      ['stellar', a.addresses.stellar],
      ['evm', a.addresses.evm],
      ['near', a.addresses.near],
      ['solana', a.addresses.solana],
    ]);
    const asOrg = { ...member(), requestId: rid(), clientIp: '203.0.113.2', orgId: org };
    const got = (await consoleRpc().getUser({ ...asOrg, userId: a.userId })) as unknown as { ok: true; user: { wallets: { chain: string; address: string }[] } };
    expect(got.user.wallets.find((w) => w.chain === 'solana')?.address).toBe(a.addresses.solana);
  });

  it('a Solana address search: partners find only their own org’s user, staff any; one nobody lists, or a malformed one, finds none', async () => {
    const orgA = newOrg();
    const orgB = newOrg();
    const a = await populated(orgA, { solana: true });
    const b = await populated(orgB, { solana: true });
    const nobody = chainAddress(randomPrk(), 'solana');
    const asA = { ...member(), requestId: rid(), clientIp: '203.0.113.2', orgId: orgA };
    const search = async (q: string) => ((await consoleRpc().listUsers({ ...asA, search: q })) as unknown as { users: { userId: string }[] }).users.map((u) => u.userId);
    expect(await search(a.addresses.solana)).toEqual([a.userId]);
    expect(await search(b.addresses.solana)).toEqual([]);
    expect(await search(nobody)).toEqual([]);
    const staff = { actor: { kind: 'hana' as const, id: 'staff-1', email: 'staff@hana.example' }, requestId: rid(), clientIp: '203.0.113.1' };
    const find = async (query: string) => ((await adminRpc().findUsers({ ...staff, query })) as unknown as { ok: boolean; users?: { userId: string }[] });
    expect((await find(b.addresses.solana)).users?.map((u) => u.userId)).toEqual([b.userId]);
    expect((await find(nobody)).users).toEqual([]);
    // A 33-byte spelling is no Solana address: never matched to the user it starts like.
    expect(JSON.stringify(await find(`1${a.addresses.solana}`))).not.toContain(a.userId);
    expect(JSON.stringify(await consoleRpc().listUsers({ ...asA, search: `1${a.addresses.solana}` }).catch((e: unknown) => String(e)))).not.toContain(a.userId);
  });
});

/**
 * A v3 body whose Stellar, EVM and NEAR records are `prk`'s and whose Solana record is `solanaPrk`'s, all signed for
 * this session, and the session signature over it: a client holding two keys (the rule's case).
 */
function mixedBody(app: { id: string; scope: string }, spk: number[], prk: Uint8Array, solanaPrk: Uint8Array, path = pathFor(app.scope)): Record<string, unknown> {
  const issuedAtMs = Date.now();
  const ctx = { env: env.ENV_NAME, signer: env.SIGNER_ACCOUNT, appId: app.id, scopeId: app.scope, path, sessionPublicKey: Uint8Array.from(spk), issuedAtMs };
  const own = deriveWalletAddresses(prk);
  const sol = chainAddress(solanaPrk, 'solana');
  const proof = (c: WalletRecordChain, key: Uint8Array, address: string) => ({ address, signature: withChainKey(key, c, 0, (k) => signWalletRecord(c, k, walletRecordStatement(ctx, c, address))) });
  const proofs = { stellar: proof('stellar', prk, own.stellar), evm: proof('evm', prk, own.evm), near: proof('near', prk, own.near), solana: proof('solana', solanaPrk, sol) };
  const wire = Object.fromEntries(Object.entries(proofs).map(([c, p]) => [c, { address: p.address, signature: [...p.signature] }]));
  return { sessionPublicKey: spk, issuedAtMs, path, wallets: wire, sessionSignature: [...sessionKeyPair(spk).sign(walletRecordSessionMessage(ctx, proofs)).signature] };
}

// ---- Sui in the wallet directory: the fifth chain, NEAR's rules, behind its own switch ----

describe('Sui in the wallet directory: the switch off (every checked-in env)', () => {
  it('a body with a Sui record is refused whole (400), nothing written; the Solana switch doesn’t open it', async () => {
    expect(env.SUI_WALLETS).toBeUndefined();
    const { app, spk } = await recorded();
    const prk = randomPrk();
    for (const e of [undefined, { SOLANA_WALLETS: 'on' }, { SUI_WALLETS: 'ON' }, { SUI_WALLETS: 'true' }, { SUI_WALLETS: '' }]) {
      const res = await record(app, spk, { prk, near: true, sui: true, env: e });
      expect([res.status, (await body(res)).code], JSON.stringify(e)).toEqual([400, 'bad_request']);
    }
    expect(await users(app.scope)).toEqual([]);
  });
});

describe('Sui in the wallet directory', () => {
  beforeEach(() => {
    env.SUI_WALLETS = 'on';
  });
  afterEach(() => {
    delete env.SUI_WALLETS;
  });

  it('records the Sui address beside the other three when the body carries it (v4), and says so', async () => {
    const { app, spk } = await recorded();
    const prk = randomPrk();
    const res = await record(app, spk, { prk, near: true, sui: true });
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
    expect(await body(res)).toMatchObject({ recorded: true, near: true, sui: true });
    const a = deriveWalletAddresses(prk);
    const userId = await expectedInternalId(app.scope, 'google', G_SUB);
    expect((await wallets(userId)).map((w) => [w.chain, w.address, w.key_index])).toEqual([
      ['sui', a.sui, 0],
      ['stellar', a.stellar, 0],
      ['near', a.near, 0],
      ['evm', a.evm, 0],
    ]);
  });

  it('beside Solana (both switches on): five chains in one body, each answered', async () => {
    const { app, spk } = await recorded();
    const prk = randomPrk();
    const res = await record(app, spk, { prk, near: true, solana: true, sui: true, env: { SOLANA_WALLETS: 'on' } });
    expect(await body(res)).toMatchObject({ recorded: true, near: true, solana: true, sui: true });
    const userId = await expectedInternalId(app.scope, 'google', G_SUB);
    expect((await wallets(userId)).map((w) => w.chain)).toEqual(['sui', 'stellar', 'solana', 'near', 'evm']);
    // The Sui switch alone doesn't take Solana.
    expect((await record(app, spk, { prk, near: true, solana: true, sui: true })).status).toBe(400);
  });

  it('bodies without Sui answer exactly as before, with no Sui field', async () => {
    const { app, spk } = await recorded();
    expect(Object.keys(await body(await record(app, spk))).sort()).toEqual(['recorded', 'requestId']);
    expect(Object.keys(await body(await record(app, spk, { near: true }))).sort()).toEqual(['near', 'recorded', 'requestId']);
  });

  it('refuses a Sui record the session didn’t sign, another key’s, another spelling, Sui without NEAR, or a wrong length, writing nothing', async () => {
    const { app, spk } = await recorded();
    type W = Record<string, { address: string; signature: number[] }>;
    const cases: [string, RecordOpts, number, string][] = [
      ['added after the session signed', { near: true, sui: true, suiUnsigned: true }, 401, 'invalid_signature'],
      ['another address, this key’s signature', { near: true, sui: true, otherAddress: 'sui' }, 400, 'bad_wallet_record'],
      ['uppercase hex (another spelling)', { near: true, sui: true, mutate: (b) => ((b.wallets as W).sui!.address = `0x${(b.wallets as W).sui!.address.slice(2).toUpperCase()}`) }, 400, 'bad_wallet_record'],
      ['Sui without NEAR', { near: true, sui: true, mutate: (b) => delete (b.wallets as W).near }, 400, 'bad_request'],
      ['a 96-byte Sui signature', { near: true, sui: true, mutate: (b) => (b.wallets as W).sui!.signature.pop() }, 400, 'bad_request'],
      ['a bare 64-byte signature', { near: true, sui: true, mutate: (b) => ((b.wallets as W).sui!.signature = (b.wallets as W).sui!.signature.slice(1, 65)) }, 400, 'bad_request'],
      ['an address over 66 characters', { near: true, sui: true, mutate: (b) => ((b.wallets as W).sui!.address = `0x${'a'.repeat(65)}`) }, 400, 'bad_request'],
      ['a NEAR-length address on Stellar', { near: true, sui: true, mutate: (b) => ((b.wallets as W).stellar!.address = 'G'.repeat(65)) }, 400, 'bad_request'],
    ];
    for (const [what, o, status, code] of cases) {
      const res = await record(app, spk, o);
      expect([res.status, (await body(res)).code], what).toEqual([status, code]);
    }
    expect(await users(app.scope)).toEqual([]);
  });

  it('before migration 0053 (the CHECK refuses sui) still records the other three, answers sui: false, and the next login adds it', async () => {
    const { app, spk } = await recorded();
    const prk = randomPrk();
    const res = await record(app, spk, { prk, near: true, sui: true, env: { DB: dbRefusing('sui', "D1_ERROR: CHECK constraint failed: chain IN ('stellar', 'evm', 'near', 'solana')") } });
    expect(res.status).toBe(200);
    expect(await body(res)).toMatchObject({ recorded: true, near: true, sui: false, suiCode: 'no_migration_0053' });
    const userId = await expectedInternalId(app.scope, 'google', G_SUB);
    expect((await wallets(userId)).map((w) => w.chain)).toEqual(['stellar', 'near', 'evm']);
    expect((await body(await record(app, spk, { prk, near: true, sui: true }))).sui).toBe(true);
    expect((await wallets(userId)).map((w) => w.chain)).toEqual(['sui', 'stellar', 'near', 'evm']);
  });

  it('a second, different Sui address for the same user and key index is refused whole (409 sui_address_mismatch), nothing written', async () => {
    const { app, spk } = await recorded();
    const first = randomPrk();
    expect((await body(await record(app, spk, { prk: first, near: true, sui: true }))).sui).toBe(true);
    const userId = await expectedInternalId(app.scope, 'google', G_SUB);
    const before = await wallets(userId);
    const mixed = await call('/v1/wallets/record', { headers: vaultHeaders(app), body: mixedSuiBody(app, spk, first, randomPrk()) });
    expect([mixed.status, (await body(mixed)).code]).toEqual([409, 'sui_address_mismatch']);
    expect(await wallets(userId)).toEqual(before);
    expect((await body(await record(app, spk, { prk: first, near: true, sui: true }))).sui).toBe(true);
  });

  it('an address another user of the scope lists is not listed again: sui: false, sui_address_taken', async () => {
    const chainMock = chain();
    const app = await seedApp();
    const spkA = spentSession(chainMock, app.scope, { sub: 'sui-owner-a' });
    const spkB = spentSession(chainMock, app.scope, { sub: 'sui-other-b' });
    const prkA = randomPrk();
    expect((await body(await record(app, spkA, { prk: prkA, path: pathFor(app.scope, 'sui-owner-a'), near: true, sui: true }))).sui).toBe(true);
    const res = await call('/v1/wallets/record', { headers: vaultHeaders(app), body: mixedSuiBody(app, spkB, randomPrk(), prkA, pathFor(app.scope, 'sui-other-b')) });
    expect(res.status).toBe(200);
    expect(await body(res)).toMatchObject({ recorded: true, near: true, sui: false, suiCode: 'sui_address_taken' });
    const b = await expectedInternalId(app.scope, 'google', 'sui-other-b');
    expect((await wallets(b)).map((w) => w.chain)).toEqual(['stellar', 'near', 'evm']);
  });

  it('staff and partners see the Sui address among the wallets, last in the fixed order, and find the user by it', async () => {
    const org = newOrg();
    const a = await populated(org, { sui: true });
    const staff = { actor: { kind: 'hana' as const, id: 'staff-1', email: 'staff@hana.example' }, requestId: rid(), clientIp: '203.0.113.1' };
    const found = (await adminRpc().findUsers({ ...staff, query: a.addresses.sui })) as unknown as { ok: true; users: { userId: string; wallets: { chain: string; address: string }[] }[] };
    expect(found.users.map((u) => u.userId)).toEqual([a.userId]);
    expect(found.users[0]!.wallets.map((w) => [w.chain, w.address])).toEqual([
      ['stellar', a.addresses.stellar],
      ['evm', a.addresses.evm],
      ['near', a.addresses.near],
      ['sui', a.addresses.sui],
    ]);
    const asOrg = { ...member(), requestId: rid(), clientIp: '203.0.113.2', orgId: org };
    const got = (await consoleRpc().getUser({ ...asOrg, userId: a.userId })) as unknown as { ok: true; user: { wallets: { chain: string; address: string }[] } };
    expect(got.user.wallets.find((w) => w.chain === 'sui')?.address).toBe(a.addresses.sui);
  });
});

/** A v4 body whose Stellar, EVM and NEAR records are `prk`'s and whose Sui record is `suiPrk`'s, all signed for this session. */
function mixedSuiBody(app: { id: string; scope: string }, spk: number[], prk: Uint8Array, suiPrk: Uint8Array, path = pathFor(app.scope)): Record<string, unknown> {
  const issuedAtMs = Date.now();
  const ctx = { env: env.ENV_NAME, signer: env.SIGNER_ACCOUNT, appId: app.id, scopeId: app.scope, path, sessionPublicKey: Uint8Array.from(spk), issuedAtMs };
  const own = deriveWalletAddresses(prk);
  const sui = chainAddress(suiPrk, 'sui');
  const proof = (c: WalletRecordChain, key: Uint8Array, address: string) => ({ address, signature: withChainKey(key, c, 0, (k) => signWalletRecord(c, k, walletRecordStatement(ctx, c, address))) });
  const proofs = { stellar: proof('stellar', prk, own.stellar), evm: proof('evm', prk, own.evm), near: proof('near', prk, own.near), sui: proof('sui', suiPrk, sui) };
  const wire = Object.fromEntries(Object.entries(proofs).map(([c, p]) => [c, { address: p.address, signature: [...p.signature] }]));
  return { sessionPublicKey: spk, issuedAtMs, path, wallets: wire, sessionSignature: [...sessionKeyPair(spk).sign(walletRecordSessionMessage(ctx, proofs)).signature] };
}
