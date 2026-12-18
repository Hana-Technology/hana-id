// The provider probe's token run (Solana phase 3b): the message it builds is the one shape 3a's rule accepts, and the
// run reports the list's decimals, the setup fee against each provider's rent minimum, the existing account, the
// re-check and the programs' refusals. A scripted devnet only: nothing here talks to a network.
import { describe, expect, it } from 'vitest';
import { SOLANA_DEVNET_GENESIS_HASH, decodeSolanaMessage, parseSolanaAddress, solanaTokenAccount, solanaTokenSend } from '@hana-id/core';
import { type PreviewTransport, freshTokenAccount } from '@hana-id/core/solana-preview';
import { DEVNET_USDC_MINT, PROBE_TOKEN_UNITS, solanaTokenProbe, tokenSendMessage } from '../lib/solana-token-probe.ts';
import { solanaProviderProbe } from '../lib/solana-provider-probe.ts';
import { CliError } from '../lib/cli.ts';

const FROM = '4mdQGkbfrFvo5eG722xCXik4hn3xzu2EJD47g7Hd4HfH';
const TO = '964koDACp6GNSW8uL2J49CTa7kuFSQWPErgKMKK1E9QH';
const FRESH = 'dv3qDFk1DTF36Z62bNvrCXe9sKATA6xvVy6A798xxAS';
const BLOCKHASH = 'EzpZAzjH4a9uuC7N2s1ypbaXXnWeHJfjFSf1RckEF9pb';
const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const SYSVAR = 'Sysvar1111111111111111111111111111111111111';
const RENT = 754_475;

const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64');
const u64 = (n: bigint) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return b;
};
const mint = (decimals: number) => b64(Uint8Array.from([0, 0, 0, 0, ...new Uint8Array(32), ...u64(10n ** 12n), decimals, 1, 0, 0, 0, 0, ...new Uint8Array(32)]));
const tokenAcct = (owner: string, amount: bigint) => Buffer.from(freshTokenAccount(DEVNET_USDC_MINT, owner, amount), 'base64');
const rent = () => {
  const b = new Uint8Array(17);
  new DataView(b.buffer).setBigUint64(0, 2575n, true);
  new DataView(b.buffer).setFloat64(8, 1, true);
  return b64(b);
};
const wire = (lamports: number, owner: string, data = '') => ({ data: [data, 'base64'], executable: false, lamports, owner, rentEpoch: 0, space: Buffer.from(data, 'base64').length });

/** A scripted devnet: the sender holds 100 USDC and 1 SOL; `TO` has a USDC account with 7; every raw run fails. */
function devnet(name: string, o: { decimals?: number; rentMin?: number; recipientWallet?: boolean } = {}): PreviewTransport & { methods: string[] } {
  const methods: string[] = [];
  const state = (a: string): ReturnType<typeof wire> | null => {
    if (a === FROM) return wire(1_000_000_000, '11111111111111111111111111111111');
    if (a === solanaTokenAccount(FROM, DEVNET_USDC_MINT)) return wire(2_039_280, TOKEN, b64(tokenAcct(FROM, 100_000_000n)));
    if (a === solanaTokenAccount(TO, DEVNET_USDC_MINT)) return wire(2_039_280, TOKEN, b64(tokenAcct(TO, 7_000_000n)));
    // recipientWallet: a check that wrongly read the mint's own token account as a plain wallet.
    if (a === solanaTokenAccount(DEVNET_USDC_MINT, DEVNET_USDC_MINT)) return o.recipientWallet ? wire(1_000_000, '11111111111111111111111111111111') : wire(2_039_280, TOKEN, b64(tokenAcct(DEVNET_USDC_MINT, 0n)));
    if (a === DEVNET_USDC_MINT || a === 'HzwqbKZw8HxMN6bF2yFZNrht3c2iXXzpKcFu7uBEDKtr') return wire(1_461_600, TOKEN, mint(o.decimals ?? 6));
    if (a === 'SysvarRent111111111111111111111111111111111') return wire(1_009_200, SYSVAR, rent());
    return null;
  };
  return {
    name,
    methods,
    async send(body) {
      const req = JSON.parse(body) as { id: number; method: string; params: unknown[] };
      methods.push(req.method);
      const ok = (result: unknown) => JSON.stringify({ jsonrpc: '2.0', id: req.id, result });
      switch (req.method) {
        case 'getGenesisHash':
          return ok(SOLANA_DEVNET_GENESIS_HASH);
        case 'getMinimumBalanceForRentExemption':
          return ok(o.rentMin ?? RENT);
        case 'getMultipleAccounts':
          return ok({ context: { slot: 100 }, value: (req.params[0] as string[]).map(state) });
        case 'simulateTransaction': {
          const opts = req.params[1] as { accounts?: { addresses: string[] } };
          if (!opts.accounts) return ok({ context: { slot: 102 }, value: { err: { InstructionError: [1, { Custom: 17 }] }, accounts: null } });
          const message = decodeSolanaMessage(Buffer.from(req.params[0] as string, 'base64').subarray(65));
          const r = solanaTokenSend(message, FROM, 'devnet');
          if (!r.ok) throw new Error(r.reason);
          const t = r.send;
          const keys = message.accountKeys.map((k) => Buffer.from(k));
          const keyText = (i: number) => [FROM, t.source, t.destination, t.to, t.mint].find((a) => Buffer.from(parseSolanaAddress(a)).equals(keys[i] as Buffer)) ?? '';
          const existing = state(t.destination) !== null;
          const fee = existing ? 0 : RENT;
          const after = [
            wire(1_000_000_000 - 5000 - fee, '11111111111111111111111111111111'),
            wire(2_039_280, TOKEN, b64(tokenAcct(FROM, 100_000_000n - t.amount))),
            existing ? wire(2_039_280, TOKEN, b64(tokenAcct(TO, 7_000_000n + t.amount))) : wire(fee, TOKEN, freshTokenAccount(t.mint, t.to, t.amount)),
            state(t.to),
            state(t.mint),
          ];
          const pre = keys.map((_, i) => state(keyText(i))?.lamports ?? (keyText(i) ? 0 : 1));
          // As a real node answers: an entry for every token account among the keys, the recipient's too.
          const index = (a: string) => message.accountKeys.findIndex((k) => Buffer.from(k).equals(Buffer.from(parseSolanaAddress(a))));
          const preTokenBalances = [
            { accountIndex: index(t.source), mint: t.mint, owner: FROM, uiTokenAmount: { amount: '100000000' } },
            ...(existing ? [{ accountIndex: index(t.destination), mint: t.mint, owner: TO, uiTokenAmount: { amount: '7000000' } }] : []),
            ...(t.to === solanaTokenAccount(TO, DEVNET_USDC_MINT) ? [{ accountIndex: index(t.to), mint: t.mint, owner: TO, uiTokenAmount: { amount: '7000000' } }] : []),
            ...(t.to === solanaTokenAccount(DEVNET_USDC_MINT, DEVNET_USDC_MINT) ? [{ accountIndex: index(t.to), mint: t.mint, owner: DEVNET_USDC_MINT, uiTokenAmount: { amount: '0' } }] : []),
          ];
          return ok({ context: { slot: 102 }, value: { err: null, accounts: after, fee: 5000, preBalances: pre, preTokenBalances, replacementBlockhash: null } });
        }
        default:
          throw new Error(`no answer for ${req.method}`);
      }
    },
  };
}

async function runProbe(o: { decimals?: number; rentMin?: number; to?: boolean; recipientWallet?: boolean } = {}) {
  const lines: string[] = [];
  const fails: string[] = [];
  const transports = [devnet('https://a.example', o), devnet('https://b.example.net', o)] as const;
  let id = 0;
  let t = 0;
  await solanaTokenProbe({
    transports,
    ask: async (tr, method, params) => {
      const call = ++id;
      const body = JSON.parse(await tr.send(JSON.stringify({ jsonrpc: '2.0', id: call, method, params }), new AbortController().signal)) as { result: unknown };
      return body.result;
    },
    log: (l) => lines.push(l),
    fail: (l) => {
      lines.push(l);
      fails.push(l);
    },
    now: () => t,
    sleep: async (ms) => {
      t += ms;
    },
    spacing: 0,
    signal: () => new AbortController().signal,
    blockhash: BLOCKHASH,
    from: FROM,
    ...(o.to === false ? {} : { to: TO }),
    fresh: FRESH,
  });
  return { lines, fails, transports };
}

describe('the message it builds', () => {
  it('is the one shape 3a’s rule accepts: the amount, the decimals, both token accounts', () => {
    const r = solanaTokenSend(decodeSolanaMessage(tokenSendMessage({ from: FROM, to: TO, mint: DEVNET_USDC_MINT, amount: PROBE_TOKEN_UNITS, decimals: 6, blockhash: BLOCKHASH })), FROM, 'devnet');
    expect(r).toMatchObject({ ok: true, send: { to: TO, mint: DEVNET_USDC_MINT, amount: 1n, decimals: 6, open: 'create_idempotent', source: solanaTokenAccount(FROM, DEVNET_USDC_MINT), destination: solanaTokenAccount(TO, DEVNET_USDC_MINT) } });
    expect(solanaTokenSend(decodeSolanaMessage(tokenSendMessage({ from: FROM, to: TO, mint: DEVNET_USDC_MINT, amount: 1n, decimals: 6, blockhash: BLOCKHASH, open: [] })), FROM, 'devnet')).toMatchObject({ ok: true, send: { open: 'create' } });
  });
  it('to the mint itself (the frozen-destination test) each key once: it decodes, and the rule refuses it', () => {
    const m = decodeSolanaMessage(tokenSendMessage({ from: FROM, to: DEVNET_USDC_MINT, mint: DEVNET_USDC_MINT, amount: 1n, decimals: 6, blockhash: BLOCKHASH }));
    expect(m.accountKeys).toHaveLength(7);
    expect(solanaTokenSend(m, FROM, 'devnet')).toMatchObject({ ok: false, reason: 'solana_token_bad_recipient' });
  });
});

describe('the token run', () => {
  it('everything as the design assumes: no failure, each check reported', async () => {
    const { lines, fails, transports } = await runProbe();
    expect(fails).toEqual([]);
    const text = lines.join('\n');
    expect(text).toContain('listed USDC 4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU: a classic Token mint with 6 decimals, as the list says');
    expect(text).toContain(`token check, to a fresh address ${FRESH} (a new account): exact (setup fee ${RENT} lamports, opens the account, recipient wallet)`);
    expect(text).toContain('account exists');
    expect(text).toContain('Approve’s re-check (the whole check again): the same');
    expect(text).toContain(`token check, to ${solanaTokenAccount(TO, DEVNET_USDC_MINT)} (--token-to’s USDC account, a token account): lost`);
    for (const label of ['wrong decimals', 'a frozen destination', 'a Token-2022 mint', 'plain Create on an existing account']) expect(text).toMatch(new RegExp(`${label}.*fails as it must`, 'u'));
    expect(text).toContain('a destination handed to another owner: not tried (give --token-handed)');
    // Read-only: nothing but reads and simulations.
    for (const t of transports) expect(new Set(t.methods)).toEqual(new Set(['getMinimumBalanceForRentExemption', 'getMultipleAccounts', 'getGenesisHash', 'simulateTransaction']));
  });
  it('PR 472’s review: a token-account recipient the check doesn’t call lost fails the run', async () => {
    const { fails } = await runProbe({ to: false, recipientWallet: true });
    expect(fails.some((l) => l.includes('a token account): ') && l.includes('expected lost (red)'))).toBe(true);
  });
  it('the list’s decimals differing from the chain’s fails', async () => {
    const { fails } = await runProbe({ decimals: 9 });
    expect(fails.some((l) => l.includes('has 9 decimals on chain, the list says 6'))).toBe(true);
  });
  it('a setup fee other than a provider’s rent minimum fails', async () => {
    const { fails } = await runProbe({ rentMin: RENT + 1 });
    expect(fails.some((l) => l.includes('the setup fee isn’t each provider’s rent minimum'))).toBe(true);
  });
  it('without --token-to: the existing account is not tried, and said so', async () => {
    const { lines, fails } = await runProbe({ to: false });
    expect(fails).toEqual([]);
    expect(lines.join('\n')).toContain('token check to an existing account: not tried (give --token-to');
    // The token-account recipient is still tried, with the USDC mint's own account.
    expect(lines.join('\n')).toContain(`token check, to ${solanaTokenAccount(DEVNET_USDC_MINT, DEVNET_USDC_MINT)} (the USDC mint’s own USDC account, a token account): lost`);
  });
});

describe('its options', () => {
  const base = { rpcs: ['https://a.example', 'https://b.example.net'] as [string, string], origin: 'https://auth.example', log: () => undefined };
  it('--token-to and --token-handed need --token-from; addresses must be addresses and differ', async () => {
    await expect(solanaProviderProbe({ ...base, tokenTo: TO })).rejects.toThrow(CliError);
    await expect(solanaProviderProbe({ ...base, tokenFrom: 'nope' })).rejects.toThrow(/not a Solana address/u);
    await expect(solanaProviderProbe({ ...base, tokenFrom: FROM, tokenTo: FROM })).rejects.toThrow(/must differ/u);
  });
});
