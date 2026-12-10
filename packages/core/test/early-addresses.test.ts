// Instant sign-in's shared pieces (src/early-addresses.ts): the shortened form the sign-in window and the partner client
// both show, the window's lines and notices (src/relay.ts), the port's opt-in request and two events (src/protocol.ts),
// and the app setting (src/api-types.ts).
import { describe, expect, it } from 'vitest';
import { checksumEvmAddress, fromHex, sdkAtLeast } from '../src/index.ts';
import { isAppConfig } from '../src/api-types.ts';
import {
  EARLY_CHAINS,
  SHORT_ADDRESS_GAP,
  QUIET_SIGNIN_SDK_MIN,
  UNCONFIRMED_SDK_MIN,
  earlyLines,
  isCanonicalAddress,
  isEarlyAttempt,
  isEarlyLines,
  isShortAddress,
  isUnconfirmedPortAddresses,
  shortAddressEnds,
  shortWalletAddress,
} from '../src/early-addresses.ts';
import { PORT_METHODS, parsePortEvent, parsePortReply, parsePortRequest } from '../src/protocol.ts';
import { isFollowNotice, isUnansweredNotice } from '../src/relay.ts';

const STELLAR = 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ';
const EVM = checksumEvmAddress(fromHex('36236e5fa9b0c7d2b1a4e8c7f0d93ab6c11efe72'));
const NEAR = `3f2a${'5b'.repeat(28)}9c01`;
const ATTEMPT = 'a'.repeat(32);

describe('shortWalletAddress', () => {
  it('keeps 0x and 4, then the last 4, in the address’s own letter case (EVM)', () => {
    // The fixture's checksum mixes cases, so a lowercased form would differ.
    expect(EVM).not.toBe(EVM.toLowerCase());
    const short = shortWalletAddress('evm', EVM);
    expect(short).toBe(`${EVM.slice(0, 6)}…${EVM.slice(-4)}`);
    expect(short.startsWith('0x3623')).toBe(true);
    expect(short.slice(-4)).toBe(EVM.slice(-4));
  });

  it('keeps G and 4, then the last 4 (Stellar); the first 4 and the last 4 (NEAR)', () => {
    expect(shortWalletAddress('stellar', STELLAR)).toBe('GA7QY…VSGZ');
    expect(NEAR).toHaveLength(64);
    expect(shortWalletAddress('near', NEAR)).toBe('3f2a…9c01');
  });

  it('uses one ellipsis character as the gap', () => {
    expect(SHORT_ADDRESS_GAP).toBe('…');
    for (const [chain, a] of [['stellar', STELLAR], ['evm', EVM], ['near', NEAR]] as const) {
      const s = shortWalletAddress(chain, a);
      expect([...s].filter((c) => c === '…')).toHaveLength(1);
      expect(s.includes('...')).toBe(false);
    }
  });

  it('throws on anything but a canonical address of that chain', () => {
    expect(() => shortWalletAddress('evm', EVM.toLowerCase())).toThrow();
    expect(() => shortWalletAddress('evm', STELLAR)).toThrow();
    expect(() => shortWalletAddress('stellar', STELLAR.toLowerCase())).toThrow();
    expect(() => shortWalletAddress('stellar', `${STELLAR.slice(0, -1)}A`)).toThrow();
    expect(() => shortWalletAddress('near', NEAR.toUpperCase())).toThrow();
    expect(() => shortWalletAddress('near', `${NEAR}0`)).toThrow();
    expect(() => shortWalletAddress('bitcoin' as 'evm', EVM)).toThrow();
  });
});

describe('isShortAddress and shortAddressEnds', () => {
  it('accept the shortened forms only, never a whole address', () => {
    expect(isShortAddress('evm', shortWalletAddress('evm', EVM))).toBe(true);
    expect(isShortAddress('stellar', shortWalletAddress('stellar', STELLAR))).toBe(true);
    expect(isShortAddress('near', shortWalletAddress('near', NEAR))).toBe(true);
    for (const [chain, a] of [['stellar', STELLAR], ['evm', EVM], ['near', NEAR]] as const) expect(isShortAddress(chain, a)).toBe(false);
    expect(isShortAddress('evm', '0x3623...fE72')).toBe(false);
    expect(isShortAddress('evm', '0x36236…fE72')).toBe(false);
    expect(isShortAddress('near', 'GA7QY…VSGZ')).toBe(false);
  });

  it('give the two ends a screen reader says', () => {
    expect(shortAddressEnds('0x3623…fE72')).toEqual({ start: '0x3623', end: 'fE72' });
    expect(() => shortAddressEnds(EVM)).toThrow();
    expect(() => shortAddressEnds('a…b…c')).toThrow();
  });
});

describe('the window’s lines and notices', () => {
  const lines = earlyLines([
    { chain: 'near', address: NEAR },
    { chain: 'stellar', address: STELLAR },
    { chain: 'evm', address: EVM },
  ]);

  it('are shortened, in the fixed order', () => {
    expect(lines.map((l) => l.chain)).toEqual([...EARLY_CHAINS]);
    expect(JSON.stringify(lines)).not.toContain(EVM);
    expect(JSON.stringify(lines)).not.toContain(STELLAR);
    expect(JSON.stringify(lines)).not.toContain(NEAR);
  });

  it('refuse a whole address, a chain twice, the wrong order or another key', () => {
    expect(isEarlyLines(lines)).toBe(true);
    expect(isEarlyLines([], 0)).toBe(true);
    expect(isEarlyLines([], 1)).toBe(false);
    expect(isEarlyLines([{ chain: 'evm', short: EVM }])).toBe(false);
    expect(isEarlyLines([lines[1], lines[1]])).toBe(false);
    expect(isEarlyLines([lines[1], lines[0]])).toBe(false);
    expect(isEarlyLines([{ ...lines[1], address: EVM }])).toBe(false);
    expect(() => earlyLines([{ chain: 'evm', address: EVM }, { chain: 'evm', address: EVM }])).toThrow();
  });

  it('early_found, early_new, early_confirmed and early_discard are follow-up notices that need no answer', () => {
    expect(isFollowNotice({ t: 'early_found', lines })).toBe(true);
    expect(isFollowNotice({ t: 'early_found', lines: [] })).toBe(true);
    expect(isFollowNotice({ t: 'early_new' })).toBe(true);
    expect(isFollowNotice({ t: 'early_confirmed', lines })).toBe(true);
    expect(isFollowNotice({ t: 'early_discard' })).toBe(true);
    for (const t of ['early_found', 'early_new', 'early_confirmed', 'early_discard'] as const) expect(isUnansweredNotice({ t, lines } as never)).toBe(true);
    expect(isUnansweredNotice({ t: 'done', banners: [] })).toBe(false);
    // D990: the window answers a leave with no slot write, but it is no early notice: it ends the window's early wait.
    expect(isUnansweredNotice({ t: 'leave', banners: [] })).toBe(false);
  });

  it('never carry a whole address, an empty confirm or another key', () => {
    expect(isFollowNotice({ t: 'early_found', lines: [{ chain: 'evm', short: EVM }] })).toBe(false);
    expect(isFollowNotice({ t: 'early_found', lines, addresses: { evm: EVM } })).toBe(false);
    expect(isFollowNotice({ t: 'early_confirmed', lines: [] })).toBe(false);
    expect(isFollowNotice({ t: 'early_new', lines })).toBe(false);
    expect(isFollowNotice({ t: 'early_discard', reason: 'mismatch' })).toBe(false);
  });
});

describe('the port: hana_unconfirmedAddresses and the two events', () => {
  it('the request takes exactly { mode: "read-only" }', () => {
    expect(PORT_METHODS).toContain('hana_unconfirmedAddresses');
    expect(parsePortRequest({ v: 1, id: '1', method: 'hana_unconfirmedAddresses', params: { mode: 'read-only' } })).not.toBeNull();
    for (const params of [undefined, {}, { mode: 'full' }, { mode: 'read-only', extra: 1 }, true]) expect(parsePortRequest({ v: 1, id: '1', method: 'hana_unconfirmedAddresses', params })).toBeNull();
    expect(parsePortRequest({ v: 1, id: '1', method: 'hana_unconfirmedAddresses', params: { mode: 'read-only' }, popupOpened: true })).toBeNull();
  });

  it('the answer is { enabled: boolean }', () => {
    expect(parsePortReply({ v: 1, id: '1', result: { enabled: true } }, 'hana_unconfirmedAddresses')).not.toBeNull();
    expect(parsePortReply({ v: 1, id: '1', result: { enabled: false } }, 'hana_unconfirmedAddresses')).not.toBeNull();
    for (const result of [{ enabled: 'yes' }, { enabled: true, addresses: {} }, null]) expect(parsePortReply({ v: 1, id: '1', result }, 'hana_unconfirmedAddresses')).toBeNull();
  });

  it('unconfirmedAddresses: an attempt and 1 to 3 canonical addresses', () => {
    expect(parsePortEvent({ v: 1, event: 'unconfirmedAddresses', data: { attempt: ATTEMPT, addresses: { evm: EVM } } })).not.toBeNull();
    expect(parsePortEvent({ v: 1, event: 'unconfirmedAddresses', data: { attempt: ATTEMPT, addresses: { stellar: STELLAR, evm: EVM, near: NEAR } } })).not.toBeNull();
    for (const data of [
      { attempt: ATTEMPT, addresses: {} },
      { attempt: ATTEMPT, addresses: { evm: EVM.toLowerCase() } },
      { attempt: ATTEMPT, addresses: { evm: shortWalletAddress('evm', EVM) } },
      { attempt: ATTEMPT, addresses: { btc: EVM } },
      { attempt: 'A'.repeat(32), addresses: { evm: EVM } },
      { attempt: ATTEMPT, addresses: { evm: EVM }, extra: 1 },
    ])
      expect(parsePortEvent({ v: 1, event: 'unconfirmedAddresses', data })).toBeNull();
    expect(isUnconfirmedPortAddresses({ evm: EVM, near: NEAR })).toBe(true);
  });

  it('unconfirmedAddressesEnd: an attempt and confirmed or discard, nothing else', () => {
    for (const outcome of ['confirmed', 'discard']) expect(parsePortEvent({ v: 1, event: 'unconfirmedAddressesEnd', data: { attempt: ATTEMPT, outcome } })).not.toBeNull();
    for (const data of [{ attempt: ATTEMPT, outcome: 'mismatch' }, { attempt: ATTEMPT, outcome: 'discard', reason: 'mismatch' }, { attempt: 'x', outcome: 'discard' }])
      expect(parsePortEvent({ v: 1, event: 'unconfirmedAddressesEnd', data })).toBeNull();
    expect(isEarlyAttempt(ATTEMPT)).toBe(true);
  });

  it('the SDK minimum is 0.6.0', () => {
    expect(UNCONFIRMED_SDK_MIN).toBe('0.6.0');
  });

  // Quiet sign-in (D1009): the card is quiet only for an SDK that joins a repeat call and makes signing wait, which is
  // the release after this one. Until that release's own commit bumps the packages, no released SDK is quiet.
  it('the quiet card’s SDK minimum is 0.7.0: no SDK up to this package’s own is quiet; a pre-release and a version that is not one are not either', () => {
    expect(QUIET_SIGNIN_SDK_MIN).toBe('0.7.0');
    for (const old of ['0.0.0', '0.3.1', '0.5.3', '0.6.0', '0.6.99', '0.7.0-rc.1', '0.7', 'latest', '', undefined, null, 7]) expect(sdkAtLeast(old as string, QUIET_SIGNIN_SDK_MIN), String(old)).toBe(false);
    for (const quiet of ['0.7.0', '0.7.1', '0.10.0', '1.0.0']) expect(sdkAtLeast(quiet, QUIET_SIGNIN_SDK_MIN), quiet).toBe(true);
  });
});

describe('earlyAddresses in the app config', () => {
  it('is optional and doesn’t change what isAppConfig accepts (the vault takes only true)', () => {
    const app = { scopeId: 's', signer: 'x', google: { clientId: 'c', mode: 'own' } };
    expect(isAppConfig(app)).toBe(true);
    expect(isAppConfig({ ...app, earlyAddresses: true })).toBe(true);
    expect(isAppConfig({ ...app, earlyAddresses: 'yes' })).toBe(true);
  });

  it('isCanonicalAddress reads every chain', () => {
    expect(isCanonicalAddress('stellar', STELLAR)).toBe(true);
    expect(isCanonicalAddress('evm', EVM)).toBe(true);
    expect(isCanonicalAddress('near', NEAR)).toBe(true);
    expect(isCanonicalAddress('near', 42)).toBe(false);
  });
});
