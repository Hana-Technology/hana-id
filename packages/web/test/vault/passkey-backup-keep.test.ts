// Passkey piece 6-5b (docs/passkey-spec.md 6.5, F; "Who may do what"): a Google or email sign-in that is an active
// backup of a wallet made with a passkey meets that passkey's waiting removal at its next sign-in, and may stop it.
// - the `removal_waiting` notice: before the wallet opens, with the date, whether this sign-in asked, and the proof a
//   stop needs (the `link_change` nonce of `cancel-retire-root`: this root, this member, the epoch, a fresh salt);
// - Continue (`{choice: 'keep'}`) signs in and sends nothing;
// - "Keep this passkey": the proof is checked by the vault (the same identity, exactly that nonce) before one POST
//   /v1/link/retire/cancel; the result (`passkey_removal`) only from what both NEAR providers show;
// - every failure is said in the removal set's outcomes, and the sign-in goes on after Close;
// NOT PASSING YET: the vault refuses a Google or email member of a passkey-rooted account before any of this
// (`pathIdentity`: `root_unsupported`), so the notice can't be reached until a backup's sign-in opens the wallet.
// - nothing changes without a passkey build, for a wallet not made with a passkey, with no removal waiting, or for a
//   removal already in force.
import { type FollowNotice, type FollowProve, type RelayPayload, decryptRelayValue, followSlot, fromHex, identityKeyHex, isFollowNotice, linkChangeNonce } from '@hana-id/core';
import { passkeyAud } from '@hana-id/core/passkey';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { HanaEnv } from '../../src/hana-env.ts';
import { Browser, EMAIL_ENV, EMAIL_SUB, ENV, type EmailIssuer, type Google, type LoginRun, RPC_FALLBACK, SCOPE, SUB, type Tab, apiError, emailClaims, emailIssuer, enableEmail, google, popupHello, readyTab, tokenClaims } from './harness.ts';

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

describe('a backup meets its wallet’s waiting removal', () => {
  for (const who of [G, E]) {
    it(`${who.provider}: told before the wallet opens, with the date and the proof a stop needs`, async () => {
      const { b, effectiveAtMs } = wallet();
      const t = await tab(b);
      const { run, pending } = await signIn(t, who);
      const n = (await notice(t, run, 2)) as Waiting;
      expect(n).toMatchObject({ t: 'removal_waiting', effectiveAtMs, waitMs: 7 * DAY });
      expect('self' in n).toBe(false);
      expect(n.prove?.method).toBe(who.provider);
      if (n.prove?.method === 'google') expect(n.prove.loginHint).toBe(who.sub);
      // Nothing was sent, and the wallet is not open yet.
      expect(b.backend.count('/v1/login')).toBe(0);
      expect(stops(b)).toEqual([]);
      await reply(t, run, 2, { choice: 'keep' });
      await finish(t, run, pending, 4);
      expect(stops(b)).toEqual([]);
      expect(b.backend.retirements.has(keyOf(ROOT))).toBe(true);
    });
  }
});
