// The provider probe's token run (Solana phase 3b, D1113): with --token-from, after the plain send's checks, a person
// checks on devnet that both providers give the token-send check what it needs, and that the programs behave as the
// design assumed (each was "from memory" until this runs). Read-only, simulation only: no key, nothing signed, nothing
// sent; the only addresses sent are --token-from, --token-to, --token-handed, a fresh random one, and public mints.
//
//   1. a send to a fresh address (a new token account): through the window's own engine (core solana-preview
//      tokenCheck), it must be exact, open the account, and charge a setup fee equal to the lamport to each provider's
//      own getMinimumBalanceForRentExemption(165); the time from the first call to the result is printed;
//   2. with --token-to (a wallet that already has a USDC account): exact, no setup fee; and Approve's re-check (the
//      whole check again) the same; plain `Create` (data empty), which fails when the account exists, must fail;
//   3. a recipient that is itself a token account (--token-to's USDC account, else the USDC mint's own): lost (red);
//   4. the programs, each simulated raw on each provider (our own rule refuses all of these before any window), must
//      fail: wrong decimals; a frozen destination (the USDC mint's own token account, frozen on devnet); a Token-2022
//      mint (devnet PYUSD) through the classic program; with --token-handed (a wallet whose USDC account's stored owner
//      was changed by SetAuthority), CreateIdempotent on it.
//
// --token-from must hold some devnet USDC (Circle's faucet) and a little devnet SOL (the fee payer must exist).
import { randomBytes } from 'node:crypto';
import { KNOWN_TOKENS, decodeSolanaMessage, parseSolanaAddress, solanaAddress, solanaTokenAccount, solanaTokenSend, type SolanaTokenSend } from '@hana-id/core';
import { type PreviewTransport, type SolanaTokenCheck, parseAccounts, parseMint, solanaTestRunSource } from '@hana-id/core/solana-preview';
import { CliError } from './cli.ts';

/** Devnet USDC (Circle's USDC addresses page, row "Solana Devnet"), 6 decimals: core's list has it (a test pins that). */
export const DEVNET_USDC_MINT = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';
export const PROBE_TOKEN_DECIMALS = 6;
/** Devnet PYUSD (Paxos), a Token-2022 mint: sent through the classic program, the send must fail. */
export const DEVNET_PYUSD_MINT = 'CXk2AMBfi3TwaEL2468s6zP8xq9NxTXjp9gjMgzeUynM';
/** The probe's amount: one unit (0.000001 USDC). */
export const PROBE_TOKEN_UNITS = 1n;

const SYSTEM = '11111111111111111111111111111111';
const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const ATA = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';

const key = (a: string): Uint8Array => {
  try {
    return parseSolanaAddress(a);
  } catch {
    throw new CliError(`${a} is not a Solana address`);
  }
};

/**
 * The legacy message of a token send in the one shape (D1113 point 1): open the recipient's token account (`open`:
 * its data, [1] CreateIdempotent or [] Create), then TransferChecked of `amount` at `decimals`. Keys: the user, the
 * two token accounts (writable), then the recipient, the mint and the three programs (read-only). `tokenProgram` is
 * the classic one unless a test of the programs asks otherwise; the token accounts are always the classic program's.
 */
export function tokenSendMessage(o: { from: string; to: string; mint: string; amount: bigint; decimals: number; blockhash: string; open?: number[]; tokenProgram?: string }): Uint8Array {
  const source = solanaTokenAccount(o.from, o.mint);
  const dest = solanaTokenAccount(o.to, o.mint);
  if (source === null || dest === null) throw new Error('no token account address');
  // Each address once (a raw test of the programs may send to the mint itself: then the recipient and the mint are one key).
  const writable = [o.from, source, dest];
  const readonly = [...new Set([o.to, o.mint, SYSTEM, o.tokenProgram ?? TOKEN, ATA])];
  const keys = [...writable, ...readonly];
  const at = (a: string) => keys.indexOf(a);
  const amount = new Uint8Array(8);
  new DataView(amount.buffer).setBigUint64(0, o.amount, true);
  const open = o.open ?? [1];
  const tokenProgram = at(o.tokenProgram ?? TOKEN);
  return Uint8Array.from([
    1, 0, readonly.length,
    keys.length, ...keys.flatMap((k) => [...key(k)]),
    ...key(o.blockhash),
    2,
    at(ATA), 6, 0, at(dest), at(o.to), at(o.mint), at(SYSTEM), tokenProgram, open.length, ...open,
    tokenProgram, 4, at(source), at(o.mint), at(dest), 0, 10, 12, ...amount, o.decimals,
  ]);
}

export interface TokenProbeContext {
  readonly transports: readonly [PreviewTransport, PreviewTransport];
  readonly ask: (t: PreviewTransport, method: string, params: unknown[]) => Promise<unknown>;
  readonly log: (line: string) => void;
  readonly fail: (line: string) => void;
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
  readonly spacing: number;
  readonly signal: () => AbortSignal;
  readonly blockhash: string;
  readonly from: string;
  readonly to?: string;
  readonly handed?: string;
  /** Tests only: the fresh recipient (else 32 random bytes). */
  readonly fresh?: string;
}

const describeCheck = (c: SolanaTokenCheck): string => (c.kind === 'exact' ? `exact (setup fee ${c.setupFee} lamports, ${c.opened ? 'opens the account' : 'account exists'}, recipient ${c.recipient})` : c.kind === 'unavailable' ? `unavailable (${c.why})` : c.kind === 'would_fail' ? `would fail${c.err ? ` (${c.err})` : ''}` : c.kind);

/** The token run; reports through `log` and `fail`. */
export async function solanaTokenProbe(o: TokenProbeContext): Promise<void> {
  const mint = DEVNET_USDC_MINT;
  const fresh = o.fresh ?? solanaAddress(randomBytes(32));
  const source = solanaTestRunSource({ endpoints: o.transports as [PreviewTransport, PreviewTransport], spacingMs: o.spacing, now: o.now, sleep: (ms) => o.sleep(ms), network: 'devnet' });
  const sendOf = (bytes: Uint8Array): SolanaTokenSend => {
    const r = solanaTokenSend(decodeSolanaMessage(bytes), o.from, 'devnet');
    if (!r.ok) throw new Error(`the probe's own token send is refused: ${r.reason}`);
    return r.send;
  };
  const check = async (to: string, label: string, want: (c: SolanaTokenCheck, rents: (bigint | null)[]) => string | null, rents: (bigint | null)[]) => {
    const messageBytes = tokenSendMessage({ from: o.from, to, mint, amount: PROBE_TOKEN_UNITS, decimals: PROBE_TOKEN_DECIMALS, blockhash: o.blockhash });
    const req = { send: sendOf(messageBytes), messageBytes };
    const started = o.now();
    const c = await source.tokenCheck(req, o.signal());
    const ms = o.now() - started;
    const problem = want(c, rents);
    if (problem === null) o.log(`token check, ${label}: ${describeCheck(c)} (${ms} ms from the first call to the result)`);
    else o.fail(`token check, ${label}: ${describeCheck(c)}: ${problem} (${ms} ms)`);
    return req;
  };

  o.log(`the token run: ${PROBE_TOKEN_UNITS} unit of devnet USDC (${mint}) from ${o.from}`);
  // Journear's devnet list against the chain (a cross-check only; the issuer's page is the source, D860): each mint a
  // classic Token program mint, initialized, with the list's decimals, on both providers.
  const listed = Object.entries(KNOWN_TOKENS.solana.devnet);
  if (!listed.some(([id]) => id === mint)) o.fail(`devnet USDC ${mint} is not on Journear's devnet list`);
  for (const t of o.transports) {
    try {
      const ids = listed.map(([id]) => id);
      const { accounts } = parseAccounts(await o.ask(t, 'getMultipleAccounts', [ids, { commitment: 'confirmed', encoding: 'base64' }]), ids.length);
      listed.forEach(([id, entry], i) => {
        const a = accounts[i];
        if (a === null || a === undefined || a.owner !== TOKEN || a.executable) return o.fail(`${t.name}: listed ${entry.symbol} ${id} is not a classic Token program account`);
        const m = parseMint(Uint8Array.from(Buffer.from(a.data, 'base64')));
        if (!m.initialized || m.decimals !== entry.decimals) return o.fail(`${t.name}: listed ${entry.symbol} ${id} has ${m.decimals} decimals on chain, the list says ${entry.decimals}`);
        o.log(`${t.name}: listed ${entry.symbol} ${id}: a classic Token mint with ${m.decimals} decimals, as the list says`);
      });
    } catch (e) {
      o.fail(`${t.name}: reading the listed mints failed (${(e as Error).message})`);
    }
  }
  // Each provider's own rent minimum for a token account: the setup fee the check computes must equal it.
  const rents: (bigint | null)[] = [];
  for (const t of o.transports) {
    try {
      const r = await o.ask(t, 'getMinimumBalanceForRentExemption', [165, { commitment: 'confirmed' }]);
      rents.push(typeof r === 'number' && Number.isSafeInteger(r) ? BigInt(r) : null);
      o.log(`${t.name}: a token account’s rent minimum is ${String(r)} lamports`);
    } catch (e) {
      rents.push(null);
      o.fail(`${t.name}: getMinimumBalanceForRentExemption failed (${(e as Error).message})`);
    }
  }

  await check(
    fresh,
    `to a fresh address ${fresh} (a new account)`,
    (c, r) => {
      if (c.kind !== 'exact') return 'expected exact';
      if (!c.opened) return 'expected it to open the account';
      if (r.some((x) => x !== c.setupFee)) return `the setup fee isn’t each provider’s rent minimum (${r.map(String).join(', ')})`;
      return null;
    },
    rents,
  );

  if (o.to !== undefined) {
    const req = await check(o.to, `to ${o.to} (an existing account)`, (c) => (c.kind !== 'exact' ? 'expected exact' : c.setupFee !== 0n || c.opened ? 'expected no setup fee' : null), rents);
    const again = await source.tokenCheck(req, o.signal());
    if (again.kind === 'exact' && again.setupFee === 0n) o.log('token check, Approve’s re-check (the whole check again): the same');
    else o.fail(`token check, Approve’s re-check: ${describeCheck(again)}`);
  } else o.log('token check to an existing account: not tried (give --token-to, a wallet that already has a devnet USDC account)');

  // A recipient that is itself a token account (PR 472's review): the bytes rule passes it (it is off the curve, not in
  // the request), a real node lists its own preTokenBalances entry, and the check must say lost (red, Approve off),
  // not "couldn't check". --token-to's USDC account when given (step 2 showed it exists), else the USDC mint's own.
  const tokenAccountTo = solanaTokenAccount(o.to ?? mint, mint);
  if (tokenAccountTo === null) o.fail('the token-account recipient has no token account address');
  else await check(tokenAccountTo, `to ${tokenAccountTo} (${o.to !== undefined ? '--token-to’s' : 'the USDC mint’s own'} USDC account, a token account)`, (c) => (c.kind === 'lost' ? null : 'expected lost (red)'), rents);

  // The programs, raw (our rule refuses each of these before any window): each must fail on both providers.
  const raw = async (label: string, bytes: Uint8Array) => {
    const wire = Buffer.from(Uint8Array.from([1, ...new Uint8Array(64), ...bytes])).toString('base64');
    for (const t of o.transports) {
      try {
        const r = (await o.ask(t, 'simulateTransaction', [wire, { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: false, commitment: 'confirmed' }])) as { value?: { err?: unknown } };
        const err = r.value?.err;
        if (err !== null && err !== undefined) o.log(`${t.name}, ${label}: fails as it must (${JSON.stringify(err)})`);
        else o.fail(`${t.name}, ${label}: the simulation succeeded; the design assumed it fails`);
      } catch (e) {
        o.fail(`${t.name}, ${label}: simulateTransaction failed (${(e as Error).message})`);
      }
    }
  };
  const base = { from: o.from, mint, amount: PROBE_TOKEN_UNITS, decimals: PROBE_TOKEN_DECIMALS, blockhash: o.blockhash };
  await raw('wrong decimals (5 for USDC)', tokenSendMessage({ ...base, to: fresh, decimals: 5 }));
  await raw('a frozen destination (the USDC mint’s own token account)', tokenSendMessage({ ...base, to: mint }));
  await raw('a Token-2022 mint (devnet PYUSD) through the classic program', tokenSendMessage({ ...base, to: fresh, mint: DEVNET_PYUSD_MINT }));
  if (o.to !== undefined) await raw('plain Create on an existing account', tokenSendMessage({ ...base, to: o.to, open: [] }));
  if (o.handed !== undefined) await raw('CreateIdempotent on an account handed to another owner', tokenSendMessage({ ...base, to: o.handed }));
  else o.log('a destination handed to another owner: not tried (give --token-handed)');
}
