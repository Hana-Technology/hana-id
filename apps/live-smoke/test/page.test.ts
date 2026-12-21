// @vitest-environment happy-dom
// @vitest-environment-options {"url":"http://localhost:5176/?chain=1&to=0xdead#x"}
// The page with a fake client: the DOM contract the runner reads (data-call, data-result, data-error-code,
// data-output-for, body[data-state]), the requests each button sends, and that the URL changes nothing.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { type CallRequest, callRequests, testCalls } from '../src/calls.ts';
import type { LiveSmokeConfig } from '../src/config.ts';
import { type LiveSmokeClient, type LiveSmokeClientConfig, startLiveSmoke } from '../src/page.ts';

const EVM = '0x2222222222222222222222222222222222222222';
const CONFIG: LiveSmokeConfig = {
  environment: 'sandbox-dev',
  publishableKey: 'pk_test_LDdtACFeHCNnfAE7rjZJchv7C88kHEPu7',
  vaultOrigin: 'https://vault.example',
  chains: [
    { id: 84532, rpcUrl: 'https://base.example' },
    { id: 11155111, rpcUrl: 'https://sep.example' },
  ],
};

interface Fake extends LiveSmokeClient {
  sent: CallRequest[];
  answer: (req: CallRequest) => Promise<unknown>;
  config: LiveSmokeClientConfig | null;
}

function fake(signedIn: boolean): Fake {
  let addresses: { evm: string } | null = signedIn ? { evm: EVM } : null;
  const f: Fake = {
    sent: [],
    config: null,
    answer: (req) => Promise.resolve(req.method === 'wallet_switchEthereumChain' ? null : `0xsig-${req.method}`),
    get addresses() {
      return addresses;
    },
    login: () => {
      addresses = { evm: EVM };
      return Promise.resolve({ evm: EVM });
    },
    ethereum: { request: (req) => (f.sent.push(req), f.answer(req)) },
  };
  return f;
}

const flush = () => new Promise((r) => setTimeout(r, 0));
const button = (id: string) => document.querySelector<HTMLButtonElement>(`button[data-call="${id}"]`)!;
const output = (id: string) => document.querySelector<HTMLOutputElement>(`output[data-output-for="${id}"]`)!;

function start(client: Fake | (() => never)) {
  document.body.innerHTML = '<main id="app"></main>';
  return startLiveSmoke({
    config: CONFIG,
    createClient: (c) => {
      if (typeof client === 'function') return client();
      client.config = c;
      return client;
    },
    root: document.getElementById('app')!,
  });
}

describe('the test calls page', () => {
  beforeEach(() => {
    document.body.removeAttribute('data-state');
  });

  it('mounts the client with the env, key and both preview chains; no announcer', () => {
    const f = fake(false);
    start(f);
    expect(f.config).toEqual({
      publishableKey: CONFIG.publishableKey,
      environment: 'sandbox-dev',
      evm: { chains: CONFIG.chains, defaultChainId: 84532 },
      announce: false,
    });
  });

  it('has one button per call, in table order, each idle with its own output; disabled until signed in', () => {
    start(fake(false));
    const ids = [...document.querySelectorAll('button[data-call]')].map((b) => b.getAttribute('data-call'));
    expect(ids).toEqual(['unknown-call-84532', 'plain-send-84532', 'self-send-84532', 'unknown-call-11155111', 'plain-send-11155111', 'self-send-11155111', 'personal-sign']);
    for (const id of ids) {
      expect(button(id!).getAttribute('data-result')).toBe('idle');
      expect(button(id!).disabled).toBe(true);
      expect(output(id!)).not.toBeNull();
    }
    expect(document.body.getAttribute('data-state')).toBe('signed-out');
  });

  it('stays loading until the client is ready, then shows the restored session; a client never ready is an error', async () => {
    let resolve!: () => void;
    const f = Object.assign(fake(true), { ready: new Promise<void>((r) => (resolve = r)) });
    start(f);
    expect(document.body.getAttribute('data-state')).toBe('loading');
    expect(document.querySelector<HTMLButtonElement>('[data-action="login"]')!.disabled).toBe(true);
    resolve();
    await flush();
    expect(document.body.getAttribute('data-state')).toBe('signed-in');
    expect(document.querySelector('[data-address]')!.textContent).toBe(EVM);

    start(Object.assign(fake(false), { ready: Promise.reject(new Error('vault down')) }));
    await flush();
    expect(document.body.getAttribute('data-state')).toBe('error');
  });

  it('signs in with email through the login button, then shows the address and enables the calls', async () => {
    const f = fake(false);
    let method: unknown;
    f.login = (o) => ((method = o.method), Promise.resolve({ evm: EVM }));
    Object.defineProperty(f, 'addresses', { get: () => (method ? { evm: EVM } : null) });
    start(f);
    document.querySelector<HTMLButtonElement>('[data-action="login"]')!.click();
    expect(document.body.getAttribute('data-state')).toBe('signing-in');
    await flush();
    expect(method).toBe('email');
    expect(document.body.getAttribute('data-state')).toBe('signed-in');
    expect(document.querySelector('[data-address]')!.textContent).toBe(EVM);
    expect(button('personal-sign').disabled).toBe(false);
  });

  it.each(testCalls().map((c) => c.id))('%s: sends exactly the table\'s requests and shows the signature', async (id) => {
    const f = fake(true);
    start(f);
    button(id).click();
    expect(button(id).getAttribute('data-result')).toBe('running');
    await flush();
    expect(f.sent).toEqual(callRequests(testCalls().find((c) => c.id === id)!, EVM));
    expect(button(id).getAttribute('data-result')).toBe('signed');
    expect(button(id).hasAttribute('data-error-code')).toBe(false);
    expect(output(id).textContent).toMatch(/^0xsig-(eth_signTransaction|personal_sign)$/u);
  });

  it('a rejection (4001) is rejected; any other error is error; both carry the code and message', async () => {
    const f = fake(true);
    start(f);
    f.answer = (req) => (req.method === 'eth_signTransaction' ? Promise.reject(Object.assign(new Error('User rejected'), { code: 4001 })) : Promise.resolve(null));
    button('unknown-call-84532').click();
    await flush();
    expect(button('unknown-call-84532').getAttribute('data-result')).toBe('rejected');
    expect(button('unknown-call-84532').getAttribute('data-error-code')).toBe('4001');
    expect(output('unknown-call-84532').textContent).toBe('User rejected');

    f.answer = () => Promise.reject(Object.assign(new Error('Chain not configured'), { code: 4902 }));
    button('plain-send-11155111').click();
    await flush();
    expect(button('plain-send-11155111').getAttribute('data-result')).toBe('error');
    expect(button('plain-send-11155111').getAttribute('data-error-code')).toBe('4902');

    // A second click on a finished call runs it again, from a clean slate.
    f.answer = (req) => Promise.resolve(req.method === 'wallet_switchEthereumChain' ? null : '0xok');
    button('plain-send-11155111').click();
    await flush();
    expect(button('plain-send-11155111').getAttribute('data-result')).toBe('signed');
    expect(button('plain-send-11155111').hasAttribute('data-error-code')).toBe(false);
  });

  it('a click while the call runs sends nothing more', async () => {
    const f = fake(true);
    let release: (v: unknown) => void = () => {};
    f.answer = (req) => (req.method === 'personal_sign' ? new Promise((r) => (release = r)) : Promise.resolve(null));
    start(f);
    button('personal-sign').click();
    button('personal-sign').click();
    await flush();
    expect(f.sent).toHaveLength(1);
    release('0xdone');
    await flush();
    expect(button('personal-sign').getAttribute('data-result')).toBe('signed');
  });

  it('when createHana throws, says so and disables everything', () => {
    start(() => {
      throw new Error('Unknown environment');
    });
    expect(document.body.getAttribute('data-state')).toBe('error');
    expect(document.querySelector('[role="status"]')!.textContent).toMatch(/Unknown environment/u);
    expect(button('personal-sign').disabled).toBe(true);
  });

  it('takes no URL parameter: the query and hash above change nothing, and no source reads the URL', () => {
    const f = fake(true);
    start(f);
    expect(f.config?.evm.chains.map((c) => c.id)).toEqual([84532, 11155111]);
    const src = join(import.meta.dirname, '..', 'src');
    for (const file of readdirSync(src)) {
      expect(readFileSync(join(src, file), 'utf8'), file).not.toMatch(/location|URLSearchParams|document\.URL|\bhash\b|search\b|history\./u);
    }
  });
});
