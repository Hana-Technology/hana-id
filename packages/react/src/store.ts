// The client's observable state as a `useSyncExternalStore` source. The snapshot is read from the client's own getters
// on every call and keeps its identity while nothing changed by value, so React re-renders only on a real change and
// never loops (the client's `addresses` getter returns a fresh object each time). Change notifications come from the
// client's events and from `ready` settling; reading the getters directly also catches a field that changed without
// an event of its own (`error` and `persistence` are set just before the `statusChanged` that announces them).
import type { HanaAddresses, HanaClient, HanaError, HanaLoginStage, HanaStatus, UnconfirmedAddresses } from '@hana-id/web';

export type HanaPersistence = NonNullable<HanaClient['persistence']>;

/** What `useHana()` reports about the client. Public values only, no key material. */
export interface HanaState {
  readonly status: HanaStatus;
  /** `{stellar, evm}` while logged in, else null. */
  readonly addresses: Readonly<HanaAddresses> | null;
  /** The app's persistence mode as the vault runs it ('none' after a storage fallback); null until the handshake. */
  readonly persistence: HanaPersistence | null;
  /** The last failure (vault_unavailable, a failed login, a lost vault); cleared by a successful login. */
  readonly error: HanaError | null;
  /** The logged-in user's Support ID (`HANA-XXXX-XXXX`), or null (HanaClient.supportId). */
  readonly supportId: string | null;
  /**
   * A sign-in's addresses NOT YET CONFIRMED by its key (`hana.unconfirmedAddresses`): only with
   * `unconfirmedAddresses: 'read-only'` in the config and the app switched on by Journear, between the client's
   * `unconfirmedAddresses` and `unconfirmedAddressesEnd` events; else null. Never inside `addresses`. Show each one's
   * `display` with a "still loading" mark and nothing to copy; `readOnlyAddress` is for read-only use only.
   */
  readonly unconfirmedAddresses: UnconfirmedAddresses | null;
  /**
   * While a sign-in runs (`status: 'logging_in'`), its last `loginProgress` step, e.g. `wallet_found` (a returning
   * wallet was recognised; Journear Passport 0.6.0) or `wallet_new` (a first sign-in); else null. For wording a wait
   * only: the sign-in can still fail, and no step carries an address.
   */
  readonly loginStage: HanaLoginStage | null;
  /**
   * Quiet sign-in (D1009): true while a sign-in is loading the wallet (`hana.walletLoading`): after the sign-in window
   * has done its part and until the sign-in ends. `status` is `logging_in` throughout. For your own loading state.
   */
  readonly walletLoading: boolean;
}

/** The state before a client exists (first render, server render): the client's own initial values. */
export const INITIAL_STATE: HanaState = Object.freeze({ status: 'unlocking', addresses: null, persistence: null, error: null, supportId: null, unconfirmedAddresses: null, loginStage: null, walletLoading: false });

export interface HanaStore {
  subscribe(onChange: () => void): () => void;
  getSnapshot(): HanaState;
}

/** A store with no client: always INITIAL_STATE. */
export const EMPTY_STORE: HanaStore = Object.freeze({
  subscribe: () => () => {},
  getSnapshot: () => INITIAL_STATE,
});

/** The client events after which a getter may read differently. */
const EVENTS = ['statusChanged', 'walletLoadingChanged', 'accountsChanged', 'sessionExpired', 'disconnect', 'persistenceChanged', 'supportIdChanged', 'unconfirmedAddresses', 'unconfirmedAddressesEnd'] as const;

export function createStore(client: HanaClient): HanaStore {
  const subscribers = new Set<() => void>();
  let snapshot = INITIAL_STATE;
  const notify = () => {
    for (const cb of [...subscribers]) cb();
  };
  // Attached once for the client's lifetime; HanaClient.destroy() removes them with every other listener.
  for (const event of EVENTS) client.on(event, notify);
  client.ready.then(notify, notify);
  // The last step of the sign-in that is running; a step seen outside one is dropped at the next read.
  let lastStage: HanaLoginStage | null = null;
  client.on('loginProgress', ({ stage }) => {
    lastStage = stage;
    notify();
  });

  return {
    subscribe(onChange) {
      subscribers.add(onChange);
      return () => {
        subscribers.delete(onChange);
      };
    },
    getSnapshot() {
      const status = client.status;
      const addresses = client.addresses;
      const persistence = client.persistence;
      const error = client.error;
      const supportId = client.supportId;
      // The client's own frozen object: the same until the next event replaces or clears it.
      const unconfirmedAddresses = client.unconfirmedAddresses ?? null;
      if (status !== 'logging_in') lastStage = null;
      const loginStage = lastStage;
      // `=== true`: a client that predates the flag reads as not loading.
      const walletLoading = client.walletLoading === true;
      if (
        snapshot.status !== status ||
        !sameAddresses(snapshot.addresses, addresses) ||
        snapshot.persistence !== persistence ||
        snapshot.error !== error ||
        snapshot.supportId !== supportId ||
        snapshot.unconfirmedAddresses !== unconfirmedAddresses ||
        snapshot.loginStage !== loginStage ||
        snapshot.walletLoading !== walletLoading
      ) {
        snapshot = Object.freeze({ status, addresses: addresses && Object.freeze(addresses), persistence, error, supportId, unconfirmedAddresses, loginStage, walletLoading });
      }
      return snapshot;
    },
  };
}

function sameAddresses(a: HanaAddresses | null, b: HanaAddresses | null): boolean {
  if (a === null || b === null) return a === b;
  return a.stellar === b.stellar && a.evm === b.evm;
}
