// POST /v1/vault/share-revoked (D996): the vault's signed question "was this share explicitly revoked?", answered
// from the share's row while the API has it and from the record of revoked shares after (revoked-shares.ts has the
// record, the message and the whole reasoning). Only ever `{revoked: true | false}`: false for everything that is not
// "this key's own share, revoked".
import { hex } from '../bytes.ts';
import type { Env } from '../env.ts';
import { done, lap, newCtx, reject } from '../handlers.ts';
import { readJson } from '../http.ts';
import { ipSubject } from '../ip.ts';
import { log } from '../log.ts';
import { vaultApp, vaultCors } from './endpoints.ts';
import { VAULT_LIMIT_PERIOD_S, revokedIpKey, revokedShareLimitKey } from './limits.ts';
import { SHARE_ID_BYTES, verifyVaultSignature } from './message.ts';
import { SHARE_REVOKED_ENDPOINT, SHARE_REVOKED_MAX_AGE_MS, revokedRecorded, revokedShareKey, shareRevokedPayload } from './revoked-shares.ts';
import { getShare } from './shares.ts';

/** The body: two byte arrays, a signature and a time, as JSON numbers. */
const MAX_BODY = 1_024;

interface Question {
  shareId: Uint8Array;
  sessionPk: Uint8Array;
  issuedAtMs: number;
  signature: Uint8Array;
}

const bytesOf = (v: unknown, length: number): Uint8Array | null =>
  Array.isArray(v) && v.length === length && v.every((b) => Number.isInteger(b) && b >= 0 && b <= 255) ? Uint8Array.from(v as number[]) : null;

function toQuestion(body: unknown): Question | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
  const o = body as Record<string, unknown>;
  const keys = Object.keys(o);
  if (keys.length !== 4 || !['shareId', 'sessionPublicKey', 'issuedAtMs', 'signature'].every((k) => keys.includes(k))) return null;
  const shareId = bytesOf(o.shareId, SHARE_ID_BYTES);
  const sessionPk = bytesOf(o.sessionPublicKey, 32);
  const signature = bytesOf(o.signature, 64);
  const { issuedAtMs } = o;
  if (!shareId || !sessionPk || !signature || !Number.isSafeInteger(issuedAtMs) || (issuedAtMs as number) < 0) return null;
  return { shareId, sessionPk, issuedAtMs: issuedAtMs as number, signature };
}

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((v, i) => v === b[i]);

const limited = (ctx: Parameters<typeof reject>[0], which: string): Response =>
  reject(ctx, 429, 'rate_limited', `Rate limit exceeded (${which} per minute)`, { 'retry-after': String(VAULT_LIMIT_PERIOD_S) });

export async function handleShareRevoked(request: Request, env: Env, requestId: string): Promise<Response> {
  const ctx = newCtx(env, requestId, SHARE_REVOKED_ENDPOINT, request);
  vaultCors(request, env, ctx);
  // Before the app lookup: this ceiling also bounds the D1 reads and signature checks one IP can cause.
  try {
    const ip = await env.VAULT_STATUS_IP_LIMIT.limit({ key: revokedIpKey(env.ENV_NAME, ipSubject(request.headers.get('cf-connecting-ip'))) });
    if (!ip.success) return limited(ctx, 'per IP');
  } catch {
    return reject(ctx, 503, 'rate_limiter_unavailable', 'Try again');
  }
  const gate = await vaultApp(request, env, ctx);
  if (!gate.ok) return gate.response;
  const { app } = gate;
  const parsed = await readJson(request, MAX_BODY);
  if (!parsed.ok) return reject(ctx, parsed.status, 'bad_request', parsed.error);
  const q = toQuestion(parsed.body);
  if (!q) return reject(ctx, 400, 'bad_request', 'Body must be {shareId: 16 bytes, sessionPublicKey: 32 bytes, issuedAtMs: integer, signature: 64 bytes}');
  try {
    const hit = await env.VAULT_STATUS_SHARE_LIMIT.limit({ key: revokedShareLimitKey(env.ENV_NAME, app.id, hex(q.shareId)) });
    if (!hit.success) return limited(ctx, 'share');
  } catch {
    return reject(ctx, 503, 'rate_limiter_unavailable', 'Try again');
  }
  lap(ctx, 'limits');
  const now = Date.now();
  if (Math.abs(now - q.issuedAtMs) > SHARE_REVOKED_MAX_AGE_MS) return done(ctx, 400, { error: 'issuedAtMs is too far from the server’s time', code: 'stale_proof', serverTimeMs: now });
  // Against the key the request itself names, before anything is read: the refusal says nothing about any share.
  const signed = await verifyVaultSignature(q.sessionPk, q.signature, { signer: env.SIGNER_ACCOUNT, appId: app.id, shareId: q.shareId, counter: 0, payload: shareRevokedPayload(q.issuedAtMs) });
  if (!signed) return reject(ctx, 401, 'invalid_signature', 'Invalid session signature');
  lap(ctx, 'signature');
  let revoked: boolean;
  try {
    const row = await getShare(env.DB, app.id, q.shareId);
    if (row) {
      // The row is the truth while it exists; a share id under another key is nobody's to ask about.
      revoked = sameBytes(row.session_pk, q.sessionPk) && row.revoked_at !== null;
    } else {
      const key = await revokedShareKey(env, app.id, q.shareId, q.sessionPk);
      revoked = key !== null && (await revokedRecorded(env.DB, app.id, key));
    }
  } catch {
    log({ event: 'share_revoked_unavailable', requestId, appId: app.id, endpoint: ctx.endpoint }, 'warn');
    return reject(ctx, 503, 'share_status_unavailable', 'The share’s record could not be read, try again');
  }
  lap(ctx, 'record');
  return done(ctx, 200, { revoked, serverTimeMs: now });
}
