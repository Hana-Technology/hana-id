// One wallet per person: the private calls the API makes to the email issuer before it opens a new Google or email
// wallet, and what the issuer answers. Both sides read the other's bodies with the parsers below: an unknown key, a
// missing one or a value of the wrong shape is refused as a whole, and the API then opens nothing.
//
//   - wallet-check: "may this sign-in open a wallet here?", asked right before the login is sent;
//   - wallet-result: how that login ended, when it is certain;
//   - wallet-import: sign-ins the wallet directory lists, so wallets from before the check are known to it too.
//
// The bodies name people by pseudonym (a Google account id, `e1.…`), so none of them may reach a log or an error text:
// a parser answers null and says nothing about what was wrong.
import { z } from '@hana-id/env/zod';
import { issuerScopeIdInput } from './issuer-apps.ts';

export const WALLET_CHECK_PATH = '/v1/email/wallet-check';
export const WALLET_RESULT_PATH = '/v1/email/wallet-result';
export const WALLET_IMPORT_PATH = '/v1/email/wallet-import';

/** The issuer answers wallet-check within this; the API gives up after `WALLET_CHECK_WAIT_MS` and opens nothing. */
export const WALLET_CHECK_ANSWER_MS = 1800;
export const WALLET_CHECK_WAIT_MS = 2000;
export const WALLET_RESULT_WAIT_MS = 2000;
export const WALLET_IMPORT_WAIT_MS = 10_000;
/** Sign-ins one wallet-import may name. */
export const WALLET_IMPORT_MAX = 200;

/** A sign-in that can be checked: passkeys have no address, so the check never concerns them. */
export type CheckedSignIn = { provider: 'google' | 'email'; sub: string };

export const REFUSAL_REASONS = ['has_wallet', 'in_use', 'link_pending', 'no_address', 'google_unknown', 'unavailable'] as const;
/**
 * Why a new wallet may not open:
 * - `has_wallet`: the other sign-in with this address already opens one here;
 * - `in_use`: the other sign-in was just used and nobody knows yet whether it opened one;
 * - `link_pending`: the other sign-in waits to be linked;
 * - `no_address`: Google hasn't told us this account's address recently enough;
 * - `google_unknown`: a Google wallet here has no known address, so the person has to be asked;
 * - `unavailable`: no certain answer.
 */
export type RefusalReason = (typeof REFUSAL_REASONS)[number];

export interface WalletCheckRequest {
  v: 1;
  /**
   * `on`: the check decides. `report`: marked, never refused. `trial`: sent beside a sign-in that `report` has let in, to
   * learn whether `on` would have had an answer for it: nothing is written, and only `would: 'unavailable'` can come back.
   */
  mode: 'report' | 'trial' | 'on';
  scopeId: string;
  /** Every wallet opened in this scope since it was created has a mark (the API's own record). */
  complete: boolean;
  /**
   * 16 random bytes, base64url: one id per attempt. A second request, a retry of this very call included, takes a new
   * one: whatever ends an attempt takes away every mark under its id, so with a shared id the end of one attempt could
   * remove the mark that still stands for the other, and a second wallet could open.
   */
  markId: string;
  /** Each sign-in that would open or join a wallet, with the end of its own token in milliseconds. The one that signs in comes first. */
  marks: (CheckedSignIn & { tokenEndMs: number })[];
  /** The account root it opens with a link (always there with two marks); null: a wallet of its own. */
  joins: { provider: 'google' | 'email' | 'passkey'; sub: string } | null;
  /** The API couldn't read this sign-in on NEAR. */
  unread: boolean;
  /** The person answered "No" to "Used Google here before?". */
  noGoogleHere: boolean;
}

export type WalletCheckAnswer =
  | {
      v: 1;
      result: 'open';
      /** A mark was written for this attempt. */
      marked: boolean;
      how: 'first' | 'replaced' | 'joined' | 'anyway' | 'known';
      /** Report and trial only: what the check would have refused with. */
      would?: RefusalReason;
      person?: true;
    }
  | {
      v: 1;
      result: 'refused';
      reason: RefusalReason;
      /** The other sign-in's method (`has_wallet` and `in_use` always name it). */
      method?: 'google' | 'email';
      /** The other sign-in's wallet was made with a passkey. */
      root?: 'passkey';
      /** For the first time, a mark older than 2 minutes with no known result keeps another sign-in waiting. */
      person?: true;
    };

export interface WalletResultRequest {
  v: 1;
  scopeId: string;
  markId: string;
  /** `not_sent` only when nothing ever left the API; anything unsure is not reported at all. */
  outcome: 'has_wallet' | 'not_sent';
}

export interface WalletImportRequest {
  v: 1;
  signIns: ({ scopeId: string } & CheckedSignIn)[];
  /** The time whose marks without a known result are counted: from (included) to (excluded). */
  countFromMs: number;
  countToMs: number;
}

export interface WalletImportAnswer {
  v: 1;
  /** Indexes into `signIns` whose only mark is the directory's own, from this call or an earlier one: nothing else ever knew of them. */
  unmarked: number[];
  unknown: { scopeId: string; count: number }[];
}

const v1 = z.literal(1);
const ms = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
/** Past 2001 in milliseconds. A token's end in seconds would read as long ago, and a token still in use as ended. */
const tokenEnd = ms.min(1_000_000_000_000);
const markId = z.string().regex(/^[A-Za-z0-9_-]{22}$/u);
/** Google's account ids: at most 255 ASCII characters, and never `#` (the identity keys' separator). */
const googleSub = z.string().regex(/^[!-"$-~]{1,255}$/u);
const emailSub = z.string().regex(/^e1\.[A-Za-z0-9_-]{43}$/u);
const passkeySub = z.string().regex(/^[0-9a-f]{64}$/u);
const google = { provider: z.literal('google'), sub: googleSub };
const email = { provider: z.literal('email'), sub: emailSub };

const checkRequest = z
  .object({
    v: v1,
    mode: z.enum(['report', 'trial', 'on']),
    scopeId: issuerScopeIdInput,
    complete: z.boolean(),
    markId,
    marks: z
      .array(z.discriminatedUnion('provider', [z.object({ ...google, tokenEndMs: tokenEnd }).strict(), z.object({ ...email, tokenEndMs: tokenEnd }).strict()]))
      .min(1)
      .max(2)
      // An account takes one sign-in of each kind, so two of one kind can never be one login.
      .refine((m) => m.length < 2 || m[0]?.provider !== m[1]?.provider),
    joins: z.discriminatedUnion('provider', [z.object(google).strict(), z.object(email).strict(), z.object({ provider: z.literal('passkey'), sub: passkeySub }).strict()]).nullable(),
    unread: z.boolean(),
    noGoogleHere: z.boolean(),
  })
  .strict()
  // Two sign-ins in one login end in one account, so there is always a root they join.
  .refine((r) => r.marks.length < 2 || r.joins !== null);

const reason = z.enum(REFUSAL_REASONS);
const person = z.literal(true).optional();
const checkAnswer = z.discriminatedUnion('result', [
  z.object({ v: v1, result: z.literal('open'), marked: z.boolean(), how: z.enum(['first', 'replaced', 'joined', 'anyway', 'known']), would: reason.optional(), person }).strict(),
  z
    .object({ v: v1, result: z.literal('refused'), reason, method: z.enum(['google', 'email']).optional(), root: z.literal('passkey').optional(), person })
    .strict()
    // The page has to say which method works, so these two are no answer without it.
    .refine((a) => (a.reason !== 'has_wallet' && a.reason !== 'in_use') || a.method !== undefined),
]);

const resultRequest = z.object({ v: v1, scopeId: issuerScopeIdInput, markId, outcome: z.enum(['has_wallet', 'not_sent']) }).strict();

const importRequest = z
  .object({
    v: v1,
    signIns: z.array(z.discriminatedUnion('provider', [z.object({ scopeId: issuerScopeIdInput, ...google }).strict(), z.object({ scopeId: issuerScopeIdInput, ...email }).strict()])).max(WALLET_IMPORT_MAX),
    countFromMs: ms,
    countToMs: ms,
  })
  .strict()
  .refine((r) => r.countFromMs <= r.countToMs);

const importAnswer = z
  .object({
    v: v1,
    unmarked: z.array(z.number().int().nonnegative().max(WALLET_IMPORT_MAX - 1)).max(WALLET_IMPORT_MAX),
    unknown: z.array(z.object({ scopeId: issuerScopeIdInput, count: ms }).strict()),
  })
  .strict();

const orNull = <T>(schema: z.ZodType<T>, raw: unknown): T | null => {
  const r = schema.safeParse(raw);
  return r.success ? r.data : null;
};

/** The issuer's side: a request as the API may send it, or null (answered 400). */
export const parseWalletCheckRequest = (raw: unknown): WalletCheckRequest | null => orNull<WalletCheckRequest>(checkRequest, raw);
export const parseWalletResultRequest = (raw: unknown): WalletResultRequest | null => orNull<WalletResultRequest>(resultRequest, raw);
export const parseWalletImportRequest = (raw: unknown): WalletImportRequest | null => orNull<WalletImportRequest>(importRequest, raw);
/** The API's side: a well-formed answer, or null (read as `unavailable`: no new wallet). */
export const parseWalletCheckAnswer = (raw: unknown): WalletCheckAnswer | null => orNull<WalletCheckAnswer>(checkAnswer, raw);
export const parseWalletImportAnswer = (raw: unknown): WalletImportAnswer | null => orNull<WalletImportAnswer>(importAnswer, raw);
