// Solana test helpers: the real hana.solana (HanaSolana from @hana-id/web) over a scripted vault that decides as the
// vault does (core's rule, then the token-send check, then core's signer), a client stand-in with addresses, login and
// accountsChanged, and transactions built with @solana/web3.js and @solana/spl-token, Sodax's among them as its
// SolanaSpokeService builds them (@sodax/sdk 2.4.0).
import { createHash } from 'node:crypto';
import {
  SOLANA_TOKEN_REFUSALS,
  base64Decode,
  decodeSolanaTransaction,
  signSolanaMessage,
  signSolanaTransfer,
  solanaTransaction,
  TEST_APP_NETWORK_RULE,
} from '@hana-id/core';
import { HanaError, HanaSolana, type HanaAddresses } from '@hana-id/web';
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction, getAssociatedTokenAddressSync, NATIVE_MINT } from '@solana/spl-token';
import {
  AddressLookupTableAccount,
  ComputeBudgetProgram,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js';
import { vi } from 'vitest';
import type { SodaxSolanaHana } from '../src/solana.ts';
import { EVM, STELLAR } from './helpers.ts';

export const SEED = new Uint8Array(32).fill(7);
export const KEY = Keypair.fromSeed(SEED);
export const SOLANA = KEY.publicKey.toBase58();
export const OTHER_SEED = new Uint8Array(32).fill(9);
export const OTHER = Keypair.fromSeed(OTHER_SEED).publicKey;
export const OTHER_SOLANA = OTHER.toBase58();
export const RECIPIENT = Keypair.fromSeed(new Uint8Array(32).fill(3)).publicKey;
export const BLOCKHASH = new PublicKey(new Uint8Array(32).fill(5)).toBase58();
/** USDC on devnet (Circle's), 6 decimals: a mint Journear lists. */
export const USDC_DEVNET = new PublicKey('4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU');

export const SIGNED_IN: HanaAddresses = { stellar: STELLAR, evm: EVM, solana: SOLANA };
export const SIGNED_IN_OTHER: HanaAddresses = { stellar: STELLAR, evm: EVM, solana: OTHER_SOLANA };
/** Signed in where Solana is off: no `solana` address. */
export const SOLANA_OFF: HanaAddresses = { stellar: STELLAR, evm: EVM };

// ---- the vault ----

export interface VaultCall {
  method: string;
  params: Record<string, unknown>;
}

/** The vault's Solana requests, decided as the vault decides them (vault/signing.ts), signed with SEED's key. */
export class FakeSolanaVault {
  readonly calls: VaultCall[] = [];
  /** The env's token-send check (rules.solanaTokenSends). */
  tokenSends = true;
  /** Set to make the user reject in the window. */
  reject = false;
  /** Whether this app may sign on mainnet (the staff demo, everything on); otherwise 4100 mainnet_not_allowed, as the vault. */
  mainnetAllowed = false;
  /** The seed of the session's key (another user's after a switch). */
  seed: Uint8Array = SEED;
  /** While set, a signing request waits for it (the window is open). */
  gate: Promise<void> | null = null;

  request = async (method: string, params?: unknown): Promise<unknown> => {
    this.calls.push({ method, params: params as Record<string, unknown> });
    if (this.gate) await this.gate;
    const me = Keypair.fromSeed(this.seed).publicKey.toBase58();
    if (method === 'solana_signTransaction') {
      const { network, transaction } = params as { network: 'devnet' | 'mainnet'; transaction: string };
      if (network === 'mainnet' && !this.mainnetAllowed) throw new HanaError(4100, TEST_APP_NETWORK_RULE, { reason: 'mainnet_not_allowed', chain: 'solana', network: 'mainnet' });
      let message;
      try {
        message = decodeSolanaTransaction(base64Decode(transaction));
      } catch (e) {
        throw new HanaError(-32602, e instanceof Error ? e.message : 'malformed');
      }
      const checked = solanaTransaction(message.message, me, network);
      if (!checked.ok) throw new HanaError(4100, checked.message, { reason: checked.reason, chain: 'solana' });
      if (checked.send === 'token' && !this.tokenSends) throw new HanaError(4100, SOLANA_TOKEN_REFUSALS.solana_token_check_off, { reason: 'solana_token_check_off', chain: 'solana' });
      if (this.reject) throw new HanaError(4001, 'User rejected');
      return signSolanaTransfer(this.seed, message.messageBytes, network);
    }
    if (method === 'solana_signMessage') {
      if (this.reject) throw new HanaError(4001, 'User rejected');
      return signSolanaMessage(this.seed, base64Decode((params as { message: string }).message));
    }
    throw new HanaError(4200, `No handler for ${method}`);
  };

  seen(method: string): VaultCall[] {
    return this.calls.filter((c) => c.method === method);
  }
}

// ---- the client ----

type Listener = (a: HanaAddresses | null) => void;

/** What registerSodaxSolanaWallet reads of createHana's client, over the real hana.solana. */
export class FakeHana {
  #addresses: HanaAddresses | null;
  readonly listeners = new Set<Listener>();
  readonly solana: HanaSolana;
  /** What the next login signs in as. */
  next: HanaAddresses = SIGNED_IN;
  readonly login = vi.fn(async () => {
    if (this.#addresses === null) this.set(this.next);
    return { ...(this.#addresses as HanaAddresses) };
  });

  constructor(
    readonly vault = new FakeSolanaVault(),
    addresses: HanaAddresses | null = SIGNED_IN,
  ) {
    this.#addresses = addresses;
    this.solana = new HanaSolana({ solanaAddress: () => this.#addresses?.solana ?? null, request: vault.request as never });
  }

  get addresses(): HanaAddresses | null {
    return this.#addresses === null ? null : { ...this.#addresses };
  }

  /** `hana.mainnetDemo` (null: off) and `hana.mainnetDemoKnown`, as the client holds them. */
  mainnetDemo: object | null = null;
  mainnetDemoKnown = true;
  readonly demoListeners = new Set<() => void>();
  /** The staff demo turns on or off, as the client emits mainnetDemoChanged. */
  setDemo(on: boolean, known = true): void {
    this.mainnetDemo = on ? { evmChains: [8453] } : null;
    this.mainnetDemoKnown = known;
    for (const l of [...this.demoListeners]) l();
  }

  on(event: string, listener: Listener): this {
    if (event === 'accountsChanged') this.listeners.add(listener);
    if (event === 'mainnetDemoChanged') this.demoListeners.add(listener as unknown as () => void);
    return this;
  }

  removeListener(event: string, listener: Listener): this {
    if (event === 'accountsChanged') this.listeners.delete(listener);
    if (event === 'mainnetDemoChanged') this.demoListeners.delete(listener as unknown as () => void);
    return this;
  }

  /** The session changes (sign-in, sign-out, another user), as the client emits accountsChanged. */
  set(next: HanaAddresses | null): void {
    this.#addresses = next;
    for (const l of [...this.listeners]) l(next === null ? null : { ...next });
  }

  get client(): SodaxSolanaHana {
    return this as unknown as SodaxSolanaHana;
  }
}

// ---- transactions ----

export const unsignedLegacy = (tx: Transaction): Uint8Array => new Uint8Array(tx.serialize({ requireAllSignatures: false, verifySignatures: false }));

export function legacy(instructions: TransactionInstruction[], payer = KEY.publicKey): Transaction {
  const tx = new Transaction({ feePayer: payer, recentBlockhash: BLOCKHASH });
  tx.add(...instructions);
  return tx;
}

export function v0(instructions: TransactionInstruction[], payer = KEY.publicKey, tables: AddressLookupTableAccount[] = []): VersionedTransaction {
  return new VersionedTransaction(new TransactionMessage({ payerKey: payer, recentBlockhash: BLOCKHASH, instructions }).compileToV0Message(tables));
}

export const transfer = (lamports = 1_000_000, to = RECIPIENT, from = KEY.publicKey): TransactionInstruction => SystemProgram.transfer({ fromPubkey: from, toPubkey: to, lamports });

/** A token send in the one shape Journear signs, as @solana/spl-token builds it. */
export function tokenSendIxs(mint = USDC_DEVNET, decimals = 6, program = TOKEN_PROGRAM_ID, to = RECIPIENT): TransactionInstruction[] {
  const mine = getAssociatedTokenAddressSync(mint, KEY.publicKey, false, program);
  const theirs = getAssociatedTokenAddressSync(mint, to, false, program);
  return [
    createAssociatedTokenAccountIdempotentInstruction(KEY.publicKey, theirs, to, mint, program),
    createTransferCheckedInstruction(mine, mint, theirs, KEY.publicKey, 1_000_000n, decimals, [], program),
  ];
}

// Sodax's Solana programs (@sodax/types 2.4.0, chains.ts, solana mainnet) and the PDAs its SDK derives (pda.ts).
export const SODAX_ASSET_MANAGER = new PublicKey('AnCCJjheynmGqPp6Vgat9DTirGKD4CtQzP8cwTYV8qKH');
export const SODAX_CONNECTION = new PublicKey('GxS8i6D9qQjbSeniD487CnomUxU2pXt6V8P96T6MkUXB');
const pda = (seeds: Uint8Array[], program: PublicKey) => PublicKey.findProgramAddressSync(seeds, program)[0];
const seed = (s: string) => new TextEncoder().encode(s);

/** Anchor's `bytes`: a u32 length, then the bytes. */
const anchorBytes = (b: Uint8Array) => {
  const out = new Uint8Array(4 + b.length);
  new DataView(out.buffer).setUint32(0, b.length, true);
  out.set(b, 4);
  return out;
};
const u64 = (n: bigint) => {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, n, true);
  return out;
};
const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};
const hash32 = (s: string) => new Uint8Array(createHash('sha256').update(s).digest());

/** The two compute-budget steps SolanaSpokeService puts first. */
const computeBudget = (units: number) => [ComputeBudgetProgram.setComputeUnitLimit({ units }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 0 })];

/**
 * SolanaSpokeService.deposit's instructions: the compute-budget steps, then the asset manager's `transfer` (Anchor
 * discriminator, amount u64, `to` and `data` as bytes) with its accountsStrict list (an absent optional account is
 * the program id, as Anchor encodes it) and the connection config as the remaining account.
 */
export function sodaxDepositIxs(token: 'native' | PublicKey = 'native'): TransactionInstruction[] {
  const am = SODAX_ASSET_MANAGER;
  const none = { pubkey: am, isSigner: false, isWritable: false };
  const native = token === 'native';
  const keys = [
    { pubkey: KEY.publicKey, isSigner: true, isWritable: true },
    { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    { pubkey: pda([seed('config-seed')], am), isSigner: false, isWritable: true },
    native ? { pubkey: pda([seed('vault_native')], am), isSigner: false, isWritable: true } : none,
    native ? none : { pubkey: pda([seed('vault_seed'), token.toBytes()], am), isSigner: false, isWritable: true },
    native ? none : { pubkey: getAssociatedTokenAddressSync(token, KEY.publicKey), isSigner: false, isWritable: true },
    { pubkey: pda([seed('dapp_authority')], am), isSigner: false, isWritable: false },
    native ? none : { pubkey: token, isSigner: false, isWritable: false },
    { pubkey: SODAX_CONNECTION, isSigner: false, isWritable: false },
    { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    { pubkey: pda([seed('config')], SODAX_CONNECTION), isSigner: false, isWritable: true },
  ];
  const data = concat(Uint8Array.of(163, 52, 200, 231, 140, 3, 69, 186), u64(1_000_000n), anchorBytes(new Uint8Array(20).fill(0xab)), anchorBytes(hash32('intent')));
  return [...computeBudget(1_400_000), new TransactionInstruction({ programId: am, keys, data: Buffer.from(data) })];
}

/** SolanaSpokeService.sendMessage's instructions: the compute-budget steps, then the connection's `send_message`. */
export function sodaxSendMessageIxs(): TransactionInstruction[] {
  const keys = [
    { pubkey: KEY.publicKey, isSigner: true, isWritable: true },
    { pubkey: SODAX_CONNECTION, isSigner: false, isWritable: false },
    { pubkey: pda([seed('config')], SODAX_CONNECTION), isSigner: false, isWritable: true },
    { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
  ];
  const data = concat(Uint8Array.of(57, 40, 34, 178, 189, 10, 65, 26), new Uint8Array(16).fill(1), anchorBytes(new Uint8Array(20).fill(0xcd)), anchorBytes(hash32('payload')));
  return [...computeBudget(1_000_000), new TransactionInstruction({ programId: SODAX_CONNECTION, keys, data: Buffer.from(data) })];
}

const MEMO = new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');
const memo = (text: string) => new TransactionInstruction({ programId: MEMO, keys: [], data: Buffer.from(text) });

/** Transactions Journear refuses, each with the reason the vault gives; `sodaxDeposit` when the add-on's words name the raw-mode member. */
export function refusedFixtures(): { name: string; bytes: Uint8Array; reason: string; sodaxDeposit?: true }[] {
  const table = new AddressLookupTableAccount({ key: Keypair.fromSeed(new Uint8Array(32).fill(4)).publicKey, state: { deactivationSlot: 2n ** 64n - 1n, lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0, addresses: [RECIPIENT] } });
  return [
    ...moreRefusedFixtures(),
    { name: 'a Sodax native deposit (v0, as the kit signs it)', bytes: v0(sodaxDepositIxs()).serialize(), reason: 'solana_not_one_instruction', sodaxDeposit: true },
    { name: 'a Sodax token deposit', bytes: v0(sodaxDepositIxs(USDC_DEVNET)).serialize(), reason: 'solana_not_one_instruction', sodaxDeposit: true },
    { name: 'a Sodax message to the hub (send_message)', bytes: v0(sodaxSendMessageIxs()).serialize(), reason: 'solana_not_one_instruction' },
    { name: 'a Sodax deposit, legacy', bytes: unsignedLegacy(legacy(sodaxDepositIxs())), reason: 'solana_not_one_instruction', sodaxDeposit: true },
    { name: 'a compute-budget step before a plain send', bytes: v0([ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1 }), transfer()]).serialize(), reason: 'solana_not_one_instruction' },
    { name: 'a memo after a plain send', bytes: unsignedLegacy(legacy([transfer(), memo('hi')])), reason: 'solana_not_one_instruction' },
    { name: 'a call to another program', bytes: unsignedLegacy(legacy([memo('hi')])), reason: 'solana_other_program' },
    { name: 'a lookup table', bytes: v0([transfer()], KEY.publicKey, [table]).serialize(), reason: 'solana_lookup_tables' },
    { name: 'another fee payer', bytes: v0([transfer(1, RECIPIENT, KEY.publicKey)], OTHER).serialize(), reason: 'solana_other_fee_payer' },
    { name: 'a send from another account', bytes: unsignedLegacy(legacy([transfer(1, RECIPIENT, OTHER)])), reason: 'solana_other_signers' },
    { name: 'a send to oneself', bytes: unsignedLegacy(legacy([transfer(1, KEY.publicKey)])), reason: 'solana_send_to_self' },
    { name: 'no SOL', bytes: unsignedLegacy(legacy([transfer(0)])), reason: 'solana_zero_amount' },
    { name: 'a Token-2022 send', bytes: unsignedLegacy(legacy(tokenSendIxs(USDC_DEVNET, 6, TOKEN_2022_PROGRAM_ID))), reason: 'solana_token_2022' },
    { name: 'a wrapped SOL send', bytes: unsignedLegacy(legacy(tokenSendIxs(NATIVE_MINT, 9))), reason: 'solana_token_wrapped_sol' },
    { name: 'a token send with the wrong decimals', bytes: unsignedLegacy(legacy(tokenSendIxs(USDC_DEVNET, 9))), reason: 'solana_token_wrong_decimals' },
    { name: 'a bare TransferChecked (no recipient named)', bytes: unsignedLegacy(legacy(tokenSendIxs().slice(1))), reason: 'solana_token_no_recipient' },
  ];
}

/** A window the test opens and answers: the vault waits on `open()` until `answer()` is called. */
export function windowGate(vault: FakeSolanaVault): { answer: () => void } {
  let answer!: () => void;
  vault.gate = new Promise<void>((resolve) => {
    answer = () => {
      vault.gate = null;
      resolve();
    };
  });
  return { answer };
}

/** A durable nonce, a destination that isn't the recipient's token account, another source account, trailing data. */
function moreRefusedFixtures(): { name: string; bytes: Uint8Array; reason: string }[] {
  const nonceAccount = Keypair.fromSeed(new Uint8Array(32).fill(6)).publicKey;
  const advance = SystemProgram.nonceAdvance({ noncePubkey: nonceAccount, authorizedPubkey: KEY.publicKey });
  const [open, send] = tokenSendIxs();
  const elsewhere = Keypair.fromSeed(new Uint8Array(32).fill(8)).publicKey;
  const mine = getAssociatedTokenAddressSync(USDC_DEVNET, KEY.publicKey);
  const theirs = getAssociatedTokenAddressSync(USDC_DEVNET, RECIPIENT);
  // The recipient is named, but the account opened and paid into is another one.
  const openElsewhere = createAssociatedTokenAccountIdempotentInstruction(KEY.publicKey, elsewhere, RECIPIENT, USDC_DEVNET);
  const toElsewhere = createTransferCheckedInstruction(mine, USDC_DEVNET, elsewhere, KEY.publicKey, 1_000_000n, 6);
  const fromElsewhere = createTransferCheckedInstruction(elsewhere, USDC_DEVNET, theirs, KEY.publicKey, 1_000_000n, 6);
  const long = transfer();
  const trailing = new TransactionInstruction({ programId: long.programId, keys: long.keys, data: Buffer.concat([long.data, Buffer.from([0])]) });
  const tokenTrailing = new TransactionInstruction({ programId: send!.programId, keys: send!.keys, data: Buffer.concat([send!.data, Buffer.from([0])]) });
  return [
    { name: 'a durable nonce (nonce advance before a plain send)', bytes: unsignedLegacy(legacy([advance, transfer()])), reason: 'solana_not_one_instruction' },
    { name: 'a token send to an account that isn’t the recipient’s token account', bytes: unsignedLegacy(legacy([openElsewhere, toElsewhere])), reason: 'solana_token_wrong_account' },
    { name: 'a token send from another source account', bytes: unsignedLegacy(legacy([open!, fromElsewhere])), reason: 'solana_token_other_source' },
    { name: 'a plain send with trailing instruction data', bytes: unsignedLegacy(legacy([trailing])), reason: 'solana_not_a_transfer' },
    { name: 'a token send with trailing instruction data', bytes: unsignedLegacy(legacy([open!, tokenTrailing])), reason: 'solana_not_a_token_send' },
  ];
}
