// The partner test app: what a partner page does with @hana-id/web, driven by the Playwright tests through
// `window.e2e`. It integrates the way the docs say: createHana once per page, login() synchronously in a click
// handler, hana.stellar / hana.ethereum through Stellar Wallets Kit (1.9.x and 2.x, with HanaIdModule), viem and wagmi.
//
// Query: `pk` (publishable key, required), `blockPopups=1` (window.open returns null, as a browser popup blocker does,
// so the SDK falls back to the vault's launcher), `blockPopups=approve` (only the approval popup is blocked, as Safari
// blocks a window.open after an await), `env=local-e2e-live` (live mode, src/stack.ts: LIVE_ENV and its EVM RPC; the
// default is the e2e env). The page holds no secret: everything it sees is what any partner page sees.
//
// Playwright's page.evaluate runs with an emulated user gesture, so `e2e.run` (an action outside any click) hides the
// page's user activation from the SDK until the next `e2e.arm`; armed actions run inside a real click on #act.
import { Account, Asset, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-base';
import { connect, createConfig, disconnect, getAccount, getConnectors, http, signMessage as wagmiSignMessage } from '@wagmi/core';
import { StellarWalletsKit as Kit1 } from 'swk1/stellar-wallets-kit.mjs';
import { StellarWalletsKit as Kit2 } from 'swk2/sdk';
import { createWalletClient, custom, defineChain, toHex, verifyMessage } from 'viem';
import { HanaError, createHana } from '@hana-id/web';
import { HanaIdModule } from '@hana-id/web/stellar-wallets-kit';
import { AUTH_ORIGIN, ENV_NAME, EVM_CHAIN_ID, EVM_RPC, LIVE_ENV_NAME, LIVE_EVM_RPC } from '../src/stack.ts';

const q = new URLSearchParams(location.search);
/** The browser's own window.open, for tests that open another window from the page (the foreign-site cases). */
const browserOpen = window.open.bind(window);
// Playwright's browsers never block popups; this is what a blocker does (Safari after an await, for example).
if (q.get('blockPopups') === '1') window.open = () => null;
if (q.get('blockPopups') === 'approve') {
  window.open = (url?: string | URL, target?: string, features?: string) => (String(url).includes('/approve') ? null : browserOpen(url, target, features));
}

/** While true, navigator.userActivation reads as "not in a click" (see the header). */
let outsideClick = false;
const realActivation = Object.getOwnPropertyDescriptor(Navigator.prototype, 'userActivation')?.get;
Object.defineProperty(navigator, 'userActivation', {
  configurable: true,
  get: () => (outsideClick ? { isActive: false, hasBeenActive: true } : realActivation?.call(navigator)),
});

const live = q.get('env') === LIVE_ENV_NAME;
const evmRpc = live ? LIVE_EVM_RPC : EVM_RPC;

const chain = defineChain({
  id: EVM_CHAIN_ID,
  name: 'E2E',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: [evmRpc] } },
});
const PASSPHRASE = Networks.TESTNET;

/**
 * The SDK's end of its port to the vault, as each MessageChannel the page makes is noted here (the SDK makes one per
 * vault frame, so the last is the live one), only with `rawPort=1` in the query. Only `portRequest` (below) uses it: the Solana and Sui mainnet demo's
 * sends, which the SDK's own clients refuse before the vault (they take devnet and testnet alone), are posted on the
 * port as raw requests, exactly the messages the vault accepts from any page.
 */
const sdkPorts: MessagePort[] = [];
if (q.get('rawPort') === '1') {
  const Native = window.MessageChannel;
  window.MessageChannel = class extends Native {
    constructor() {
      super();
      sdkPorts.push(this.port1);
    }
  };
}
let rawSeq = 0;
/** One raw port request (`{v: 1, id, method, params}`) and the vault's reply to it: its result, or its error thrown. */
function portRequest(method: string, params: unknown): Promise<unknown> {
  const port = sdkPorts.at(-1);
  if (!port) return Promise.reject(new Error(q.get('rawPort') === '1' ? 'no port to the vault yet' : 'raw port requests need rawPort=1'));
  rawSeq += 1;
  const id = `raw-${rawSeq}`;
  return new Promise((resolve, reject) => {
    const onReply = (e: MessageEvent) => {
      const d = e.data as { id?: unknown; result?: unknown; error?: { code: unknown; message: unknown; data?: unknown } };
      if (d?.id !== id) return;
      port.removeEventListener('message', onReply);
      if (d.error) reject(d.error);
      else resolve(d.result);
    };
    port.addEventListener('message', onReply);
    port.postMessage({ v: 1, id, method, params });
  });
}

const hana = createHana({
  publishableKey: q.get('pk') ?? '',
  environment: live ? LIVE_ENV_NAME : ENV_NAME,
  evm: { chains: [{ id: EVM_CHAIN_ID, rpcUrl: evmRpc }], defaultChainId: EVM_CHAIN_ID },
  stellar: { networkPassphrase: PASSPHRASE },
  // D982: `?unconfirmed=1` asks for a returning wallet's addresses before its key confirms them (SDK 0.6.0).
  ...(q.get('unconfirmed') === '1' ? { unconfirmedAddresses: 'read-only' as const } : {}),
  // Quiet sign-in piece 4 (D1009): `?announce=0` turns the SDK's screen-reader status off.
  ...(q.get('announce') === '0' ? { announce: false } : {}),
});
/** D982: the early events, as plain data: the attempt, each chain's whole address (read-only use) and its `display`. */
const early: { name: string; attempt: string; outcome?: string; chains?: Record<string, { address: string; display: string }> }[] = [];
/**
 * D982 timing (tests/instant-signin-timing.spec.ts, report only): when each sign-in stage and the unconfirmed addresses
 * reached this page, on this page's own clock (`performance.now()`), so a duration is read on one clock. Names only.
 */
const timeline: { name: string; at: number }[] = [];
hana.on('loginProgress', ({ stage }) => void timeline.push({ name: `loginProgress:${stage}`, at: performance.now() }));
hana.on('unconfirmedAddresses', ({ attempt, addresses }) => {
  timeline.push({ name: 'unconfirmedAddresses', at: performance.now() });
  const chains: Record<string, { address: string; display: string }> = {};
  for (const [chain, a] of Object.entries(addresses)) if (a) chains[chain] = { address: a.readOnlyAddress, display: a.display };
  early.push({ name: 'unconfirmedAddresses', attempt, chains });
});
hana.on('unconfirmedAddressesEnd', ({ attempt, outcome }) => void early.push({ name: 'unconfirmedAddressesEnd', attempt, outcome }));

type Result = { state: 'pending' } | { state: 'ok'; value: unknown } | { state: 'error'; code: unknown; message: string; reason: unknown; data: unknown };

const results: Record<string, Result> = {};
const events: { name: string; data: unknown }[] = [];
let ready: 'pending' | 'ok' | 'error' = 'pending';
let readyError: unknown = null;
/** `data.reason` of a vault_unavailable (the SDK's vault-connection.ts), or null. */
let readyErrorReason: unknown = null;
/** `data.origin` of a `no_answer` (the page origin the SDK names), or null. */
let readyErrorOrigin: unknown = null;
/** ms from the client's creation to `ready` settling. */
const createdAt = performance.now();
let readyMs: number | null = null;

hana.ready.then(
  () => {
    ready = 'ok';
  },
  (e: unknown) => {
    ready = 'error';
    readyError = e instanceof HanaError ? e.code : String(e);
    readyErrorReason = e instanceof HanaError ? ((e.data as { reason?: unknown } | undefined)?.reason ?? null) : null;
    readyErrorOrigin = e instanceof HanaError ? ((e.data as { origin?: unknown } | undefined)?.origin ?? null) : null;
    readyMs = performance.now() - createdAt;
  },
);
for (const name of ['statusChanged', 'accountsChanged', 'sessionExpired', 'disconnect', 'launcher', 'loginProgress', 'autoApproved', 'identityTokenChanged', 'linkChanged', 'walletLoadingChanged'] as const) {
  hana.on(name, (...args: unknown[]) => events.push({ name, data: args[0] ?? null }));
}

/**
 * Errors as plain data (HanaError, ProviderRpcError and SWK's `{code, message}` all carry `code`), with the vault's
 * `data.reason` where there is one (`raw_sign_off`, `raw_not_allowed_for_test_apps`, …).
 */
/** The error's code, message, `data.reason` and its whole `data` (HanaError's, e.g. token_has_pii's `{claim}`). */
function errorOf(e: unknown): { code: unknown; message: string; reason: unknown; data: unknown } {
  if (typeof e === 'object' && e !== null) {
    const o = e as { code?: unknown; message?: unknown; data?: unknown };
    const reason = typeof o.data === 'object' && o.data !== null ? ((o.data as { reason?: unknown }).reason ?? null) : null;
    return { code: o.code ?? null, message: String(o.message ?? e), reason, data: o.data === undefined ? null : plain(o.data) };
  }
  return { code: null, message: String(e), reason: null, data: null };
}

/** Structured-clone-safe for page.evaluate: bytes become hex, bigints strings. */
function plain(v: unknown): unknown {
  return JSON.parse(JSON.stringify(v, (_k, x: unknown) => (x instanceof Uint8Array ? toHex(x) : typeof x === 'bigint' ? x.toString() : x)) ?? 'null');
}

function track(name: string, start: () => Promise<unknown>): void {
  results[name] = { state: 'pending' };
  let p: Promise<unknown>;
  try {
    p = start();
  } catch (e) {
    p = Promise.reject(e);
  }
  p.then(
    (value) => {
      results[name] = { state: 'ok', value: plain(value) };
    },
    (e: unknown) => {
      results[name] = { state: 'error', ...errorOf(e) };
    },
  );
}

// ---- Stellar ----

const OTHER_STELLAR = Keypair.random().publicKey();

/** A payment from the user's account: a real transaction the approval popup decodes. */
function paymentXdr(source: string): string {
  return new TransactionBuilder(new Account(source, '100'), { fee: '100', networkPassphrase: PASSPHRASE })
    .addOperation(Operation.payment({ destination: OTHER_STELLAR, asset: Asset.native(), amount: '1.5' }))
    .setTimeout(300)
    .build()
    .toXDR();
}

/** Whether `signedTxXdr` carries a valid signature by `address` over the transaction. */
function stellarSignedBy(signedTxXdr: string, address: string): boolean {
  const tx = TransactionBuilder.fromXDR(signedTxXdr, PASSPHRASE);
  const kp = Keypair.fromPublicKey(address);
  return tx.signatures.some((s) => kp.verify(tx.hash(), s.signature()));
}

const stellarAddress = (): string => {
  const a = hana.addresses?.stellar;
  if (!a) throw new Error('not logged in');
  return a;
};

// ---- Stellar Wallets Kit ----

const kit1 = new Kit1({ network: PASSPHRASE as never, selectedWalletId: 'hana-id', modules: [new HanaIdModule(hana) as never] });
Kit2.init({ network: PASSPHRASE as never, selectedWalletId: 'hana-id', modules: [new HanaIdModule(hana) as never] });

async function swkSign(kit: { signTransaction(xdr: string, o: { networkPassphrase: string; address: string }): Promise<{ signedTxXdr: string; signerAddress?: string }> }, address: string) {
  const r = await kit.signTransaction(paymentXdr(address), { networkPassphrase: PASSPHRASE, address });
  return { signerAddress: r.signerAddress, valid: stellarSignedBy(r.signedTxXdr, address) };
}

// ---- EVM: viem and wagmi ----

const wallet = createWalletClient({ chain, transport: custom(hana.ethereum) });
const wagmi = createConfig({ chains: [chain], transports: { [EVM_CHAIN_ID]: http(evmRpc) }, multiInjectedProviderDiscovery: true });

/** The connector wagmi discovered through EIP-6963. */
function hanaConnector() {
  const c = getConnectors(wagmi).find((x) => x.name === 'Journear Passport');
  if (!c) throw new Error('wagmi did not discover Journear Passport (EIP-6963)');
  return c;
}

const actions: Record<string, (...args: never[]) => Promise<unknown>> = {
  login: () => hana.login(),
  // Email login (batch 8a): the method, and an optional hint, as a partner page passes them.
  loginWith: (options: Parameters<typeof hana.login>[0]) => hana.login(options),
  logout: () => hana.logout(),
  cancelLogin: async () => hana.cancelLogin(),
  // Quiet sign-in piece 4 (D1009): the wallet's addresses once there is a wallet; opens nothing.
  walletReady: () => hana.walletReady(),
  exportKey: (chainName: 'stellar' | 'evm') => hana.exportKey(chainName),
  // The wallet's sign-in methods (batches 7 and 8b).
  account: () => hana.account(),
  linkAccount: (method: 'google' | 'email') => hana.linkAccount({ method }),
  revokeOtherDevices: () => hana.revokeOtherDevices(),
  identityToken: (maxAgeMs?: number) => hana.getIdentityToken(maxAgeMs === undefined ? {} : { maxAgeMs }),
  // Email sharing (the app asks to see the person's email, on its own button).
  emailSharing: () => hana.requestEmailSharing(),
  requestAutoApprove: () => hana.requestAutoApprove(),
  signRaw: (params: Parameters<typeof hana.signRaw>[0]) => hana.signRaw(params),
  stellarSignMessage: (message: string) => hana.stellar.signMessage(message),
  // The mainnet demo (D428): a payment of `amount` XLM on Stellar's public network, which only a demo app may sign.
  stellarSignPubnet: async (amount: string) => {
    const address = stellarAddress();
    const xdr = new TransactionBuilder(new Account(address, '100'), { fee: '100', networkPassphrase: Networks.PUBLIC })
      .addOperation(Operation.payment({ destination: OTHER_STELLAR, asset: Asset.native(), amount }))
      .setTimeout(300)
      .build()
      .toXDR();
    const r = await hana.stellar.signTransaction(xdr, { networkPassphrase: Networks.PUBLIC });
    return { signerAddress: r.signerAddress };
  },
  /** A raw port request (`portRequest` above): the Solana and Sui mainnet demo's sends, which the SDK's clients don't send. */
  portRequest: (method: string, params: unknown) => portRequest(method, params),
  stellarSignTx: async () => {
    const address = stellarAddress();
    const r = await hana.stellar.signTransaction(paymentXdr(address));
    return { signerAddress: r.signerAddress, valid: stellarSignedBy(r.signedTxXdr, address) };
  },
  /** A Stellar transaction the test built (its XDR), on `networkPassphrase` (testnet by default). */
  stellarSignXdr: async (xdr: string, networkPassphrase?: string) => {
    const r = await hana.stellar.signTransaction(xdr, networkPassphrase ? { networkPassphrase } : {});
    return { signerAddress: r.signerAddress };
  },
  /** eth_signTypedData_v4 of typed data the test built (JSON text). */
  ethSignTypedData: async (json: string) => ({ signature: await hana.ethereum.request({ method: 'eth_signTypedData_v4', params: [hana.addresses?.evm, json] }) }),
  /** NEAR requests the test built: a borsh Transaction or DelegateAction (base64), a NEP-413 message. */
  nearSignTx: (transaction: string) => hana.near.signTransaction({ network: 'testnet', transaction }),
  nearSignDelegate: (delegateAction: string) => hana.near.signDelegateAction({ network: 'testnet', delegateAction }),
  nearSignMessage: (message: string, recipient: string) => hana.near.signMessage({ message, recipient, nonce: new Uint8Array(32).fill(7) }),
  /**
   * A page that opens the approval window in the click (`hana.prepareApproval()`), waits for the wallet, then asks for a
   * signature by itself: `what` is a message's text, or a transaction to sign.
   */
  prepared: async (what: string | Record<string, string>) => {
    hana.prepareApproval();
    const { evm: address } = (await hana.walletReady()) as { evm: `0x${string}` };
    if (typeof what !== 'string') return { raw: (await hana.ethereum.request({ method: 'eth_signTransaction', params: [what] })) as string };
    const signature = (await hana.ethereum.request({ method: 'personal_sign', params: [toHex(what), address] })) as `0x${string}`;
    return { signature, valid: await verifyMessage({ address, message: what, signature }) };
  },
  ethRequestAccounts: () => hana.ethereum.request({ method: 'eth_requestAccounts' }),
  /** eth_signTransaction of a fully filled transaction (no RPC fill); `valid`: signed by the Hana account. */
  ethSignTx: async (tx: Record<string, string>) => {
    const raw = (await hana.ethereum.request({ method: 'eth_signTransaction', params: [tx] })) as `0x${string}`;
    return { raw, valid: /^0x02/u.test(raw) };
  },
  personalSign: async (message: string) => {
    const address = hana.addresses?.evm as `0x${string}`;
    const signature = (await hana.ethereum.request({ method: 'personal_sign', params: [toHex(message), address] })) as `0x${string}`;
    return { signature, valid: await verifyMessage({ address, message, signature }) };
  },
  /** hana.evm.signMessage: no address asked for, so it can be called while the wallet loads. */
  evmSignMessage: async (message: string) => {
    const signature = await hana.evm.signMessage(message);
    return { signature, valid: await verifyMessage({ address: hana.addresses?.evm as `0x${string}`, message, signature }) };
  },
  /** personal_sign of bytes the test gives as hex (bytes that aren't text: Journear shows them in their raw form; 32 bytes is a blind hash, raw signing's rule). */
  personalSignHex: async (hex: `0x${string}`) => {
    const address = hana.addresses?.evm as `0x${string}`;
    const signature = (await hana.ethereum.request({ method: 'personal_sign', params: [hex, address] })) as `0x${string}`;
    return { signature, valid: await verifyMessage({ address, message: { raw: hex }, signature }) };
  },
  viemSignMessage: async (message: string) => {
    const [account] = await wallet.requestAddresses();
    const signature = await wallet.signMessage({ account: account as `0x${string}`, message });
    return { account, valid: await verifyMessage({ address: account as `0x${string}`, message, signature }) };
  },
  viemSendTx: async () => {
    const [account] = await wallet.requestAddresses();
    const hash = await wallet.sendTransaction({ account: account as `0x${string}`, to: '0x000000000000000000000000000000000000dEaD', value: 1000n, chain });
    return { account, hash };
  },
  /** Gas-free EVM actions (D838): `calls` as the test built them, on the mocked chain. */
  sendSponsored: (calls: { to: string; data: string }[]) => hana.evm.sendSponsored({ chainId: EVM_CHAIN_ID, calls }),
  sponsorship: () => hana.evm.sponsorship(EVM_CHAIN_ID),
  sponsoredChains: async () => hana.evm.sponsoredChains,
  /** The same through EIP-5792 with viem's own sendCalls, then its getCallsStatus. */
  viemSendCalls: async (calls: { to: `0x${string}`; data: `0x${string}` }[]) => {
    const [account] = await wallet.requestAddresses();
    const { id } = await wallet.sendCalls({ account: account as `0x${string}`, chain, calls });
    const capabilities = await wallet.getCapabilities({ account: account as `0x${string}` });
    const status = await wallet.getCallsStatus({ id });
    return { id, status: status.status, atomic: status.atomic, capabilities };
  },
  wagmiConnect: async () => {
    const r = await connect(wagmi, { connector: hanaConnector() });
    return { accounts: r.accounts, chainId: r.chainId };
  },
  /** wagmi's own disconnect, as a site's "Disconnect" button calls it (it sends wallet_revokePermissions, D949). */
  wagmiDisconnect: async () => {
    await disconnect(wagmi);
    return null;
  },
  /**
   * The disconnect of wagmi's connector for Journear Passport itself, as wagmi's `disconnect()` calls it for a
   * connected wallet (`wallet_revokePermissions` inside wagmi's own 100 ms). For a page whose wagmi has no connection
   * in its state yet (right after a reload, before the wallet answered).
   */
  wagmiConnectorDisconnect: async () => {
    await hanaConnector().disconnect();
    return null;
  },
  /** What wagmi shows: its account status and address. */
  wagmiAccount: async () => {
    const a = getAccount(wagmi);
    return { status: a.status, address: a.address ?? null };
  },
  wagmiSignMessage: async (message: string) => {
    const signature = await wagmiSignMessage(wagmi, { message });
    const address = hana.addresses?.evm as `0x${string}`;
    return { valid: await verifyMessage({ address, message, signature }) };
  },
  swk1Connect: () => kit1.getAddress(),
  swk1SignTx: () => swkSign(kit1, stellarAddress()),
  swk2Connect: () => Kit2.fetchAddress(),
  /** After SWK 2.x's disconnect no wallet is selected: picking ours again (as the kit's list does), then connecting. */
  swk2Reconnect: () => {
    Kit2.setWallet('hana-id');
    return Kit2.fetchAddress();
  },
  swk2SignTx: () => swkSign(Kit2, stellarAddress()),
  /** SWK 2.x's disconnect calls the active module's: HanaIdModule's is hana.logout() (1.9.x's only forgets the address). */
  swk2Disconnect: async () => {
    await Kit2.disconnect();
    return null;
  },
};

let armed: (() => void) | null = null;
let ownApprove: Window | null = null;
document.getElementById('act')?.addEventListener('click', () => {
  const a = armed;
  armed = null;
  a?.();
});

const run = (name: string, action: string, args: unknown[]) => {
  const fn = actions[action];
  if (!fn) throw new Error(`unknown action ${action}`);
  track(name, () => (fn as (...a: unknown[]) => Promise<unknown>)(...args));
};

const e2e = {
  hana,
  results,
  events,
  early,
  timeline,
  get ready() {
    return ready;
  },
  get readyError() {
    return readyError;
  },
  get readyErrorReason() {
    return readyErrorReason;
  },
  get readyErrorOrigin() {
    return readyErrorOrigin;
  },
  get readyMs() {
    return readyMs;
  },
  status: () => hana.status,
  addresses: () => hana.addresses,
  persistence: () => hana.persistence,
  warning: () => hana.warning,
  supportId: () => hana.supportId,
  /** The next click on #act runs `action` synchronously inside the click handler (user activation). */
  arm(name: string, action: string, ...args: unknown[]) {
    outsideClick = false;
    armed = () => run(name, action, args);
  },
  /** Runs `action` now, as a page does outside any click (no user activation, whatever Playwright emulates). */
  run(name: string, action: string, ...args: unknown[]) {
    outsideClick = true;
    run(name, action, args);
  },
  /** The vault iframe, made invisible (opacity 0) by the page: the clickjacking case. */
  hideLauncher() {
    const f = document.querySelector<HTMLIFrameElement>('iframe[name^="hana-vault-"]');
    f?.style.setProperty('opacity', '0');
  },
  /** An invisible element on top of the launcher that takes the clicks. */
  coverLauncher() {
    const d = document.createElement('div');
    d.id = 'cover';
    for (const [k, v] of Object.entries({ position: 'fixed', right: '0', bottom: '0', width: '400px', height: '120px', opacity: '0', 'z-index': '2147483647', background: 'red' })) d.style.setProperty(k, v);
    document.body.append(d);
  },
  /** Opens another window from this page (it gets this page as its opener), whatever `blockPopups` says. */
  openWindow(url: string): boolean {
    return browserOpen(url, '_blank') !== null;
  },
  /** Opens its own `/approve?from=partner&v=<vault frame>` and keeps the handle, as the SDK does (the forgery cases). */
  openApproveWindow(): boolean {
    const v = document.querySelector<HTMLIFrameElement>('iframe[name^="hana-vault-"]')?.name ?? '';
    ownApprove = browserOpen(`${AUTH_ORIGIN}/approve?from=partner&v=${encodeURIComponent(v)}`, 'hana-approve-e2e', 'popup,width=420,height=680');
    return ownApprove !== null;
  },
  /** Posts `message` to that window from this page (a partner page forging vault messages to the popup it holds). */
  postToApproveWindow(message: unknown): void {
    ownApprove?.postMessage(message, AUTH_ORIGIN);
  },
  /** The vault iframe's window name (the login popup looks the vault up by it). */
  vaultFrameName: () => document.querySelector<HTMLIFrameElement>('iframe[name^="hana-vault-"]')?.name ?? null,
};

(window as unknown as { e2e: typeof e2e }).e2e = e2e;
