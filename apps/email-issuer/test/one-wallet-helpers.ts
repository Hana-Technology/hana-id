// What the one-wallet tests share: addresses, marks, attempts, and the API's private calls.
import type { RefusalReason, WalletCheckAnswer, WalletCheckRequest } from '@hana-id/console-core';
import { emailSub, normalizeEmail } from '@hana-id/email';
import { base64UrlEncode } from '../src/bytes.ts';
import { addressStatements } from '../src/one-wallet.ts';
import { type Harness, env, uid } from './helpers.ts';

export const MIN = 60_000;
export const HOUR = 60 * MIN;
export const newMarkId = (): string => base64UrlEncode(crypto.getRandomValues(new Uint8Array(16)));
/** A Google account id and a pseudonym nobody else in the run has. */
export const newGoogle = (): string => `1${Math.floor(Math.random() * 1e15)}`;
export const newEmail = (): string => `e1.${base64UrlEncode(crypto.getRandomValues(new Uint8Array(32)))}`;
export const newScope = (): string => `s${uid().replace(/[^a-z0-9]/gu, '')}`.slice(0, 40);

export const subOf = async (h: Harness, email: string): Promise<string> => {
  const r = normalizeEmail(email);
  if (!r.ok) throw new Error(email);
  return emailSub((await h.deps.keys()).sub, r.email);
};

/** Google confirmed the address for the account. */
export const confirm = (google: string, email: string, at: number, hosted = false): Promise<unknown> => env.DB.batch(addressStatements(env.DB, google, email, hosted, at));

export interface MarkRow {
  scope_id: string;
  sign_in: string;
  mark_id: string;
  how: string;
  at_ms: number;
  token_end_ms: number;
  has_wallet: number;
  no_address: number;
  blocked_ms: number | null;
}
export const marksOf = async (scope: string): Promise<MarkRow[]> => (await env.DB.prepare('SELECT * FROM wallet_marks WHERE scope_id = ?1 ORDER BY sign_in, mark_id').bind(scope).all<MarkRow>()).results;
export const names = async (scope: string): Promise<string[]> => (await marksOf(scope)).map((m) => m.sign_in);

/** A mark written directly. */
export async function putMark(scope: string, signIn: string, m: Partial<MarkRow> & { at_ms: number; token_end_ms: number }): Promise<string> {
  const id = m.mark_id ?? newMarkId();
  await env.DB.prepare('INSERT INTO wallet_marks (scope_id, sign_in, mark_id, how, at_ms, token_end_ms, has_wallet, no_address, blocked_ms) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)')
    .bind(scope, signIn, id, m.how ?? 'check', m.at_ms, m.token_end_ms, m.has_wallet ?? 0, m.no_address ?? 0, m.blocked_ms ?? null)
    .run();
  return id;
}

/** A private call as the API makes it: no client address, no `Origin`. */
export const api = (h: Harness, path: string, body: unknown, over: { ip?: string | null; origin?: string | null } = {}): Promise<Response> => h.call(path, body, { ip: null, origin: null, ...over });

export type Who = ['google' | 'email', string];
export const request = (h: Harness, scopeId: string, who: Who | Who[], over: Partial<WalletCheckRequest> = {}): WalletCheckRequest => ({
  v: 1,
  mode: 'on',
  scopeId,
  complete: true,
  markId: newMarkId(),
  marks: (Array.isArray(who[0]) ? (who as Who[]) : [who as Who]).map(([provider, sub]) => ({ provider, sub, tokenEndMs: h.clock.now + (provider === 'google' ? HOUR : 10 * MIN) })),
  joins: null,
  unread: false,
  noGoogleHere: false,
  ...over,
});
export async function check(h: Harness, req: WalletCheckRequest): Promise<WalletCheckAnswer> {
  const res = await api(h, '/v1/email/wallet-check', req);
  if (res.status !== 200) throw new Error(`wallet-check answered ${res.status}`);
  return (await res.json()) as WalletCheckAnswer;
}
export const ask = (h: Harness, scope: string, who: Who | Who[], over: Partial<WalletCheckRequest> = {}): Promise<WalletCheckAnswer> => check(h, request(h, scope, who, over));
export const result = async (h: Harness, scopeId: string, markId: string, outcome: 'has_wallet' | 'not_sent'): Promise<number> => (await api(h, '/v1/email/wallet-result', { v: 1, scopeId, markId, outcome })).status;

export const opened = (how: string) => ({ v: 1, result: 'open', marked: true, how });
export const refusal = (reason: RefusalReason, more: Record<string, unknown> = {}) => ({ v: 1, result: 'refused', reason, ...more });
