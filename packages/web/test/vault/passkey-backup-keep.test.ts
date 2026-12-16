// Passkey piece 6-5b (docs/passkey-spec.md 6.5, F; "Who may do what"): a Google or email sign-in that is an active
// backup of a wallet made with a passkey meets that passkey's waiting removal at its next sign-in, and may stop it.
// - the `removal_waiting` notice: before the wallet opens, with the date, whether this sign-in asked, and the proof a
//   stop needs (the `link_change` nonce of `cancel-retire-root`: this root, this member, the epoch, a fresh salt);
// - Continue (`{choice: 'keep'}`) signs in and sends nothing;
// - "Keep this passkey": the proof is checked by the vault (the same identity, exactly that nonce) before one POST
//   /v1/link/retire/cancel; the result (`passkey_removal`) only from what both NEAR providers show;
// - every failure is said in the removal set's outcomes, and the sign-in goes on after Close;
// - a stop is offered, relayed and reported only by the chain's rules: the vault checks the proof, the fake API and
//   contract check it again (harness.ts `backupStop`), and "Removal stopped" needs both NEAR providers to show it;
// - nothing changes without a passkey build, for a wallet not made with a passkey, with no removal waiting, or for a
//   removal already in force.
import { type FollowNotice, type FollowProve, type RelayPayload, decryptRelayValue, followSlot, fromHex, identityKeyHex, isFollowNotice, linkChangeNonce } from '@hana-id/core';
import { passkeyAud } from '@hana-id/core/passkey';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { HanaEnv } from '../../src/hana-env.ts';
import { Browser, EMAIL_ENV, EMAIL_SUB, ENV, type EmailIssuer, type Google, type LoginRun, RPC_FALLBACK, SCOPE, SUB, type Tab, apiError, emailClaims, emailIssuer, enableEmail, google, popupHello, readyTab, tokenClaims } from './harness.ts';
import { PASSKEY_REMOVAL_MARGIN_MS } from '../../src/vault/passkey.ts';

let g: Google;
let issuer: EmailIssuer;
const tabs: Tab[] = [];
beforeAll(async () => {
  [g, issuer] = await Promise.all([google(), emailIssuer()]);
});
afterEach(() => {
  for (const t of tabs.splice(0)) {
    t.close();
    t.browser.timers.dispose();
  }
});

const RP_ID = new URL(ENV.authOrigin).hostname;
/** An env whose build has passkeys and email login (the follow-up channel), with two NEAR providers. */
const PK_EMAIL_ENV: HanaEnv = Object.freeze({ ...EMAIL_ENV, rpcFallback: RPC_FALLBACK, passkey: { rpId: RP_ID } });
/** The same without passkeys (the off state). */
const OFF_ENV: HanaEnv = Object.freeze({ ...EMAIL_ENV, rpcFallback: RPC_FALLBACK });
const SDK = '0.8.0';
const DAY = 86_400_000;

type Ref = { provider: string; sub: string };
const G: Ref = { provider: 'google', sub: SUB };
const E: Ref = { provider: 'email', sub: EMAIL_SUB };
/** The wallet's passkey (any key id: nothing here signs with it). */
const ROOT: Ref = { provider: 'passkey', sub: 'c1'.repeat(32) };
const keyOf = (r: Ref) => identityKeyHex(SCOPE, r.provider, r.sub);
const waitingBy = (by: string, effectiveAtMs: number, waitMs = 7 * DAY) => ({ requested_by: by, requested_at_ms: effectiveAtMs - waitMs, effective_at_ms: effectiveAtMs, in_force: false, in_force_at_ms: null, recorded: false });

interface Setup {
  /** Who asked for the removal (default: the passkey itself). */
  by?: Ref;
  /** The wallet's backups, all active (default: Google and email). */
  members?: Ref[];
  effectiveAtMs?: (now: number) => number;
  waitMs?: number;
  /** No removal at all. */
  none?: true;
  root?: Ref;
  env?: HanaEnv;
  sdk?: string | null;
}

/** A wallet made with a passkey whose backups are active, its removal waiting. */
function wallet(o: Setup = {}): { b: Browser; effectiveAtMs: number; root: Ref } {
  const b = new Browser();
  enableEmail(b.backend, issuer);
  b.backend.app = { ...b.backend.app, loginMethods: ['google', 'email', 'passkey'] };
  b.backend.clientScopes.set(`passkey|${passkeyAud(SCOPE)}`, SCOPE);
  b.backend.passkeyConfig = { origins: [[RP_ID, ENV.authOrigin]], pending_origins: [] };
  const root = o.root ?? ROOT;
  b.backend.opened.add(keyOf(root));
  for (const m of o.members ?? [G, E]) b.backend.link(root, m, { active: true, effectiveAtMs: b.timers.now - DAY });
  const effectiveAtMs = o.effectiveAtMs ? o.effectiveAtMs(b.timers.now) : b.timers.now + DAY;
  if (!o.none) b.backend.retirements.set(keyOf(root), waitingBy(keyOf(o.by ?? root), effectiveAtMs, o.waitMs));
  return { b, effectiveAtMs, root };
}

async function tab(b: Browser, o: Setup = {}): Promise<Tab> {
  const t = await readyTab(b, { googleJwk: g.jwk, env: o.env ?? PK_EMAIL_ENV, ...(o.sdk === null ? {} : { sdk: o.sdk ?? SDK }) });
  tabs.push(t);
  return t;
}

function reply(t: Tab, run: LoginRun, n: number, payload: RelayPayload): Promise<void> {
  const { id } = followSlot(run.params.followKey as Uint8Array, n + 1);
  return t.browser.backend.writeRelay(id, run.params.relayKey as Uint8Array, payload);
}

async function notice(t: Tab, run: LoginRun, n: number): Promise<FollowNotice> {
  const { id } = followSlot(run.params.followKey as Uint8Array, n);
  return decryptRelayValue(run.params.relayKey as Uint8Array, id, await t.browser.backend.takeRelay(id), isFollowNotice);
}

/** A sign-in of `who` (Google or email) up to the vault's first notice. */
async function signIn(t: Tab, who: Ref): Promise<{ run: LoginRun; pending: ReturnType<Tab['request']> }> {
  const pending = t.request('hana_login', { method: who.provider });
  pending.catch(() => undefined);
  const run = await popupHello(t);
  const now = t.browser.timers.now;
  const idToken = who.provider === 'google' ? await g.token(tokenClaims(run.params, { sub: who.sub }, now)) : await issuer.token(emailClaims(run.params, { sub: who.sub }, now));
  await t.browser.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, who.provider === 'google' ? { idToken, accessToken: 'ya29.test' } : { idToken });
  return { run, pending };
}

type Waiting = Extract<FollowNotice, { t: 'removal_waiting' }>;

/** The nonce a notice's proof must carry, rebuilt from what it names (so the test checks the binding itself). */
function nonceOf(p: FollowProve, who: Ref, root: Ref, epoch: number): string {
  if (p.method === 'google') return p.nonce;
  if (p.purpose !== 'link_change') throw new Error('not a link change');
  const c = p.commitment as { scopeId: string; action: string; rootIk: string; memberIk: string; epoch: number; salt: number[] };
  expect(c).toMatchObject({ scopeId: SCOPE, action: 'cancel-retire-root', rootIk: keyOf(root), memberIk: keyOf(who), epoch });
  expect(Object.keys(c).sort()).toEqual(['action', 'epoch', 'memberIk', 'rootIk', 'salt', 'scopeId']);
  expect(c.salt).toHaveLength(32);
  return linkChangeNonce(ENV.signer, SCOPE, 'cancel-retire-root', fromHex(c.rootIk), fromHex(c.memberIk), c.epoch, Uint8Array.from(c.salt));
}

/** A fresh sign-in of `who` over `nonce` (the proof). */
const proofOf = (t: Tab, run: LoginRun, who: Ref, nonce: string, over: Record<string, unknown> = {}): Promise<string> =>
  who.provider === 'google' ? g.token(tokenClaims(run.params, { sub: who.sub, nonce, jti: 'j-proof', ...over }, t.browser.timers.now)) : issuer.token(emailClaims(run.params, { sub: who.sub, nonce, jti: 'jti-proof', ...over }, t.browser.timers.now));

const stops = (b: Browser) => b.backend.removalCalls.filter((c) => c.path === '/v1/link/retire/cancel');
const walletPath = (root: Ref) => `${SCOPE}#passkey#${root.sub}#0`;
const sessionPaths = (b: Browser): string[] => [...b.backend.sessions.values()].map((s) => s.path);

/** The rest of a sign-in after the removal's screens: `leave`, then the wallet. */
async function finish(t: Tab, run: LoginRun, pending: ReturnType<Tab['request']>, n: number, root: Ref = ROOT): Promise<void> {
  expect((await notice(t, run, n)).t).toBe('leave');
  const r = await pending;
  expect(r.error).toBeUndefined();
  expect(sessionPaths(t.browser)).toContain(walletPath(root));
}

type Result = Extract<FollowNotice, { t: 'passkey_removal' }>;
/** The member's notice (slot 2) comes first, answered "That was me"; the removal's notice is the next one (slot 4). */
const MEMBER = 2;
const WAITING = 4;
const RESULT = 6;

/** A backup's sign-in up to the removal's notice: the member's notice read and answered. */
async function toWaiting(t: Tab, who: Ref): Promise<{ run: LoginRun; pending: ReturnType<Tab['request']>; n: Waiting }> {
  const { run, pending } = await signIn(t, who);
  expect(await notice(t, run, MEMBER)).toMatchObject({ t: 'member_link', rootProvider: 'passkey' });
  await reply(t, run, MEMBER, { choice: 'keep' });
  const n = (await notice(t, run, WAITING)) as Waiting;
  expect(n.t).toBe('removal_waiting');
  return { run, pending, n };
}

/** "Keep this passkey" with a good proof, up to the vault's word on it. */
async function keep(t: Tab, who: Ref, over: Record<string, unknown> = {}): Promise<{ run: LoginRun; pending: ReturnType<Tab['request']>; token: string; result: Result }> {
  const { run, pending, n } = await toWaiting(t, who);
  const token = await proofOf(t, run, who, nonceOf(n.prove as FollowProve, who, ROOT, t.browser.backend.accounts.get(keyOf(ROOT))!.epoch), over);
  await reply(t, run, WAITING, { idToken: token, as: 'proof' });
  const result = (await notice(t, run, RESULT)) as Result;
  expect(result.t).toBe('passkey_removal');
  return { run, pending, token, result };
}

describe('a backup meets its wallet’s waiting removal', () => {
  for (const who of [G, E]) {
    it(`${who.provider}: told after the member’s notice and before the wallet opens, with the date and the proof a stop needs; Continue signs in and sends nothing`, async () => {
      const { b, effectiveAtMs } = wallet();
      const t = await tab(b);
      const { run, pending, n } = await toWaiting(t, who);
      expect(n).toMatchObject({ t: 'removal_waiting', effectiveAtMs, waitMs: 7 * DAY });
      expect(Object.keys(n).sort()).toEqual(['effectiveAtMs', 'prove', 't', 'waitMs']);
      expect(n.prove?.method).toBe(who.provider);
      if (n.prove?.method === 'google') expect(n.prove.loginHint).toBe(who.sub);
      // The binding: this root, this member, the account's epoch, a salt of the vault's (checked field by field).
      nonceOf(n.prove as FollowProve, who, ROOT, b.backend.accounts.get(keyOf(ROOT))!.epoch);
      // Nothing was sent, and the wallet is not open yet.
      expect(b.backend.count('/v1/login')).toBe(0);
      expect(stops(b)).toEqual([]);
      await reply(t, run, WAITING, { choice: 'keep' });
      await finish(t, run, pending, RESULT);
      expect(stops(b)).toEqual([]);
      expect(b.backend.retirements.has(keyOf(ROOT))).toBe(true);
    });
  }

  it('says whether this very sign-in asked (`self`), and never for another sign-in’s request', async () => {
    for (const [by, who, self] of [
      [G, G, true],
      [E, E, true],
      [E, G, false],
      [ROOT, E, false],
    ] as const) {
      const { b } = wallet({ by });
      const { n } = await toWaiting(await tab(b), who);
      expect(n.self, `${by.provider} asked, ${who.provider} signs in`).toBe(self ? true : undefined);
    }
  });

  it('two notices carry two different salts (a proof is for one offer)', async () => {
    const { b } = wallet();
    const first = (await toWaiting(await tab(b), E)).n.prove as unknown as { commitment: { salt: number[] } };
    const second = (await toWaiting(await tab(b), E)).n.prove as unknown as { commitment: { salt: number[] } };
    expect(first.commitment.salt).not.toEqual(second.commitment.salt);
  });
});

describe('Keep this passkey, by a backup', () => {
  for (const who of [G, E]) {
    it(`${who.provider}: one POST /v1/link/retire/cancel with the fresh proof, then “stopped” once both providers show no removal; Close signs in on the passkey’s path`, async () => {
      const { b } = wallet();
      const epoch = b.backend.accounts.get(keyOf(ROOT))!.epoch;
      const t = await tab(b);
      const { run, pending, token, result } = await keep(t, who);
      expect(result).toEqual({ t: 'passkey_removal', action: 'keep', outcome: 'done' });
      const sent = stops(b);
      expect(sent).toHaveLength(1);
      expect(sent[0]!.outcome).toBe('stopped');
      expect(Object.keys(sent[0]!.body).sort()).toEqual(['epoch', 'jwt', 'salt']);
      expect(sent[0]!.body).toMatchObject({ jwt: token, epoch });
      expect(sent[0]!.body.salt).toHaveLength(32);
      // The chain: the removal gone, the epoch moved (the fake contract checked the nonce against this root and member).
      expect(b.backend.retirements.has(keyOf(ROOT))).toBe(false);
      expect(b.backend.accounts.get(keyOf(ROOT))!.epoch).toBe(epoch + 1);
      // Not signed in until Close.
      expect(b.backend.count('/v1/login')).toBe(0);
      await reply(t, run, RESULT, { choice: 'keep' });
      await finish(t, run, pending, RESULT + 2);
      expect(stops(b)).toHaveLength(1);
    });
  }

  // One proof per test: six whole sign-ins in one test ran past vitest's 5 s on a loaded machine.
  const refusedProofs: [string, Ref, (t: Tab, run: LoginRun, n: Waiting) => Promise<string>][] = [
    ['another Google account', G, (t, run, n) => proofOf(t, run, { provider: 'google', sub: '999000111222333444555' }, nonceOf(n.prove as FollowProve, G, ROOT, 2))],
    ['the sign-in’s own nonce', G, (t, run) => proofOf(t, run, G, run.params.nonce as string)],
    ['another salt', E, (t, run, n) => {
      const c = (n.prove as unknown as { commitment: { rootIk: string; memberIk: string; epoch: number } }).commitment;
      return proofOf(t, run, E, linkChangeNonce(ENV.signer, SCOPE, 'cancel-retire-root', fromHex(c.rootIk), fromHex(c.memberIk), c.epoch, new Uint8Array(32).fill(7)));
    }],
    ['another action (unlink)', E, (t, run, n) => {
      const c = (n.prove as unknown as { commitment: { rootIk: string; memberIk: string; epoch: number; salt: number[] } }).commitment;
      return proofOf(t, run, E, linkChangeNonce(ENV.signer, SCOPE, 'unlink', fromHex(c.rootIk), fromHex(c.memberIk), c.epoch, Uint8Array.from(c.salt)));
    }],
    ['expired', E, (t, run, n) => proofOf(t, run, E, nonceOf(n.prove as FollowProve, E, ROOT, 2), { iat: Math.floor(t.browser.timers.now / 1000) - 7200, exp: Math.floor(t.browser.timers.now / 1000) - 3600 })],
    ['the other backup’s token', G, (t, run, n) => proofOf(t, run, E, nonceOf(n.prove as FollowProve, G, ROOT, 2))],
  ];
  for (const [name, who, make] of refusedProofs) {
    it(`a proof of another account, over another nonce, expired, or of the other method (${name}) is refused by the vault: nothing is sent, nothing changed is said`, async () => {
      const { b, effectiveAtMs } = wallet();
      const t = await tab(b);
      const { run, pending, n } = await toWaiting(t, who);
      await reply(t, run, WAITING, { idToken: await make(t, run, n), as: 'proof' });
      const result = (await notice(t, run, RESULT)) as Result;
      expect(result).toEqual({ t: 'passkey_removal', action: 'keep', outcome: 'refused', code: 'token_invalid', effectiveAtMs, waitMs: 7 * DAY });
      expect(stops(b)).toEqual([]);
      expect(b.backend.retirements.has(keyOf(ROOT))).toBe(true);
      await reply(t, run, RESULT, { choice: 'keep' });
      await finish(t, run, pending, RESULT + 2);
    });
  }

  it('an answer that is neither Continue, a proof nor an error ends the sign-in: nothing is sent, no wallet opens', async () => {
    for (const bad of [{ choice: 'remove' }, { idToken: 'x.y.z' }, { choice: 'other' }] as RelayPayload[]) {
      const { b } = wallet();
      const t = await tab(b);
      const { run, pending } = await toWaiting(t, G);
      await reply(t, run, WAITING, bad);
      expect((await pending).error?.code, JSON.stringify(bad)).toBe('token_invalid');
      expect(stops(b)).toEqual([]);
      expect(sessionPaths(b)).toEqual([]);
    }
  });

  // One check per test: five whole sign-ins in one test ran past vitest's 5 s on a loaded machine.
  for (const [who, error, code] of [
    [E, 'email_cancelled', 'email_cancelled'],
    [E, 'email_code_invalid', 'email_code_invalid'],
    [E, 'something_else', 'email_cancelled'],
    [G, 'access_denied', 'google_not_proved'],
    [G, 'email_code_invalid', 'google_not_proved'],
  ] as const) {
    it(`a check that didn’t finish sends nothing and is said so (I): the code step’s own reason, Google’s never passed on (${who.provider}, ${error})`, async () => {
      const { b, effectiveAtMs } = wallet();
      const t = await tab(b);
      const { run, pending } = await toWaiting(t, who);
      await reply(t, run, WAITING, { error });
      expect(await notice(t, run, RESULT)).toEqual({ t: 'passkey_removal', action: 'keep', outcome: 'refused', code, effectiveAtMs, waitMs: 7 * DAY });
      expect(stops(b)).toEqual([]);
      await reply(t, run, RESULT, { choice: 'keep' });
      await finish(t, run, pending, RESULT + 2);
      expect(b.backend.retirements.has(keyOf(ROOT))).toBe(true);
    });
  }

  it('a window that can’t store its next page’s keys ends the sign-in (storage_unavailable), nothing sent', async () => {
    const { b } = wallet();
    const t = await tab(b);
    const { run, pending } = await toWaiting(t, G);
    await reply(t, run, WAITING, { error: 'storage_unavailable' });
    expect((await pending).error?.code).toBe('storage_unavailable');
    expect(stops(b)).toEqual([]);
  });
});

describe('fail closed: what the vault says comes from both NEAR providers, never from the API’s answer alone', () => {
  /** The fallback provider goes on showing the wallet as it was when the test called this. */
  function freeze(b: Browser, who: Ref): void {
    const account = structuredClone(b.backend.accountView(who.provider, who.sub));
    b.backend.viewLies.set(RPC_FALLBACK, (m, a) => (m === 'get_account' && a.provider === who.provider && a.sub === who.sub ? account : undefined));
  }

  it('the API says it worked, one provider still shows the removal: “can’t tell” (unchecked), never “stopped”', async () => {
    const { b } = wallet();
    const t = await tab(b);
    const { run, pending, n } = await toWaiting(t, G);
    const token = await proofOf(t, run, G, nonceOf(n.prove as FollowProve, G, ROOT, 2));
    freeze(b, G);
    await reply(t, run, WAITING, { idToken: token, as: 'proof' });
    expect(await notice(t, run, RESULT)).toEqual({ t: 'passkey_removal', action: 'keep', outcome: 'unknown', code: 'unchecked' });
    expect(stops(b).map((c) => c.outcome)).toEqual(['stopped']);
    // The sign-in goes on (this sign-in opens the wallet either way).
    await reply(t, run, RESULT, { choice: 'keep' });
    await finish(t, run, pending, RESULT + 2);
  });

  it('the API says it worked and no provider answers: “can’t tell”', async () => {
    const { b } = wallet();
    const t = await tab(b);
    const { run, n } = await toWaiting(t, E);
    const token = await proofOf(t, run, E, nonceOf(n.prove as FollowProve, E, ROOT, 2));
    b.backend.removalAnswer = () => {
      b.backend.rpcDown.add(RPC_FALLBACK);
      return null;
    };
    await reply(t, run, WAITING, { idToken: token, as: 'proof' });
    expect(await notice(t, run, RESULT)).toEqual({ t: 'passkey_removal', action: 'keep', outcome: 'unknown', code: 'unchecked' });
  });

  it('the API lies that it worked (nothing landed): the chain still shows the removal, so “can’t tell”, with nothing claimed', async () => {
    const { b } = wallet();
    b.backend.removalAnswer = () => ({ response: new Response(JSON.stringify({ result: null, nearTx: 'x', requestId: 'rq' }), { status: 200, headers: { 'content-type': 'application/json' } }) });
    const { result } = await keep(await tab(b), G);
    expect(result).toEqual({ t: 'passkey_removal', action: 'keep', outcome: 'unknown', code: 'unchecked' });
    expect(b.backend.retirements.has(keyOf(ROOT))).toBe(true);
  });

  it('a refusal that changed nothing says so with the removal’s date (N, M): a limit, a pause, a contract without removals, a stale epoch; a code the vault doesn’t know is “can’t tell”', async () => {
    for (const [response, code] of [
      [() => apiError(429, 'rate_limited'), 'rate_limited'],
      [() => apiError(503, 'contract_paused'), 'contract_paused'],
      [() => apiError(404, 'not_found'), 'not_found'],
      [() => apiError(422, 'link_refused', { reason: 'stale_epoch' }), 'stale_epoch'],
      [() => apiError(401, 'token_invalid'), 'token_invalid'],
    ] as const) {
      const { b, effectiveAtMs } = wallet();
      b.backend.removalAnswer = () => ({ response: response() });
      const { result } = await keep(await tab(b), E);
      expect(result, code).toEqual({ t: 'passkey_removal', action: 'keep', outcome: 'refused', code, effectiveAtMs, waitMs: 7 * DAY });
      expect(b.backend.retirements.has(keyOf(ROOT))).toBe(true);
    }
    const { b, effectiveAtMs } = wallet();
    b.backend.removalAnswer = () => ({ response: apiError(500, 'some_new_code') });
    expect((await keep(await tab(b), E)).result).toEqual({ t: 'passkey_removal', action: 'keep', outcome: 'unknown', code: 'some_new_code', effectiveAtMs, waitMs: 7 * DAY });
  });

  it('too late: the removal took force first (L, dated by the chain); Close still signs the backup in', async () => {
    const { b } = wallet();
    const t = await tab(b);
    const { run, pending, n } = await toWaiting(t, G);
    const token = await proofOf(t, run, G, nonceOf(n.prove as FollowProve, G, ROOT, 2));
    const at = b.timers.now - 1;
    b.backend.retirements.set(keyOf(ROOT), { ...waitingBy(keyOf(ROOT), at), in_force: true, in_force_at_ms: at });
    await reply(t, run, WAITING, { idToken: token, as: 'proof' });
    expect(await notice(t, run, RESULT)).toEqual({ t: 'passkey_removal', action: 'keep', outcome: 'late', code: 'sign_in_removed', effectiveAtMs: at, waitMs: 7 * DAY });
    await reply(t, run, RESULT, { choice: 'keep' });
    await finish(t, run, pending, RESULT + 2);
  });

  it('“too late” or “nothing to stop” from the API while the chain still shows this removal waiting: “can’t tell”, not the API’s word', async () => {
    for (const response of [() => apiError(409, 'sign_in_removed'), () => apiError(422, 'link_refused', { reason: 'no_removal' })]) {
      const { b, effectiveAtMs } = wallet();
      b.backend.removalAnswer = () => ({ response: response() });
      const { result } = await keep(await tab(b), G);
      expect(result).toMatchObject({ outcome: 'unknown', effectiveAtMs, waitMs: 7 * DAY });
    }
  });

  it('someone else stopped it first: “nothing to stop” (J), only once both providers show none', async () => {
    const { b } = wallet();
    const t = await tab(b);
    const { run, n } = await toWaiting(t, E);
    const token = await proofOf(t, run, E, nonceOf(n.prove as FollowProve, E, ROOT, 2));
    b.backend.retirements.delete(keyOf(ROOT));
    await reply(t, run, WAITING, { idToken: token, as: 'proof' });
    expect(await notice(t, run, RESULT)).toEqual({ t: 'passkey_removal', action: 'keep', outcome: 'none', code: 'no_removal' });
    expect(stops(b).map((c) => c.outcome)).toEqual(['refused']);
  });

  it('a lost answer: stopped if both providers show it landed, else “can’t tell”; another removal than the offered one: “can’t tell”', async () => {
    // Landed, the answer lost.
    let w = wallet();
    w.b.backend.removalAnswer = () => ({ response: apiError(504, 'near_timeout'), landed: true });
    expect((await keep(await tab(w.b), G)).result).toEqual({ t: 'passkey_removal', action: 'keep', outcome: 'done' });
    // Not landed.
    w = wallet();
    w.b.backend.removalAnswer = () => ({ response: apiError(504, 'near_timeout') });
    expect((await keep(await tab(w.b), G)).result).toMatchObject({ outcome: 'unknown', code: 'near_timeout', effectiveAtMs: w.effectiveAtMs });
    // Ours ended and a new one began meanwhile (another `requested_at_ms`).
    w = wallet();
    const b = w.b;
    b.backend.removalAnswer = () => {
      b.backend.retirements.set(keyOf(ROOT), { ...waitingBy(keyOf(E), b.timers.now + 7 * DAY), requested_at_ms: b.timers.now });
      return { response: apiError(429, 'rate_limited') };
    };
    expect((await keep(await tab(b), G)).result).toMatchObject({ outcome: 'unknown', code: 'rate_limited' });
  });

  it('this sign-in was removed from the wallet meanwhile: “can’t tell” (the account is no longer the offered one)', async () => {
    const { b } = wallet();
    b.backend.removalAnswer = () => {
      const account = b.backend.accounts.get(keyOf(ROOT))!;
      account.members = account.members.filter((m) => m.key !== keyOf(G));
      account.epoch += 1;
      return { response: apiError(422, 'link_refused', { reason: 'not_in_account' }) };
    };
    expect((await keep(await tab(b), G)).result).toMatchObject({ outcome: 'unknown', code: 'not_in_account' });
  });
});

describe('when no stop can be offered, the notice still shows, with Continue only', () => {
  it('the providers disagree about the account, or one doesn’t answer: no `prove`; a proof sent anyway ends the sign-in, nothing relayed', async () => {
    for (const breakIt of [
      (b: Browser) => b.backend.viewLies.set(RPC_FALLBACK, (m, a) => (m === 'get_account' && a.provider === 'google' ? { ...(b.backend.accountView('google', SUB) as object), epoch: 99 } : undefined)),
      (b: Browser) => b.backend.viewLies.set(RPC_FALLBACK, (m, a) => (m === 'get_account' && a.provider === 'google' ? { ...(b.backend.accountView('google', SUB) as object), retirement: waitingBy(keyOf(E), b.timers.now + 2 * DAY) } : undefined)),
      (b: Browser) => b.backend.viewLies.set(RPC_FALLBACK, (m, a) => (m === 'get_account' && a.provider === 'google' ? null : undefined)),
    ]) {
      const { b, effectiveAtMs } = wallet();
      breakIt(b);
      const t = await tab(b);
      const { run, pending, n } = await toWaiting(t, G);
      expect(n).toEqual({ t: 'removal_waiting', effectiveAtMs, waitMs: 7 * DAY });
      // A window that answers with a proof all the same.
      await reply(t, run, WAITING, { idToken: await proofOf(t, run, G, 'A'.repeat(43)), as: 'proof' });
      expect((await pending).error?.code).toBe('token_invalid');
      expect(stops(b)).toEqual([]);
      expect(sessionPaths(b)).toEqual([]);
    }
  });

  it('Continue signs in', async () => {
    const { b } = wallet();
    b.backend.viewLies.set(RPC_FALLBACK, (m, a) => (m === 'get_account' && a.provider === 'email' ? { ...(b.backend.accountView('email', EMAIL_SUB) as object), epoch: 99 } : undefined));
    const t = await tab(b);
    const { run, pending, n } = await toWaiting(t, E);
    expect(n.prove).toBeUndefined();
    await reply(t, run, WAITING, { choice: 'keep' });
    await finish(t, run, pending, RESULT);
  });
});

describe('whether a removal waits is never one NEAR provider’s word (D1048)', () => {
  const RPC = ENV.rpc;
  /** `endpoint` shows the wallet with no removal: in the member's own view, its account, or both. */
  function hides(b: Browser, endpoint: string, who: Ref, methods: string[]): void {
    b.backend.viewLies.set(endpoint, (m, a) => {
      if (!methods.includes(m) || a.provider !== who.provider || a.sub !== who.sub) return undefined;
      const v = structuredClone(m === 'get_identity' ? b.backend.identityView(who.provider, who.sub) : b.backend.accountView(who.provider, who.sub)) as Record<string, unknown>;
      delete v.retirement;
      return v;
    });
  }
  /** The sign-in up to the notice after the member's. */
  async function next(b: Browser, who: Ref): Promise<{ t: Tab; run: LoginRun; pending: ReturnType<Tab['request']>; n: FollowNotice }> {
    const t = await tab(b);
    const { run, pending } = await signIn(t, who);
    expect((await notice(t, run, MEMBER)).t).toBe('member_link');
    await reply(t, run, MEMBER, { choice: 'keep' });
    return { t, run, pending, n: await notice(t, run, WAITING) };
  }

  for (const who of [G, E]) {
    it(`${who.provider}: the first provider hides the removal from the member’s own view only: both providers’ account shows it, so the notice comes with its date, Continue only`, async () => {
      const { b, effectiveAtMs } = wallet();
      hides(b, RPC, who, ['get_identity']);
      const { t, run, pending, n } = await next(b, who);
      expect(n).toEqual({ t: 'removal_waiting', effectiveAtMs, waitMs: 7 * DAY });
      await reply(t, run, WAITING, { choice: 'keep' });
      await finish(t, run, pending, RESULT);
      expect(stops(b)).toEqual([]);
    });

    it(`${who.provider}: one provider hides the removal everywhere (a lie, or a lag): never silently nothing: “couldn’t check”, Continue signs in`, async () => {
      for (const endpoint of [RPC, RPC_FALLBACK]) {
        const { b, effectiveAtMs } = wallet();
        hides(b, endpoint, who, ['get_identity', 'get_account']);
        const { t, run, pending, n } = await next(b, who);
        // The first provider's own view is the one the vault holds: hidden there, nothing dates it; hidden on the
        // second only, the first's view still shows it.
        expect(n).toEqual(endpoint === RPC ? { t: 'removal_unchecked' } : { t: 'removal_waiting', effectiveAtMs, waitMs: 7 * DAY });
        await reply(t, run, WAITING, { choice: 'keep' });
        await finish(t, run, pending, RESULT);
        expect(stops(b)).toEqual([]);
      }
    });
  }

  it('no removal in the member’s view and the account unreadable on both providers (one down, or naming another account): “couldn’t check”', async () => {
    for (const breakIt of [
      (b: Browser) => b.backend.viewLies.set(RPC_FALLBACK, (m, a) => (m === 'get_account' && a.provider === 'google' ? null : undefined)),
      (b: Browser) => b.backend.viewLies.set(RPC_FALLBACK, (m, a) => (m === 'get_account' && a.provider === 'google' ? { ...(b.backend.accountView('google', SUB) as object), retirement: waitingBy(keyOf(E), b.timers.now + 2 * DAY) } : undefined)),
    ]) {
      const { b } = wallet({ none: true });
      breakIt(b);
      const { t, run, pending, n } = await next(b, G);
      expect(n).toEqual({ t: 'removal_unchecked' });
      await reply(t, run, WAITING, { choice: 'keep' });
      await finish(t, run, pending, RESULT);
    }
  });

  it('“couldn’t check” takes Continue only: a proof or an error ends the sign-in, nothing relayed, no wallet opened', async () => {
    for (const [answer, code] of [
      [async (t: Tab, run: LoginRun): Promise<RelayPayload> => ({ idToken: await proofOf(t, run, G, 'A'.repeat(43)), as: 'proof' }), 'token_invalid'],
      [async (): Promise<RelayPayload> => ({ error: 'email_cancelled' }), 'login_cancelled'],
    ] as [(t: Tab, run: LoginRun) => Promise<RelayPayload>, string][]) {
      const { b } = wallet();
      hides(b, RPC, G, ['get_identity', 'get_account']);
      const { t, run, pending, n } = await next(b, G);
      expect(n).toEqual({ t: 'removal_unchecked' });
      await reply(t, run, WAITING, await answer(t, run));
      expect((await pending).error?.code).toBe(code);
      expect(stops(b)).toEqual([]);
      expect(sessionPaths(b)).toEqual([]);
    }
  });

  it('one provider says the waiting removal is already in force: its word alone drops nothing', async () => {
    const forced = (b: Browser, m: 'get_identity' | 'get_account', at: number) => {
      const v = structuredClone(m === 'get_identity' ? b.backend.identityView('google', SUB) : b.backend.accountView('google', SUB)) as Record<string, unknown>;
      return { ...v, retirement: { ...(v.retirement as object), in_force: true, in_force_at_ms: at } };
    };
    // The first provider, in the member's view and the account: nothing dates it, so "couldn't check".
    {
      const { b, effectiveAtMs } = wallet();
      b.backend.viewLies.set(RPC, (m, a) => ((m === 'get_identity' || m === 'get_account') && a.provider === 'google' ? forced(b, m, effectiveAtMs) : undefined));
      const { t, run, pending, n } = await next(b, G);
      expect(n).toEqual({ t: 'removal_unchecked' });
      await reply(t, run, WAITING, { choice: 'keep' });
      await finish(t, run, pending, RESULT);
    }
    // The first provider in the member's view only: both providers' account shows it waiting, so it is said, dated.
    {
      const { b, effectiveAtMs } = wallet();
      b.backend.viewLies.set(RPC, (m, a) => (m === 'get_identity' && a.provider === 'google' ? forced(b, m, effectiveAtMs) : undefined));
      expect((await next(b, G)).n).toEqual({ t: 'removal_waiting', effectiveAtMs, waitMs: 7 * DAY });
    }
    // The second provider's account only: the first's view still shows it waiting.
    {
      const { b, effectiveAtMs } = wallet();
      b.backend.viewLies.set(RPC_FALLBACK, (m, a) => (m === 'get_account' && a.provider === 'google' ? forced(b, m, effectiveAtMs) : undefined));
      expect((await next(b, G)).n).toEqual({ t: 'removal_waiting', effectiveAtMs, waitMs: 7 * DAY });
    }
  });

  it('“A passkey was removed” needs both providers: one view’s word that a removal is in force keeps the member’s older line', async () => {
    // A waiting removal the first provider calls in force (view only, then view and account): no `rootRemoved`.
    for (const methods of [['get_identity'], ['get_identity', 'get_account']]) {
      const { b, effectiveAtMs } = wallet();
      b.backend.viewLies.set(RPC, (m, a) => {
        if (!methods.includes(m) || a.provider !== 'google') return undefined;
        const v = structuredClone(m === 'get_identity' ? b.backend.identityView('google', SUB) : b.backend.accountView('google', SUB)) as Record<string, unknown>;
        return { ...v, retirement: { ...(v.retirement as object), in_force: true, in_force_at_ms: effectiveAtMs } };
      });
      const t = await tab(b);
      const { run } = await signIn(t, G);
      const member = await notice(t, run, MEMBER);
      expect(member.t).toBe('member_link');
      expect(member).not.toHaveProperty('rootRemoved');
    }
    // In force on the chain, the second provider's account not answering: the older line too.
    const { b, root } = wallet({ none: true });
    const at = b.timers.now - DAY;
    b.backend.retirements.set(keyOf(root), { ...waitingBy(keyOf(G), at), in_force: true, in_force_at_ms: at, recorded: true });
    b.backend.viewLies.set(RPC_FALLBACK, (m, a) => (m === 'get_account' && a.provider === 'google' ? null : undefined));
    const t = await tab(b);
    const { run } = await signIn(t, G);
    expect(await notice(t, run, MEMBER)).not.toHaveProperty('rootRemoved');
  });

  it('the providers show two different waiting removals: the earlier date is said, Continue only', async () => {
    const { b, effectiveAtMs } = wallet();
    const earlier = effectiveAtMs - DAY / 2;
    b.backend.viewLies.set(RPC, (m, a) => (m === 'get_identity' && a.provider === 'google' ? { ...(b.backend.identityView('google', SUB) as object), retirement: waitingBy(keyOf(ROOT), effectiveAtMs + DAY) } : undefined));
    b.backend.retirements.set(keyOf(ROOT), waitingBy(keyOf(ROOT), earlier));
    const { n } = await next(b, G);
    expect(n).toEqual({ t: 'removal_waiting', effectiveAtMs: earlier, waitMs: 7 * DAY });
  });

  it('the device’s clock decides nothing but Keep: a removal the chain shows waiting, inside the margin or past its date on this clock, is still said, Continue only', async () => {
    for (const at of [(now: number) => now + PASSKEY_REMOVAL_MARGIN_MS, (now: number) => now - 1]) {
      const { b, effectiveAtMs } = wallet({ effectiveAtMs: at });
      const { t, run, pending, n } = await next(b, G);
      expect(n).toEqual({ t: 'removal_waiting', effectiveAtMs, waitMs: 7 * DAY });
      // A proof sent anyway ends the sign-in: no stop was offered.
      await reply(t, run, WAITING, { idToken: await proofOf(t, run, G, 'A'.repeat(43)), as: 'proof' });
      expect((await pending).error?.code).toBe('token_invalid');
      expect(stops(b)).toEqual([]);
    }
    // Outside the margin: Keep is offered.
    const { b } = wallet({ effectiveAtMs: (now) => now + PASSKEY_REMOVAL_MARGIN_MS + 5_000 });
    expect((await toWaiting(await tab(b), G)).n.prove).toBeDefined();
  });
});

describe('nothing changes where there is nothing to say', () => {
  /** A backup's sign-in with only the member's notice: the next notice is `leave`. */
  async function plain(o: Setup, who: Ref = G): Promise<Browser> {
    const { b, root } = wallet(o);
    const t = await tab(b, o);
    const { run, pending } = await signIn(t, who);
    expect((await notice(t, run, MEMBER)).t).toBe('member_link');
    await reply(t, run, MEMBER, { choice: 'keep' });
    await finish(t, run, pending, WAITING, root);
    expect(stops(b)).toEqual([]);
    return b;
  }

  it('no removal: no notice', async () => {
    await plain({ none: true });
    await plain({ none: true }, E);
  });

  it('a removal in force: no notice (the backup opens the wallet as before)', async () => {
    const { b, root } = wallet({ none: true });
    const at = b.timers.now - DAY;
    b.backend.retirements.set(keyOf(root), { ...waitingBy(keyOf(G), at), in_force: true, in_force_at_ms: at, recorded: true });
    const t = await tab(b);
    const { run, pending } = await signIn(t, E);
    // D1048: the member's notice says the passkey was removed, and when (never that it opens the wallet).
    const member = await notice(t, run, MEMBER);
    expect(member).toMatchObject({ t: 'member_link', method: 'email', rootProvider: 'passkey', how: 'chosen', rootRemoved: { atMs: at, waitMs: 7 * DAY } });
    expect(Object.keys((member as { rootRemoved: object }).rootRemoved).sort()).toEqual(['atMs', 'waitMs']);
    await reply(t, run, MEMBER, { choice: 'keep' });
    await finish(t, run, pending, WAITING, root);
  });

  it('the member’s notice names a removed passkey only for a removal in force: not while one waits, not with none, never for a wallet made with Google', async () => {
    for (const o of [{}, { none: true as const }]) {
      const { b } = wallet(o);
      const t = await tab(b);
      const { run } = await signIn(t, G);
      const member = await notice(t, run, MEMBER);
      expect(member.t).toBe('member_link');
      expect(member).not.toHaveProperty('rootRemoved');
    }
  });

  it('a build without passkeys, or a page on an older SDK: the backup is refused as before (root_unsupported), no notice, nothing sent', async () => {
    for (const o of [{ env: OFF_ENV }, { sdk: '0.7.0' }, { sdk: null }] as Setup[]) {
      const { b } = wallet(o);
      const t = await tab(b, o);
      const { pending } = await signIn(t, G);
      expect((await pending).error, JSON.stringify(o.sdk ?? 'off')).toMatchObject({ code: 'login_method_unavailable', data: { reason: 'root_unsupported' } });
      expect(stops(b)).toEqual([]);
      expect(sessionPaths(b)).toEqual([]);
    }
  });

  it('a wallet made with Google: its email member’s sign-in has no removal notice', async () => {
    const b = new Browser();
    enableEmail(b.backend, issuer);
    b.backend.opened.add(keyOf(G));
    b.backend.link(G, E, { active: true, effectiveAtMs: b.timers.now - DAY });
    const t = await tab(b);
    const { run, pending } = await signIn(t, E);
    expect((await notice(t, run, MEMBER)).t).toBe('member_link');
    await reply(t, run, MEMBER, { choice: 'keep' });
    expect((await notice(t, run, WAITING)).t).toBe('leave');
    expect((await pending).error).toBeUndefined();
  });
});
