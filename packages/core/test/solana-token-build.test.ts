// Solana phase 3c (D1113 point 9): the token-send builder behind hana.solana.tokenSend (solana/token-build.ts). Its
// bytes equal what @solana/web3.js compiles from @solana/spl-token's two instructions, byte for byte; spl-token decodes
// them back to the same send; phase 3a's rule (solanaTransaction) accepts them as exactly that send; what the rule
// refuses comes back as the rule's reason and words; and the three argument errors are the approved ones, verbatim.
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferCheckedInstruction,
  decodeTransferCheckedInstruction,
} from '@solana/spl-token';
import { Keypair, PublicKey, Transaction, TransactionMessage, VersionedTransaction } from '@solana/web3.js';
import { describe, expect, it } from 'vitest';
import {
  SOLANA_MAX_TOKEN_AMOUNT,
  SOLANA_TOKEN_PROGRAM,
  SOLANA_TOKEN_REFUSALS,
  SOLANA_TOKEN_SEND_ERRORS,
  type SolanaTokenSendInput,
  buildSolanaTokenSend,
  decodeSolanaTransaction,
  encodeSolanaTokenSend,
  solanaTransaction,
} from '../src/solana/index.ts';
import { KNOWN_TOKENS } from '../src/known-tokens.ts';
import { BLOCKHASH, USER_ADDRESS } from './solana-fixtures.ts';
import { ASSOCIATED_TOKEN_PROGRAM_ID, EURC, NATIVE_MINT, RECIPIENT, TOKEN_PROGRAM_ID, UNLISTED, USDC, USER, ata } from './solana-token-fixtures.ts';

const input = (o: Partial<SolanaTokenSendInput> = {}): SolanaTokenSendInput => ({
  from: USER_ADDRESS,
  to: RECIPIENT.toBase58(),
  mint: USDC.toBase58(),
  amount: 25_000_000n,
  decimals: 6,
  recentBlockhash: BLOCKHASH,
  ...o,
});

/** What @solana/web3.js compiles from spl-token's open-if-missing and TransferChecked, unsigned. */
function web3Wire(p: SolanaTokenSendInput): Uint8Array {
  const from = new PublicKey(p.from);
  const to = new PublicKey(p.to);
  const mint = new PublicKey(p.mint);
  const destination = ata(mint, to);
  const instructions = [
    createAssociatedTokenAccountIdempotentInstruction(from, destination, to, mint),
    createTransferCheckedInstruction(ata(mint, from), mint, destination, from, p.amount, p.decimals),
  ];
  const message = new TransactionMessage({ payerKey: from, recentBlockhash: p.recentBlockhash, instructions }).compileToLegacyMessage();
  return Uint8Array.from(new VersionedTransaction(message).serialize());
}

const CASES: [string, Partial<SolanaTokenSendInput>][] = [
  ['25 USDC', {}],
  ['1 unit of EURC', { mint: EURC.toBase58(), amount: 1n }],
  ['the largest amount of an unlisted 0-decimal token', { mint: UNLISTED.toBase58(), amount: SOLANA_MAX_TOKEN_AMOUNT, decimals: 0 }],
  ['an unlisted token stating 255 decimals', { mint: UNLISTED.toBase58(), amount: 7n, decimals: 255 }],
  ['another recipient and blockhash', { to: Keypair.fromSeed(new Uint8Array(32).fill(42)).publicKey.toBase58(), recentBlockhash: new PublicKey(new Uint8Array(32).fill(200)).toBase58() }],
];

describe('encodeSolanaTokenSend: the bytes real libraries build', () => {
  it.each(CASES)('%s: byte for byte what web3.js compiles from spl-token’s two instructions', (_, o) => {
    expect(encodeSolanaTokenSend(input(o))).toEqual(web3Wire(input(o)));
  });

  it('equals it for 100 recipients too (keys ordered by first use, whatever their base58 order)', () => {
    for (let i = 0; i < 100; i++) {
      const to = Keypair.fromSeed(Uint8Array.from({ length: 32 }, (_, j) => (i * 13 + j * 5 + 1) & 0xff)).publicKey.toBase58();
      expect(encodeSolanaTokenSend(input({ to }))).toEqual(web3Wire(input({ to })));
    }
  });

  it('spl-token decodes it as the open-if-missing step, then TransferChecked of the amount and decimals', () => {
    const tx = Transaction.from(encodeSolanaTokenSend(input({ amount: 123_456_789n })));
    expect(tx.signatures).toEqual([{ publicKey: USER.publicKey, signature: null }]);
    expect(tx.feePayer?.equals(USER.publicKey)).toBe(true);
    expect(tx.recentBlockhash).toBe(BLOCKHASH);
    const [open, send] = tx.instructions;
    expect(tx.instructions).toHaveLength(2);
    expect(open?.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)).toBe(true);
    expect([...(open?.data ?? [])]).toEqual([1]);
    expect(open?.keys.map((k) => k.pubkey.toBase58())).toEqual(
      [USER.publicKey, ata(USDC, RECIPIENT), RECIPIENT, USDC, new PublicKey('11111111111111111111111111111111'), TOKEN_PROGRAM_ID].map((k) => k.toBase58()),
    );
    const decoded = decodeTransferCheckedInstruction(send!, TOKEN_PROGRAM_ID);
    expect(decoded.data.amount).toBe(123_456_789n);
    expect(decoded.data.decimals).toBe(6);
    expect(decoded.keys.source.pubkey.equals(ata(USDC, USER.publicKey))).toBe(true);
    expect(decoded.keys.mint.pubkey.equals(USDC)).toBe(true);
    expect(decoded.keys.destination.pubkey.equals(ata(USDC, RECIPIENT))).toBe(true);
    expect(decoded.keys.owner.pubkey.equals(USER.publicKey)).toBe(true);
    expect(decoded.keys.owner.isSigner).toBe(true);
  });

  it('is an unsigned legacy transaction: one zeroed signature slot, well under the size limit', () => {
    const wire = encodeSolanaTokenSend(input());
    const t = decodeSolanaTransaction(wire);
    expect(t.signatures).toEqual([new Uint8Array(64)]);
    expect(t.message.version).toBe('legacy');
    expect(t.message.lookupTables).toBe(0);
    expect(wire.length).toBeLessThan(500);
  });
});

describe('buildSolanaTokenSend: round trip through the vault’s rule', () => {
  it.each(CASES)('%s: the rule accepts exactly this send', (_, o) => {
    const p = input(o);
    const built = buildSolanaTokenSend(p, 'devnet');
    const expected = {
      from: USER_ADDRESS,
      to: p.to,
      mint: p.mint,
      source: ata(new PublicKey(p.mint), USER.publicKey).toBase58(),
      destination: ata(new PublicKey(p.mint), new PublicKey(p.to)).toBase58(),
      amount: p.amount,
      decimals: p.decimals,
      open: 'create_idempotent',
      feeLamports: 5000n,
      recentBlockhash: p.recentBlockhash,
      version: 'legacy',
    };
    expect(built).toEqual({ ok: true, transaction: encodeSolanaTokenSend(p), send: expected });
    // The vault's own entry point (phase 1's or phase 3's rule, by the programs called) reads it the same way.
    expect(solanaTransaction(decodeSolanaTransaction(encodeSolanaTokenSend(p)).message, USER_ADDRESS, 'devnet')).toEqual({ ok: true, send: 'token', tokenSend: expected });
  });

  const refusals: [string, Partial<SolanaTokenSendInput>, keyof typeof SOLANA_TOKEN_REFUSALS][] = [
    ['to oneself', { to: USER_ADDRESS }, 'solana_token_send_to_self'],
    ['wrapped SOL', { mint: NATIVE_MINT.toBase58(), decimals: 9 }, 'solana_token_wrapped_sol'],
    ['to the mint itself', { to: USDC.toBase58() }, 'solana_token_bad_recipient'],
    ['to the sender’s own token account', { to: ata(USDC, USER.publicKey).toBase58() }, 'solana_token_bad_recipient'],
    ['to the Token program', { to: SOLANA_TOKEN_PROGRAM }, 'solana_token_bad_recipient'],
    ['a listed mint with other decimals', { decimals: 9 }, 'solana_token_wrong_decimals'],
    ['EURC with other decimals', { mint: EURC.toBase58(), decimals: 2 }, 'solana_token_wrong_decimals'],
  ];
  it.each(refusals)('%s: refused with the rule’s reason and words', (_, o, reason) => {
    expect(buildSolanaTokenSend(input(o), 'devnet')).toEqual({ ok: false, reason, message: SOLANA_TOKEN_REFUSALS[reason] });
  });

  it('checks decimals against the network’s list it is given: off the list, USDC’s stated decimals stand', () => {
    const noSolana = { ...KNOWN_TOKENS, solana: { ...KNOWN_TOKENS.solana, devnet: {} } };
    expect(buildSolanaTokenSend(input({ decimals: 9 }), 'devnet', noSolana)).toMatchObject({ ok: true, send: { decimals: 9 } });
  });
});

describe('the argument errors, in the approved words', () => {
  const shape = 'tokenSend takes { mint, to, amount, decimals, recentBlockhash }';
  const amount = 'amount must be a whole number of units above 0';
  const decimals = 'decimals must be 0 to 255';

  it('are exactly the three approved strings', () => {
    expect(SOLANA_TOKEN_SEND_ERRORS).toEqual({ shape, amount, decimals });
  });

  it.each([
    ['not an object', null],
    ['no mint', input({ mint: undefined as unknown as string })],
    ['a malformed recipient', input({ to: 'not an address' })],
    ['a recipient of 31 bytes', input({ to: new PublicKey(new Uint8Array(32).fill(1)).toBase58().slice(0, -1) })],
    ['a recipient with a leading zero byte spelled twice', input({ to: `1${RECIPIENT.toBase58()}` })],
    ['a blockhash that isn’t base58', input({ recentBlockhash: '0'.repeat(44) })],
    ['a sender that isn’t a string', input({ from: 7 as unknown as string })],
  ])('%s: the shape error', (_, p) => {
    expect(() => encodeSolanaTokenSend(p as SolanaTokenSendInput)).toThrow(new TypeError(shape));
  });

  it.each([0n, -1n, SOLANA_MAX_TOKEN_AMOUNT + 1n, 1 as unknown as bigint, '1' as unknown as bigint])('amount %s: the amount error', (a) => {
    expect(() => encodeSolanaTokenSend(input({ amount: a }))).toThrow(new RangeError(amount));
  });

  it.each([-1, 256, 1.5, Number.NaN, '6' as unknown as number])('decimals %s: the decimals error', (d) => {
    expect(() => encodeSolanaTokenSend(input({ decimals: d }))).toThrow(new RangeError(decimals));
  });
});
