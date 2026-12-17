// The token-send check's source (Solana phase 3b, D1113): what it asks each provider (genesis every time, the six
// accounts, the run with five back), that it re-reads the bytes with 3a's own rule, the spacing it shares with the
// plain send's run, the agreement's one retry, and every failure "unavailable" (never one answer alone). Scripted
// transports only: nothing here touches a network.
import { describe, expect, it } from 'vitest';
import { decodeSolanaMessage } from '../../src/solana/codec.ts';
import { SOLANA_PROVIDER_SPACING_MS, solanaTestRunSource } from '../../src/solana-preview/source.ts';
import { readTokenSend } from '../../src/solana-preview/token-seam.ts';
import { type Answer, GENESIS, scripted } from './fixtures.ts';
import { DEST, FROM, MINT, SEND, SETUP_FEE, SOLANA_RENT_SYSVAR, SOURCE, TO, TOKEN, TOKEN_MESSAGE, TOKEN_REQUEST, acct, beforeAccounts, mintData, tokenAnswers } from './token-fixtures.ts';

function setup(a: Record<string, Answer[]>, b: Record<string, Answer[]> = a) {
  let t = 0;
  const now = () => t;
  const ta = scripted('https://a.example', a, now);
  const tb = scripted('https://b.example.net', b, now);
  const source = solanaTestRunSource({
    endpoints: [ta, tb],
    now,
    sleep: async (ms, signal) => {
      if (signal.aborted) throw new Error('aborted');
      t += ms;
    }, network: 'devnet',
  });
  return { ta, tb, source };
}
const live = () => new AbortController().signal;

describe('the fixture is the send 3a’s rule reads', () => {
  it('readTokenSend of the bytes is SEND, field for field', () => {
    expect(readTokenSend(decodeSolanaMessage(TOKEN_MESSAGE()), FROM, 'devnet')).toEqual(SEND);
  });
});

describe('what each provider is asked', () => {
  it('genesis, the six accounts, then the run with the first five back: exactly as the design says', async () => {
    const { ta, tb, source } = setup(tokenAnswers());
    expect(await source.tokenCheck(TOKEN_REQUEST(), live())).toEqual({ kind: 'exact', setupFee: SETUP_FEE, opened: true, recipient: 'wallet' });
    for (const t of [ta, tb]) {
      expect(t.calls.map((x) => x.method)).toEqual(['getGenesisHash', 'getMultipleAccounts', 'simulateTransaction']);
      expect(t.calls[1]?.params).toEqual([[FROM, SOURCE, DEST, TO, MINT, SOLANA_RENT_SYSVAR], { commitment: 'confirmed', encoding: 'base64' }]);
      const [wire, opts] = t.calls[2]?.params as [string, Record<string, unknown>];
      expect(Buffer.from(wire, 'base64')).toEqual(Buffer.from([1, ...new Uint8Array(64), ...TOKEN_MESSAGE()]));
      expect(opts).toEqual({ encoding: 'base64', sigVerify: false, replaceRecentBlockhash: false, commitment: 'confirmed', minContextSlot: 1000, accounts: { encoding: 'base64', addresses: [FROM, SOURCE, DEST, TO, MINT] } });
      const at = t.calls.map((x) => x.at);
      for (let i = 1; i < at.length; i++) expect((at[i] as number) - (at[i - 1] as number)).toBeGreaterThanOrEqual(SOLANA_PROVIDER_SPACING_MS);
    }
  });

  it('an existing account: no setup fee', async () => {
    const { source } = setup(tokenAnswers({ existing: true }));
    expect(await source.tokenCheck(TOKEN_REQUEST(), live())).toEqual({ kind: 'exact', setupFee: 0n, opened: false, recipient: 'wallet' });
  });

  it('genesis is asked on every check (it gates signing: D1109 point 3), not once per page', async () => {
    const { ta, source } = setup(tokenAnswers());
    await source.tokenCheck(TOKEN_REQUEST(), live());
    await source.tokenCheck(TOKEN_REQUEST(), live());
    expect(ta.calls.filter((c) => c.method === 'getGenesisHash')).toHaveLength(2);
  });

  it('bytes that aren’t the send the request names, or no token send at all: unavailable, nothing asked', async () => {
    const { ta, source } = setup(tokenAnswers());
    for (const req of [
      { send: { ...SEND, amount: SEND.amount + 1n }, messageBytes: TOKEN_MESSAGE() },
      { send: { ...SEND, to: FROM }, messageBytes: TOKEN_MESSAGE() },
      { send: SEND, messageBytes: TOKEN_MESSAGE({ amount: 1n }) },
      { send: SEND, messageBytes: new Uint8Array([1, 2, 3]) },
      { send: { ...SEND, extra: 1 } as unknown as typeof SEND, messageBytes: TOKEN_MESSAGE() },
    ]) {
      expect(await source.tokenCheck(req, live())).toEqual({ kind: 'unavailable', why: 'unsupported' });
    }
    expect(ta.calls).toEqual([]);
  });

  it('nothing of the app or the user but the addresses and the unsigned transaction', async () => {
    const { ta, source } = setup(tokenAnswers());
    await source.tokenCheck(TOKEN_REQUEST(), live());
    const sent = JSON.stringify(ta.calls);
    for (const word of ['appName', 'origin', 'supportId', 'signature']) expect(sent).not.toContain(word);
  });
});

describe('failures: Approve stays off', () => {
  it('another cluster, a refusal (after one more try), an answer out of shape, oversize, a node without preTokenBalances', async () => {
    const cases: [Record<string, Answer[]>, string][] = [
      [{ ...tokenAnswers(), getGenesisHash: [{ result: 'x' }] }, 'chain'],
      [{ ...tokenAnswers(), getMultipleAccounts: [{ http: 429 }] }, 'refused'],
      [{ ...tokenAnswers(), simulateTransaction: [{ text: 'not json' }] }, 'malformed'],
      [{ ...tokenAnswers(), simulateTransaction: [{ tooLarge: true }] }, 'too_large'],
      [tokenAnswers({ preToken: null }), 'unsupported'],
      [tokenAnswers({ pre: null }), 'unsupported'],
      [{ ...tokenAnswers(), simulateTransaction: [{ error: { code: -32016, message: 'min slot' } }] }, 'stale'],
    ];
    for (const [b, why] of cases) {
      const { source } = setup(tokenAnswers(), b);
      expect(await source.tokenCheck(TOKEN_REQUEST(), live())).toEqual({ kind: 'unavailable', why });
    }
  });

  it('a refused call is tried once more, then answers', async () => {
    const { tb, source } = setup(tokenAnswers(), { ...tokenAnswers(), getMultipleAccounts: [{ http: 429 }, ...(tokenAnswers().getMultipleAccounts as Answer[])] });
    expect(await source.tokenCheck(TOKEN_REQUEST(), live())).toMatchObject({ kind: 'exact' });
    expect(tb.calls.filter((c) => c.method === 'getMultipleAccounts')).toHaveLength(2);
  });

  it('an abort: unavailable (timeout)', async () => {
    const { source } = setup({ ...tokenAnswers(), simulateTransaction: [{ never: true }] });
    const ctrl = new AbortController();
    const p = source.tokenCheck(TOKEN_REQUEST(), ctrl.signal);
    await new Promise((r) => setTimeout(r, 0));
    ctrl.abort();
    expect(await p).toEqual({ kind: 'unavailable', why: 'timeout' });
  });
});

describe('agreement through the source', () => {
  it('a different first reading on one is asked once more at the later slot; agreeing then: the result', async () => {
    const funded = tokenAnswers({ before: beforeAccounts({ dest: acct(10n) }) });
    const b = { getGenesisHash: [{ result: GENESIS }], getMultipleAccounts: [...(funded.getMultipleAccounts as Answer[]), ...(tokenAnswers({ slot: 1005 }).getMultipleAccounts as Answer[])], simulateTransaction: [...(funded.simulateTransaction as Answer[]), ...(tokenAnswers({ slot: 1005 }).simulateTransaction as Answer[])] };
    const { ta, tb, source } = setup(tokenAnswers(), b);
    expect(await source.tokenCheck(TOKEN_REQUEST(), live())).toMatchObject({ kind: 'exact', setupFee: SETUP_FEE });
    // The retry asks both again at the later slot (genesis again too: every reading starts with it).
    for (const t of [ta, tb]) expect(t.calls.map((c) => c.method)).toEqual(['getGenesisHash', 'getMultipleAccounts', 'simulateTransaction', 'getGenesisHash', 'getMultipleAccounts', 'simulateTransaction']);
    expect((ta.calls[4]?.params[1] as { minContextSlot: number }).minContextSlot).toBe(1002);
  });

  it('still different after the retry: disagree', async () => {
    const { source } = setup(tokenAnswers(), tokenAnswers({ before: beforeAccounts({ dest: acct(10n) }) }));
    expect(await source.tokenCheck(TOKEN_REQUEST(), live())).toEqual({ kind: 'disagree' });
  });

  it('both: the recipient is a mint: lost', async () => {
    const before = beforeAccounts({ recipient: acct(1n, TOKEN, mintData()) });
    const { source } = setup(tokenAnswers({ before }));
    expect(await source.tokenCheck(TOKEN_REQUEST(), live())).toEqual({ kind: 'lost' });
  });

  it('both: it would fail', async () => {
    const { source } = setup(tokenAnswers({ err: { InstructionError: [1, { Custom: 1 }] } }));
    expect(await source.tokenCheck(TOKEN_REQUEST(), live())).toEqual({ kind: 'would_fail', recipient: 'wallet', err: '{"InstructionError":[1,{"Custom":1}]}' });
  });
});

// M3c: a mainnet source reads the bytes with mainnet's rule, so devnet USDC (only devnet lists it) is refused there
// before any provider is asked; the network proof is shown with a mint neither list names (a fixture's own).
const UNLISTED_MINT = 'Gh9ZwEmdLJ8DscKNTkTqPbNwLNNBjuSzaG9Vp2KGtKJr';
const unlistedRequest = () => {
  const messageBytes = TOKEN_MESSAGE({ mint: UNLISTED_MINT });
  const send = readTokenSend(decodeSolanaMessage(messageBytes), FROM, 'mainnet');
  if (send === null) throw new Error('fixture: the unlisted-mint send does not read');
  return { send, messageBytes };
};

describe('the network asked for (M2a, D1163): the token check proves it every time', () => {
  const MAINNET = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
  const on = (network: 'devnet' | 'mainnet', a: Record<string, Answer[]>, b: Record<string, Answer[]> = a) => {
    let t = 0;
    const now = () => t;
    const ta = scripted('https://a.example', a, now);
    const tb = scripted('https://b.example.net', b, now);
    const sleep = async (ms: number, signal: AbortSignal) => {
      if (signal.aborted) throw new Error('aborted');
      t += ms;
    };
    return { ta, source: solanaTestRunSource({ endpoints: [ta, tb], now, sleep, network }) };
  };

  it('mainnet: devnet USDC is refused before any provider is asked (M3c, the offline network check)', async () => {
    const main = { ...tokenAnswers(), getGenesisHash: [{ result: MAINNET }] };
    const { ta, source } = on('mainnet', main);
    expect(await source.tokenCheck(TOKEN_REQUEST(), live())).toEqual({ kind: 'unavailable', why: 'unsupported' });
    expect(ta.calls).toEqual([]);
  });

  it('mainnet: both on mainnet-beta pass the proof and are asked on; a devnet provider is unavailable (chain) and nothing more is asked of it', async () => {
    const main = { ...tokenAnswers(), getGenesisHash: [{ result: MAINNET }] };
    // The scripted accounts are devnet USDC's, so the reads then disagree with this mint: what matters is the proof.
    const proved = on('mainnet', main);
    expect(await proved.source.tokenCheck(unlistedRequest(), live())).not.toEqual({ kind: 'unavailable', why: 'chain' });
    expect(proved.ta.calls[0]?.method).toBe('getGenesisHash');
    expect(proved.ta.calls.length).toBeGreaterThan(1);
    const { ta, source } = on('mainnet', tokenAnswers(), main);
    expect(await source.tokenCheck(unlistedRequest(), live())).toEqual({ kind: 'unavailable', why: 'chain' });
    expect(ta.calls.map((x) => x.method)).toEqual(['getGenesisHash']);
  });

  it('devnet: a mainnet provider is unavailable (chain)', async () => {
    const main = { ...tokenAnswers(), getGenesisHash: [{ result: MAINNET }] };
    expect(await on('devnet', main, tokenAnswers()).source.tokenCheck(TOKEN_REQUEST(), live())).toEqual({ kind: 'unavailable', why: 'chain' });
  });
});

// D1173: the token-send check on the staff mainnet demo's one provider: its one reading stands for both sides, so the
// exact-change rules still decide; with mainnet's genesis hash only.
describe('one provider (D1173, the staff mainnet demo)', () => {
  const MAINNET = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
  const one = (answers: Record<string, Answer[]>) => {
    let t = 0;
    const ta = scripted('https://a.example', answers, () => t);
    const source = solanaTestRunSource({ endpoints: [ta], network: 'mainnet', oneProvider: true, now: () => t, sleep: async (ms) => void (t += ms) });
    return { ta, source };
  };

  // The fixtures' accounts are devnet USDC's, which mainnet's rule refuses offline since M3c; the one provider's run is
  // shown with the unlisted mint (its reads then disagree with the scripted accounts: what matters is that it is asked).
  it('the one provider passes the mainnet proof and is asked on, once each (devnet USDC itself is refused offline)', async () => {
    const { ta, source } = one({ ...tokenAnswers(), getGenesisHash: [{ result: MAINNET }] });
    expect(await source.tokenCheck(unlistedRequest(), live())).not.toEqual({ kind: 'unavailable', why: 'chain' });
    expect(ta.calls.map((x) => x.method)).toEqual(['getGenesisHash', 'getMultipleAccounts', 'simulateTransaction']);
    const refused = one({ ...tokenAnswers(), getGenesisHash: [{ result: MAINNET }] });
    expect(await refused.source.tokenCheck(TOKEN_REQUEST(), live())).toEqual({ kind: 'unavailable', why: 'unsupported' });
    expect(refused.ta.calls).toEqual([]);
  });

  it('H devnet’s genesis hash: unavailable (chain), nothing else asked', async () => {
    const { ta, source } = one({ ...tokenAnswers(), getGenesisHash: [{ result: GENESIS }] });
    expect(await source.tokenCheck(unlistedRequest(), live())).toEqual({ kind: 'unavailable', why: 'chain' });
    expect(ta.calls.map((x) => x.method)).toEqual(['getGenesisHash']);
  });
});
