// The "no ordinary surface" sweep's scan (tests/surfaces.ts, D982 piece 7): each form of an address it finds, the
// exact allowance of the unconfirmed event, and what the caller's rule lets through.
import { describe, expect, it } from 'vitest';
import { deriveWalletAddresses, shortWalletAddress } from '@hana-id/core';
import { FRAGMENT, type Record_, addressBytes, allowEvents, findAddresses, needlesFor } from '../tests/surfaces.ts';

const W = deriveWalletAddresses(new Uint8Array(32).fill(7));
const OTHER = deriveWalletAddresses(new Uint8Array(32).fill(9));
const all = () => (['stellar', 'evm', 'near'] as const).map((c) => needlesFor(c, W[c]));
const rec = (surface: string, text: string, origin = 'http://page'): Record_ => ({ origin, surface, text });
const formsFound = (text: string, chain: 'stellar' | 'evm' | 'near') => [...new Set(findAddresses([rec('x', text)], [needlesFor(chain, W[chain])]).map((h) => h.form))];
const b64 = (b: Uint8Array | string) => Buffer.from(b).toString('base64');
const b64url = (b: Uint8Array | string) => Buffer.from(b).toString('base64url');

describe('needlesFor: each form is found', { retry: 0 }, () => {
  it('full: EVM in any letter case, with or without 0x; NEAR in any case; Stellar exactly', () => {
    expect(formsFound(W.evm.toLowerCase(), 'evm')).toContain('full');
    expect(formsFound(W.evm.slice(2).toUpperCase(), 'evm')).toContain('full');
    expect(formsFound(W.near.toUpperCase(), 'near')).toContain('full');
    expect(formsFound(`x${W.stellar}y`, 'stellar')).toContain('full');
  });

  it('bytes hex: Stellar’s raw key in hex (any case); EVM’s and NEAR’s bytes are their hex', () => {
    const key = Buffer.from(addressBytes('stellar', W.stellar)).toString('hex');
    expect(key).toHaveLength(64);
    expect(formsFound(`hex:${key.toUpperCase()}`, 'stellar')).toContain('bytes hex');
    expect(formsFound(`hex:${W.evm.slice(2).toLowerCase()}`, 'evm')).toContain('bytes hex');
  });

  it('base64 and base64url of the address’s text and of its bytes, padded or not', () => {
    for (const c of ['stellar', 'evm', 'near'] as const) {
      expect(formsFound(b64(W[c]), c)).toContain('base64');
      expect(formsFound(b64url(W[c]), c)).toContain('base64url');
      expect(formsFound(b64(addressBytes(c, W[c])), c)).toContain('bytes base64');
      expect(formsFound(b64url(addressBytes(c, W[c])), c)).toContain('bytes base64url');
    }
  });

  it('short: core’s shortened form, in any letter case', () => {
    for (const c of ['stellar', 'evm', 'near'] as const) {
      expect(formsFound(shortWalletAddress(c, W[c]), c)).toEqual(['short']);
      expect(formsFound(shortWalletAddress(c, W[c]).toUpperCase(), c)).toEqual(['short']);
    }
  });

  it(`head and tail: ${FRAGMENT} characters (after EVM's 0x), longer than anything the shortened form shows`, () => {
    expect(formsFound(`a ${W.evm.slice(2, 2 + FRAGMENT).toUpperCase()} b`, 'evm')).toEqual(['head']);
    expect(formsFound(`a ${W.stellar.slice(-FRAGMENT)} b`, 'stellar')).toEqual(['tail']);
    expect(formsFound(`a ${W.near.slice(0, FRAGMENT)} b`, 'near')).toEqual(['head']);
    // One character fewer is not a finding (the shortened form keeps at most 6 at the head, 4 at the tail).
    expect(formsFound(W.evm.slice(2, 1 + FRAGMENT), 'evm')).toEqual([]);
    expect(formsFound(W.stellar.slice(1 - FRAGMENT), 'stellar')).toEqual([]);
  });

  it('nothing in what holds none (another wallet’s addresses, ordinary text)', () => {
    expect(findAddresses([rec('storage', JSON.stringify(OTHER)), rec('console', 'ready'), rec('dom', '<html><body>Loading your wallet</body></html>')], all())).toEqual([]);
  });
});

describe('the rule: only the shortened form may be allowed, and only where the caller says', { retry: 0 }, () => {
  it('the window’s markup may hold the shortened form; a full address there is still a finding', () => {
    const inWindow = (r: Record_) => r.origin === 'http://auth' && r.surface === 'dom';
    expect(findAddresses([rec('dom', shortWalletAddress('evm', W.evm), 'http://auth')], all(), inWindow)).toEqual([]);
    expect(findAddresses([rec('dom', W.evm, 'http://auth')], all(), inWindow).map((h) => h.form)).toContain('full');
    expect(findAddresses([rec('window-in', shortWalletAddress('evm', W.evm), 'http://auth')], all(), inWindow).map((h) => h.form)).toEqual(['short']);
  });
});

describe('allowEvents: exactly the expected addresses in the event, nothing else', { retry: 0 }, () => {
  const event = (addresses: unknown, extra: Record<string, unknown> = {}) => JSON.stringify({ v: 1, event: 'unconfirmedAddresses', data: { attempt: 'a'.repeat(32), addresses, ...extra } });
  const o = { pageOrigin: 'http://page', vaultOrigin: 'http://vault', expected: [{ evm: W.evm, near: W.near }] };
  const scan = (records: Record_[]) => findAddresses(allowEvents(records, o), all());

  it('the expected addresses, on the page’s port-in and the vault’s port-out: nothing found', () => {
    expect(scan([rec('port-in', event({ evm: W.evm, near: W.near })), rec('port-out', event({ evm: W.evm, near: W.near }), 'http://vault')])).toEqual([]);
  });

  it('a leak in another field of an allowed event is caught', () => {
    const hits = scan([rec('port-in', event({ evm: W.evm, near: W.near }, { note: W.stellar }))]);
    expect(hits.map((h) => [h.chain, h.form])).toContainEqual(['stellar', 'full']);
    expect(hits.every((h) => h.chain === 'stellar')).toBe(true);
  });

  it('other addresses, one more chain, one fewer, or the wrong origin or surface: the whole event is scanned', () => {
    for (const r of [
      rec('port-in', event({ evm: W.evm, near: W.near, stellar: W.stellar })),
      rec('port-in', event({ evm: W.evm })),
      rec('port-in', event({ evm: OTHER.evm, near: W.near })),
      rec('port-in', event({ evm: W.evm, near: W.near }), 'http://vault'),
      rec('window-in', event({ evm: W.evm, near: W.near })),
    ]) {
      expect(scan([r]).length).toBeGreaterThan(0);
    }
  });

  it('an address in an unconfirmedAddressesEnd is caught (the End never carries one)', () => {
    const end = JSON.stringify({ v: 1, event: 'unconfirmedAddressesEnd', data: { attempt: 'a'.repeat(32), outcome: 'discard', evm: W.evm } });
    expect(scan([rec('port-in', end)]).map((h) => [h.chain, h.form])).toContainEqual(['evm', 'full']);
  });

  it('no expected event (an app that didn’t opt in): any event with addresses is a finding', () => {
    expect(findAddresses(allowEvents([rec('port-in', event({ evm: W.evm, near: W.near }))], { ...o, expected: [] }), all()).length).toBeGreaterThan(0);
  });
});
