// Passkey linking piece 1 (D1059, the design's gap 3a; D1037's pattern): after a sign-in with the wallet's own passkey,
// the banners "A sign-in method was added" carry Cancel (a waiting backup) and Remove (an active one), proved by that
// passkey. The vault offers the change (the member's key, the epoch, a fresh salt, an end time, the credential), the
// window signs the `link_change` nonce of the action its button names, and the vault recomputes the nonce from its own
// offer, checks the answer under the record this sign-in was checked under, relays POST /v1/link/cancel or /unlink,
// and says "done" only when both NEAR providers show the member gone.
import { p256 } from '@noble/curves/nist';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  type FollowNotice,
  type LinkBanner,
  type PasskeyChangeProve,
  type RelayPasskeyAnswer,
  base64UrlDecode,
  base64UrlEncode,
  decryptRelayValue,
  followSlot,
  fromHex,
  identityKeyHex,
  isFollowNotice,
  linkChangeNonce,
  sha256,
  toHex,
  utf8,
} from '@hana-id/core';
import { PASSKEY_ALG_ES256, ordinaryChallenge, passkeyAud, passkeyChallengeText, passkeyCred, passkeyKeyId, passkeySessionNonce, passkeySignedMessage, registeringChallenge } from '@hana-id/core/passkey';
import type { HanaEnv } from '../../src/hana-env.ts';
import { AFTERWORD_MS, FollowChannel, LINK_LANDED_READS, PASSKEY_BANNER_NOTICES } from '../../src/vault/login.ts';
import { Browser, ENV, type Google, type LoginRun, RPC_FALLBACK, SCOPE, type Tab, google, persisted, popupHello, readyTab, tokenClaims } from './harness.ts';

let g: Google;
const tabs: Tab[] = [];
beforeAll(async () => {
  g = await google();
});
afterEach(() => {
  for (const t of tabs.splice(0)) {
    t.close();
    t.browser.timers.dispose();
  }
});

const RP_ID = new URL(ENV.authOrigin).hostname;
const PK_ENV: HanaEnv = Object.freeze({ ...ENV, rpcFallback: RPC_FALLBACK, passkey: { rpId: RP_ID } });
const SDK = '0.8.0';
const DAY = 86_400_000;

function passkeyBrowser(): Browser {
  const b = new Browser();
  b.backend.app = { ...b.backend.app, loginMethods: ['google', 'passkey'] };
  b.backend.clientScopes.set(`passkey|${passkeyAud(SCOPE)}`, SCOPE);
  b.backend.passkeyConfig = { origins: [[RP_ID, ENV.authOrigin]], pending_origins: [] };
  return b;
}

async function tab(browser: Browser): Promise<Tab> {
  const t = await readyTab(browser, { googleJwk: g.jwk, env: PK_ENV, sdk: SDK });
  tabs.push(t);
  return t;
}

interface Device {
  credentialId: Uint8Array;
  key: Uint8Array;
  sign(message: Uint8Array): Promise<Uint8Array>;
}

function esDevice(): Device {
  const priv = p256.utils.randomPrivateKey();
  return { credentialId: crypto.getRandomValues(new Uint8Array(16)), key: p256.getPublicKey(priv, true), sign: async (m) => p256.sign(sha256(m), priv, { prehash: false, lowS: true }).toDERRawBytes() };
}
const subOf = (d: Device): string => toHex(passkeyKeyId(PASSKEY_ALG_ES256, d.key));
const rootIkOf = (d: Device): string => identityKeyHex(SCOPE, 'passkey', subOf(d));

function record(b: Browser, d: Device): void {
  b.backend.passkeyRecords.set(`${toHex(passkeyCred(d.credentialId))}|${subOf(d)}`, { alg: PASSKEY_ALG_ES256, key: toHex(d.key) });
  b.backend.opened.add(rootIkOf(d));
}

async function sign(d: Device, claims: { aud: string; expiresAtMs: number; nonce: Uint8Array }, form: 'ordinary' | 'registering' = 'ordinary'): Promise<RelayPasskeyAnswer> {
  const challenge = form === 'ordinary' ? ordinaryChallenge(claims) : registeringChallenge(claims, { cred: passkeyCred(d.credentialId), alg: PASSKEY_ALG_ES256, key: d.key });
  const clientData = utf8(JSON.stringify({ type: 'webauthn.get', challenge: passkeyChallengeText(challenge), origin: ENV.authOrigin, crossOrigin: false }));
  const authData = new Uint8Array(37);
  authData.set(sha256(utf8(RP_ID)));
  authData[32] = 0x05;
  const sig = await d.sign(passkeySignedMessage(authData, clientData));
  return {
    form,
    id: base64UrlEncode(d.credentialId),
    authData: base64UrlEncode(authData),
    clientData: base64UrlEncode(clientData),
    sig: base64UrlEncode(sig),
    ...(form === 'registering' ? { key: { alg: PASSKEY_ALG_ES256, key: base64UrlEncode(d.key) } } : {}),
  };
}

function signIn(d: Device, run: LoginRun, form: 'ordinary' | 'registering' = 'ordinary'): Promise<RelayPasskeyAnswer> {
  const p = run.params;
  const nonce = passkeySessionNonce({ signer: p.signer as string, scopeId: SCOPE, sessionPublicKey: p.sessionPublicKey as Uint8Array, expiresAtMs: p.expiresAtMs as number, keyIndex: p.keyIndex as number, maxUses: p.maxUses as number, salt: p.salt as Uint8Array });
  return sign(d, { aud: passkeyAud(SCOPE), expiresAtMs: p.passkeyExpiresAtMs as number, nonce }, form);
}

/**
 * The window's answer to a banner's passkey action: the challenge rebuilt from the commitment with the action the
 * button names (as passkey-device.ts `linkChangeChallenge` does). `over` builds a wrong one.
 */
function changeAnswer(d: Device, p: PasskeyChangeProve, action: 'cancel' | 'unlink', over: { memberIk?: string; epoch?: number; salt?: number[]; expiresAtMs?: number; signer?: string } = {}): Promise<RelayPasskeyAnswer> {
  const c = p.commitment;
  const nonce = base64UrlDecode(linkChangeNonce(over.signer ?? ENV.signer, SCOPE, action, fromHex(c.rootIk), fromHex(over.memberIk ?? c.memberIk), over.epoch ?? c.epoch, Uint8Array.from(over.salt ?? c.salt)));
  return sign(d, { aud: passkeyAud(SCOPE), expiresAtMs: over.expiresAtMs ?? p.expiresAtMs, nonce });
}

async function start(t: Tab): Promise<{ run: LoginRun; pending: ReturnType<Tab['request']> }> {
  const pending = t.request('hana_login');
  pending.catch(() => undefined);
  const run = await popupHello(t);
  return { run, pending };
}

const relay = (t: Tab, run: LoginRun, a: RelayPasskeyAnswer) => t.browser.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { passkey: a });
function reply(t: Tab, run: LoginRun, n: number, payload: Parameters<Browser['backend']['writeRelay']>[2]): Promise<void> {
  const { id } = followSlot(run.params.followKey as Uint8Array, n + 1);
  return t.browser.backend.writeRelay(id, run.params.relayKey as Uint8Array, payload);
}
async function notice(t: Tab, run: LoginRun, n: number): Promise<FollowNotice> {
  const { id } = followSlot(run.params.followKey as Uint8Array, n);
  return decryptRelayValue(run.params.relayKey as Uint8Array, id, await t.browser.backend.takeRelay(id), isFollowNotice);
}

const G = { provider: 'google', sub: 'g-backup' };
const E = { provider: 'email', sub: 'e1.backupbackupbackupbackupbackupbackupbackupb' };
const keyOf = (who: { provider: string; sub: string }) => identityKeyHex(SCOPE, who.provider, who.sub);

/** A passkey wallet with a waiting Google backup and an active email one (added a day ago), signed in with its passkey. */
async function signedIn(o: { prepare?: (b: Browser, d: Device) => void; members?: 'both' | 'google' | 'email' } = {}) {
  const b = passkeyBrowser();
  const d = esDevice();
  record(b, d);
  const root = { provider: 'passkey', sub: subOf(d) };
  const members = o.members ?? 'both';
  if (members !== 'email') b.backend.link(root, G, { active: false, effectiveAtMs: b.backend.serverNow() + DAY, auto: false });
  if (members !== 'google') b.backend.link(root, E, { active: true, effectiveAtMs: b.backend.serverNow() - DAY, auto: false });
  o.prepare?.(b, d);
  const t = await tab(b);
  const { run, pending } = await start(t);
  await relay(t, run, await signIn(d, run));
  const leave = (await notice(t, run, 2)) as Extract<FollowNotice, { t: 'leave' }>;
  expect((await pending).error).toBeUndefined();
  await persisted(t);
  const done = (await notice(t, run, 4)) as Extract<FollowNotice, { t: 'done' }>;
  return { b, d, t, run, leave, done };
}

const bannerOf = (done: Extract<FollowNotice, { t: 'done' }>, provider: string): LinkBanner => done.banners.find((x) => x.provider === provider) as LinkBanner;
const proveOf = (done: Extract<FollowNotice, { t: 'done' }>, provider: string): PasskeyChangeProve => bannerOf(done, provider).action!.prove as PasskeyChangeProve;
const changeCalls = (b: Browser) => b.backend.calls.filter((c) => c.path === '/v1/link/cancel' || c.path === '/v1/link/unlink');
const membersOf = (b: Browser, d: Device) => b.backend.accounts.get(rootIkOf(d))?.members.map((m) => m.provider) ?? [];
const settle = () => new Promise((r) => setTimeout(r, 30));
/** Until the page has been told `provider`'s sign-in was removed (`linkChanged`). */
const removedReported = (t: Tab, provider: string) =>
  t.waitUntil(() => t.events.some((e) => e.event === 'linkChanged' && (e.data as { provider?: string; status?: string }).provider === provider && (e.data as { status?: string }).status === 'removed'), `linkChanged: ${provider} removed`);

describe('the offer', () => {
  it('the wallet’s own passkey: Cancel for the waiting backup, Remove for the active one, each the passkey form of the proof', async () => {
    const { b, d, leave, done } = await signedIn();
    // `leave` names the banners without any action (no proof is asked there).
    expect(leave.banners.every((x) => x.action === undefined)).toBe(true);
    const cancel = bannerOf(done, 'google');
    const remove = bannerOf(done, 'email');
    expect(cancel).toMatchObject({ status: 'pending', fresh: false, action: { kind: 'cancel' } });
    expect(remove).toMatchObject({ status: 'active', fresh: false, action: { kind: 'unlink' } });
    for (const [banner, member] of [
      [cancel, G],
      [remove, E],
    ] as const) {
      const p = banner.action!.prove as PasskeyChangeProve;
      expect(p.method).toBe('passkey');
      expect(p.purpose).toBe('link_change');
      // The commitment names no action: the window's button does.
      expect(Object.keys(p.commitment).sort()).toEqual(['epoch', 'memberIk', 'rootIk', 'salt']);
      expect(p.commitment).toMatchObject({ rootIk: rootIkOf(d), memberIk: keyOf(member), epoch: b.backend.accounts.get(rootIkOf(d))!.epoch });
      expect(p.commitment.salt).toHaveLength(32);
      expect(p.credentialId).toBe(base64UrlEncode(d.credentialId));
      expect(p.expiresAtMs).toBe(Math.floor(b.timers.now) + 600_000);
    }
    // A fresh salt per action.
    expect((cancel.action!.prove as PasskeyChangeProve).commitment.salt).not.toEqual((remove.action!.prove as PasskeyChangeProve).commitment.salt);
    // Nothing is sent until the window answers.
    expect(changeCalls(b)).toEqual([]);
  });

  it('an older active backup (past its first 7 days) is the root’s quiet line, with Remove proved by the passkey too', async () => {
    const { done } = await signedIn({
      members: 'google',
      prepare: (b, d) => b.backend.link({ provider: 'passkey', sub: subOf(d) }, E, { active: true, effectiveAtMs: b.backend.serverNow() - 30 * DAY, auto: false }),
    });
    expect(bannerOf(done, 'email').action).toMatchObject({ kind: 'unlink', prove: { method: 'passkey' } });
  });

  it('a passkey whose removal waits (the sign-in went on with Continue) still gets the offer', async () => {
    const b = passkeyBrowser();
    const d = esDevice();
    record(b, d);
    const root = { provider: 'passkey', sub: subOf(d) };
    b.backend.link(root, G, { active: false, effectiveAtMs: b.backend.serverNow() + DAY, auto: false });
    const effectiveAtMs = b.timers.now + DAY;
    b.backend.retirements.set(rootIkOf(d), { requested_by: rootIkOf(d), requested_at_ms: effectiveAtMs - 7 * DAY, effective_at_ms: effectiveAtMs, in_force: false, in_force_at_ms: null, recorded: false });
    const t = await tab(b);
    const { run, pending } = await start(t);
    await relay(t, run, await signIn(d, run));
    expect((await notice(t, run, 2)).t).toBe('passkey_check');
    await reply(t, run, 2, { choice: 'keep' });
    expect((await notice(t, run, 4)).t).toBe('leave');
    expect((await pending).error).toBeUndefined();
    await persisted(t);
    const done = (await notice(t, run, 6)) as Extract<FollowNotice, { t: 'done' }>;
    expect(bannerOf(done, 'google').action).toMatchObject({ kind: 'cancel', prove: { method: 'passkey' } });
  });

  it('never once the account shows the passkey’s removal in force: the banners carry no action', async () => {
    const { done } = await signedIn({
      prepare: (b, d) => {
        // The removal takes force once the wallet has loaded (after the sign-in and its contract call): the banners'
        // read sees it.
        b.backend.rpcGate = () => {
          if (b.backend.count('/v1/login') > 0) b.backend.retirements.set(rootIkOf(d), { requested_by: rootIkOf(d), requested_at_ms: 1, effective_at_ms: 2, in_force: true, in_force_at_ms: 2, recorded: true });
          return undefined;
        };
      },
    });
    expect(done.banners.length).toBeGreaterThan(0);
    expect(done.banners.every((x) => x.action === undefined)).toBe(true);
  });

  it('never on a sign-up (a registering answer: no record to check a change under)', async () => {
    const b = passkeyBrowser();
    const d = esDevice();
    const t = await tab(b);
    const { run, pending } = await start(t);
    await relay(t, run, await signIn(d, run, 'registering'));
    expect((await notice(t, run, 2)).t).toBe('leave');
    expect((await pending).error).toBeUndefined();
    await persisted(t);
    // The sign-up has no backup in this run; the point is the offer's rule: an action only with the record.
    const done = (await notice(t, run, 4)) as Extract<FollowNotice, { t: 'done' }>;
    expect(done.banners.every((x) => x.action === undefined)).toBe(true);
  });

  // Security review of PR 389 (M1): the offer rests on both NEAR providers, never the vault's one RPC.
  // One lie per test: three whole sign-ins in one test ran past vitest's 5 s on a loaded machine.
  const lies: [string, (v: Record<string, unknown>) => unknown][] = [
    ['a member hidden', (v) => ({ ...v, members: (v.members as { provider: string }[]).filter((m) => m.provider !== 'google') })],
    ['a member redated', (v) => ({ ...v, members: (v.members as Record<string, unknown>[]).map((m) => ({ ...m, effective_at_ms: 1 })) })],
    // The same member key under another label: the waiting Google backup shown as an active email sign-in.
    ['a member relabelled', (v) => ({ ...v, members: (v.members as Record<string, unknown>[]).map((m) => (m.provider === 'google' ? { ...m, provider: 'email', active: true } : m)) })],
  ];
  for (const [what, lie] of lies) {
    it(`one provider lying once the wallet has loaded (${what}): banners from the vault’s RPC, no action`, async () => {
      const { done } = await signedIn({
        prepare: (b, d) => {
          b.backend.viewLies.set(RPC_FALLBACK, (method, args) => {
            if (method !== 'get_account' || args.provider !== 'passkey' || b.backend.count('/v1/login') === 0) return undefined;
            const v = b.backend.accountView('passkey', subOf(d));
            return v ? lie(v) : undefined;
          });
        },
      });
      expect(done.banners.length).toBeGreaterThan(0);
      expect(done.banners.every((x) => x.action === undefined)).toBe(true);
    });
  }

  it('a provider down once the wallet has loaded (one provider decides nothing): no action', async () => {
    const { done } = await signedIn({
      prepare: (b) => {
        // Any read after the sign-in's contract call takes the second provider down, before the banners' read.
        b.backend.rpcGate = (body, endpoint) => {
          if (b.backend.count('/v1/login') > 0) b.backend.rpcDown.add(RPC_FALLBACK);
          return endpoint === RPC_FALLBACK && b.backend.count('/v1/login') > 0 && (body.params as { method_name?: string }).method_name === 'get_account' ? Promise.reject(new TypeError('Failed to fetch')) : undefined;
        };
      },
    });
    expect(done.banners.every((x) => x.action === undefined)).toBe(true);
  });

  it('the offer is inert where the build has no passkey (the env’s switch off): the passkey’s answer opens nothing, no change is offered or sent', async () => {
    const b = passkeyBrowser();
    const d = esDevice();
    record(b, d);
    const root = { provider: 'passkey', sub: subOf(d) };
    b.backend.link(root, G, { active: false, effectiveAtMs: b.backend.serverNow() + DAY, auto: false });
    const t = await readyTab(b, { googleJwk: g.jwk, env: { ...PK_ENV, passkey: undefined } as HanaEnv, sdk: SDK });
    tabs.push(t);
    const { run, pending } = await start(t);
    expect(run.params).not.toHaveProperty('passkeyExpiresAtMs');
    await relay(t, run, await sign(d, { aud: passkeyAud(SCOPE), expiresAtMs: b.timers.now + 60_000, nonce: new Uint8Array(32) }));
    await settle();
    await t.request('hana_cancelLogin');
    expect((await pending).error).toBeDefined();
    expect(b.backend.passkeyLogins).toEqual([]);
    expect(changeCalls(b)).toEqual([]);
    expect(JSON.stringify(t.portMessages)).not.toContain('link_change');
  });

  it('only while the channel has room for the change’s outcome (its last word and one more)', () => {
    expect(PASSKEY_BANNER_NOTICES).toBe(2);
    const api = { writeRelay: async () => undefined } as never;
    const ch = new FollowChannel(api, { setTimeout: () => 0, clearTimeout: () => undefined } as never, new Uint8Array(32), new Uint8Array(32));
    // Slots 2..12: six notices. With five written, one is left: no room for an offer and its outcome.
    for (let i = 0; i < 4; i++) void ch.notice({ t: 'early_new' });
    expect(ch.hasRoom(PASSKEY_BANNER_NOTICES)).toBe(true);
    void ch.notice({ t: 'early_new' });
    expect(ch.hasRoom(PASSKEY_BANNER_NOTICES)).toBe(false);
  });
});

describe('taking it', () => {
  it('Cancel: the passkey’s answer over the `cancel` nonce; POST /v1/link/cancel with that proof; the backup gone on both providers; the partner hears it', async () => {
    const { b, d, t, run, done } = await signedIn();
    const p = proveOf(done, 'google');
    await reply(t, run, 4, { passkey: await changeAnswer(d, p, 'cancel') });
    expect(await notice(t, run, 6)).toEqual({ t: 'done', banners: [] });
    expect(changeCalls(b).map((c) => c.path)).toEqual(['/v1/link/cancel']);
    const body = changeCalls(b)[0]!.body as Record<string, unknown>;
    expect((body.jwt as string).startsWith('passkey:')).toBe(true);
    expect(body).toMatchObject({ memberKey: keyOf(G), epoch: p.commitment.epoch, salt: p.commitment.salt });
    expect(b.backend.removalCalls.map((c) => c.outcome)).toEqual(['cancelled']);
    expect(membersOf(b, d)).toEqual(['email']);
    // Both providers were read after the change.
    const reads = b.backend.rpcCalls.filter((c) => (c.params as { method_name?: string }).method_name === 'get_account').map((c) => c.endpoint);
    expect(new Set(reads)).toEqual(new Set([ENV.rpc, RPC_FALLBACK]));
    // The partner hears it after the change's last word reaches the window: wait for that report, not a fixed 30 ms.
    await removedReported(t, 'google');
    expect(t.events.filter((e) => e.event === 'linkChanged').at(-1)?.data).toMatchObject({ provider: 'google', status: 'removed' });
    expect(JSON.stringify(t.portMessages)).not.toContain(subOf(d));
  });

  it('Remove: the `unlink` nonce; POST /v1/link/unlink; the backup unlinked (every session of the wallet cut off: the contract’s rule)', async () => {
    const { b, d, t, run, done } = await signedIn();
    await reply(t, run, 4, { passkey: await changeAnswer(d, proveOf(done, 'email'), 'unlink') });
    expect(await notice(t, run, 6)).toEqual({ t: 'done', banners: [] });
    expect(changeCalls(b).map((c) => c.path)).toEqual(['/v1/link/unlink']);
    expect(b.backend.removalCalls.map((c) => c.outcome)).toEqual(['unlinked']);
    expect(membersOf(b, d)).toEqual(['google']);
    expect(b.backend.accounts.get(rootIkOf(d))!.unlinked).toEqual([keyOf(E)]);
    await removedReported(t, 'email');
    expect(t.events.filter((e) => e.event === 'linkChanged').at(-1)?.data).toMatchObject({ provider: 'email', status: 'removed' });
  });

  // One answer per test: three whole sign-ins in one test ran past vitest's 5 s on a loaded machine.
  const runs: [string, (x: Awaited<ReturnType<typeof signedIn>>) => Promise<unknown>][] = [
    ['Done’s keep', (x) => reply(x.t, x.run, 4, { choice: 'keep' })],
    ['a token', async (x) => reply(x.t, x.run, 4, { idToken: await g.token(tokenClaims(x.run.params, { nonce: 'n'.repeat(43) }, x.t.browser.timers.now)), as: 'proof' })],
    ['a registering answer', async (x) => reply(x.t, x.run, 4, { passkey: { ...(await changeAnswer(x.d, proveOf(x.done, 'google'), 'cancel')), form: 'registering', key: { alg: PASSKEY_ALG_ES256, key: base64UrlEncode(x.d.key) } } })],
  ];
  for (const [what, go] of runs) {
    it(`any answer that is not this passkey’s ordinary answer sends nothing (${what})`, async () => {
      const x = await signedIn();
      await go(x);
      await settle();
      expect(changeCalls(x.b)).toEqual([]);
      expect(membersOf(x.b, x.d).sort()).toEqual(['email', 'google']);
    });
  }
});

describe('every doubt stops it before anything is sent', () => {
  async function refused(answer: (x: Awaited<ReturnType<typeof signedIn>>) => Promise<RelayPasskeyAnswer>, code = 'token_invalid') {
    const x = await signedIn();
    await reply(x.t, x.run, 4, { passkey: await answer(x) });
    expect(await notice(x.t, x.run, 6)).toEqual({ t: 'stop', code });
    expect(changeCalls(x.b)).toEqual([]);
    expect(membersOf(x.b, x.d).sort()).toEqual(['email', 'google']);
  }

  it('a proof for another action than the one offered (Remove for the waiting backup, Cancel for the active one)', async () => {
    await refused((x) => changeAnswer(x.d, proveOf(x.done, 'google'), 'unlink'));
    await refused((x) => changeAnswer(x.d, proveOf(x.done, 'email'), 'cancel'));
  });

  // One wrong proof per test: five whole sign-ins in one test ran past vitest's 5 s on a loaded machine.
  for (const [what, over] of [
    ['another member', () => ({ memberIk: 'ab'.repeat(32) })],
    ['another epoch', (x) => ({ epoch: proveOf(x.done, 'google').commitment.epoch + 1 })],
    ['another salt', () => ({ salt: Array.from({ length: 32 }, () => 7) })],
    ['another end time', (x) => ({ expiresAtMs: proveOf(x.done, 'google').expiresAtMs + 1 })],
    ['another signer', () => ({ signer: 'other.testnet' })],
  ] as [string, (x: Awaited<ReturnType<typeof signedIn>>) => Parameters<typeof changeAnswer>[3]][]) {
    it(`a proof for ${what}`, async () => {
      await refused((x) => changeAnswer(x.d, proveOf(x.done, 'google'), 'cancel', over(x)));
    });
  }

  it('another passkey than the one that signed in, even one with its own record and wallet: “Wrong passkey.” (`passkey_mismatch`)', async () => {
    await refused(async (x) => {
      const other = esDevice();
      record(x.b, other);
      return changeAnswer(other, proveOf(x.done, 'google'), 'cancel');
    }, 'passkey_mismatch');
  });

  it('the same credential id with another key (a forged answer): refused', async () => {
    await refused(async (x) => {
      const forged = { ...esDevice(), credentialId: x.d.credentialId };
      return changeAnswer(forged, proveOf(x.done, 'google'), 'cancel');
    });
  });
});

describe('what became of it: from the chain on both providers, never the API’s word alone', () => {
  it('the API said done but the member is still there on chain: can’t tell (`unchecked`), nothing claimed', async () => {
    const x = await signedIn();
    x.b.backend.removalAnswer = () => ({ response: new Response(JSON.stringify({ result: null, nearTx: 'tx', requestId: 'rq' }), { status: 200, headers: { 'content-type': 'application/json' } }) });
    await reply(x.t, x.run, 4, { passkey: await changeAnswer(x.d, proveOf(x.done, 'google'), 'cancel') });
    expect(await notice(x.t, x.run, 6)).toEqual({ t: 'stop', code: 'unchecked' });
    await settle();
    expect(x.t.events.filter((e) => e.event === 'linkChanged' && (e.data as { status?: string }).status === 'removed')).toEqual([]);
  });

  it('the API said done and a provider doesn’t answer: can’t tell (`unchecked`)', async () => {
    const x = await signedIn();
    x.b.backend.removalAnswer = () => {
      x.b.backend.rpcDown.add(RPC_FALLBACK);
      return { response: new Response(JSON.stringify({ result: null, nearTx: 'tx', requestId: 'rq' }), { status: 200, headers: { 'content-type': 'application/json' } }), landed: true };
    };
    await reply(x.t, x.run, 4, { passkey: await changeAnswer(x.d, proveOf(x.done, 'google'), 'cancel') });
    expect(await notice(x.t, x.run, 6)).toEqual({ t: 'stop', code: 'unchecked' });
  });

  // Security review of PR 389 (L1, L2).
  it('the providers disagree after the change (one shows the member gone, the other still there, every read): can’t tell (`unchecked`)', async () => {
    const x = await signedIn();
    const before = x.b.backend.accountView('passkey', subOf(x.d));
    x.b.backend.removalAnswer = () => {
      x.b.backend.viewLies.set(RPC_FALLBACK, (method, args) => (method === 'get_account' && args.provider === 'passkey' ? before : undefined));
      return { response: new Response(JSON.stringify({ result: null, nearTx: 'tx', requestId: 'rq' }), { status: 200, headers: { 'content-type': 'application/json' } }), landed: true };
    };
    await reply(x.t, x.run, 4, { passkey: await changeAnswer(x.d, proveOf(x.done, 'google'), 'cancel') });
    expect(await notice(x.t, x.run, 6)).toEqual({ t: 'stop', code: 'unchecked' });
    expect(membersOf(x.b, x.d)).toEqual(['email']);
    // Read again, as linkLanded does, before saying it can't tell.
    const reads = x.b.backend.rpcCalls.filter((c) => (c.params as { method_name?: string }).method_name === 'get_account' && c.endpoint === RPC_FALLBACK);
    expect(reads.length).toBeGreaterThanOrEqual(LINK_LANDED_READS);
    await settle();
    expect(x.t.events.filter((e) => e.event === 'linkChanged' && (e.data as { status?: string }).status === 'removed')).toEqual([]);
  });

  it('a provider a block behind (the member still there on its first read, gone on the next): done, not “We couldn’t check”', async () => {
    const x = await signedIn();
    const before = x.b.backend.accountView('passkey', subOf(x.d));
    let stale = 1;
    x.b.backend.removalAnswer = () => {
      x.b.backend.viewLies.set(RPC_FALLBACK, (method, args) => (method === 'get_account' && args.provider === 'passkey' && stale-- > 0 ? before : undefined));
      return { response: new Response(JSON.stringify({ result: null, nearTx: 'tx', requestId: 'rq' }), { status: 200, headers: { 'content-type': 'application/json' } }), landed: true };
    };
    await reply(x.t, x.run, 4, { passkey: await changeAnswer(x.d, proveOf(x.done, 'google'), 'cancel') });
    expect(await notice(x.t, x.run, 6)).toEqual({ t: 'done', banners: [] });
  });

  it('a refusal is not read again (nothing can have landed): one read, its code', async () => {
    const x = await signedIn();
    x.b.backend.removalAnswer = () => ({ response: new Response(JSON.stringify({ error: 'x', code: 'contract_rejected', requestId: 'rq' }), { status: 422, headers: { 'content-type': 'application/json' } }) });
    const readsBefore = () => x.b.backend.rpcCalls.filter((c) => (c.params as { method_name?: string }).method_name === 'get_account' && c.endpoint === RPC_FALLBACK).length;
    const n0 = readsBefore();
    await reply(x.t, x.run, 4, { passkey: await changeAnswer(x.d, proveOf(x.done, 'google'), 'cancel') });
    expect(await notice(x.t, x.run, 6)).toEqual({ t: 'stop', code: 'link_refused' });
    // The answer's own check reads the settings, not the account: one account read on each provider.
    expect(readsBefore() - n0).toBe(1);
  });

  it('a lost answer (a 5xx) whose change landed: done, as both providers show it', async () => {
    const x = await signedIn();
    x.b.backend.removalAnswer = () => ({ response: new Response(JSON.stringify({ error: 'x', code: 'internal', requestId: 'rq' }), { status: 500, headers: { 'content-type': 'application/json' } }), landed: true });
    await reply(x.t, x.run, 4, { passkey: await changeAnswer(x.d, proveOf(x.done, 'email'), 'unlink') });
    expect(await notice(x.t, x.run, 6)).toEqual({ t: 'done', banners: [] });
    expect(membersOf(x.b, x.d)).toEqual(['google']);
  });

  it('a lost answer that didn’t land: the API’s code (the window can’t tell either), never “it failed”', async () => {
    const x = await signedIn();
    x.b.backend.removalAnswer = () => ({ response: new Response(JSON.stringify({ error: 'x', code: 'internal', requestId: 'rq' }), { status: 500, headers: { 'content-type': 'application/json' } }) });
    await reply(x.t, x.run, 4, { passkey: await changeAnswer(x.d, proveOf(x.done, 'email'), 'unlink') });
    expect(await notice(x.t, x.run, 6)).toEqual({ t: 'stop', code: 'internal' });
  });

  it('the contract’s refusal (`contract_rejected`) is `link_refused`; the API’s own refusal keeps its code', async () => {
    const x = await signedIn();
    x.b.backend.removalAnswer = () => ({ response: new Response(JSON.stringify({ error: 'x', code: 'contract_rejected', requestId: 'rq' }), { status: 422, headers: { 'content-type': 'application/json' } }) });
    await reply(x.t, x.run, 4, { passkey: await changeAnswer(x.d, proveOf(x.done, 'google'), 'cancel') });
    expect(await notice(x.t, x.run, 6)).toEqual({ t: 'stop', code: 'link_refused' });

    const y = await signedIn();
    y.b.backend.removalAnswer = () => ({ response: new Response(JSON.stringify({ error: 'x', code: 'sign_in_removed', requestId: 'rq' }), { status: 409, headers: { 'content-type': 'application/json' } }) });
    await reply(y.t, y.run, 4, { passkey: await changeAnswer(y.d, proveOf(y.done, 'google'), 'cancel') });
    expect(await notice(y.t, y.run, 6)).toEqual({ t: 'stop', code: 'sign_in_removed' });
  });

  it('the fake contract’s own rules: a Cancel of a backup that became active meanwhile is refused (`link_refused`), nothing changed', async () => {
    const x = await signedIn();
    // The wait ended between the offer and the click: the member is active now.
    x.b.backend.accounts.get(rootIkOf(x.d))!.members.find((m) => m.provider === 'google')!.active = true;
    await reply(x.t, x.run, 4, { passkey: await changeAnswer(x.d, proveOf(x.done, 'google'), 'cancel') });
    expect(await notice(x.t, x.run, 6)).toEqual({ t: 'stop', code: 'link_refused' });
    expect(membersOf(x.b, x.d).sort()).toEqual(['email', 'google']);
  });

  it('the wait for the window’s answer ends at AFTERWORD_MS: nothing sent', async () => {
    const x = await signedIn();
    x.b.timers.advance(AFTERWORD_MS);
    await settle();
    await reply(x.t, x.run, 4, { passkey: await changeAnswer(x.d, proveOf(x.done, 'google'), 'cancel') });
    await settle();
    expect(changeCalls(x.b)).toEqual([]);
  });
});
