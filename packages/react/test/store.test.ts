// The useSyncExternalStore source behind useHana and useWallet: snapshot identity, change detection, notifications.
import type { HanaAddresses, HanaClient, HanaError, HanaStatus, UnconfirmedAddresses } from '@hana-id/web';
import { describe, expect, it, vi } from 'vitest';
import { EMPTY_STORE, INITIAL_STATE, createStore } from '../src/store.ts';

const A: HanaAddresses = { stellar: 'GA', evm: '0xA' };

/** The client surface the store reads: getters, `on`, `ready`. */
function fakeClient() {
  const listeners = new Map<string, (() => void)[]>();
  let resolveReady!: () => void;
  let rejectReady!: (e: unknown) => void;
  const state = {
    status: 'unlocking' as HanaStatus,
    addresses: null as HanaAddresses | null,
    persistence: null as 'session' | 'none' | null,
    error: null as HanaError | null,
    supportId: null as string | null,
    unconfirmedAddresses: null as UnconfirmedAddresses | null,
    walletLoading: false as boolean | undefined,
  };
  const ready = new Promise<void>((res, rej) => {
    resolveReady = res;
    rejectReady = rej;
  });
  ready.catch(() => {});
  const client = {
    get status() {
      return state.status;
    },
    // As HanaClient does: a fresh object on every read.
    get addresses() {
      return state.addresses && { ...state.addresses };
    },
    get persistence() {
      return state.persistence;
    },
    get error() {
      return state.error;
    },
    get supportId() {
      return state.supportId;
    },
    // As HanaClient does: the same frozen object until the next event.
    get unconfirmedAddresses() {
      return state.unconfirmedAddresses;
    },
    get walletLoading() {
      return state.walletLoading;
    },
    ready,
    on(event: string, cb: () => void) {
      listeners.set(event, [...(listeners.get(event) ?? []), cb]);
      return client;
    },
  };
  const emit = (event: string, data?: unknown) => {
    for (const cb of listeners.get(event) ?? []) (cb as (d: unknown) => void)(data);
  };
  return { client: client as unknown as HanaClient, state, emit, listeners, resolveReady, rejectReady };
}

describe('createStore', () => {
  it("starts from the client's values and keeps the snapshot's identity while nothing changed by value", () => {
    const f = fakeClient();
    const store = createStore(f.client);
    const s1 = store.getSnapshot();
    expect(s1).toEqual(INITIAL_STATE);
    expect(store.getSnapshot()).toBe(s1);
    f.state.addresses = { ...A };
    const s2 = store.getSnapshot();
    expect(s2).not.toBe(s1);
    expect(s2.addresses).toEqual(A);
    f.state.addresses = { ...A }; // a new object with the same values
    expect(store.getSnapshot()).toBe(s2);
  });

  it('detects each reported field, including a change without an event of its own', () => {
    const f = fakeClient();
    const store = createStore(f.client);
    let prev = store.getSnapshot();
    const steps: (() => void)[] = [
      () => (f.state.status = 'logged_out'),
      () => (f.state.persistence = 'session'),
      () => (f.state.error = new Error('x') as HanaError),
      () => (f.state.addresses = { ...A }),
      () => (f.state.addresses = { ...A, evm: '0xB' }),
      () => (f.state.addresses = null),
      () => (f.state.supportId = 'HANA-2750-G5HM'),
      () => (f.state.supportId = null),
    ];
    for (const step of steps) {
      step();
      const next = store.getSnapshot();
      expect(next).not.toBe(prev);
      prev = next;
    }
  });

  it('snapshots are frozen', () => {
    const f = fakeClient();
    f.state.addresses = { ...A };
    const s = createStore(f.client).getSnapshot();
    expect(Object.isFrozen(s)).toBe(true);
    expect(Object.isFrozen(s.addresses)).toBe(true);
  });

  it('notifies subscribers on statusChanged, accountsChanged, sessionExpired, disconnect, persistenceChanged, supportIdChanged and the two unconfirmed-address events, until they unsubscribe', () => {
    const f = fakeClient();
    const store = createStore(f.client);
    const events = ['accountsChanged', 'disconnect', 'loginProgress', 'persistenceChanged', 'sessionExpired', 'statusChanged', 'supportIdChanged', 'unconfirmedAddresses', 'unconfirmedAddressesEnd', 'walletLoadingChanged'];
    expect([...f.listeners.keys()].sort()).toEqual(events);
    const cb = vi.fn();
    const unsubscribe = store.subscribe(cb);
    for (const e of events) f.emit(e, e === 'loginProgress' ? { stage: 'chain' } : undefined);
    expect(cb).toHaveBeenCalledTimes(events.length);
    unsubscribe();
    f.emit('statusChanged');
    expect(cb).toHaveBeenCalledTimes(events.length);
  });

  it('loginStage: the running sign-in’s last step (wallet_found, wallet_new); null outside a sign-in', () => {
    const f = fakeClient();
    const store = createStore(f.client);
    expect(store.getSnapshot().loginStage).toBeNull();
    f.state.status = 'logging_in';
    f.emit('loginProgress', { stage: 'chain' });
    expect(store.getSnapshot().loginStage).toBe('chain');
    f.emit('loginProgress', { stage: 'wallet_found' });
    const s = store.getSnapshot();
    expect(s.loginStage).toBe('wallet_found');
    expect(store.getSnapshot()).toBe(s);
    f.emit('loginProgress', { stage: 'wallet_new' });
    expect(store.getSnapshot().loginStage).toBe('wallet_new');
    f.state.status = 'logged_in';
    expect(store.getSnapshot().loginStage).toBeNull();
    // A new sign-in starts with no step until its first.
    f.state.status = 'logging_in';
    expect(store.getSnapshot().loginStage).toBeNull();
  });

  it('walletLoading (quiet sign-in piece 4, D1009): the client’s flag; a new snapshot only when it changes; false for a client that predates it', () => {
    const f = fakeClient();
    const store = createStore(f.client);
    const cb = vi.fn();
    store.subscribe(cb);
    const before = store.getSnapshot();
    expect(before.walletLoading).toBe(false);
    f.state.status = 'logging_in';
    f.emit('statusChanged');
    const inWindow = store.getSnapshot();
    expect(inWindow.walletLoading).toBe(false);
    f.state.walletLoading = true;
    f.emit('walletLoadingChanged', true);
    const loading = store.getSnapshot();
    expect(loading.walletLoading).toBe(true);
    expect(loading.status).toBe('logging_in');
    expect(loading).not.toBe(inWindow);
    expect(store.getSnapshot()).toBe(loading);
    f.state.walletLoading = false;
    f.emit('walletLoadingChanged', false);
    expect(store.getSnapshot().walletLoading).toBe(false);
    expect(cb).toHaveBeenCalledTimes(3);
    // An older @hana-id/web has no such getter.
    f.state.walletLoading = undefined;
    expect(store.getSnapshot().walletLoading).toBe(false);
  });

  it('unconfirmedAddresses: the client’s own object, beside and never inside addresses; null after the end', () => {
    const f = fakeClient();
    const store = createStore(f.client);
    const s0 = store.getSnapshot();
    expect(s0.unconfirmedAddresses).toBeNull();
    const u = Object.freeze({ evm: Object.freeze({ chain: 'evm', status: 'unconfirmed', display: '0x3623…fE72', readOnlyAddress: '0x', toString: () => '0x3623…fE72', toJSON: () => ({}) }) }) as unknown as UnconfirmedAddresses;
    f.state.unconfirmedAddresses = u;
    const s1 = store.getSnapshot();
    expect(s1).not.toBe(s0);
    expect(s1.unconfirmedAddresses).toBe(u);
    expect(s1.addresses).toBeNull();
    expect(store.getSnapshot()).toBe(s1);
    f.state.unconfirmedAddresses = null;
    expect(store.getSnapshot().unconfirmedAddresses).toBeNull();
  });

  it('a client without the getter (an older one) reads as null and never loops', () => {
    const f = fakeClient();
    delete (f.client as unknown as Record<string, unknown>).unconfirmedAddresses;
    const store = createStore({ ...(f.client as object), on: () => f.client } as unknown as HanaClient);
    const s = store.getSnapshot();
    expect(s.unconfirmedAddresses).toBeNull();
    expect(store.getSnapshot()).toBe(s);
  });

  it('notifies when ready resolves', async () => {
    const f = fakeClient();
    const cb = vi.fn();
    createStore(f.client).subscribe(cb);
    f.resolveReady();
    await f.client.ready;
    await Promise.resolve();
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it('notifies when ready rejects (vault_unavailable)', async () => {
    const f = fakeClient();
    const cb = vi.fn();
    createStore(f.client).subscribe(cb);
    f.rejectReady(new Error('vault_unavailable'));
    await f.client.ready.catch(() => {});
    await Promise.resolve();
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it('a subscriber that unsubscribes another during a notification does not break the loop', () => {
    const f = fakeClient();
    const store = createStore(f.client);
    const second = vi.fn();
    let off2 = () => {};
    store.subscribe(() => off2());
    off2 = store.subscribe(second);
    f.emit('statusChanged');
    expect(second).toHaveBeenCalledTimes(1); // the snapshot of subscribers was taken first
    f.emit('statusChanged');
    expect(second).toHaveBeenCalledTimes(1);
  });
});

describe('EMPTY_STORE', () => {
  it('is always the initial state and never notifies', () => {
    const cb = vi.fn();
    const off = EMPTY_STORE.subscribe(cb);
    expect(EMPTY_STORE.getSnapshot()).toBe(INITIAL_STATE);
    off();
    expect(cb).not.toHaveBeenCalled();
  });
});
