// Solana phase 3a (D1113): the token-send rule (solana/token.ts), the token account address it computes, the devnet
// token list, the signer and the dispatcher that picks phase 1's or phase 3's rule. Every accepted request is built by
// @solana/spl-token and @solana/web3.js (dev only); every refusal has its own case, in the approved words.
import { ed25519 } from '@noble/curves/ed25519';
import {
  AuthorityType,
  createApproveInstruction,
  createBurnInstruction,
  createCloseAccountInstruction,
  createRecoverNestedInstruction,
  createSetAuthorityInstruction,
  createTransferCheckedInstruction,
  createTransferInstruction,
} from '@solana/spl-token';
import { ComputeBudgetProgram, Keypair, PublicKey, Transaction, TransactionInstruction, VersionedTransaction } from '@solana/web3.js';
import { base58 } from '@scure/base';
import { describe, expect, it } from 'vitest';
import { base64Decode, toHex } from '../src/bytes.ts';
import { KNOWN_TOKENS, knownToken } from '../src/known-tokens.ts';
import {
  SOLANA_ATA_PROGRAM,
  SOLANA_NATIVE_MINT,
  SOLANA_REFUSALS,
  SOLANA_TOKEN_2022_PROGRAM,
  SOLANA_TOKEN_PROGRAM,
  SOLANA_TOKEN_REFUSALS,
  SOLANA_TRANSACTION_REFUSALS,
  decodeSolanaMessage,
  decodeSolanaTransaction,
  signSolanaTransfer,
  solanaProgramAddress,
  solanaTokenAccount,
  solanaTokenSend,
  solanaTransaction,
} from '../src/solana/index.ts';
import { advanceNonce, BLOCKHASH, legacyWire, lookupTable, memo, messageOf, transfer, USER_ADDRESS, USER_SEED, v0Wire } from './solana-fixtures.ts';
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  EURC,
  NATIVE_MINT,
  OTHER,
  RECIPIENT,
  SystemProgram,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  TOKEN_SEND_LEGACY,
  UNLISTED,
  USDC,
  USER,
  ata,
  encodeMessage,
  getAssociatedTokenAddressSync,
  partsOf,
  permutations,
  pk,
  tokenSendIxs,
} from './solana-token-fixtures.ts';

const ruleOf = (wire: Uint8Array, me = USER_ADDRESS) => solanaTransaction(decodeSolanaTransaction(wire).message, me, 'devnet');
const reasonOf = (wire: Uint8Array, me = USER_ADDRESS): string => {
  const r = ruleOf(wire, me);
  return r.ok ? `ok:${r.send}` : r.reason;
};
const msgReason = (message: Uint8Array, me = USER_ADDRESS): string => {
  const r = solanaTransaction(decodeSolanaMessage(message), me, 'devnet');
  return r.ok ? `ok:${r.send}` : r.reason;
};

describe('the token account address (ATA derivation) on @noble/hashes and @noble/curves', () => {
  it('equals spl-token’s getAssociatedTokenAddressSync for 300 wallets and both listed mints, bumps below 255 included', () => {
    const bumps = new Set<number>();
    for (let i = 0; i < 300; i++) {
      const wallet = Keypair.fromSeed(Uint8Array.from({ length: 32 }, (_, j) => (i * 31 + j * 7) & 0xff)).publicKey;
      for (const mint of [USDC, EURC, UNLISTED]) {
        expect(solanaTokenAccount(wallet.toBase58(), mint.toBase58())).toBe(getAssociatedTokenAddressSync(mint, wallet).toBase58());
        bumps.add(PublicKey.findProgramAddressSync([wallet.toBuffer(), TOKEN_PROGRAM_ID.toBuffer(), mint.toBuffer()], ASSOCIATED_TOKEN_PROGRAM_ID)[1]);
      }
    }
    expect(bumps.has(255)).toBe(true);
    expect(bumps.has(254)).toBe(true);
    expect(bumps.has(253)).toBe(true);
  });

  it('an off-curve owner (a program-derived address) too, as spl-token computes it with allowOwnerOffCurve', () => {
    const [pda] = PublicKey.findProgramAddressSync([Buffer.from('hana')], SystemProgram.programId);
    expect(PublicKey.isOnCurve(pda.toBytes())).toBe(false);
    expect(solanaTokenAccount(pda.toBase58(), USDC.toBase58())).toBe(getAssociatedTokenAddressSync(USDC, pda, true).toBase58());
  });

  it('solanaProgramAddress equals findProgramAddressSync on other seeds and programs', () => {
    for (let i = 0; i < 50; i++) {
      const seeds = [Buffer.from(`seed-${i}`), Buffer.alloc(i % 33, i)];
      const program = Keypair.fromSeed(new Uint8Array(32).fill(i + 1)).publicKey;
      const [theirs] = PublicKey.findProgramAddressSync(seeds, program);
      expect(base58.encode(solanaProgramAddress(seeds, program.toBytes())!)).toBe(theirs.toBase58());
    }
    expect(() => solanaProgramAddress([new Uint8Array(33)], new Uint8Array(32))).toThrow();
    expect(() => solanaProgramAddress([], new Uint8Array(31))).toThrow();
  });

  it('the program ids are the ones spl-token names', () => {
    expect(SOLANA_TOKEN_PROGRAM).toBe(TOKEN_PROGRAM_ID.toBase58());
    expect(SOLANA_TOKEN_2022_PROGRAM).toBe(TOKEN_2022_PROGRAM_ID.toBase58());
    expect(SOLANA_ATA_PROGRAM).toBe(ASSOCIATED_TOKEN_PROGRAM_ID.toBase58());
    expect(SOLANA_NATIVE_MINT).toBe(NATIVE_MINT.toBase58());
  });
});

describe('the Solana token list (D860 rules, D1113 point 4)', () => {
  it('devnet has exactly Circle’s USDC and EURC, 6 decimals, classic tokens, with Circle’s pages and the date read', () => {
    const devnet = KNOWN_TOKENS.solana.devnet;
    expect(Object.keys(devnet).sort()).toEqual([USDC.toBase58(), EURC.toBase58()].sort());
    expect(devnet[USDC.toBase58()]).toMatchObject({ symbol: 'USDC', decimals: 6, kind: 'token', read: '2026-12-16' });
    expect(devnet[EURC.toBase58()]).toMatchObject({ symbol: 'EURC', decimals: 6, kind: 'token', read: '2026-12-16' });
    expect(devnet[USDC.toBase58()]!.sources).toContain('https://developers.circle.com/stablecoins/usdc-contract-addresses');
    expect(devnet[EURC.toBase58()]!.sources).toContain('https://developers.circle.com/stablecoins/eurc-contract-addresses');
    for (const id of Object.keys(devnet)) expect(base58.encode(base58.decode(id)), id).toBe(id);
    for (const id of Object.keys(devnet)) expect(base58.decode(id)).toHaveLength(32);
  });

  it('mainnet lists USDC only (M3c, not yet checked against Circle’s page); a devnet mint never answers for mainnet (EURC has one address on both)', () => {
    expect(Object.keys(KNOWN_TOKENS.solana.mainnet)).toEqual(['EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v']);
    expect(KNOWN_TOKENS.solana.mainnet.EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v).toMatchObject({ symbol: 'USDC', decimals: 6, kind: 'token', read: '2026-12-17' });
    // Honest about its source: not Circle's address page until a person checks it there (the M3 plan, section 4 step 6).
    expect(KNOWN_TOKENS.solana.mainnet.EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v?.sources).toEqual(['https://www.npmjs.com/package/@sodax/types/v/2.4.0 (and the Sodax hub’s assetInfo; not yet checked against Circle’s page by a person)', 'https://developers.circle.com/gateway/concepts/non-usdc-assets']);
    expect(knownToken({ kind: 'solana', network: 'devnet' }, EURC.toBase58())?.symbol).toBe('EURC');
    expect(knownToken({ kind: 'solana', network: 'mainnet' }, EURC.toBase58())).toBeNull();
    expect(knownToken({ kind: 'solana', network: 'mainnet' }, USDC.toBase58())).toBeNull();
    expect(knownToken({ kind: 'solana', network: 'devnet' }, 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')).toBeNull();
    // Exact: another letter case is another address on Solana.
    expect(knownToken({ kind: 'solana', network: 'devnet' }, USDC.toBase58().toLowerCase())).toBeNull();
    expect(knownToken({ kind: 'solana', network: 'devnet' }, UNLISTED.toBase58())).toBeNull();
    expect(knownToken({ kind: 'solana', network: 'devnet' }, SOLANA_NATIVE_MINT)).toBeNull();
  });
});

describe('solanaTokenSend: the one shape it accepts', () => {
  const expected = (o: { mint?: PublicKey; amount?: bigint; decimals?: number; open?: 'create' | 'create_idempotent'; version?: 'legacy' | 0; to?: PublicKey } = {}) => {
    const mint = o.mint ?? USDC;
    const to = o.to ?? RECIPIENT;
    return {
      ok: true,
      send: 'token',
      tokenSend: {
        from: USER_ADDRESS,
        to: to.toBase58(),
        mint: mint.toBase58(),
        source: ata(mint, USER.publicKey).toBase58(),
        destination: ata(mint, to).toBase58(),
        amount: o.amount ?? 25_000_000n,
        decimals: o.decimals ?? 6,
        open: o.open ?? 'create_idempotent',
        feeLamports: 5000n,
        recentBlockhash: BLOCKHASH,
        version: o.version ?? 'legacy',
      },
    };
  };

  it('legacy, CreateIdempotent then TransferChecked, as spl-token builds it', () => {
    expect(ruleOf(TOKEN_SEND_LEGACY())).toEqual(expected());
  });

  it('v0 with no lookup table', () => {
    expect(ruleOf(v0Wire(tokenSendIxs()))).toEqual(expected({ version: 0 }));
  });

  it('Create with empty data (spl-token’s createAssociatedTokenAccountInstruction) and with data 00', () => {
    expect(ruleOf(TOKEN_SEND_LEGACY({ open: 'create' }))).toEqual(expected({ open: 'create' }));
    expect(ruleOf(TOKEN_SEND_LEGACY({ open: 'create00' }))).toEqual(expected({ open: 'create' }));
  });

  it('EURC, an unlisted mint with any decimals, the largest amount, a program-derived recipient', () => {
    expect(ruleOf(TOKEN_SEND_LEGACY({ mint: EURC }))).toEqual(expected({ mint: EURC }));
    expect(ruleOf(TOKEN_SEND_LEGACY({ mint: UNLISTED, decimals: 9 }))).toEqual(expected({ mint: UNLISTED, decimals: 9 }));
    expect(ruleOf(TOKEN_SEND_LEGACY({ mint: UNLISTED, decimals: 0 }))).toEqual(expected({ mint: UNLISTED, decimals: 0 }));
    expect(ruleOf(TOKEN_SEND_LEGACY({ amount: 18446744073709551615n }))).toEqual(expected({ amount: 18446744073709551615n }));
    const [pda] = PublicKey.findProgramAddressSync([Buffer.from('vault')], new PublicKey(new Uint8Array(32).fill(21)));
    expect(ruleOf(TOKEN_SEND_LEGACY({ to: pda }))).toEqual(expected({ to: pda }));
  });

  it('roles, not positions: the same send with its keys in every order a library could choose (240), legacy and v0', () => {
    const { keys, ixs } = partsOf(TOKEN_SEND_LEGACY());
    const [payer, w1, w2, ...ro] = keys;
    expect(keys).toHaveLength(8);
    expect([payer!.signer, w1!.writable, w2!.writable, ro.every((k) => !k.writable && !k.signer)]).toEqual([true, true, true, true]);
    let n = 0;
    for (const w of permutations([w1!, w2!]))
      for (const r of permutations(ro)) {
        for (const version of ['legacy', 0] as const) {
          const r1 = solanaTransaction(decodeSolanaMessage(encodeMessage([payer!, ...w, ...r], ixs, version)), USER_ADDRESS, 'devnet');
          expect(r1).toEqual(expected({ version }));
        }
        n++;
      }
    expect(n).toBe(240);
    // web3.js's two compilers order the same instructions differently, and both are accepted.
    const legacyKeys = decodeSolanaTransaction(TOKEN_SEND_LEGACY()).message.accountKeys.map((k) => base58.encode(k));
    const v0Keys = decodeSolanaTransaction(v0Wire(tokenSendIxs())).message.accountKeys.map((k) => base58.encode(k));
    expect(new Set(legacyKeys)).toEqual(new Set(v0Keys));
  });
});

describe('solanaTokenSend: every refusal, in the approved words', () => {
  const someone = Keypair.fromSeed(new Uint8Array(32).fill(13)).publicKey;
  const handBuilt = (f: (ixs: TransactionInstruction[]) => TransactionInstruction[], o = {}) => legacyWire(f(tokenSendIxs(o)));

  it.each<[string, () => Uint8Array, string]>([
    // Token-2022 (D1113 point 2), from the bytes alone.
    ['a Token-2022 send (both instructions on Token-2022)', () => TOKEN_SEND_LEGACY({ program: TOKEN_2022_PROGRAM_ID }), 'solana_token_2022'],
    ['a classic transfer whose open step names Token-2022', () => handBuilt(([open, send]) => [new TransactionInstruction({ ...open!, keys: open!.keys.map((k, i) => (i === 5 ? { ...k, pubkey: TOKEN_2022_PROGRAM_ID } : k)) }), send!]), 'solana_token_2022'],
    ['a bare Token-2022 TransferChecked', () => legacyWire([createTransferCheckedInstruction(ata(USDC, USER.publicKey, TOKEN_2022_PROGRAM_ID), USDC, ata(USDC, RECIPIENT, TOKEN_2022_PROGRAM_ID), USER.publicKey, 1n, 6, [], TOKEN_2022_PROGRAM_ID)]), 'solana_token_2022'],
    // Wrapped SOL.
    ['wrapped SOL (the native mint)', () => TOKEN_SEND_LEGACY({ mint: NATIVE_MINT, decimals: 9 }), 'solana_token_wrapped_sol'],
    // No recipient in the bytes.
    ['a bare TransferChecked', () => legacyWire([tokenSendIxs()[1]!]), 'solana_token_no_recipient'],
    ['a plain Transfer (3)', () => legacyWire([createTransferInstruction(ata(USDC, USER.publicKey), ata(USDC, RECIPIENT), USER.publicKey, 1n)]), 'solana_token_no_recipient'],
    ['the open step, then a plain Transfer (3)', () => handBuilt(([open]) => [open!, createTransferInstruction(ata(USDC, USER.publicKey), ata(USDC, RECIPIENT), USER.publicKey, 1n)]), 'solana_token_no_recipient'],
    // Any other Token or ATA instruction, or a layout that isn't the shape.
    ['Approve', () => legacyWire([createApproveInstruction(ata(USDC, USER.publicKey), someone, USER.publicKey, 1n)]), 'solana_not_a_token_send'],
    ['SetAuthority', () => legacyWire([createSetAuthorityInstruction(ata(USDC, USER.publicKey), USER.publicKey, AuthorityType.AccountOwner, someone)]), 'solana_not_a_token_send'],
    ['CloseAccount', () => legacyWire([createCloseAccountInstruction(ata(USDC, USER.publicKey), someone, USER.publicKey)]), 'solana_not_a_token_send'],
    ['Burn', () => legacyWire([createBurnInstruction(ata(USDC, USER.publicKey), USDC, USER.publicKey, 1n)]), 'solana_not_a_token_send'],
    ['the open step alone', () => legacyWire([tokenSendIxs()[0]!]), 'solana_not_a_token_send'],
    ['RecoverNested (02) then a send', () => handBuilt(([open, send]) => [new TransactionInstruction({ ...open!, data: Buffer.from([2]) }), send!]), 'solana_not_a_token_send'],
    ['spl-token’s RecoverNested beside a send', () => handBuilt(([, send]) => [createRecoverNestedInstruction(ata(UNLISTED, ata(USDC, USER.publicKey)), UNLISTED, ata(UNLISTED, USER.publicKey), ata(USDC, USER.publicKey), USDC, USER.publicKey), send!]), 'solana_not_a_token_send'],
    ['the open step with other data (03)', () => handBuilt(([open, send]) => [new TransactionInstruction({ ...open!, data: Buffer.from([3]) }), send!]), 'solana_not_a_token_send'],
    ['the open step with two bytes of data', () => handBuilt(([open, send]) => [new TransactionInstruction({ ...open!, data: Buffer.from([1, 0]) }), send!]), 'solana_not_a_token_send'],
    ['the two instructions the other way round', () => handBuilt(([open, send]) => [send!, open!]), 'solana_not_a_token_send'],
    ['two sends after the open step', () => handBuilt(([open, send]) => [open!, send!, send!]), 'solana_not_a_token_send'],
    ['a multisig authority (a seventh account on TransferChecked)', () => handBuilt(([open]) => [open!, createTransferCheckedInstruction(ata(USDC, USER.publicKey), USDC, ata(USDC, RECIPIENT), someone, 1n, 6, [USER.publicKey])]), 'solana_not_a_token_send'],
    ['a seventh account on the open step', () => handBuilt(([open, send]) => [new TransactionInstruction({ ...open!, keys: [...open!.keys, { pubkey: someone, isSigner: false, isWritable: false }] }), send!]), 'solana_not_a_token_send'],
    ['TransferChecked with an extra data byte', () => handBuilt(([open, send]) => [open!, new TransactionInstruction({ ...send!, data: Buffer.concat([send!.data, Buffer.from([0])]) })]), 'solana_not_a_token_send'],
    ['the mint differing between the two instructions', () => handBuilt(([open, send]) => [open!, new TransactionInstruction({ ...send!, keys: send!.keys.map((k, i) => (i === 1 ? { ...k, pubkey: EURC } : k)) })]), 'solana_not_a_token_send'],
    ['the open step opening one account and the send paying another', () => handBuilt(([open, send]) => [open!, new TransactionInstruction({ ...send!, keys: send!.keys.map((k, i) => (i === 2 ? { ...k, pubkey: ata(USDC, someone) } : k)) })]), 'solana_not_a_token_send'],
    ['the open step’s System Program account replaced', () => handBuilt(([open, send]) => [new TransactionInstruction({ ...open!, keys: open!.keys.map((k, i) => (i === 4 ? { ...k, pubkey: someone } : k)) }), send!]), 'solana_not_a_token_send'],
    ['the open step naming another token program than the send’s', () => handBuilt(([open, send]) => [new TransactionInstruction({ ...open!, keys: open!.keys.map((k, i) => (i === 5 ? { ...k, pubkey: someone } : k)) }), send!]), 'solana_not_a_token_send'],
    ['a payer that is another key and doesn’t sign (writable, not the fee payer)', () => handBuilt(([open, send]) => [new TransactionInstruction({ ...open!, keys: open!.keys.map((k, i) => (i === 0 ? { pubkey: someone, isSigner: false, isWritable: true } : k)) }), send!]), 'solana_not_a_token_send'],
    ['a payer that isn’t the fee payer (but signs)', () => handBuilt(([open, send]) => [new TransactionInstruction({ ...open!, keys: open!.keys.map((k, i) => (i === 0 ? { ...k, pubkey: someone } : k)) }), send!]), 'solana_other_signers'],
    ['a durable nonce first', () => handBuilt((ixs) => [advanceNonce(someone), ...ixs]), 'solana_not_a_token_send'],
    ['a SOL transfer beside it', () => handBuilt((ixs) => [...ixs, transfer(1)]), 'solana_not_a_token_send'],
    // Phase 1's refusals stay.
    ['a compute-budget step first', () => handBuilt((ixs) => [ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1 }), ...ixs]), 'solana_other_program'],
    ['a memo beside it', () => handBuilt((ixs) => [...ixs, memo('hi')]), 'solana_other_program'],
    ['a lookup table', () => v0Wire(tokenSendIxs(), [lookupTable([RECIPIENT])]), 'solana_lookup_tables'],
    ['another fee payer', () => legacyWire(tokenSendIxs(), OTHER.publicKey), 'solana_other_fee_payer'],
    ['the authority another signer', () => handBuilt(([open]) => [open!, createTransferCheckedInstruction(ata(USDC, OTHER.publicKey), USDC, ata(USDC, RECIPIENT), OTHER.publicKey, 1n, 6)]), 'solana_other_signers'],
    // The source.
    ['someone else’s token account as the source (the user the authority)', () => handBuilt(([open]) => [open!, createTransferCheckedInstruction(ata(USDC, someone), USDC, ata(USDC, RECIPIENT), USER.publicKey, 1n, 6)]), 'solana_token_other_source'],
    ['a source that isn’t the user’s token account for the mint (another of theirs)', () => handBuilt(([open]) => [open!, createTransferCheckedInstruction(someone, USDC, ata(USDC, RECIPIENT), USER.publicKey, 1n, 6)]), 'solana_token_other_source'],
    ['an authority that isn’t the user (not signing)', () => handBuilt(([open, send]) => [open!, new TransactionInstruction({ ...send!, keys: send!.keys.map((k, i) => (i === 3 ? { pubkey: someone, isSigner: false, isWritable: false } : k)) })]), 'solana_token_other_source'],
    // The destination.
    ['the open step and the send naming another wallet’s token account', () => legacyWire([...(() => {
      const [open, send] = tokenSendIxs();
      const wrong = ata(USDC, someone);
      return [new TransactionInstruction({ ...open!, keys: open!.keys.map((k, i) => (i === 1 ? { ...k, pubkey: wrong } : k)) }), new TransactionInstruction({ ...send!, keys: send!.keys.map((k, i) => (i === 2 ? { ...k, pubkey: wrong } : k)) })];
    })()]), 'solana_token_wrong_account'],
    ['the recipient’s token account for another mint', () => legacyWire([...(() => {
      const [open, send] = tokenSendIxs();
      const wrong = ata(EURC, RECIPIENT);
      return [new TransactionInstruction({ ...open!, keys: open!.keys.map((k, i) => (i === 1 ? { ...k, pubkey: wrong } : k)) }), new TransactionInstruction({ ...send!, keys: send!.keys.map((k, i) => (i === 2 ? { ...k, pubkey: wrong } : k)) })];
    })()]), 'solana_token_wrong_account'],
    // The recipient.
    ['the recipient is the mint', () => TOKEN_SEND_LEGACY({ to: USDC }), 'solana_token_bad_recipient'],
    ['the recipient is the Token program', () => TOKEN_SEND_LEGACY({ to: TOKEN_PROGRAM_ID }), 'solana_token_bad_recipient'],
    ['the recipient is the ATA program', () => TOKEN_SEND_LEGACY({ to: ASSOCIATED_TOKEN_PROGRAM_ID }), 'solana_token_bad_recipient'],
    ['the recipient is the System Program', () => TOKEN_SEND_LEGACY({ to: SystemProgram.programId }), 'solana_token_bad_recipient'],
    ['the recipient is the user’s own token account', () => TOKEN_SEND_LEGACY({ to: ata(USDC, USER.publicKey) }), 'solana_token_bad_recipient'],
    // The amount, the decimals, oneself.
    ['a listed mint with other decimals (USDC with 9)', () => TOKEN_SEND_LEGACY({ decimals: 9 }), 'solana_token_wrong_decimals'],
    ['EURC with 0 decimals', () => TOKEN_SEND_LEGACY({ mint: EURC, decimals: 0 }), 'solana_token_wrong_decimals'],
    ['a send to the user’s own address', () => TOKEN_SEND_LEGACY({ to: USER.publicKey }), 'solana_token_send_to_self'],
    ['0 units', () => TOKEN_SEND_LEGACY({ amount: 0n }), 'solana_token_zero_amount'],
  ])('refuses %s', (_, build, reason) => {
    const r = ruleOf(build());
    expect(r.ok ? `ok:${r.send}` : r.reason).toBe(reason);
    if (!r.ok) expect(r.message).toBe(SOLANA_TRANSACTION_REFUSALS[r.reason]);
  });

  it('refuses an unused key, a writable mint or recipient, and a read-only token account (our own encoder)', () => {
    const { keys, ixs } = partsOf(TOKEN_SEND_LEGACY());
    const extra = { key: pk(someone), signer: false, writable: false };
    expect(msgReason(encodeMessage([...keys, extra], ixs))).toBe('solana_not_a_token_send');
    expect(msgReason(encodeMessage([keys[0]!, keys[1]!, keys[2]!, { ...extra, writable: true }, ...keys.slice(3)], ixs))).toBe('solana_not_a_token_send');
    const mintAt = keys.findIndex((k) => base58.encode(k.key) === USDC.toBase58());
    const recipientAt = keys.findIndex((k) => base58.encode(k.key) === RECIPIENT.toBase58());
    for (const at of [mintAt, recipientAt]) {
      const moved = [keys[0]!, keys[1]!, keys[2]!, { ...keys[at]!, writable: true }, ...keys.slice(3).filter((_, i) => i + 3 !== at)];
      expect(msgReason(encodeMessage(moved, ixs))).toBe('solana_not_a_token_send');
    }
    // The destination read-only: the two token accounts must be the writable ones.
    const dstAt = keys.findIndex((k) => base58.encode(k.key) === ata(USDC, RECIPIENT).toBase58());
    const other = dstAt === 1 ? 2 : 1;
    expect(msgReason(encodeMessage([keys[0]!, keys[other]!, ...keys.slice(3), { ...keys[dstAt]!, writable: false }], ixs))).toBe('solana_not_a_token_send');
    // The same counts (2 writable, 5 read-only), the roles swapped: the mint or the recipient writable in a token
    // account's place. Only the role check catches these.
    for (const at of [mintAt, recipientAt]) {
      const swapped = [keys[0]!, keys[other]!, { ...keys[at]!, writable: true }, ...keys.slice(3).filter((_, i) => i + 3 !== at), { ...keys[dstAt]!, writable: false }];
      expect(decodeSolanaMessage(encodeMessage(swapped, ixs)).header.numReadonlyUnsigned).toBe(5);
      expect(msgReason(encodeMessage(swapped, ixs))).toBe('solana_not_a_token_send');
    }
    const srcAt = other;
    const swappedSource = [keys[0]!, keys[dstAt]!, { ...keys[mintAt]!, writable: true }, ...keys.slice(3).filter((_, i) => i + 3 !== mintAt), { ...keys[srcAt]!, writable: false }];
    expect(msgReason(encodeMessage(swappedSource, ixs))).toBe('solana_not_a_token_send');
    // A read-only fee payer is refused by the decoder already; a second, read-only signer by phase 1's rule.
    expect(msgReason(encodeMessage([keys[0]!, { key: pk(someone), signer: true, writable: false }, ...keys.slice(1)], ixs))).toBe('solana_other_signers');
  });

  it('a send from the user is refused for anyone else', () => {
    expect(reasonOf(TOKEN_SEND_LEGACY(), OTHER.publicKey.toBase58())).toBe('solana_other_fee_payer');
  });

  it('the approved words, exactly (D1113 point 10), and phase 1’s two reworded refusals', () => {
    expect(SOLANA_TOKEN_REFUSALS).toEqual({
      solana_token_2022: 'Journear doesn’t sign Token-2022 sends yet',
      solana_token_wrapped_sol: 'Journear doesn’t send wrapped SOL yet',
      solana_token_no_recipient: 'This token send doesn’t name who receives it',
      solana_not_a_token_send: 'Journear signs only a plain token send on Solana for now',
      solana_token_other_source: 'Journear sends tokens only from your own token account',
      solana_token_wrong_account: 'The receiving account isn’t the recipient’s own',
      solana_token_bad_recipient: 'This recipient isn’t a wallet address',
      solana_token_wrong_decimals: 'This token send states the wrong decimals',
      solana_token_send_to_self: 'This Solana transaction sends tokens to your own address',
      solana_token_zero_amount: 'This Solana transaction sends no tokens',
      solana_token_check_off: 'Token sends aren’t on in this Journear Passport environment',
      // M3c, approved by the Tech Lead 2026-12-17 (D1172).
      solana_other_network: 'This token is on another Solana network',
    });
    expect(SOLANA_REFUSALS.solana_not_one_instruction).toBe('Journear signs only a plain SOL or token send on Solana for now');
    expect(SOLANA_REFUSALS.solana_other_program).toBe('Journear signs only a plain SOL or token send on Solana for now: this calls another program');
  });
});

describe('solanaTransaction: which rule reads a message', () => {
  it('a plain SOL send is phase 1’s, unchanged; a message calling a token program is phase 3’s', () => {
    expect(reasonOf(legacyWire([transfer(500_000_000)]))).toBe('ok:sol');
    expect(reasonOf(TOKEN_SEND_LEGACY())).toBe('ok:token');
    // Phase 1's refusals of a message with no token program stay as they were.
    expect(reasonOf(legacyWire([transfer(1), memo('hi')]))).toBe('solana_not_one_instruction');
    expect(reasonOf(legacyWire([memo('hi')]))).toBe('solana_other_program');
  });

  it('solanaTokenSend never accepts a plain SOL send, and phase 1’s rule never accepts a token send', () => {
    expect(solanaTokenSend(decodeSolanaTransaction(legacyWire([transfer(1)])).message, USER_ADDRESS, 'devnet')).toMatchObject({ ok: false, reason: 'solana_not_a_token_send' });
  });
});

describe('signSolanaTransfer signs a token send only as the rule accepts it, on the key’s own address', () => {
  it.each([
    ['legacy', () => TOKEN_SEND_LEGACY()],
    ['v0', () => v0Wire(tokenSendIxs())],
  ])('%s: @solana/web3.js verifies it, and signs the same bytes', (kind, build) => {
    const wire = build();
    const signed = signSolanaTransfer(USER_SEED, decodeSolanaTransaction(wire).messageBytes, 'devnet');
    const bytes = base64Decode(signed.signedTransaction);
    const theirs =
      kind === 'legacy'
        ? (() => {
            const t = Transaction.from(Buffer.from(wire));
            t.sign(USER);
            expect(Transaction.from(Buffer.from(bytes)).verifySignatures()).toBe(true);
            return Uint8Array.from(t.serialize());
          })()
        : (() => {
            const t = VersionedTransaction.deserialize(wire);
            t.sign([USER]);
            return t.serialize();
          })();
    expect(toHex(bytes)).toBe(toHex(theirs));
    expect(ed25519.verify(bytes.subarray(1, 65), messageOf(wire), USER.publicKey.toBytes())).toBe(true);
  });

  it('a pinned signature (the legacy 25 USDC send)', () => {
    const signed = signSolanaTransfer(USER_SEED, messageOf(TOKEN_SEND_LEGACY()), 'devnet');
    expect(signed.signature).toBe(PINNED_SIGNATURE);
  });

  it('refuses every shape the rule refuses, and the user’s send under another key', () => {
    for (const [wire, reason] of [
      [TOKEN_SEND_LEGACY({ program: TOKEN_2022_PROGRAM_ID }), 'solana_token_2022'],
      [legacyWire([tokenSendIxs()[1]!]), 'solana_token_no_recipient'],
      [TOKEN_SEND_LEGACY({ to: USDC }), 'solana_token_bad_recipient'],
      [TOKEN_SEND_LEGACY({ decimals: 9 }), 'solana_token_wrong_decimals'],
      [TOKEN_SEND_LEGACY({ amount: 0n }), 'solana_token_zero_amount'],
      [TOKEN_SEND_LEGACY({ mint: NATIVE_MINT, decimals: 9 }), 'solana_token_wrapped_sol'],
      [TOKEN_SEND_LEGACY({ to: USER.publicKey }), 'solana_token_send_to_self'],
    ] as const) {
      expect(() => signSolanaTransfer(USER_SEED, messageOf(wire), 'devnet'), reason).toThrow(SOLANA_TRANSACTION_REFUSALS[reason]);
    }
    expect(() => signSolanaTransfer(OTHER.secretKey.slice(0, 32), messageOf(TOKEN_SEND_LEGACY()), 'devnet')).toThrow(SOLANA_REFUSALS.solana_other_fee_payer);
  });

  it('a fresh random key signs only its own token sends', () => {
    const k = Keypair.generate();
    const wire = legacyWire(tokenSendIxs({ from: k.publicKey }), k.publicKey);
    const signed = signSolanaTransfer(k.secretKey.slice(0, 32), messageOf(wire), 'devnet');
    expect(Transaction.from(Buffer.from(base64Decode(signed.signedTransaction))).verifySignatures()).toBe(true);
    expect(() => signSolanaTransfer(USER_SEED, messageOf(wire), 'devnet')).toThrow(SOLANA_REFUSALS.solana_other_fee_payer);
  });
});

/** Ed25519 is deterministic: USER_SEED over TOKEN_SEND_LEGACY()'s message. */
const PINNED_SIGNATURE = '4aiothoDfa4PVye5VPQCHswAWtaeZWb8bHeghD6eUANNLDxtxMy3MNfGaujRofcxAda7hcESAXQMpCq2pPWGecUf';
