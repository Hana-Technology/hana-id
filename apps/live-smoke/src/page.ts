// The test calls page: the real partner client (createHana) and one button per row of the call table (calls.ts). It
// holds no key and no secret, reads no URL parameter, and sends nothing the table doesn't build.
//
// What the runner reads (stable; renaming any of these breaks it):
//   body[data-state]          loading | signed-out | signing-in | signed-in | error
//   [data-action="login"]     the sign-in button (email)
//   [data-address]            the signed-in EVM address (text), empty when signed out
//   button[data-call="<id>"]  one per call; its data-result is idle | running | signed | rejected | error, and on
//                             rejected or error its data-error-code is the error's code
//   output[data-output-for="<id>"]  the call's signature, or the error's message
import { type CallRequest, type TestCall, callRequests, testCalls } from './calls.ts';
import type { LiveSmokeConfig } from './config.ts';

/** The slice of @hana-id/web's HanaClient the page uses (a structural type, so the tests can hand in a fake). */
export interface LiveSmokeClient {
  readonly addresses: { evm: string } | null;
  /** Settles once the vault is up and a kept session is restored (HanaClient.ready). */
  readonly ready?: Promise<unknown>;
  login(options: { method: 'email' }): Promise<{ evm: string }>;
  readonly ethereum: { request(args: CallRequest): Promise<unknown> };
}

export interface LiveSmokeClientConfig {
  publishableKey: string;
  environment: string;
  evm: { chains: { id: number; rpcUrl: string }[]; defaultChainId: number };
  announce: false;
}

export interface LiveSmokeDeps {
  config: LiveSmokeConfig;
  createClient(config: LiveSmokeClientConfig): LiveSmokeClient;
  root: HTMLElement;
}

export type CallResult = 'idle' | 'running' | 'signed' | 'rejected' | 'error';

const USER_REJECTED = 4001;

const errorCode = (e: unknown): string => {
  const code = typeof e === 'object' && e !== null ? (e as { code?: unknown }).code : undefined;
  return typeof code === 'number' || typeof code === 'string' ? String(code) : 'unknown';
};
const errorMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, 300);

/** Renders the page into `root` and wires the buttons. Returns the client (null when createHana threw). */
export function startLiveSmoke(deps: LiveSmokeDeps): LiveSmokeClient | null {
  const { config, root } = deps;
  const doc = root.ownerDocument;
  const body = doc.body;
  const make = <K extends keyof HTMLElementTagNameMap>(tag: K, text = ''): HTMLElementTagNameMap[K] => {
    const n = doc.createElement(tag);
    n.textContent = text;
    return n;
  };
  const setState = (s: 'loading' | 'signed-out' | 'signing-in' | 'signed-in' | 'error') => body.setAttribute('data-state', s);
  setState('loading');

  root.replaceChildren();
  root.append(make('h1', 'Live smoke test: test calls'), make('p', `Env ${config.environment}. Local only: every call is signed, never sent.`));
  const login = make('button', 'Sign in with email');
  login.type = 'button';
  login.setAttribute('data-action', 'login');
  const address = make('code');
  address.setAttribute('data-address', '');
  const status = make('p');
  status.setAttribute('role', 'status');
  root.append(login, address, status);

  const calls = testCalls(config.chains.map((c) => c.id));
  const rows = new Map<string, { button: HTMLButtonElement; output: HTMLOutputElement }>();
  const list = make('ul');
  for (const call of calls) {
    const button = make('button', call.label);
    button.type = 'button';
    button.setAttribute('data-call', call.id);
    button.setAttribute('data-result', 'idle');
    const output = make('output');
    output.setAttribute('data-output-for', call.id);
    const li = make('li');
    li.append(button, output);
    list.append(li);
    rows.set(call.id, { button, output });
  }
  root.append(list);

  let client: LiveSmokeClient;
  try {
    const first = config.chains[0];
    if (!first) throw new Error('no chain configured');
    client = deps.createClient({
      publishableKey: config.publishableKey,
      environment: config.environment,
      evm: { chains: config.chains.map((c) => ({ id: c.id, rpcUrl: c.rpcUrl })), defaultChainId: first.id },
      announce: false,
    });
  } catch (e) {
    status.textContent = `Could not load: ${errorMessage(e)}`;
    setState('error');
    login.disabled = true;
    for (const r of rows.values()) r.button.disabled = true;
    return null;
  }

  const signedIn = (evm: string | null) => {
    address.textContent = evm ?? '';
    login.hidden = evm !== null;
    for (const r of rows.values()) r.button.disabled = evm === null;
    setState(evm === null ? 'signed-out' : 'signed-in');
  };
  signedIn(client.addresses?.evm ?? null);
  // A kept session is restored only once the client is ready: until then the page is still loading (so a runner
  // doesn't sign in a profile that is already signed in), and a client that never gets ready is an error.
  const ready = client.ready;
  if (ready) {
    const c = client;
    setState('loading');
    login.disabled = true;
    ready.then(
      () => {
        login.disabled = false;
        signedIn(c.addresses?.evm ?? null);
      },
      (e: unknown) => {
        status.textContent = `Could not load: ${errorMessage(e)}`;
        setState('error');
      },
    );
  }

  login.addEventListener('click', () => {
    setState('signing-in');
    status.textContent = 'Signing in…';
    // Synchronous up to login(), so the click's user activation still opens the sign-in window.
    client.login({ method: 'email' }).then(
      (a) => {
        status.textContent = '';
        signedIn(a.evm);
      },
      (e: unknown) => {
        status.textContent = `Sign-in failed (${errorCode(e)}): ${errorMessage(e)}`;
        signedIn(client.addresses?.evm ?? null);
      },
    );
  });

  const run = async (call: TestCall, row: { button: HTMLButtonElement; output: HTMLOutputElement }) => {
    const self = client.addresses?.evm;
    if (!self || row.button.getAttribute('data-result') === 'running') return;
    row.button.setAttribute('data-result', 'running');
    row.button.removeAttribute('data-error-code');
    row.output.textContent = '';
    try {
      let last: unknown;
      for (const req of callRequests(call, self)) last = await client.ethereum.request(req);
      row.output.textContent = String(last);
      row.button.setAttribute('data-result', 'signed');
    } catch (e) {
      const code = errorCode(e);
      row.button.setAttribute('data-result', code === String(USER_REJECTED) ? 'rejected' : 'error');
      row.button.setAttribute('data-error-code', code);
      row.output.textContent = errorMessage(e);
    }
  };
  for (const call of calls) {
    const row = rows.get(call.id);
    if (row) row.button.addEventListener('click', () => void run(call, row));
  }
  return client;
}
