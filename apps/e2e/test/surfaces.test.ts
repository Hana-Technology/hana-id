// The "no ordinary surface" sweep's scan (tests/surfaces.ts `findAddresses`, D982 piece 7): what counts as an address
// found, in which forms, and what the caller's rule lets through.
import { describe, expect, it } from 'vitest';
import { type Record_, findAddresses, isUnconfirmedEvent } from '../tests/surfaces.ts';

const EVM = '0x52908400098527886E0F7030069857D2E4169EE7';
const STELLAR = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H';
const NEAR = 'ab'.repeat(32);
const needles = [
  { chain: 'evm' as const, full: EVM, short: '0x5290…9EE7' },
  { chain: 'stellar' as const, full: STELLAR, short: 'GBRPY…OX2H' },
  { chain: 'near' as const, full: NEAR, short: 'abab…abab' },
];
const rec = (surface: string, text: string, origin = 'http://page'): Record_ => ({ origin, surface, text });

describe('findAddresses', { retry: 0 }, () => {
  it('finds each address in full: a hex one in any letter case, with or without 0x, and as bytes in hex', () => {
    const hits = findAddresses([rec('storage', EVM.toLowerCase()), rec('idb', `hex:${EVM.slice(2).toLowerCase()}`), rec('console', `x${STELLAR}y`), rec('url now', `https://x/?a=${NEAR.toUpperCase()}`)], needles);
    expect(hits.map((h) => [h.surface, h.chain, h.form])).toEqual([
      ['storage', 'evm', 'full'],
      ['idb', 'evm', 'full'],
      ['console', 'stellar', 'full'],
      ['url now', 'near', 'full'],
    ]);
  });

  it('finds the shortened form on its own, and reports a whole address once (as full)', () => {
    expect(findAddresses([rec('port-in', '{"display":"0x5290…9EE7"}')], needles).map((h) => h.form)).toEqual(['short']);
    expect(findAddresses([rec('port-in', `{"a":"${EVM}","display":"0x5290…9EE7"}`)], needles).map((h) => h.form)).toEqual(['full']);
  });

  it('lets through only what the rule allows, by surface, origin and form', () => {
    const records = [rec('port-in', '{"v":1,"event":"unconfirmedAddresses","data":{}} ' + EVM), rec('port-in', `{"v":1,"event":"accountsChanged","data":"${EVM}"}`), rec('window-in', '0x5290…9EE7', 'http://auth')];
    const hits = findAddresses(records, needles, (r, form) => (r.surface === 'port-in' && isUnconfirmedEvent(r.text.split(' ')[0]!)) || (form === 'short' && r.origin === 'http://auth'));
    expect(hits.map((h) => h.text.slice(0, 31))).toEqual([`{"v":1,"event":"accountsChanged`]);
  });

  it('nothing found in what holds none', () => {
    expect(findAddresses([rec('storage', '{"theme":"dark"}'), rec('console', 'ready')], needles)).toEqual([]);
  });
});

describe('isUnconfirmedEvent', { retry: 0 }, () => {
  it('only the two events, as the port carries them', () => {
    expect(isUnconfirmedEvent('{"v":1,"event":"unconfirmedAddresses","data":{}}')).toBe(true);
    expect(isUnconfirmedEvent('{"v":1,"event":"unconfirmedAddressesEnd","data":{}}')).toBe(true);
    expect(isUnconfirmedEvent('{"v":1,"event":"accountsChanged","data":{}}')).toBe(false);
    expect(isUnconfirmedEvent('{"v":1,"id":3,"result":{"enabled":true},"event2":"unconfirmedAddresses"}')).toBe(false);
    expect(isUnconfirmedEvent('not json unconfirmedAddresses')).toBe(false);
  });
});
