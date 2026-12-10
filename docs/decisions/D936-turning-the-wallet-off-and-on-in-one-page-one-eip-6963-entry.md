### D936. Turning the wallet off and on in one page: one EIP-6963 entry per page and environment (a page-lifetime uuid and a provider that follows the newest live client); `hana.destroy()` retires `hana.ethereum` for good; `hana.eip6963`, the `destroyed` event and `hana.destroyed`

- **Date:** 2026-11-26 · **Status:** built and tested (PR 163, after two independent reviews); the choices below **to
  confirm (the Tech Lead)** · **Relates to:** D114 (HanaClient a type only), D838 (EIP-5792 on the provider), D909 and
  D926 (Sodax's toggle), `sodax-sdk-integration.md` · **Built:** `packages/web` (`client/ethereum.ts`,
  `client/client.ts`, `index.ts`; tests `test/client/eip6963-lifecycle.test.ts`), `packages/react`
  (test `test/eip6963-remount.test.tsx` only; `provider.tsx` unchanged), `scripts/pack-smoke/types.ts`; `emitter.ts`
  is `next`'s (the final review's fix removed the protected `emitWhile` an earlier round added). Real `mipd`
  0.0.7, `@wagmi/core` 3.6.5 and `viem` 2.57.7 as devDependencies of the two packages (already in the lockfile through
  `apps/e2e`). Docs `integration.md`, `packages/web/README.md`, `packages/react/README.md` (unchanged in the end),
  `platform-guide.md` section 10, `architecture.md`, `sodax-sdk-integration.md`. SDK version unchanged: 0.5.0 is not
  published yet, so this joins its notes.
- **The problem.** A host embedding our wallet in its wallet kit (Sodax's, on wagmi) turned it off (`destroy()`) and
  on (`createHana`). Each client announced a fresh `crypto.randomUUID()` with `hana.ethereum` as the provider. EIP-6963
  has no "gone" event. mipd (wagmi's EIP-6963 store) keeps the first announcement of each uuid and ignores later ones
  with the same uuid (`mipd/dist/esm/store.js`); wagmi makes a connector per mipd entry and skips an rdns it already
  has. So the page listed "Journear Passport" twice, and the first, dead, entry was the one connect used. The sample's
  add-on worked around it with `config._internal` (`mipd.reset()`, the connector list's `setState`), not public API.
- **A stable uuid alone is not enough** (tested): with the uuid kept but `hana.ethereum` per client as the provider,
  mipd keeps one entry whose provider is the destroyed client's. What the store keeps must itself work again, so the
  announced provider object is the same object for the page's lifetime.
- **The design.**
  - **One entry per window and rdns** (the env's sign-in host, reversed): one frozen detail `{ info: { uuid, name,
    icon, rdns }, provider }`, made by the first client of that environment in the page, in module memory (a `WeakMap`
    keyed by the window). Every later client of the environment announces the same detail object, at creation and on
    every `eip6963:requestProvider` while any client of it lives. So every uuid-keyed store has exactly one entry, in
    every order of creates and destroys (tested with real mipd: off/on ×3, and create-first sequences).
  - **It follows the newest live client:** `HanaEip6963Provider` forwards `request` to the `hana.ethereum` of the
    newest live client of its environment, else the next newest, else none (then 4900, "Journear Passport is turned off
    on this page."). A request goes to the client bound when it is made and returns that client's own promise, so an
    answer is never resolved by another client. When it moves it says what changed for its listeners, in a provider's
    order: `accountsChanged` with the new client's accounts, `chainChanged`, then `connect` or `disconnect` (never a
    second `connect`). It hears `hana.ethereum` through a module-private sink called before the public listeners, so
    a host's `hana.ethereum.removeAllListeners()` can't cut it off. It is frozen in its constructor (state in private
    fields), so a page script can't swap `request` for every later client. Binding is module-private (static blocks).
  - **Every listener hears every event, in one order (FIFO).** Every event the entry says (forwarded ones and the
    "what changed" ones of a move) goes on a queue; one drain loop delivers each to all listeners registered at that
    moment before the next starts; an event caused meanwhile (a listener created or destroyed a client) is appended
    and delivered after. A move queues all its changes before any is delivered, and compares the new client's state
    with what the listeners will have heard once the queue is out (the last state said or queued). So every listener
    ends with the bound client's state, by construction, whatever order the listeners were registered in. A listener
    that throws doesn't stop the loop (the Emitter rethrows on a fresh task, as for any emitter here). The queue grows
    only by what listeners cause: the SDK only says a difference, and a move to the client already bound says nothing,
    so no SDK loop exists (a host listener that re-creates on every `disconnect` is bounded by the host; no cap).
    `request` doesn't use the queue: it goes straight to the bound client. This replaced the second review's fix (a
    generation that cut a delivery short), which the final review showed could leave later listeners wrong for good
    when the new client's state matched what the entry had meant to say (cases A, B and C below).
  - **A destroyed client's own `hana.ethereum`** says nothing after its teardown: when a listener destroys it while it
    is delivering an event, the rest of that event goes out first, then `accountsChanged []` and `disconnect`, then its
    listeners are dropped (`retire()` defers the teardown to the end of the delivery in progress). Its requests are
    refused from the first moment either way. The sink-skip of the second round is gone: one entry per environment
    means one sink per provider.
  - **`destroy()` order:** the client leaves the entry (`release()`: it moves at once to the next newest live client,
    else stays on this one for its last events), then `hana.ethereum.retire()`, then `stop()` (the entry lets go of
    this client and, with none left, stops answering `eip6963:requestProvider`), the vault connection, `destroyed`, and
    every listener dropped. A client created during the destroy (a listener of the teardown events) is the newest; the
    entry moves to it once the old client's last events are out.
  - **`hana.ethereum` after `destroy()`** is retired for good: it refuses everything with 4900 first (the retired host
    swapped in before any event, so a call made from inside its own teardown listeners, or through the entry, is
    refused: the second review's L3, proved and tested), then `accountsChanged []` (if it had an account) and
    `disconnect` (4900, only if connected and not already said), then drops its listeners. Before, it still answered
    `eth_chainId` and reads after `destroy()`. It holds a frozen dead host, so nothing keeps the client or the removed
    frame alive. The 4900's message is the vault-gone one. A `wallet_getCapabilities` awaiting `ready` across
    `destroy()` resolved `{}` or 4100 (the dead host has no chains and no address); it now rejects 4900 (one line).
  - **New API:** `hana.eip6963` (the frozen detail, or null without `evm`), the `destroyed` event (last, once) and
    `hana.destroyed`, types `Eip6963ProviderDetail` and `HanaEip6963Provider`. No wagmi dependency in the SDK.
- **What is given up:** two apps (or keys) alive at once on one page and one environment don't each get their own
  EIP-6963 entry: the entry is the newest one's, and the older client is reachable through its own `hana.ethereum`
  (wagmi keeps one connector per rdns anyway). Two environments have two entries. Switching to another app on the
  same environment moves the entry to the new app (its accounts change). A page is one trust domain: it created both.
- **History (short).** A first version kept one entry per *slot* (clients alive at once held their own slots and
  uuids). The first review found that `HanaProvider`'s `key` remount creates the new client a microtask before the old
  one is destroyed (its delay keeps strict mode's cleanup-then-setup on one client), so the new client took a second
  slot and wagmi's connector on the first went dead. The fix added slot borrowing, a replay on every move, a
  pending-destroy flush in `HanaProvider` and the module-private sink, the frozen provider and the "turned off"
  message. The second review found it sound but more complex than needed, and the flush could destroy a client its
  provider was about to take back under `<Activity>`. The Tech Lead's decision: one entry following the newest client.
  It removed the slots, the borrowing and the flush (`HanaProvider` is back to `next`'s, unchanged by this PR),
  kept the sink, the frozen provider and the message, and fixed the second review's L1 and L3 within it. The final review
  found that L1's fix (cutting a delivery short) could leave later listeners wrong for good; it was replaced by the
  FIFO queue, and the in-flight `wallet_getCapabilities` and the shared `removeAllListeners()` were addressed.
- **What EIP-6963 says, and why this complies** (quoted from memory of the final EIP text; no network was used):
  `info.uuid` is "a globally unique identifier the Wallet Provider that MUST be (UUIDv4 compliant) to uniquely
  distinguish different EIP-1193 provider sessions that have matching properties defined below during the lifetime of
  the page", and "the cryptographic uniqueness provided by UUIDv4 guarantees that two independent EIP6963ProviderInfo
  objects can be separately identified". The wallet announces on load and again on every `eip6963:requestProvider`,
  with the event's `detail` frozen; there is no removal event, and nothing asks for a new uuid on re-announcement.
  Here a uuid names exactly one announced provider object for the page's lifetime, an EIP-1193 provider whose session
  spans disconnects (`disconnect`, later `connect`, as EIP-1193 allows), as a browser extension keeps one uuid per page
  load while it locks and unlocks; there are never two announced providers with matching properties, so nothing needs
  telling apart.
- **Privacy.** The uuid is not a secret (every script on the page can read it, as any wallet's), but it can't let
  sites recognise a user: it is random (`crypto.randomUUID`), derived from nothing (no user, key, app or address),
  held only in module memory, never written to `localStorage`, `sessionStorage`, IndexedDB or a cookie, and a new page
  load, another tab, window or origin gets a new one (tested: another window, a fresh module, no storage write). It
  says nothing about whether the user is signed in.
- **What a wagmi host does** (tested with real `@wagmi/core` and React 18 and 19): nothing. One "Journear Passport"
  connector (its `id` is the rdns), the same object over off/on ×3, `key` remounts a → b → c (plain and under
  StrictMode), mount and unmount ×3, create-B-then-destroy-A (the connector follows B, on B's chain, then A again), and
  a client re-created inside a teardown listener. `destroy()` ends its connection; when the wallet comes back with the
  session restored, wagmi connects again by itself, also after the user pressed the host's disconnect (tested with
  real `localStorage`: wagmi's `accountsChanged` path ignores its "disconnected" mark; the second review showed the same
  on a plain reload on `next`, so not a regression). While the wallet is off the connector stays listed and connecting
  rejects with 4900 "Journear Passport is turned off on this page."; a host that shouldn't show it filters its own list
  by connector `id`. A connector or viem client built on `hana.ethereum` itself belongs to that client.
- **What the sample's add-on can delete** once it takes a build with this (not touched here): `forgetEvmWallet` and its
  call, the `WagmiInternal` type and every `config._internal` use (`mipd.reset()`, `connectors.setState`), and the
  explicit wagmi `disconnect` loop with `connectorsOf` (`destroy()` ends wagmi's connection; `connectorsOf` compares
  with `client.ethereum` and would find nothing). A filter on its own EVM list only if the kit must hide the wallet
  while off. Its test helpers that expect 0 mipd entries after the switch goes off would see 1 (dormant).
- **Tests.** `eip6963-lifecycle.test.ts` (33): one entry and uuid over off/on ×3; clients alive at once share it,
  newest then next newest; another rdns its own; the "say what changed" sequence across chains; per-page uuid and no
  storage; after `destroy()`: every method 4900, no listener, no frame, calls from inside the teardown listeners
  refused (second review's L3); a retired provider never reaches its host; a never-destroying host gets the client's own
  checks (4200, 4100, 4902); FIFO delivery: a destroy inside `accountsChanged` with two clients and with one, the final
  review's cases A (chain), B (`connect`) and C (accounts), a vault dying under a destroying `disconnect` listener, a
  throwing listener (the queue goes on; the error is rethrown on a fresh task); a request answered by the client bound
  when made; the in-flight `wallet_getCapabilities`; frozen; sink after `removeAllListeners()`; real mipd; real wagmi
  ×7 (off/on ×3, create-first across chains, re-create in a teardown listener, cases A and B, `localStorage`); and the
  state machine in three modes (triggers on the entry registered before the observer, after it, and mixed; some on a
  client's own `hana.ethereum`): up to 4 clients on mixed chains, creates, destroys (also from inside listeners, up to 3
  deep), chain switches, account changes, vault deaths and requests in flight, 3 seeds × 8 rounds × 18 steps per mode,
  a mulberry32 generator with every op code asserted to have run; at every quiescent point every listener's view
  (accounts, chain, connected) is the bound client's (or off), no second `connect`, requests reach only the bound
  client's vault, and a destroyed client says nothing after its teardown. The new cases and the "before" and "mixed"
  modes fail on the second round's code (checked; "after" passed there, which is how the earlier test missed it). The
  tests remove only their own listeners from the shared entry. `eip6963-remount.test.tsx` (React 19: 7; React 18: 6,
  `<Activity>` skipped): key remount ×2 modes, two providers ×2 modes, `<Activity>` hide/show with a key remount in the
  same task, mount/unmount ×2 modes, all with real wagmi.
- **Residual.** Every listener hears every event and ends with the bound client's state, by construction (the queue
  above); an event a listener caused reaches the listeners after the current one, not nested inside it. `createHana`
  can fire the entry's listeners synchronously before it returns (the entry moves to the new client and says what
  changed). The entry is shared and its `removeAllListeners()` is the standard one: one integration calling it
  removes everyone's listeners (wagmi's included) for good. Kept as is, documented ("remove only your own
  listeners"): a no-op would leave a library's handlers running after its own teardown, and a throw would break that
  teardown; both are likelier to break a well-behaved library than a documented rule. When two clients go in the same
  tick, wagmi's own throwaway connectors can log an unhandled 4900 from their async handlers (wagmi's code).
  From the last check of PR 163 (none breaks the invariant):
  1. A host bug where two listeners on the shared entry keep switching chains back and forth synchronously (each
     `wallet_switchEthereumChain` in reaction to the other's `chainChanged`) now keeps the page busy in one delivery
     loop instead of ending in a stack overflow as before; the queue holds one event at a time, so memory doesn't
     grow. The SDK's own reactions can't loop (it only says differences and never repeats `connect` or
     `disconnect`). No cap was added; a cap that hands the rest of a very long drain to a later task is the possible
     follow-up.
  2. A listener added to the entry while a delivery is in progress can hear events queued before it registered,
     after having read newer state from the `chainId` getter. It always ends correct, and requests are checked
     against the bound client's current chain and address, so a stale event can't lead to a signature for the wrong
     chain or account.
  3. `hana.ethereum`'s own direct listeners (not the entry's) keep ordinary nested-emit ordering, as on `next`: a
     listener on the entry that switches chains synchronously can make them hear the newer `chainChanged` before the
     older one.
  4. A teardown started from inside the client's own event delivery reports `disconnect` with the "turned off on
     this page" message (the entry's, as it lets go); one started outside reports the vault-disconnected message.
     Both are code 4900.
- **To confirm (the Tech Lead):**
  1. The announced provider is a separate object from `hana.ethereum`, so `detail.provider !== hana.ethereum` for
     every host, also one that never destroys.
  2. wagmi reconnects on its own when the wallet comes back with the session restored, also after the user pressed
     the host's disconnect (as on a reload).
  3. `hana.ethereum` after `destroy()` emits `accountsChanged []` and `disconnect` and refuses everything with 4900
     (0.4.x answered `eth_chainId` and reads, and emitted nothing); listed as a change in the 0.5.0 notes.
  4. One entry per environment per page: two apps alive at once on one environment share it (the newest's), the older
     one reachable through its own `hana.ethereum`.
  5. Someone checks the EIP-6963 wording quoted above against the published EIP (quoted from memory).
- Address impact: **none.** Announcement and provider lifecycle only; nothing touches how a key or path is derived,
  the vault, the contract or any address: no wallet address changes.

