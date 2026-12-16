// The Solana test run's test fixtures: the plain send (built with @solana/web3.js, a dev dependency only), provider
// answers in the shape devnet's providers gave on 2026-12-16 (recordings-real.json), and scripted transports.
import { AnswerTooLarge } from '../../src/evm-preview/parse.ts';
import { decodeSolanaMessage, solanaPlainTransfer, type SolanaPlainTransfer } from '../../src/solana/codec.ts';
import type { PreviewTransport } from '../../src/evm-preview/types.ts';
import type { SolanaAccountRead, SolanaProviderRead, SolanaSimulation, SolanaTestRunRequest } from '../../src/solana-preview/types.ts';
import { PLAIN_LEGACY, RECIPIENT, USER_ADDRESS, messageOf } from '../solana-fixtures.ts';

export const SYSTEM = '11111111111111111111111111111111';
export const FROM = USER_ADDRESS;
export const TO = RECIPIENT.toBase58();
export const MESSAGE = (): Uint8Array => Uint8Array.from(messageOf(PLAIN_LEGACY()));
export const TRANSFER: SolanaPlainTransfer = (() => {
  const r = solanaPlainTransfer(decodeSolanaMessage(MESSAGE()), FROM);
  if (!r.ok) throw new Error('fixture: not a plain send');
  return r.transfer;
})();
export const REQUEST = (): SolanaTestRunRequest => ({ transfer: TRANSFER, messageBytes: MESSAGE() });
/** 0.5 SOL and the 5,000-lamport fee. */
export const AMOUNT = TRANSFER.lamports;
export const FEE = TRANSFER.feeLamports;
export const START = 10_000_000_000n;
export const OTHER_START = 2_000_000_000n;

/** An account as the reader keeps it. */
export const acct = (lamports: bigint, over: Partial<{ owner: string; data: string; executable: boolean }> = {}): SolanaAccountRead => ({ lamports, owner: SYSTEM, data: '', executable: false, ...over });

/** A successful simulation: the user −amount −fee, the recipient +amount (or as given). */
export const okSim = (after: SolanaAccountRead[] = [acct(START - AMOUNT - FEE), acct(OTHER_START + AMOUNT)], pre: bigint[] | null = [START, OTHER_START, 1n], fee: bigint | null = FEE): SolanaSimulation => ({ ok: true, after, pre, fee });

/** One provider's reading. */
export const read = (o: Partial<{ beforeSlot: number; slot: number; before: SolanaAccountRead[]; simulation: SolanaSimulation }> = {}): SolanaProviderRead => ({
  kind: 'read',
  beforeSlot: 1000,
  slot: 1002,
  before: [acct(START), acct(OTHER_START)],
  simulation: okSim(),
  ...o,
});

/** An account as a provider sends it (base64, with the fields devnet's nodes add). */
export const wireAccount = (lamports: number, owner = SYSTEM, data = '', executable = false) => ({ data: [data, 'base64'], executable, lamports, owner, rentEpoch: 18446744073709551615, space: atob(data).length });

export interface Scripted extends PreviewTransport {
  readonly calls: { method: string; params: unknown[]; at: number }[];
}

/**
 * A transport that answers by method: `answers[method]` is a list used in turn (the last one repeats); each entry is a
 * `result`, `{ error }`, `{ http }` (a failed fetch with that status), `{ throws }`, `{ text }` (raw text) or `{ tooLarge }` (the transport's cap).
 */
export type Answer = { result: unknown } | { error: { code: number; message: string } } | { http: number } | { throws: string } | { text: string } | { never: true } | { tooLarge: true };
export function scripted(name: string, answers: Record<string, Answer[]>, clock: () => number = () => 0): Scripted {
  const used: Record<string, number> = {};
  const calls: Scripted['calls'] = [];
  return {
    name,
    calls,
    async send(body, signal) {
      const req = JSON.parse(body) as { id: number; method: string; params: unknown[] };
      calls.push({ method: req.method, params: req.params, at: clock() });
      const list = answers[req.method];
      if (!list || list.length === 0) throw new Error(`no answer for ${req.method}`);
      const i = Math.min(used[req.method] ?? 0, list.length - 1);
      used[req.method] = (used[req.method] ?? 0) + 1;
      const a = list[i] as Answer;
      if ('never' in a) return new Promise<string>((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
      if ('http' in a) throw new Error(`HTTP ${a.http}`);
      if ('throws' in a) throw new Error(a.throws);
      if ('tooLarge' in a) throw new AnswerTooLarge();
      if ('text' in a) return a.text;
      return JSON.stringify({ jsonrpc: '2.0', id: req.id, ...a });
    },
  };
}

export const GENESIS = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
export const accountsAnswer = (slot: number, from = Number(START), to = Number(OTHER_START)): Answer => ({ result: { context: { apiVersion: '4.5.0', slot }, value: [wireAccount(from), wireAccount(to)] } });
export const simAnswer = (slot: number, o: Partial<{ err: unknown; from: number; to: number; pre: number[]; fee: number }> = {}): Answer => ({
  result: {
    context: { apiVersion: '4.5.0', slot },
    value: {
      err: o.err ?? null,
      accounts: o.err ? null : [wireAccount(o.from ?? Number(START - AMOUNT - FEE)), wireAccount(o.to ?? Number(OTHER_START + AMOUNT))],
      fee: o.fee ?? Number(FEE),
      preBalances: o.pre ?? [Number(START), Number(OTHER_START), 1],
      logs: [],
      replacementBlockhash: null,
      returnData: null,
      unitsConsumed: 150,
    },
  },
});
/** A provider that answers everything well: devnet, the accounts at `slot`, the run at `slot + 2`. */
export const goodAnswers = (slot = 1000, o: Parameters<typeof simAnswer>[1] = {}): Record<string, Answer[]> => ({
  getGenesisHash: [{ result: GENESIS }],
  getMultipleAccounts: [accountsAnswer(slot)],
  simulateTransaction: [simAnswer(slot + 2, o)],
});
