// @vitest-environment happy-dom
// Unconfirmed addresses on the partner page (client/unconfirmed.ts, client.ts): the opt-in, the two events, the frozen
// objects that never turn into a whole address as text, `hana.unconfirmedAddresses`, the SDK's own `discard` at every
// exit, and that none of it ever reaches the ordinary address surfaces.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NEAR_SDK_MIN, UNCONFIRMED_SDK_MIN, sdkAtLeast, shortWalletAddress } from '@hana-id/core';
import { VERSION } from '../../src/version.ts';
import type { UnconfirmedAddress, UnconfirmedAddresses, UnconfirmedAddressesEndEvent, UnconfirmedAddressesEvent } from '../../src/index.ts';
import { unconfirmedAddresses } from '../../src/client/unconfirmed.ts';
import { EVM, EVM_2, LOGGED_IN, LOGGED_OUT, STELLAR, STELLAR_2, type Setup, flush, setup } from './harness.ts';

const NEAR = `3f2a${'5b'.repeat(28)}9c01`;
const A1 = '1'.repeat(32);
const A2 = '2'.repeat(32);
const RESULT = { addresses: { stellar: STELLAR, evm: EVM }, expiresAtMs: 1_900_000_000_000, persistence: 'session' as const };

let s: Setup;
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  s?.client.destroy();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

function record(c: Setup['client']) {
  const log: (['start', UnconfirmedAddressesEvent] | ['end', UnconfirmedAddressesEndEvent])[] = [];
  c.on('unconfirmedAddresses', (e) => log.push(['start', e]));
  c.on('unconfirmedAddressesEnd', (e) => log.push(['end', e]));
  return log;
}

/** A page that asked, on a vault that said yes. */
async function optedIn(): Promise<Setup> {
  const t = setup({ config: { unconfirmedAddresses: 'read-only' } });
  t.vault.handle('hana_unconfirmedAddresses', () => ({ result: { enabled: true } }));
  await t.vault.connect(LOGGED_OUT);
  await flush();
  return t;
}

/** Starts a login the test answers itself; `p` is its promise (wrapped: an async function would wait for it). */
async function startLogin(t: Setup): Promise<{ p: Promise<unknown> }> {
  t.vault.handle('hana_login', () => 'manual');
  const p = t.client.login();
  p.catch(() => undefined);
  await flush();
  t.vault.emit('loginProgress', { stage: 'popup_connected' });
  await flush();
  return { p };
}

describe('the UnconfirmedAddress object', () => {
  const objs = unconfirmedAddresses({ stellar: STELLAR, evm: EVM, near: NEAR });
  const all = (): UnconfirmedAddress[] => [objs!.stellar!, objs!.evm!, objs!.near!];

  it('has status unconfirmed, the shared shortened display and the whole address only in readOnlyAddress', () => {
    expect(objs).not.toBeNull();
    expect(objs!.evm!.status).toBe('unconfirmed');
    expect(objs!.evm!.chain).toBe('evm');
    expect(objs!.evm!.display).toBe(shortWalletAddress('evm', EVM));
    expect(objs!.evm!.display).toBe(`${EVM.slice(0, 6)}…${EVM.slice(-4)}`);
    expect(objs!.evm!.readOnlyAddress).toBe(EVM);
    expect(objs!.stellar!.display).toBe(shortWalletAddress('stellar', STELLAR));
    expect(objs!.near!.display).toBe('3f2a…9c01');
  });

  it('never yields a whole address through JSON.stringify, String(), a template, concatenation or toString', () => {
    for (const a of all()) {
      const full = a.readOnlyAddress;
      const texts = [JSON.stringify(a), JSON.stringify(objs), JSON.stringify({ a }), String(a), `${a}`, `x ${a} y`, a + '', a.toString(), [a].join(','), JSON.stringify(a.toJSON())];
      for (const t of texts) {
        expect(t).not.toContain(full);
        expect(t).toContain(a.display);
      }
      expect(JSON.parse(JSON.stringify(a))).toEqual({ chain: a.chain, status: 'unconfirmed', display: a.display });
    }
  });

  it('keeps the whole address out of its own properties: spread, keys, entries and structuredClone carry none', () => {
    for (const a of all()) {
      expect(Object.keys(a)).toEqual(['chain', 'status', 'display']);
      expect(JSON.stringify({ ...a })).not.toContain(a.readOnlyAddress);
      expect(JSON.stringify(Object.entries(a))).not.toContain(a.readOnlyAddress);
      const cloned = structuredClone({ ...a });
      expect(JSON.stringify(cloned)).not.toContain(a.readOnlyAddress);
    }
  });

  it('is frozen, as is its set and its prototype', () => {
    const a = objs!.evm!;
    expect(Object.isFrozen(a)).toBe(true);
    expect(Object.isFrozen(objs)).toBe(true);
    expect(Object.isFrozen(Object.getPrototypeOf(a))).toBe(true);
    expect(() => {
      (a as { display: string }).display = EVM;
    }).toThrow();
    expect(() => {
      (objs as { evm?: unknown }).evm = EVM;
    }).toThrow();
    expect(() => {
      Object.defineProperty(a, 'readOnlyAddress', { value: 'x' });
    }).toThrow();
    expect(a.display).toBe(shortWalletAddress('evm', EVM));
  });

  it('refuses anything that is not a canonical address, and an empty set', () => {
    expect(unconfirmedAddresses({})).toBeNull();
    expect(unconfirmedAddresses({ evm: EVM.toLowerCase() })).toBeNull();
    expect(unconfirmedAddresses({ evm: EVM, near: 'not-an-account' })).toBeNull();
  });

  it('is not an address string to the type checker; readOnlyAddress is', () => {
    const a: UnconfirmedAddress = objs!.evm!;
    // @ts-expect-error an UnconfirmedAddress can't stand where an address string is expected
    const asAddress: string = a;
    // @ts-expect-error nor in hana.addresses' type
    const asSet: { evm: string } = { evm: a };
    const forBalance: string = a.readOnlyAddress;
    const set: UnconfirmedAddresses = objs!;
    void [asAddress, asSet, forBalance, set];
  });
});

describe('the opt-in', () => {
  it('the hello names a version the vault sends them to', () => {
    expect(sdkAtLeast(VERSION, UNCONFIRMED_SDK_MIN)).toBe(true);
    expect(sdkAtLeast(VERSION, NEAR_SDK_MIN)).toBe(true);
  });

  it('a page that asked sends hana_unconfirmedAddresses once ready, read-only', async () => {
    s = await optedIn();
    expect(s.vault.seen('hana_unconfirmedAddresses').map((r) => r.params)).toEqual([{ mode: 'read-only' }]);
  });

  it('a page that didn’t ask sends nothing and ignores the events', async () => {
    s = setup();
    const log = record(s.client);
    await s.vault.connect(LOGGED_OUT);
    expect(s.vault.seen('hana_unconfirmedAddresses')).toHaveLength(0);
    s.vault.emit('unconfirmedAddresses', { attempt: A1, addresses: { evm: EVM } });
    s.vault.emit('unconfirmedAddressesEnd', { attempt: A1, outcome: 'confirmed' });
    await flush();
    expect(log).toEqual([]);
    expect(s.client.unconfirmedAddresses).toBeNull();
  });

  it('refuses any other value', () => {
    expect(() => setup({ config: { unconfirmedAddresses: true as unknown as 'read-only' } })).toThrow(TypeError);
    document.body.replaceChildren();
    expect(() => setup({ config: { unconfirmedAddresses: 'full' as 'read-only' } })).toThrow(TypeError);
    document.body.replaceChildren();
  });

  it('an older vault answers 4200: nothing breaks, nothing is emitted', async () => {
    s = setup({ config: { unconfirmedAddresses: 'read-only' } });
    s.vault.handle('hana_unconfirmedAddresses', () => ({ error: { code: 4200, message: 'unsupported' } }));
    await s.vault.connect(LOGGED_IN);
    await flush();
    expect(s.client.status).toBe('logged_in');
    expect(s.client.unconfirmedAddresses).toBeNull();
  });
});

describe('the events', { retry: 0 }, () => {
  it('unconfirmedAddresses, then confirmed before login() resolves; never in addresses, accountsChanged or login()', async () => {
    s = await optedIn();
    const log = record(s.client);
    const accounts: unknown[] = [];
    s.client.on('accountsChanged', (a) => accounts.push(a));
    const providerAccounts: unknown[] = [];
    s.client.ethereum.on('accountsChanged', (a) => providerAccounts.push(a));
    const { p } = await startLogin(s);
    s.vault.emit('unconfirmedAddresses', { attempt: A1, addresses: { stellar: STELLAR, evm: EVM } });
    await flush();
    expect(log).toHaveLength(1);
    const [, ev] = log[0] as ['start', UnconfirmedAddressesEvent];
    expect(ev.attempt).toBe(A1);
    expect(ev.addresses.evm?.readOnlyAddress).toBe(EVM);
    expect(Object.isFrozen(ev)).toBe(true);
    expect(s.client.unconfirmedAddresses).toBe(ev.addresses);
    // The ordinary surfaces know nothing yet.
    expect(s.client.addresses).toBeNull();
    expect(accounts).toEqual([]);
    expect(s.client.status).toBe('logging_in');
    expect(providerAccounts).toEqual([]);
    expect(s.client.lastLogin).toBeNull();
    s.vault.emit('unconfirmedAddressesEnd', { attempt: A1, outcome: 'confirmed' });
    await flush();
    expect(s.client.unconfirmedAddresses).toBeNull();
    s.vault.emit('loginProgress', { stage: 'done' });
    s.vault.reply(s.vault.last('hana_login').id, RESULT);
    await expect(p).resolves.toEqual({ stellar: STELLAR, evm: EVM });
    expect(log.map(([k, e]) => [k, e.attempt, 'outcome' in e ? e.outcome : null])).toEqual([
      ['start', A1, null],
      ['end', A1, 'confirmed'],
    ]);
  });

  it('an end for another attempt is ignored; a second start ends the first with discard', async () => {
    s = await optedIn();
    const log = record(s.client);
    s.vault.emit('unconfirmedAddresses', { attempt: A1, addresses: { evm: EVM } });
    s.vault.emit('unconfirmedAddressesEnd', { attempt: A2, outcome: 'confirmed' });
    s.vault.emit('unconfirmedAddresses', { attempt: A2, addresses: { evm: EVM_2 } });
    await flush();
    expect(log.map(([k, e]) => [k, e.attempt, 'outcome' in e ? e.outcome : null])).toEqual([
      ['start', A1, null],
      ['end', A1, 'discard'],
      ['start', A2, null],
    ]);
    expect(s.client.unconfirmedAddresses?.evm?.readOnlyAddress).toBe(EVM_2);
  });

  it('a malformed event is dropped', async () => {
    s = await optedIn();
    const log = record(s.client);
    s.vault.emit('unconfirmedAddresses', { attempt: A1, addresses: { evm: EVM.toLowerCase() } });
    s.vault.emit('unconfirmedAddresses', { attempt: A1, addresses: {} });
    s.vault.emit('unconfirmedAddresses', { attempt: 'short', addresses: { evm: EVM } });
    await flush();
    expect(log).toEqual([]);
  });
});

describe('the SDK’s own discard, exactly once', { retry: 0 }, () => {
  it('when login() rejects without an end (discard comes first)', async () => {
    s = await optedIn();
    const order: string[] = [];
    s.client.on('unconfirmedAddressesEnd', (e) => order.push(`end:${e.outcome}`));
    const { p } = await startLogin(s);
    p.catch(() => order.push('rejected'));
    s.vault.emit('unconfirmedAddresses', { attempt: A1, addresses: { evm: EVM } });
    await flush();
    s.vault.replyError(s.vault.last('hana_login').id, 4001, 'login_timeout', { code: 'login_timeout' });
    await flush();
    expect(order).toEqual(['end:discard', 'rejected']);
    expect(s.client.unconfirmedAddresses).toBeNull();
  });

  it('when login() resolves without an end', async () => {
    s = await optedIn();
    const log = record(s.client);
    const { p } = await startLogin(s);
    s.vault.emit('unconfirmedAddresses', { attempt: A1, addresses: { evm: EVM } });
    await flush();
    s.vault.reply(s.vault.last('hana_login').id, RESULT);
    await p;
    expect(log.filter(([k]) => k === 'end').map(([, e]) => (e as UnconfirmedAddressesEndEvent).outcome)).toEqual(['discard']);
  });

  it('when a new login() starts', async () => {
    s = await optedIn();
    const log = record(s.client);
    await startLogin(s);
    s.vault.emit('unconfirmedAddresses', { attempt: A1, addresses: { evm: EVM } });
    await flush();
    void s.client.login().catch(() => undefined);
    expect(log.map(([k]) => k)).toEqual(['start', 'end']);
    expect(s.client.unconfirmedAddresses).toBeNull();
    // The vault's late end for that attempt changes nothing.
    s.vault.emit('unconfirmedAddressesEnd', { attempt: A1, outcome: 'confirmed' });
    await flush();
    expect(log).toHaveLength(2);
  });

  it('when the client is destroyed (before `destroyed`)', async () => {
    s = await optedIn();
    const order: string[] = [];
    s.client.on('unconfirmedAddressesEnd', (e) => order.push(`end:${e.outcome}`));
    s.client.on('destroyed', () => order.push('destroyed'));
    s.vault.emit('unconfirmedAddresses', { attempt: A1, addresses: { evm: EVM } });
    await flush();
    s.client.destroy();
    expect(order).toEqual(['end:discard', 'destroyed']);
  });

  it('when the vault connection is lost (before `disconnect`)', async () => {
    s = await optedIn();
    const order: string[] = [];
    s.client.on('unconfirmedAddresses', () => order.push('start'));
    s.client.on('unconfirmedAddressesEnd', (e) => order.push(`end:${e.outcome}`));
    s.client.on('disconnect', () => order.push('disconnect'));
    s.vault.emit('unconfirmedAddresses', { attempt: A1, addresses: { evm: EVM } });
    await flush();
    // A second load: the vault document was replaced, its port is gone.
    s.vault.load();
    await flush();
    expect(order).toEqual(['start', 'end:discard', 'disconnect']);
    expect(s.client.status).toBe('error');
    expect(s.client.unconfirmedAddresses).toBeNull();
  });

  it('a page already signed in keeps its wallet in every ordinary surface while another sign-in’s are unconfirmed, and after a discard', async () => {
    s = setup({ config: { unconfirmedAddresses: 'read-only' } });
    s.vault.handle('hana_unconfirmedAddresses', () => ({ result: { enabled: true } }));
    await s.vault.connect(LOGGED_IN);
    await flush();
    const accounts: unknown[] = [];
    s.client.on('accountsChanged', (a) => accounts.push(a));
    const providerAccounts: unknown[] = [];
    s.client.ethereum.on('accountsChanged', (a) => providerAccounts.push(a));
    s.vault.emit('unconfirmedAddresses', { attempt: A1, addresses: { stellar: STELLAR_2, evm: EVM_2 } });
    await flush();
    expect(s.client.addresses).toEqual({ stellar: STELLAR, evm: EVM });
    expect(providerAccounts).toEqual([]);
    expect(accounts).toEqual([]);
    s.vault.emit('unconfirmedAddressesEnd', { attempt: A1, outcome: 'discard' });
    await flush();
    expect(s.client.addresses).toEqual({ stellar: STELLAR, evm: EVM });
    expect(s.client.unconfirmedAddresses).toBeNull();
    expect(accounts).toEqual([]);
    expect(s.client.status).toBe('logged_in');
  });
});
