// D1162 part B: a share follows its session on the chain (vault/session-check.ts). After an unlock or wake has
// answered, at most once per share per 15 minutes, the API reads `get_session` for the share's session key behind the
// answer; a well-formed `null` (revoked, below the owner's floor, or cut off per wallet) ends the share with the existing
// revoke, so the next unlock is `410 share_revoked`. A failed or malformed read does nothing. Each test is one named
// behaviour: the answer is unchanged and never waits for the read; `null` ends the share (wake too; share-status and
// the share's consents follow); an RPC failure changes nothing; a malformed answer changes nothing; a live session
// changes nothing; the rate limit (the claim rides the unlock's own counter move, a new share counts from its
// creation); and a race with a concurrent unlock.
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { consentStatus } from '../src/vault/consent-store.ts';
import { clearRequestReads } from '../src/vault/floor.ts';
import { clearKekCache } from '../src/vault/kek.ts';
import { SESSION_CHECK_BLOCK_MAX_AGE_MS, checkShareSession } from '../src/vault/session-check.ts';
import { SESSION_CHECK_EVERY_MS } from '../src/vault/shares.ts';
import { type Chain, ORIGIN, type SeededApp, call, chain, seedApp } from './helpers.ts';
import { HOUR, act, actionBody, createShareBody, spentSession, vaultHeaders, watchedD1 } from './vault-helpers.ts';

const SIGNER = env.SIGNER_ACCOUNT;
const MIN = 60_000;

interface Made {
  spk: number[];
  shareId: number[];
  ks: number[];
}

beforeEach(async () => {
  clearRequestReads();
  await env.DB.batch([env.DB.prepare('DELETE FROM vault_consents'), env.DB.prepare('DELETE FROM vault_shares'), env.DB.prepare('DELETE FROM sessions_floor')]);
  // A fresh stored floor of 0: the unlock judges it in place, with no chain call of its own (D1077).
  await env.DB.prepare('INSERT INTO sessions_floor (signer, floor_ms, checked_at, swept_ms) VALUES (?1, 0, ?2, 0)').bind(SIGNER, Date.now()).run();
});
afterEach(() => {
  vi.restoreAllMocks();
  clearKekCache();
});

/** A v5 chain whose `get_session` answers `null` for the keys in `cut` (the contract's per-wallet cut-off). */
async function setup(): Promise<{ app: SeededApp; near: Chain; cut: Set<string> }> {
  const near = chain({}, { fingerprints: true });
  const cut = new Set<string>();
  const inForce = near.views.get_session!;
  near.views.get_session = (a) => (cut.has(JSON.stringify(a.session_public_key)) ? null : inForce(a));
  return { app: await seedApp(), near, cut };
}

async function made(app: SeededApp, near: Chain): Promise<Made> {
  const spk = spentSession(near, app.scope);
  const res = await call('/v1/vault/shares', { headers: vaultHeaders(app), body: await createShareBody(spk, app.id) });
  if (res.status !== 201) throw new Error(`share: ${res.status} ${await res.text()}`);
  const body = (await res.json()) as { shareId: number[]; ks: number[] };
  return { spk, shareId: body.shareId, ks: body.ks };
}

/** Makes the share's check due: it was made (and never checked) more than 15 minutes ago. */
async function due(s: Made): Promise<void> {
  await env.DB.prepare('UPDATE vault_shares SET created_at = created_at - ?2, session_checked_at = NULL WHERE share_id = ?1').bind(Uint8Array.from(s.shareId), SESSION_CHECK_EVERY_MS + MIN).run();
}

async function raw(s: Made): Promise<{ revoked_at: number | null; share_enc_len: number; counter: number; session_checked_at: number | null; created_at: number }> {
  return (await env.DB.prepare('SELECT revoked_at, length(share_enc) AS share_enc_len, counter, session_checked_at, created_at FROM vault_shares WHERE share_id = ?1').bind(Uint8Array.from(s.shareId)).first())!;
}

/** When the share was made, a moment earlier: a fast machine makes it in the same millisecond as the block of the check. */
const madeBefore = async (s: Made): Promise<number> => (await raw(s)).created_at - 1;

const sessionReads = (near: Chain): number => near.viewCalls.filter((v) => v.method === 'get_session').length;
const codeOf = async (res: Response): Promise<[number, unknown]> => [res.status, ((await res.clone().json()) as { code?: string }).code];

/** Console lines as parsed JSON, while `fn` runs. */
async function linesOf(fn: () => Promise<unknown>): Promise<Record<string, unknown>[]> {
  const lines: string[] = [];
  const spies = (['log', 'warn', 'error'] as const).map((level) => vi.spyOn(console, level).mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(' '))));
  try {
    await fn();
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
  return lines.filter((l) => l.startsWith('{')).map((l) => JSON.parse(l) as Record<string, unknown>);
}

const checkLines = (lines: Record<string, unknown>[]) => lines.filter((l) => typeof l.event === 'string' && (l.event as string).startsWith('share_session_'));

describe('the answer never waits for the check', () => {
  it('the unlock answers K_s with the same body while the read is still held; the read is sent only after, at final, and its null then ends the share', async () => {
    const { app, near, cut } = await setup();
    const s = await made(app, near);
    const plain = await made(app, near);
    await due(s);
    cut.add(JSON.stringify(s.spk));
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let answered = false;
    let readBeforeAnswer = false;
    near.onView = (method) => {
      if (method !== 'get_session') return;
      if (!answered) readBeforeAnswer = true;
      return held;
    };
    const before = sessionReads(near);
    const exec = createExecutionContext();
    const res = await Promise.race([
      call('/v1/vault/unlock', { headers: vaultHeaders(app), body: await actionBody(s, app.id, 'unlock', 1), exec }),
      new Promise<'blocked'>((r) => setTimeout(() => r('blocked'), 2_000)),
    ]);
    answered = true;
    expect(res).not.toBe('blocked');
    const r = res as Response;
    expect(r.status).toBe(200);
    const body = (await r.json()) as Record<string, unknown> & { timings: { phases: Record<string, number> } };
    // The answer as before this check existed: the same fields, and the same phases as an unlock that claims no check.
    expect(Object.keys(body).sort()).toEqual(['absExpiresAtMs', 'counter', 'idleUntilMs', 'ks', 'requestId', 'timings']);
    const plainBody = (await (await act(app, plain, 'unlock', 1)).json()) as { timings: { phases: Record<string, number> } };
    expect(Object.keys(body.timings.phases)).toEqual(Object.keys(plainBody.timings.phases));
    expect(body.ks).toEqual(s.ks);
    expect(body.counter).toBe(1);
    // Nothing was ended while the read is held.
    expect((await raw(s)).revoked_at).toBeNull();
    release();
    await waitOnExecutionContext(exec);
    expect(readBeforeAnswer).toBe(false);
    expect(sessionReads(near) - before).toBe(1);
    expect(near.viewFinalities.filter((v) => v.method === 'get_session').at(-1)!.finality).toBe('final');
    expect(await raw(s)).toMatchObject({ share_enc_len: 0 });
    expect((await raw(s)).revoked_at).not.toBeNull();
  });

  it('an unlock that is not due makes no chain read at all', async () => {
    const { app, near } = await setup();
    const s = await made(app, near);
    const before = near.viewCalls.length;
    expect((await act(app, s, 'unlock', 1)).status).toBe(200);
    expect((await act(app, s, 'wake', 2)).status).toBe(200);
    expect(near.viewCalls.length).toBe(before);
  });
});

describe('a null ends the share', () => {
  it('after an unlock: the share is revoked with its key blanked, one line is logged, and the next unlock is 410 share_revoked with no K_s', { retry: 0 }, async () => {
    const { app, near, cut } = await setup();
    const s = await made(app, near);
    await due(s);
    cut.add(JSON.stringify(s.spk));
    const lines = await linesOf(async () => {
      // The first unlock after the cut-off still answers (one unlock late, the Tech Lead's choice).
      expect((await act(app, s, 'unlock', 1)).status).toBe(200);
    });
    expect(checkLines(lines)).toEqual([expect.objectContaining({ event: 'share_session_ended', level: 'warn', appId: app.id, endpoint: expect.any(String), code: 'session_gone' })]);
    // No key, share id or session key in the line.
    const line = JSON.stringify(checkLines(lines)[0]);
    expect(line).not.toContain(JSON.stringify(s.shareId).slice(1, -1));
    const row = await raw(s);
    expect(row.revoked_at).not.toBeNull();
    expect(row.share_enc_len).toBe(0);
    const next = await act(app, s, 'unlock', 2);
    expect(await codeOf(next)).toEqual([410, 'share_revoked']);
    expect(await next.json()).not.toHaveProperty('ks');
    expect((await raw(s)).counter).toBe(1);
  });

  it('after a wake too; share-status then reads revoked and the share’s consent reads revoked', async () => {
    const { app, near, cut } = await setup();
    const s = await made(app, near);
    const consentId = new Uint8Array(16).fill(62);
    const share = Uint8Array.from(s.shareId);
    const row = await env.DB.prepare('SELECT session_pk, path_hash FROM vault_shares WHERE share_id = ?1').bind(share).first<{ session_pk: ArrayBuffer; path_hash: ArrayBuffer }>();
    await env.DB.prepare("INSERT INTO vault_consents (consent_id, app_id, share_id, session_pk, path_hash, partner_origin, policy_id, label, granted_at, expires_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'p', 'Policy', ?7, ?8)")
      .bind(consentId, app.id, share, row!.session_pk, row!.path_hash, ORIGIN, Date.now(), Date.now() + HOUR)
      .run();
    expect(await consentStatus(env.DB, app.id, consentId, Date.now(), () => true, SIGNER)).not.toBe('revoked');
    await due(s);
    cut.add(JSON.stringify(s.spk));
    expect((await act(app, s, 'wake', 1)).status).toBe(200);
    expect((await raw(s)).revoked_at).not.toBeNull();
    const status = (await (await call('/v1/vault/share-status', { headers: vaultHeaders(app), body: { shareId: s.shareId } })).json()) as { share: string };
    expect(status.share).toBe('revoked');
    expect(await consentStatus(env.DB, app.id, consentId, Date.now(), () => true, SIGNER)).toBe('revoked');
    expect(await codeOf(await act(app, s, 'wake', 2))).toEqual([410, 'share_revoked']);
  });

  it('a session the chain revoked or the owner’s floor ended reads null the same way and ends the share', async () => {
    const { app, near } = await setup();
    const revoked = await made(app, near);
    const floored = await made(app, near);
    await due(revoked);
    await due(floored);
    near.sessions.set(JSON.stringify(revoked.spk), { ...near.sessions.get(JSON.stringify(revoked.spk))!, revoked: true });
    near.opened.set(JSON.stringify(floored.spk), Date.now() - HOUR);
    near.sessionsValidFromMs = Date.now() - HOUR + 1;
    expect((await act(app, revoked, 'unlock', 1)).status).toBe(200);
    expect((await act(app, floored, 'unlock', 1)).status).toBe(200);
    expect((await raw(revoked)).revoked_at).not.toBeNull();
    expect((await raw(floored)).revoked_at).not.toBeNull();
  });
});

describe('no usable answer changes nothing', () => {
  for (const [name, code, fail] of [
    ['the node answers an error', 'rpc_error', (near: Chain) => void delete near.views.get_session],
    [
      'the fetch fails',
      'network',
      (near: Chain) =>
        void (near.views.get_session = () => {
          throw new TypeError('Network connection lost.');
        }),
    ],
  ] as const) {
    it(`an RPC failure (${name}): the share stays live, the next unlock answers K_s, and one warn line gives the reason (${code})`, async () => {
      const { app, near } = await setup();
      const s = await made(app, near);
      await due(s);
      fail(near);
      const lines = await linesOf(async () => expect((await act(app, s, 'unlock', 1)).status).toBe(200));
      expect(checkLines(lines)).toEqual([expect.objectContaining({ event: 'share_session_check_failed', level: 'warn', code })]);
      const row = await raw(s);
      expect(row.revoked_at).toBeNull();
      expect(row.share_enc_len).toBeGreaterThan(0);
      const next = await act(app, s, 'unlock', 2);
      expect(next.status).toBe(200);
      expect(((await next.json()) as { ks: number[] }).ks).toEqual(s.ks);
    });
  }

  for (const answer of [{ path: 'x' }, 'gone', 0, [], true, { revoked: true }]) {
    it(`a malformed answer (${JSON.stringify(answer)}): nothing changes, and the line says malformed`, async () => {
      const { app, near } = await setup();
      const s = await made(app, near);
      await due(s);
      near.views.get_session = () => answer;
      const lines = await linesOf(async () => expect((await act(app, s, 'unlock', 1)).status).toBe(200));
      expect(checkLines(lines)).toEqual([expect.objectContaining({ event: 'share_session_check_failed', code: 'malformed' })]);
      expect((await raw(s)).revoked_at).toBeNull();
      expect((await act(app, s, 'unlock', 2)).status).toBe(200);
    });
  }

  it('a live session: the read is made and nothing changes, with no line', async () => {
    const { app, near } = await setup();
    const s = await made(app, near);
    await due(s);
    const before = sessionReads(near);
    const lines = await linesOf(async () => expect((await act(app, s, 'unlock', 1)).status).toBe(200));
    expect(sessionReads(near) - before).toBe(1);
    expect(checkLines(lines)).toEqual([]);
    expect((await raw(s)).revoked_at).toBeNull();
    expect((await act(app, s, 'unlock', 2)).status).toBe(200);
  });
});

describe('a null from a provider behind the chain ends nothing', () => {
  it('a null read in a block 60 s old or more: the share stays live, one line says old_block, the next unlock answers K_s', async () => {
    expect(SESSION_CHECK_BLOCK_MAX_AGE_MS).toBe(60_000);
    const { app, near, cut } = await setup();
    const s = await made(app, near);
    await due(s);
    cut.add(JSON.stringify(s.spk));
    near.finalBlockTimeMs = Date.now() - SESSION_CHECK_BLOCK_MAX_AGE_MS - 1_000;
    const lines = await linesOf(async () => expect((await act(app, s, 'unlock', 1)).status).toBe(200));
    expect(checkLines(lines)).toEqual([expect.objectContaining({ event: 'share_session_check_failed', code: 'old_block', blockAgeMs: expect.any(Number) })]);
    expect((await raw(s)).revoked_at).toBeNull();
    near.finalBlockTimeMs = null;
    const next = await act(app, s, 'unlock', 2);
    expect(next.status).toBe(200);
    expect(((await next.json()) as { ks: number[] }).ks).toEqual(s.ks);
  });

  it('a null read in a recent block that is not newer than the share: nothing changes (block_before_share)', async () => {
    const { app, near, cut } = await setup();
    const s = await made(app, near);
    cut.add(JSON.stringify(s.spk));
    const createdAt = (await raw(s)).created_at;
    const share = { appId: app.id, shareId: Uint8Array.from(s.shareId), sessionPk: Uint8Array.from(s.spk), createdAt };
    const ctx = { requestId: 'r', endpoint: 'unlock' };
    near.finalBlockTimeMs = createdAt;
    const lines = await linesOf(async () => expect(await checkShareSession(env, share, ctx)).toBe('stale'));
    expect(checkLines(lines)).toEqual([expect.objectContaining({ code: 'block_before_share' })]);
    expect((await raw(s)).revoked_at).toBeNull();
    // One ms newer than the share: the null is believed.
    near.finalBlockTimeMs = createdAt + 1;
    expect(await checkShareSession(env, share, ctx)).toBe('ended');
    expect((await raw(s)).revoked_at).not.toBeNull();
  });

  it('a null whose block time can’t be read ends nothing; the block is read only on the way to ending a share', async () => {
    const { app, near, cut } = await setup();
    const live = await made(app, near);
    await due(live);
    const blocksBefore = near.rpcMethods.filter((m) => m === 'block').length;
    expect((await act(app, live, 'unlock', 1)).status).toBe(200);
    // A live session: no block read.
    expect(near.rpcMethods.filter((m) => m === 'block').length).toBe(blocksBefore);
    const s = await made(app, near);
    await due(s);
    cut.add(JSON.stringify(s.spk));
    near.onRead = () => Promise.reject(new TypeError('Network connection lost.'));
    const lines = await linesOf(async () => expect((await act(app, s, 'unlock', 1)).status).toBe(200));
    near.onRead = undefined;
    expect(checkLines(lines)).toEqual([expect.objectContaining({ event: 'share_session_check_failed', code: expect.stringMatching(/^block_/u) })]);
    expect((await raw(s)).revoked_at).toBeNull();
  });
});

describe('the rate limit: one read per share per 15 minutes', () => {
  it('a new share is not read for 15 minutes from its creation (it was read live then)', async () => {
    const { app, near } = await setup();
    const s = await made(app, near);
    const created = (await raw(s)).created_at;
    // One ms short of the window: no read, no claim.
    await env.DB.prepare('UPDATE vault_shares SET created_at = ?2 WHERE share_id = ?1').bind(Uint8Array.from(s.shareId), Date.now() - SESSION_CHECK_EVERY_MS + MIN).run();
    const before = sessionReads(near);
    expect((await act(app, s, 'unlock', 1)).status).toBe(200);
    expect(sessionReads(near)).toBe(before);
    expect((await raw(s)).session_checked_at).toBeNull();
    expect(created).toBeGreaterThan(0);
  });

  it('once due, the first unlock reads and claims; the unlocks and wakes after it within 15 minutes read nothing; then one more', async () => {
    expect(SESSION_CHECK_EVERY_MS).toBe(15 * MIN);
    const { app, near } = await setup();
    const s = await made(app, near);
    await due(s);
    const before = sessionReads(near);
    const t0 = Date.now();
    expect((await act(app, s, 'unlock', 1)).status).toBe(200);
    expect(sessionReads(near) - before).toBe(1);
    const claimed = (await raw(s)).session_checked_at!;
    expect(claimed).toBeGreaterThanOrEqual(t0);
    for (let c = 2; c <= 5; c++) expect((await act(app, s, c % 2 ? 'wake' : 'unlock', c)).status).toBe(200);
    // A touch never claims.
    expect((await act(app, s, 'touch', 6)).status).toBe(200);
    expect(sessionReads(near) - before).toBe(1);
    expect((await raw(s)).session_checked_at).toBe(claimed);
    // Claimed just under 15 minutes ago: still nothing.
    await env.DB.prepare('UPDATE vault_shares SET session_checked_at = ?2 WHERE share_id = ?1').bind(Uint8Array.from(s.shareId), Date.now() - SESSION_CHECK_EVERY_MS + MIN).run();
    expect((await act(app, s, 'unlock', 7)).status).toBe(200);
    expect(sessionReads(near) - before).toBe(1);
    // 15 minutes on: the next unlock reads once more.
    await env.DB.prepare('UPDATE vault_shares SET session_checked_at = ?2 WHERE share_id = ?1').bind(Uint8Array.from(s.shareId), Date.now() - SESSION_CHECK_EVERY_MS - 1).run();
    expect((await act(app, s, 'unlock', 8)).status).toBe(200);
    expect(sessionReads(near) - before).toBe(2);
  });

  it('a failed read keeps its claim: the next read waits the 15 minutes too', async () => {
    const { app, near } = await setup();
    const s = await made(app, near);
    await due(s);
    delete near.views.get_session;
    expect((await act(app, s, 'unlock', 1)).status).toBe(200);
    expect((await raw(s)).session_checked_at).not.toBeNull();
    const before = sessionReads(near);
    expect((await act(app, s, 'unlock', 2)).status).toBe(200);
    expect(sessionReads(near)).toBe(before);
  });

  it('a refused unlock claims nothing (the claim is in the counter move)', async () => {
    const { app, near } = await setup();
    const s = await made(app, near);
    await due(s);
    const before = sessionReads(near);
    expect((await act(app, s, 'unlock', 5)).status).toBe(409);
    expect(sessionReads(near)).toBe(before);
    expect((await raw(s)).session_checked_at).toBeNull();
  });
});

describe('a race with a concurrent unlock', () => {
  it('two unlocks at once on a due share: one read in all', { retry: 0 }, async () => {
    const { app, near } = await setup();
    const s = await made(app, near);
    await due(s);
    const before = sessionReads(near);
    // Both answer K_s here, in one isolate whose clock stands still between I/O: the two moves see the same time.
    const [a, b] = await Promise.all([act(app, s, 'unlock', 1), act(app, s, 'unlock', 2)]);
    expect([a.status, b.status]).toContain(200);
    expect(sessionReads(near) - before).toBe(1);
  });

  it('a check that ends the share between another unlock’s read and its counter move: that unlock is 410 share_revoked with no K_s', { retry: 0 }, async () => {
    const { app, near, cut } = await setup();
    const s = await made(app, near);
    cut.add(JSON.stringify(s.spk));
    const share = { appId: app.id, shareId: Uint8Array.from(s.shareId), sessionPk: Uint8Array.from(s.spk), createdAt: await madeBefore(s) };
    let ended = false;
    const { db } = watchedD1(async (sql) => {
      if (!ended && sql.startsWith('UPDATE vault_shares SET counter')) {
        ended = true;
        expect(await checkShareSession(env, share, { requestId: 'other', endpoint: 'unlock' })).toBe('ended');
      }
    });
    const res = await act(app, s, 'unlock', 1, { env: { DB: db } });
    expect(ended).toBe(true);
    expect(await codeOf(res)).toEqual([410, 'share_revoked']);
    expect(await res.json()).not.toHaveProperty('ks');
    expect((await raw(s)).counter).toBe(0);
  });

  it('a check whose share was ended meanwhile by something else leaves the first revoke time', async () => {
    const { app, near, cut } = await setup();
    const s = await made(app, near);
    cut.add(JSON.stringify(s.spk));
    const t = Date.now() - 1000;
    await env.DB.prepare("UPDATE vault_shares SET revoked_at = ?2, share_enc = x'' WHERE share_id = ?1").bind(Uint8Array.from(s.shareId), t).run();
    expect(await checkShareSession(env, { appId: app.id, shareId: Uint8Array.from(s.shareId), sessionPk: Uint8Array.from(s.spk), createdAt: await madeBefore(s) }, { requestId: 'r', endpoint: 'unlock' })).toBe('ended');
    expect((await raw(s)).revoked_at).toBe(t);
  });
});
