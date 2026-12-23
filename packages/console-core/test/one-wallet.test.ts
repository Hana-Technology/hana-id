// The private calls between the API and the email issuer (src/one-wallet.ts): whole bodies only, strict keys.
import { describe, expect, it } from 'vitest';
import { parseWalletCheckAnswer, parseWalletCheckRequest, parseWalletImportAnswer, parseWalletImportRequest, parseWalletResultRequest } from '../src/index.ts';

const G = { provider: 'google', sub: '110000000000000000001' } as const;
const E = { provider: 'email', sub: `e1.${'a'.repeat(43)}` } as const;
const P = { provider: 'passkey', sub: 'ab'.repeat(32) } as const;
const markId = 'A'.repeat(22);
/** The smallest time a token's end may have: any later one passes. */
const END = 1_000_000_000_000;
const check = { v: 1, mode: 'on', scopeId: 's2', complete: true, markId, marks: [{ ...G, tokenEndMs: END }], joins: null, unread: false, noGoogleHere: false } as const;

/** Every body with one key taken away, and with one key too many. */
const broken = (body: Record<string, unknown>): Record<string, unknown>[] => [
  ...Object.keys(body).map((k) => Object.fromEntries(Object.entries(body).filter(([key]) => key !== k))),
  { ...body, extra: 1 },
  { ...body, v: 2 },
];

describe('wallet-check', () => {
  it('takes one or two sign-ins, alone or joining an account', () => {
    expect(parseWalletCheckRequest(check)).toEqual(check);
    for (const joins of [G, E, P]) expect(parseWalletCheckRequest({ ...check, mode: 'report', marks: [{ ...G, tokenEndMs: END }, { ...E, tokenEndMs: END }], joins }), joins.provider).not.toBeNull();
  });

  it('refuses a missing or unknown key, and any value of the wrong shape', () => {
    for (const b of broken(check)) expect(parseWalletCheckRequest(b), JSON.stringify(Object.keys(b))).toBeNull();
    const bad: Record<string, unknown>[] = [
      { mode: 'off' },
      { scopeId: 'S2' },
      { complete: 1 },
      { complete: null },
      { markId: 'A'.repeat(21) },
      { markId: `${'A'.repeat(21)}=` },
      { marks: [] },
      { marks: [{ ...G, tokenEndMs: END }, { ...G, sub: '2', tokenEndMs: END }], joins: G },
      { marks: [{ ...G, tokenEndMs: END }, { ...E, tokenEndMs: END }, { ...G, sub: '3', tokenEndMs: END }], joins: G },
      { marks: [{ ...G }] },
      { marks: [{ ...G, tokenEndMs: -1 }] },
      // In seconds: a token still in use would look long ended.
      { marks: [{ ...G, tokenEndMs: 1_798_000_000 }] },
      { marks: [{ ...E, tokenEndMs: END - 1 }] },
      // Two sign-ins in one login always join an account.
      { marks: [{ ...G, tokenEndMs: END }, { ...E, tokenEndMs: END }], joins: null },
      { marks: [{ ...G, tokenEndMs: END + 0.5 }] },
      { marks: [{ ...G, tokenEndMs: END, email: 'a' }] },
      { marks: [{ ...P, tokenEndMs: END }] },
      { marks: [{ provider: 'google', sub: 'a#b', tokenEndMs: END }] },
      { marks: [{ provider: 'google', sub: '', tokenEndMs: END }] },
      { marks: [{ provider: 'google', sub: 'a'.repeat(256), tokenEndMs: END }] },
      { marks: [{ provider: 'email', sub: 'ana@example.com', tokenEndMs: END }] },
      { joins: { ...P, sub: 'x' } },
      { joins: { ...G, tokenEndMs: END } },
      { joins: undefined },
      { unread: 'no' },
      { noGoogleHere: 0 },
    ];
    for (const b of bad) expect(parseWalletCheckRequest({ ...check, ...b }), JSON.stringify(b)).toBeNull();
    for (const raw of [null, undefined, '', [], 1]) expect(parseWalletCheckRequest(raw)).toBeNull();
  });

  it('takes the three modes, and no other', () => {
    for (const mode of ['report', 'trial', 'on']) expect(parseWalletCheckRequest({ ...check, mode })).toMatchObject({ mode });
    for (const mode of ['off', 'closing', '', undefined]) expect(parseWalletCheckRequest({ ...check, mode })).toBeNull();
  });

  it('reads a whole answer only: anything else is no answer', () => {
    const good = [
      { v: 1, result: 'open', marked: true, how: 'first' },
      { v: 1, result: 'open', marked: false, how: 'known' },
      { v: 1, result: 'open', marked: true, how: 'first', would: 'in_use', person: true },
      { v: 1, result: 'refused', reason: 'has_wallet', method: 'google', root: 'passkey' },
      { v: 1, result: 'refused', reason: 'in_use', method: 'email', person: true },
      ...['link_pending', 'no_address', 'google_unknown', 'unavailable'].map((reason) => ({ v: 1, result: 'refused', reason })),
    ];
    for (const a of good) expect(parseWalletCheckAnswer(a), JSON.stringify(a)).toEqual(a);
    const bad = [
      {},
      { result: 'open' },
      { v: 1, result: 'open' },
      { v: 1, result: 'open', marked: true },
      { v: 1, result: 'open', marked: true, how: 'maybe' },
      { v: 1, result: 'open', marked: true, how: 'first', reason: 'in_use' },
      { v: 1, result: 'refused' },
      { v: 1, result: 'refused', reason: 'other' },
      { v: 1, result: 'refused', reason: 'has_wallet' },
      { v: 1, result: 'refused', reason: 'in_use' },
      { v: 1, result: 'refused', reason: 'in_use', method: 'passkey' },
      { v: 1, result: 'refused', reason: 'in_use', method: 'google', person: false },
      { v: 2, result: 'open', marked: true, how: 'first' },
      null,
      'open',
    ];
    for (const a of bad) expect(parseWalletCheckAnswer(a), JSON.stringify(a)).toBeNull();
  });
});

describe('wallet-result', () => {
  it('names one attempt and one of two certain ends', () => {
    const body = { v: 1, scopeId: 's2', markId, outcome: 'has_wallet' };
    expect(parseWalletResultRequest(body)).toEqual(body);
    expect(parseWalletResultRequest({ ...body, outcome: 'not_sent' })).not.toBeNull();
    expect(parseWalletResultRequest({ ...body, outcome: 'unknown' })).toBeNull();
    for (const b of broken(body)) expect(parseWalletResultRequest(b)).toBeNull();
  });
});

describe('wallet-import', () => {
  const body = { v: 1, signIns: [{ scopeId: 's2', ...G }, { scopeId: 'global', ...E }], countFromMs: 1, countToMs: 2 };
  it('takes up to 200 sign-ins and one span of time', () => {
    expect(parseWalletImportRequest(body)).toEqual(body);
    expect(parseWalletImportRequest({ ...body, signIns: [] })).not.toBeNull();
    expect(parseWalletImportRequest({ ...body, signIns: Array(200).fill(body.signIns[0]) })).not.toBeNull();
    expect(parseWalletImportRequest({ ...body, signIns: Array(201).fill(body.signIns[0]) })).toBeNull();
    expect(parseWalletImportRequest({ ...body, countFromMs: 3 })).toBeNull();
    expect(parseWalletImportRequest({ ...body, signIns: [{ scopeId: 's2', ...P }] })).toBeNull();
    expect(parseWalletImportRequest({ ...body, signIns: [{ ...G }] })).toBeNull();
    for (const b of broken(body)) expect(parseWalletImportRequest(b)).toBeNull();
  });
  it('reads a whole answer only', () => {
    const answer = { v: 1, unmarked: [0, 199], unknown: [{ scopeId: 's2', count: 3 }] };
    expect(parseWalletImportAnswer(answer)).toEqual(answer);
    for (const b of [{ unmarked: [200] }, { unmarked: [-1] }, { unknown: [{ scopeId: 's2' }] }, { unknown: [{ scopeId: 's2', count: 1, sub: 'x' }] }]) expect(parseWalletImportAnswer({ ...answer, ...b }), JSON.stringify(b)).toBeNull();
    for (const b of broken(answer)) expect(parseWalletImportAnswer(b)).toBeNull();
  });
});
