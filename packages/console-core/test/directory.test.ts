// DirectoryRpc's shared inputs and constants (src/directory.ts; D275 as confirmed 2026-11-05): the ticket required to
// open one identity and optional to search, the page bounds, the read limit and daily alert (D951), the cursor, the audit actions.
import { describe, expect, it } from 'vitest';
import {
  DIRECTORY_AUDIT_ACTIONS,
  DIRECTORY_GET_PURPOSES,
  DIRECTORY_PAGE_MAX,
  DIRECTORY_DAILY_ALERT_AFTER,
  DIRECTORY_CALL_LIMIT,
  DIRECTORY_READ_LIMIT,
  DIRECTORY_WIDE_SEARCH_LIMIT,
  DIRECTORY_READ_WINDOW_MS,
  SUPPORT_TICKET_RE,
  UNVERIFIED_CLAIM_WARNING,
  directoryAuditInput,
  directoryGetInput,
  directoryReadCountInput,
  directorySearchInput,
  isFullAddress,
  isWideDirectorySearch,
  directorySearchShape,
  searchNamesIdentity,
} from '../src/index.ts';

const call = { requestId: 'req_12345678', accessJwt: 'x'.repeat(40) };

describe('DirectoryRpc inputs', () => {
  it('get needs a support reference; search takes one optionally', () => {
    expect(directoryGetInput.safeParse({ ...call, provider: 'google', sub: '1' }).success).toBe(false);
    expect(directoryGetInput.safeParse({ ...call, provider: 'google', sub: '1', ticket: 'ZD-1' }).success).toBe(true);
    expect(directorySearchInput.safeParse({ ...call }).success).toBe(true);
    expect(directorySearchInput.safeParse({ ...call, ticket: 'ZD-1' }).success).toBe(true);
    for (const ticket of ['', 'x'.repeat(65), 'has space', 'a@b.example']) {
      expect(directoryGetInput.safeParse({ ...call, provider: 'email', sub: 'e1.x', ticket }).success, ticket).toBe(false);
      expect(SUPPORT_TICKET_RE.test(ticket), ticket).toBe(false);
    }
  });

  it('get’s purpose names its audit row: user_view (the default) or support_lookup (the lookup’s email join, D399), nothing else', () => {
    const base = { ...call, provider: 'google', sub: '1', ticket: 'ZD-1' };
    expect(DIRECTORY_GET_PURPOSES).toEqual(['user_view', 'support_lookup']);
    for (const purpose of DIRECTORY_GET_PURPOSES) expect(directoryGetInput.safeParse({ ...base, purpose }).success, purpose).toBe(true);
    // Each purpose is one of the issuer audit's actions (migration 0003's CHECK list).
    for (const purpose of DIRECTORY_GET_PURPOSES) expect(DIRECTORY_AUDIT_ACTIONS).toContain(purpose);
    for (const purpose of ['user_search', 'unlock', 'support.lookup', '', null]) expect(directoryGetInput.safeParse({ ...base, purpose }).success, String(purpose)).toBe(false);
  });

  it('bounds: a page of at most 100, two providers, a sub without spaces, no extra field, the cursor’s form', () => {
    expect(DIRECTORY_PAGE_MAX).toBe(100);
    expect(directorySearchInput.safeParse({ ...call, limit: 101 }).success).toBe(false);
    expect(directorySearchInput.safeParse({ ...call, provider: 'apple' }).success).toBe(false);
    expect(directorySearchInput.safeParse({ ...call, sub: 'a b' }).success).toBe(false);
    expect(directorySearchInput.safeParse({ ...call, actor: {} }).success).toBe(false);
    expect(directorySearchInput.safeParse({ ...call, cursor: '0:1700000000000:google:1234' }).success).toBe(true);
    expect(directorySearchInput.safeParse({ ...call, cursor: '1:1700000000000:email:e1.abc' }).success).toBe(true);
    expect(directorySearchInput.safeParse({ ...call, cursor: '2:1:google:1' }).success).toBe(false);
    expect(directorySearchInput.safeParse({ ...call, cursor: '0:1:apple:1' }).success).toBe(false);
    expect(directorySearchInput.safeParse({ requestId: 'req_12345678', accessJwt: 'short' }).success).toBe(false);
  });

  it('the read count takes the staff call only (D951)', () => {
    expect(directoryReadCountInput.safeParse(call).success).toBe(true);
    expect(directoryReadCountInput.safeParse({ ...call, staff: 'other@hana.example' }).success).toBe(false);
  });

  it('the audit walk takes id or before, exactly one, and the known actions', () => {
    expect(directoryAuditInput.safeParse({ ...call, id: 0, limit: 10 }).success).toBe(true);
    expect(directoryAuditInput.safeParse({ ...call, before: 5, limit: 10 }).success).toBe(true);
    expect(directoryAuditInput.safeParse({ ...call, limit: 10 }).success).toBe(false);
    expect(directoryAuditInput.safeParse({ ...call, id: 0, before: 5, limit: 10 }).success).toBe(false);
    expect(directoryAuditInput.safeParse({ ...call, id: 0, limit: 10, action: 'user_export' }).success).toBe(false);
    expect(DIRECTORY_AUDIT_ACTIONS).toEqual(['client_proof', 'unlock', 'unsuppress', 'revoke_tickets', 'user_search', 'user_view', 'support_lookup']);
  });

  it('the read limit, the daily alert and the warning are the Tech Lead’s numbers (D951) and the CLI’s words', () => {
    expect([DIRECTORY_READ_LIMIT, DIRECTORY_CALL_LIMIT, DIRECTORY_WIDE_SEARCH_LIMIT, DIRECTORY_READ_WINDOW_MS, DIRECTORY_DAILY_ALERT_AFTER]).toEqual([300, 30, 5, 5 * 60_000, 2000]);
    expect(UNVERIFIED_CLAIM_WARNING).toBe('UNVERIFIED: this Google account claims the address but Google hasn’t verified it; don’t treat it as the owner');
  });

  it('a wide search is one no index narrows (D951, option a): a part of an address, a sub alone, a filter without a full address', () => {
    const wide = [{ q: 'corp' }, { q: 'a@b' }, { q: 'corp', provider: 'google' }, { sub: '1' }, { sub: '1', appId: 'app_x' }, { provider: 'email' }, { appId: 'app_x' }, { unverifiedOnly: true }, { provider: 'google', unverifiedOnly: true }];
    const narrow = [{}, { unverifiedOnly: false }, { q: 'a@b.example' }, { q: ' A@B.example ' }, { q: 'a@b.example', provider: 'google', appId: 'app_x', unverifiedOnly: true }, { sub: 'e1.x', provider: 'email' }, { sub: 'e1.x', provider: 'email', appId: 'app_x' }];
    for (const s of wide) expect([s, isWideDirectorySearch(s)]).toEqual([s, true]);
    for (const s of narrow) expect([s, isWideDirectorySearch(s)]).toEqual([s, false]);
    // Each narrow search names the index the issuer pins for it; a wide one names none.
    expect(narrow.map((s) => directorySearchShape(s))).toEqual(['list', 'list', 'address', 'address', 'address', 'identity', 'identity']);
    for (const s of wide) expect([s, directorySearchShape(s)]).toEqual([s, null]);
    // A later page is the same kind as the first: the cursor isn't part of the shape.
    expect(directorySearchShape({ q: 'corp', cursor: 'x' } as never)).toBeNull();
  });

  it('a search naming one identity (a sub, a full address) needs the ticket; a browsing search doesn’t (D410)', () => {
    for (const s of [{ sub: '1' }, { sub: 'e1.x', provider: 'email' }, { q: 'a@b.example' }, { q: ' A@B.example ' }, { q: 'corp', sub: '1' }]) {
      expect(searchNamesIdentity(s), JSON.stringify(s)).toBe(true);
      expect(directorySearchInput.safeParse({ ...call, ...s }).success, JSON.stringify(s)).toBe(false);
      expect(directorySearchInput.safeParse({ ...call, ...s, ticket: 'ZD-1' }).success, JSON.stringify(s)).toBe(true);
    }
    for (const s of [{}, { q: 'corp' }, { q: 'a@b' }, { provider: 'google' }, { appId: 'app_1' }, { unverifiedOnly: true }]) {
      expect(searchNamesIdentity(s as { q?: string }), JSON.stringify(s)).toBe(false);
      expect(directorySearchInput.safeParse({ ...call, ...s }).success, JSON.stringify(s)).toBe(true);
    }
    const refused = directorySearchInput.safeParse({ ...call, sub: '1' });
    expect(refused.success ? null : refused.error.issues[0]!.message).toMatch(/required to search by sub or by a full address/u);
  });

  it('a full address is an exact search; anything else a substring', () => {
    for (const a of ['a@b.example', ' A.B+tag@Sub.Example.com ']) expect(isFullAddress(a), a).toBe(true);
    for (const a of ['@b.example', 'a@b', 'gmail.com', 'a b@c.example', 'abc']) expect(isFullAddress(a), a).toBe(false);
  });
});
