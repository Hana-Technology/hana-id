// D1156: a 4001 that ended an approval says why in `data.reason` on the port: `rejected` (Reject pressed),
// `window_closed` (the window seen closed with the request on show) or `timed_out` (its 5 min), for an SDK whose hello
// names REJECT_REASON_SDK_MIN or later. An older SDK gets the 4001 it was built against (no `data`). The code and the
// message are the same for every reason. NEAR, Solana, Sui and the sponsored EVM action have the same check in their
// own files (near.test.ts, solana.test.ts, sui.test.ts, evm-sponsor.test.ts).
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { REJECT_REASON_SDK_MIN, utf8 } from '@hana-id/core';
import { Browser, type Google, REJECT_ENDS, type Tab, approveDigest, answer, endUnapproved, google, login, makeConfig, openApproval, readyTab, waitLauncher } from './harness.ts';
import { EVM_VAULT, PASSPHRASE, POOL, addr, authPreimage, evmTx, payment, stellarTx, typedData } from './chains.ts';

let g: Google;
const tabs: Tab[] = [];
beforeAll(async () => {
  g = await google();
});
afterEach(() => {
  for (const t of tabs.splice(0)) {
    t.close();
    t.browser.timers.dispose();
  }
});

const LIVE = 'pk_live_1111111111111111111111';

interface Session {
  t: Tab;
  stellar: string;
  evm: string;
}

async function session(sdk: string): Promise<Session> {
  // Live, with raw signing on approval, so hana_signRaw shows its window like every other method.
  const t = await readyTab(new Browser(), { googleJwk: g.jwk, sdk, config: makeConfig({ publishableKey: LIVE, settings: { rawSign: 'approval' } }) });
  tabs.push(t);
  const { reply } = await login(t, g);
  const a = (reply.result as { addresses: { stellar: string; evm: string } }).addresses;
  return { t, stellar: a.stellar, evm: a.evm };
}

/** Every signing method that is on in the default build, with params for `s`. */
const METHODS: readonly [string, (s: Session) => unknown][] = [
  ['stellar_signTransaction', (s) => ({ xdr: stellarTx(s.stellar, [payment()]), networkPassphrase: PASSPHRASE })],
  ['stellar_signAuthEntry', (s) => ({ preimageXdr: authPreimage(POOL, 'swap', [addr(s.stellar)]), networkPassphrase: PASSPHRASE })],
  ['stellar_signMessage', () => ({ message: 'hello' })],
  ['personal_sign', (s) => ['0x68656c6c6f', s.evm]],
  ['eth_signTypedData_v4', (s) => [s.evm, typedData(EVM_VAULT, 'Order', { owner: s.evm, amount: '5' }, [{ name: 'owner', type: 'address' }, { name: 'amount', type: 'uint256' }])]],
  ['eth_signTransaction', () => ({ tx: evmTx() })],
  ['hana_signRaw', () => ({ chain: 'stellar', bytes: utf8('raw bytes') })],
];

/** Sends `method`, opens its window from the launcher and returns the request on show. */
async function onShow(s: Session, method: string, params: unknown) {
  const reply = s.t.request(method, params);
  await waitLauncher(s.t, 'Review in Journear Passport');
  const popup = openApproval(s.t);
  const m = await popup.next('hana:approve-request');
  return { reply, popup, m };
}

describe(`an SDK of ${REJECT_REASON_SDK_MIN} or later: data.reason on every signing method's 4001`, () => {
  for (const [method, params] of METHODS) {
    it(`${method}: Reject is rejected, a close window_closed, 5 min timed_out; the code and message are the same`, async () => {
      const s = await session(REJECT_REASON_SDK_MIN);
      for (const [end, reason] of REJECT_ENDS) {
        const { reply, popup, m } = await onShow(s, method, params(s));
        endUnapproved(s.t, popup, m, end);
        expect((await reply).error, end).toEqual({ code: 4001, message: 'The user rejected the request', data: { reason } });
        // The next request opens a window of its own (an answered window would otherwise take it).
        popup.closed = true;
      }
    });
  }

  it('an Approve whose digest does not match: 4001 without a reason (none of the three is true)', async () => {
    const s = await session(REJECT_REASON_SDK_MIN);
    const { reply, popup, m } = await onShow(s, 'personal_sign', ['0x68656c6c6f', s.evm]);
    answer(s.t, popup, m, true, approveDigest({ ...m, bytes: utf8('other') }));
    expect((await reply).error).toEqual({ code: 4001, message: 'The user rejected the request' });
  });

  it('a logout while a request is on show stays 4900, never a 4001 reason', async () => {
    const s = await session(REJECT_REASON_SDK_MIN);
    const { reply } = await onShow(s, 'personal_sign', ['0x68656c6c6f', s.evm]);
    await s.t.request('hana_logout');
    expect((await reply).error?.code).toBe(4900);
  });

  it('a later SDK (1.2.3) gets the reason too', async () => {
    const s = await session('1.2.3');
    const { reply, popup, m } = await onShow(s, 'stellar_signMessage', { message: 'x' });
    endUnapproved(s.t, popup, m, 'close');
    expect((await reply).error).toEqual({ code: 4001, message: 'The user rejected the request', data: { reason: 'window_closed' } });
  });
});

describe('an older SDK: exactly the 4001 it was built against', () => {
  for (const sdk of ['0.8.0', '0.9.0-rc.1', '0.0.0']) {
    it(`${sdk}: no data on a Reject, a close or 5 min`, async () => {
      const s = await session(sdk);
      for (const [end] of REJECT_ENDS) {
        const { reply, popup, m } = await onShow(s, 'personal_sign', ['0x68656c6c6f', s.evm]);
        endUnapproved(s.t, popup, m, end);
        expect((await reply).error, end).toEqual({ code: 4001, message: 'The user rejected the request' });
        popup.closed = true;
      }
    });
  }
});
