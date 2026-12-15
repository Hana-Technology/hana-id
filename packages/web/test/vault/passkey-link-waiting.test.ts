// Passkey linking piece 2 (D1059 answer 7, D1063; the design's gap 3b): an email that waits to join a wallet made with
// a passkey (a later backup, added with the passkey's own proof) signs in during the wait. The login still ends
// `link_pending`; the popup is offered D864's "Cancel this link", naming "a passkey" (`provider: 'passkey'`), only
// where this vault holds a passkey wallet's session at all (`passkeyWalletsOpen`: the build's switch and SDK 0.8.0 or
// later). Everywhere else the popup gets the plain `link_pending` stop, as before, byte for byte.
//
// What is pinned here: the offer and its commitment (the passkey's identity key as the root); the proof must be this
// email's, over exactly the offered nonce (the login's own token, another email, a Google token, or a code over
// another root, action, epoch or salt relays nothing); a link that moved on relays nothing; "now active" leads to
// D865's removal of this email; and the gate, with every env manifest in envs/ off.
import {
  type FollowNotice,
  type RelayPayload,
  decryptRelayValue,
  encryptRelayPayload,
  followSlot,
  fromHex,
  identityKeyHex,
  isFollowNotice,
  linkChangeNonce,
} from '@hana-id/core';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { hanaEnv, loadManifests } from '../../scripts/gen-envs.ts';
import type { HanaEnv } from '../../src/hana-env.ts';
import { LINK_LANDED_READS } from '../../src/vault/login.ts';
import { passkeyWalletsOpen } from '../../src/vault/passkey.ts';
import {
  Browser,
  EMAIL_ENV,
  EMAIL_SUB,
  ENV,
  type EmailIssuer,
  type Google,
  type LoginRun,
  RPC_FALLBACK,
  SCOPE,
  type Tab,
  apiError,
  emailClaims,
  emailIssuer,
  enableEmail,
  google,
  popupHello,
  readyTab,
  tokenClaims,
} from './harness.ts';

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
/** A build with passkeys on, the email issuer and two NEAR providers. */
const PK_EMAIL_ENV: HanaEnv = Object.freeze({ ...EMAIL_ENV, rpcFallback: RPC_FALLBACK, passkey: { rpId: RP_ID } });
/** The same build without the passkey switch (every env today). */
const EMAIL_ENV2: HanaEnv = Object.freeze({ ...EMAIL_ENV, rpcFallback: RPC_FALLBACK });
const SDK = '0.8.0';
const OLD_SDKS = ['0.0.0', '0.5.2', '0.7.0', '0.7.9'];

const P = { provider: 'passkey', sub: 'ab'.repeat(32) };
const E = { provider: 'email', sub: EMAIL_SUB };
const keyOf = (r: { provider: string; sub: string }) => identityKeyHex(SCOPE, r.provider, r.sub);

async function notice(t: Tab, run: LoginRun, n: number): Promise<FollowNotice> {
  const { id } = followSlot(run.params.followKey as Uint8Array, n);
  return decryptRelayValue(run.params.relayKey as Uint8Array, id, await t.browser.backend.takeRelay(id), isFollowNotice);
}
async function answer(t: Tab, run: LoginRun, n: number, payload: RelayPayload): Promise<void> {
  const { id } = followSlot(run.params.followKey as Uint8Array, n + 1);
  t.browser.backend.writeRelayValue(id, await encryptRelayPayload(run.params.relayKey as Uint8Array, id, payload));
}

/** A wallet made with the passkey P (its path opened), with E as a later backup still waiting to start working at `at`. */
function waitingBrowser(at: number): Browser {
  const b = new Browser();
  enableEmail(b.backend, issuer);
  b.backend.app = { ...b.backend.app, loginMethods: ['google', 'email', 'passkey'] };
  b.backend.opened.add(keyOf(P));
  b.backend.link(P, E, { active: false, effectiveAtMs: at, auto: false });
  return b;
}

/** E's email sign-in during the wait: the partner's answer and the popup's notice in slot 2. */
async function emailSignIn(o: { env?: HanaEnv; sdk?: string; at?: number; setup?: (b: Browser) => void } = {}) {
  const at = o.at ?? 1_800_090_000_000;
  const b = waitingBrowser(at);
  o.setup?.(b);
  const t = await readyTab(b, { googleJwk: g.jwk, env: o.env ?? PK_EMAIL_ENV, sdk: o.sdk ?? SDK });
  tabs.push(t);
  const pending = t.request('hana_login', { method: 'email' });
  const run = await popupHello(t);
  const sessionToken = await issuer.token(emailClaims(run.params, {}, t.browser.timers.now));
  await b.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: sessionToken });
  const reply = await pending;
  const n = await notice(t, run, 2);
  return { b, t, run, reply, n, at, sessionToken };
}

/** The offered sign-in, with the nonce its proof must carry and the issuer's token for one more code to this email. */
async function offered(o: Parameters<typeof emailSignIn>[0] = {}) {
  const r = await emailSignIn(o);
  expect(r.n.t).toBe('link_waiting');
  const c = (r.n as unknown as { prove: { commitment: { rootIk: string; memberIk: string; epoch: number; salt: number[] } } }).prove.commitment;
  const nonce = linkChangeNonce(ENV.signer, SCOPE, 'cancel', fromHex(c.rootIk), fromHex(c.memberIk), c.epoch, Uint8Array.from(c.salt));
  const proof = (over: Record<string, unknown> = {}) => issuer.token(emailClaims(r.run.params, { nonce, jti: 'jti-email-2', ...over }, r.t.browser.timers.now));
  return { ...r, c, nonce, proof };
}

const members = (b: Browser) => b.backend.accounts.get(keyOf(P))?.members ?? [];
const changeCalls = (b: Browser) => b.backend.calls.filter((c) => c.path === '/v1/link/cancel' || c.path === '/v1/link/unlink');

describe('passkey linking piece 2: the waiting email of a passkey wallet cancels the link itself', () => {
  it('offered in a passkey build on SDK 0.8.0: link_pending to the partner, and the popup’s link_waiting names a passkey, with the cancel for this email only', async () => {
    const { b, reply, n, at } = await emailSignIn();
    expect(reply.error).toMatchObject({ code: 'link_pending', data: { effectiveAtMs: at } });
    expect(n).toMatchObject({ t: 'link_waiting', provider: 'passkey', effectiveAtMs: at });
    // The proof it asks for: an email code over the link_change cancel nonce, the passkey's identity key as the root.
    expect((n as Extract<FollowNotice, { t: 'link_waiting' }>).prove).toMatchObject({ method: 'email', purpose: 'link_change', commitment: { scopeId: SCOPE, action: 'cancel', rootIk: keyOf(P), memberIk: keyOf(E), epoch: 1 } });
    expect((n as unknown as { prove: { commitment: { salt: number[] } } }).prove.commitment.salt).toHaveLength(32);
    // Neither identity's sub, nor anything that would open the wallet, reaches the popup.
    expect(JSON.stringify(n)).not.toContain(P.sub);
    expect(JSON.stringify(n)).not.toContain(EMAIL_SUB);
    expect(changeCalls(b)).toEqual([]);
    expect(b.backend.count('/v1/login')).toBe(0);
  });

  it('the right proof: cancel_link for this email, relayed once; “cancelled”; the passkey wallet keeps no member', async () => {
    const { b, t, run, proof } = await offered();
    const jwt = await proof();
    await answer(t, run, 2, { idToken: jwt, as: 'proof' });
    expect(await notice(t, run, 4)).toEqual({ t: 'link_cancel', outcome: 'cancelled' });
    const calls = b.backend.calls.filter((c) => c.path === '/v1/link/cancel');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.body).toEqual({ jwt, memberKey: keyOf(E), epoch: 1, salt: expect.any(Array) });
    expect(members(b)).toEqual([]);
  });

  it('only this email’s proof over exactly the offered nonce: the login’s own token, another email, a Google token, or another root, action, epoch or salt relays nothing', async () => {
    const cases = ['session', 'other_email', 'google', 'root', 'action', 'epoch', 'salt'] as const;
    for (const bad of cases) {
      const { b, t, run, proof, sessionToken, nonce, c } = await offered();
      const other = (action: string, rootIk: string, epoch: number, salt: number[]) => linkChangeNonce(ENV.signer, SCOPE, action as 'cancel', fromHex(rootIk), fromHex(c.memberIk), epoch, Uint8Array.from(salt));
      const idToken =
        bad === 'session'
          ? sessionToken
          : bad === 'other_email'
            ? await proof({ sub: 'e1.someone-else' })
            : bad === 'google'
              ? await g.token(tokenClaims({ nonce }, {}, t.browser.timers.now))
              : await proof({
                  nonce:
                    bad === 'root'
                      ? other('cancel', keyOf({ provider: 'google', sub: '1234' }), c.epoch, c.salt)
                      : bad === 'action'
                        ? other('unlink', c.rootIk, c.epoch, c.salt)
                        : bad === 'epoch'
                          ? other('cancel', c.rootIk, c.epoch + 1, c.salt)
                          : other('cancel', c.rootIk, c.epoch, c.salt.map((x) => x ^ 1)),
                });
      await answer(t, run, 2, { idToken, as: 'proof' });
      expect(await notice(t, run, 4), bad).toEqual({ t: 'stop', code: 'token_invalid' });
      expect(changeCalls(b), bad).toEqual([]);
      expect(members(b), bad).toHaveLength(1);
    }
  });

  it('a link that moved on while the code was typed relays nothing: already cancelled, another epoch, now in another account', async () => {
    const moves: [string, (b: Browser) => void, FollowNotice][] = [
      [
        'cancelled meanwhile (by the passkey, piece 1)',
        (b) => {
          members(b).splice(0);
          b.backend.accounts.get(keyOf(P))!.epoch += 1;
        },
        { t: 'link_cancel', outcome: 'already_cancelled' },
      ],
      ['another epoch', (b) => void (b.backend.accounts.get(keyOf(P))!.epoch += 1), { t: 'link_cancel', outcome: 'not_cancelled', code: 'stale_epoch' }],
      [
        'waiting on another wallet’s link now',
        (b) => {
          members(b).splice(0);
          b.backend.link({ provider: 'passkey', sub: 'cd'.repeat(32) }, E, { active: false, effectiveAtMs: 1_800_090_000_000, auto: false });
        },
        { t: 'link_cancel', outcome: 'not_cancelled', code: 'stale_epoch' },
      ],
    ];
    for (const [name, move, want] of moves) {
      const { b, t, run, proof } = await offered();
      move(b);
      await answer(t, run, 2, { idToken: await proof(), as: 'proof' });
      expect(await notice(t, run, 4), name).toEqual(want);
      expect(changeCalls(b), name).toEqual([]);
    }
  });

  it('a lost answer after the cancel landed: the chain shows it gone, so “cancelled”', async () => {
    const { b, t, run, proof } = await offered();
    b.backend.overrides.set('/v1/link/cancel', () => {
      members(b).splice(0);
      return apiError(503, 'near_unavailable');
    });
    await answer(t, run, 2, { idToken: await proof(), as: 'proof' });
    expect(await notice(t, run, 4)).toEqual({ t: 'link_cancel', outcome: 'cancelled' });
  });

  it('“now active” (the wait ended meanwhile): nothing cancelled, then D865’s removal of this email from the passkey wallet', async () => {
    const { b, t, run, proof } = await offered();
    members(b)[0]!.active = true;
    await answer(t, run, 2, { idToken: await proof(), as: 'proof' });
    expect(await notice(t, run, 4)).toEqual({ t: 'link_cancel', outcome: 'now_active' });
    expect(changeCalls(b)).toEqual([]);
    await answer(t, run, 4, { choice: 'remove' });
    const r = (await notice(t, run, 6)) as Extract<FollowNotice, { t: 'member_remove' }>;
    const c = (r.prove as unknown as { commitment: { action: string; rootIk: string; memberIk: string; epoch: number; salt: number[] } }).commitment;
    expect(c).toMatchObject({ action: 'unlink', rootIk: keyOf(P), memberIk: keyOf(E), epoch: 1 });
    const nonce = linkChangeNonce(ENV.signer, SCOPE, 'unlink', fromHex(c.rootIk), fromHex(c.memberIk), c.epoch, Uint8Array.from(c.salt));
    await answer(t, run, 6, { idToken: await issuer.token(emailClaims(run.params, { nonce, jti: 'jti-email-9' }, t.browser.timers.now)), as: 'proof' });
    expect(await notice(t, run, 8)).toEqual({ t: 'member_removed', outcome: 'removed' });
    expect(b.backend.calls.filter((x) => x.path === '/v1/link/unlink')).toHaveLength(1);
    expect(b.backend.count('/v1/link/cancel')).toBe(0);
    expect(members(b)).toEqual([]);
  });
});

// Security review of PR 394 (L1, L2): for a passkey wallet, "cancelled" and "already cancelled" only once both NEAR
// providers show this email gone from the passkey's account, never the API's word or one provider's alone.
describe('passkey linking piece 2: what became of the cancel, from both providers', () => {
  const ok = () => new Response(JSON.stringify({ result: null, nearTx: 'tx', requestId: 'rq' }), { status: 200, headers: { 'content-type': 'application/json' } });
  const accountReads = (b: Browser, endpoint: string) => b.backend.rpcCalls.filter((c) => c.endpoint === endpoint && (c.params as { method_name?: string }).method_name === 'get_account').length;

  it('the API said done but the chain still shows the link: can’t tell (`unchecked`), never “cancelled”', async () => {
    const { b, t, run, proof } = await offered();
    b.backend.overrides.set('/v1/link/cancel', () => ok());
    await answer(t, run, 2, { idToken: await proof(), as: 'proof' });
    expect(await notice(t, run, 4)).toEqual({ t: 'link_cancel', outcome: 'unknown', code: 'unchecked' });
    expect(members(b)).toHaveLength(1);
  });

  it('the providers disagree after the cancel (one shows it gone, the other still waiting, every read): `unchecked`, read again first', async () => {
    const { b, t, run, proof } = await offered();
    const before = b.backend.accountView('passkey', P.sub);
    b.backend.viewLies.set(RPC_FALLBACK, (method, args) => (method === 'get_account' && args.provider === 'passkey' ? before : undefined));
    const n0 = accountReads(b, RPC_FALLBACK);
    await answer(t, run, 2, { idToken: await proof(), as: 'proof' });
    expect(await notice(t, run, 4)).toEqual({ t: 'link_cancel', outcome: 'unknown', code: 'unchecked' });
    // It landed on chain (the primary's answer is true): only the second provider lies.
    expect(members(b)).toEqual([]);
    expect(accountReads(b, RPC_FALLBACK) - n0).toBeGreaterThanOrEqual(LINK_LANDED_READS);
  });

  it('a provider a block behind (still waiting on its first read, gone on the next): “cancelled”', async () => {
    const { b, t, run, proof } = await offered();
    const before = b.backend.accountView('passkey', P.sub);
    let stale = 1;
    b.backend.overrides.set('/v1/link/cancel', () => {
      members(b).splice(0);
      b.backend.accounts.get(keyOf(P))!.epoch += 1;
      b.backend.viewLies.set(RPC_FALLBACK, (method, args) => (method === 'get_account' && args.provider === 'passkey' && stale-- > 0 ? before : undefined));
      return ok();
    });
    await answer(t, run, 2, { idToken: await proof(), as: 'proof' });
    expect(await notice(t, run, 4)).toEqual({ t: 'link_cancel', outcome: 'cancelled' });
  });

  it('the API said done and a provider doesn’t answer: `unchecked`', async () => {
    const { b, t, run, proof } = await offered();
    b.backend.overrides.set('/v1/link/cancel', () => {
      members(b).splice(0);
      b.backend.rpcDown.add(new URL(RPC_FALLBACK).origin);
      return ok();
    });
    await answer(t, run, 2, { idToken: await proof(), as: 'proof' });
    expect(await notice(t, run, 4)).toEqual({ t: 'link_cancel', outcome: 'unknown', code: 'unchecked' });
  });

  it('“already cancelled” on one provider’s word (the vault’s read shows it gone, the other provider still waiting): `unchecked`, nothing relayed', async () => {
    const { b, t, run, proof } = await offered();
    const waiting = b.backend.accountView('passkey', P.sub);
    // The cancel happened (by the passkey, piece 1), but the second provider still shows the link waiting.
    members(b).splice(0);
    b.backend.accounts.get(keyOf(P))!.epoch += 1;
    b.backend.viewLies.set(RPC_FALLBACK, (method, args) => (method === 'get_account' && args.provider === 'passkey' ? waiting : undefined));
    await answer(t, run, 2, { idToken: await proof(), as: 'proof' });
    expect(await notice(t, run, 4)).toEqual({ t: 'link_cancel', outcome: 'unknown', code: 'unchecked' });
    expect(changeCalls(b)).toEqual([]);
  });

  it('a lying vault RPC says “own” while both providers’ accounts still hold the waiting email: `unchecked`, nothing relayed', async () => {
    const { b, t, run, proof } = await offered();
    b.backend.viewLies.set(EMAIL_ENV.rpc, (method, args) => (method === 'get_identity' && args.provider === 'email' ? { key: keyOf(E), status: 'own', opened: false, account_epoch: 0 } : undefined));
    await answer(t, run, 2, { idToken: await proof(), as: 'proof' });
    expect(await notice(t, run, 4)).toEqual({ t: 'link_cancel', outcome: 'unknown', code: 'unchecked' });
    expect(changeCalls(b)).toEqual([]);
    expect(members(b)).toHaveLength(1);
  });

  it('the NEAR re-read fails before the relay: `unknown` (near_unavailable), nothing relayed', async () => {
    const { b, t, run, proof } = await offered();
    // Every provider fails this email's get_identity from now on (the proof's own check reads only the email keys).
    b.backend.identityView = () => {
      throw new TypeError('Failed to fetch');
    };
    await answer(t, run, 2, { idToken: await proof(), as: 'proof' });
    expect(await notice(t, run, 4)).toEqual({ t: 'link_cancel', outcome: 'unknown', code: 'near_unavailable' });
    expect(changeCalls(b)).toEqual([]);
  });

  it('an API refusal while the chain still shows the link waiting: “not cancelled” with its code', async () => {
    const { b, t, run, proof } = await offered();
    b.backend.overrides.set('/v1/link/cancel', () => apiError(422, 'contract_rejected'));
    await answer(t, run, 2, { idToken: await proof(), as: 'proof' });
    expect(await notice(t, run, 4)).toEqual({ t: 'link_cancel', outcome: 'not_cancelled', code: 'link_refused' });
    expect(members(b)).toHaveLength(1);
  });

  it('an API refusal while one provider shows the link gone and the other doesn’t: `unknown`, never “cancelled”', async () => {
    const { b, t, run, proof } = await offered();
    const waiting = b.backend.accountView('passkey', P.sub);
    b.backend.overrides.set('/v1/link/cancel', () => {
      members(b).splice(0);
      b.backend.viewLies.set(RPC_FALLBACK, (method, args) => (method === 'get_account' && args.provider === 'passkey' ? waiting : undefined));
      return apiError(422, 'link_refused');
    });
    await answer(t, run, 2, { idToken: await proof(), as: 'proof' });
    expect(await notice(t, run, 4)).toEqual({ t: 'link_cancel', outcome: 'unknown', code: 'link_refused' });
  });
});

describe('passkey linking piece 2: the gate (the passkey switch and SDK 0.8.0)', () => {
  /** The plain stop D864 sends when it offers nothing, as the bytes the popup decrypts. */
  const plainStop = (at: number) => JSON.stringify({ t: 'stop', code: 'link_pending', effectiveAtMs: at });

  it('a build without the switch, or a page on an older SDK: the plain link_pending stop, byte for byte, and the same answer to the partner', async () => {
    const offeredRun = await emailSignIn();
    for (const [name, o] of [
      ['switch off, SDK 0.8.0', { env: EMAIL_ENV2, sdk: SDK }],
      ...OLD_SDKS.map((sdk) => [`switch on, SDK ${sdk}`, { env: PK_EMAIL_ENV, sdk }] as const),
      ...OLD_SDKS.map((sdk) => [`switch off, SDK ${sdk}`, { env: EMAIL_ENV2, sdk }] as const),
    ] as const) {
      const { b, t, run, reply, n, at } = await emailSignIn(o);
      expect(JSON.stringify(n), name).toBe(plainStop(at));
      // The partner's answer is the one it gets where a cancel is offered: the login ends link_pending either way.
      expect(reply.error, name).toEqual(offeredRun.reply.error);
      // Nothing more is written: the channel's later slots stay empty, and no change is sent.
      await new Promise((r) => setTimeout(r, 30));
      for (const slot of [3, 4]) expect(t.browser.backend.relay.has(followSlot(run.params.followKey as Uint8Array, slot).id), `${name} slot ${slot}`).toBe(false);
      expect(changeCalls(b), name).toEqual([]);
    }
  });

  it('a Google root still gets D864’s offer in a build without the switch (unchanged)', async () => {
    const b = new Browser();
    enableEmail(b.backend, issuer);
    const G = { provider: 'google', sub: '1234567890' };
    b.backend.opened.add(keyOf(G));
    b.backend.link(G, E, { active: false, effectiveAtMs: 1_800_090_000_000 });
    const t = await readyTab(b, { googleJwk: g.jwk, env: EMAIL_ENV2, sdk: SDK });
    tabs.push(t);
    const pending = t.request('hana_login', { method: 'email' });
    const run = await popupHello(t);
    await b.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: await issuer.token(emailClaims(run.params, {}, t.browser.timers.now)) });
    expect((await pending).error?.code).toBe('link_pending');
    expect(await notice(t, run, 2)).toMatchObject({ t: 'link_waiting', provider: 'google', prove: { commitment: { rootIk: keyOf(G) } } });
  });

  it('only sandbox-dev switches passkeys on (D1068): its pages on SDK 0.8.0 or later get this, every other env’s none', () => {
    const manifests = loadManifests();
    expect(manifests.length).toBeGreaterThan(0);
    for (const m of manifests) {
      const env = hanaEnv(m);
      const on = m.name === 'sandbox-dev';
      if (on) expect(env?.passkey, m.name).toEqual({ rpId: new URL(m.authOrigin!).hostname });
      else expect(env ?? {}, m.name).not.toHaveProperty('passkey');
      for (const sdk of [SDK, '0.9.0', '1.0.0']) expect(passkeyWalletsOpen((env ?? {}) as HanaEnv, sdk), `${m.name} ${sdk}`).toBe(on);
      for (const sdk of OLD_SDKS) expect(passkeyWalletsOpen((env ?? {}) as HanaEnv, sdk), `${m.name} ${sdk}`).toBe(false);
    }
    expect(manifests.map((m) => m.name)).toContain('sandbox-dev');
  });
});
