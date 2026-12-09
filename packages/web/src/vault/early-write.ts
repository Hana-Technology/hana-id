// Instant sign-in's record write, vault side (D982 piece 4c; docs/instant-signin-spec.md "The write path" steps 3 and
// 4, "What authorises a write"; decision 11 and D988 call 3: the first sign-in writes, a different later sign-in
// confirms, the third shows).
//
// After a full sign-in (never an unlock) whose early part allowed it (early-signin.ts `writePlan`: the env's switch on
// in this sign-in's GET /v1/app answer, the env's second NEAR provider, the one rule held at `chain`, the key's path
// the same, no mismatch), the wallet record's answer (POST /v1/wallets/record, `fingerprints`) says which chains have a `pending` row and its salt. For
// each, in the fixed order, only where the row's address is exactly the address THIS sign-in's key derived (and in its
// canonical form), the vault computes the entry with core's builder, signs the contract's write message with the
// session key and sends one POST /v1/wallets/fingerprints. A row in another state with another address means other
// addresses were recorded for this wallet: nothing is signed for it, and it is reported (the withdrawal, naming the
// key's own address, which the API compares with the row's).
//
// Uses (the session's `used` counter): none. The write message is the contract's session message at counter 0, which
// `derive_key` and `revoke_session` never accept, and the contract doesn't move `used` for it; it only requires
// `used >= 1`, which the sign-in's own derive_key has made true. So a write can't take a use the sign-in or a later
// unlock needs, in 'session' or 'none' persistence alike.
//
// Never delays or fails the sign-in: it starts only once both the record's answer is in and the sign-in is done, runs
// in the background with a time limit, at most once per sign-in (the API allows three relays per session key and six
// requests a day), and drops every failure. It never confirms anything: the confirm comes only from a different, later
// sign-in (the API refuses the writer's own session too, its rule 2), and it tells its own sign-in's early part which
// chains it writes before sending, so that sign-in never confirms them even if its lookup answers late. Nothing here logs; salts are zeroed
// once used.
import { FINGERPRINT_CHAINS, FINGERPRINT_GENERATION, type FingerprintChain, isCanonicalFingerprintAddress, walletFingerprint, walletFingerprintWriteMessage, walletWithdrawMessage } from '@hana-id/core/wallet-fingerprint';
import type { Bytes } from '@hana-id/core';
import type { EarlyWriteApi } from './api.ts';
import type { EarlyWritePlan } from './early-signin.ts';
import { EARLY_DERIVATION_VERSION, type RecordFingerprintRow, parseRecordFingerprints } from './early-wire.ts';
import { type Timers, realTimers } from './runtime.ts';

/** The write's own time limit (real time): it is never retried. */
export const EARLY_WRITE_TIMEOUT_MS = 15_000;

/** What the writer needs from the signed-in session. */
export interface EarlyWriteSession {
  /** The contract account (the payload's signer) and the env's name, app and scope (the withdrawal's message). */
  envName: string;
  signer: string;
  appId: string;
  scopeId: string;
  /** The session's path, as the chain stores it; must be the plan's. */
  path: string;
  sessionPublicKey: Uint8Array;
  /** The addresses this sign-in's key derived (never a record's, never an early result's). */
  addresses: Readonly<Record<FingerprintChain, string>>;
  /** The session key's Ed25519 signature (its non-extractable private key). */
  sign(message: Bytes): Promise<Uint8Array>;
  /** The server-corrected clock (the withdrawal's `issuedAtMs`). */
  now(): number;
}

export interface EarlyWriteDeps {
  api: EarlyWriteApi;
  /** Whether the session is still the signed-in one (a logout, a newer sign-in: nothing is sent). */
  live(): boolean;
  timers?: Timers;
  /** Handed the background work as it starts (tests wait on it). */
  track?(work: Promise<unknown>): void;
  /**
   * Told the chains this write covers, before it is signed and sent (the sign-in's early part, early-signin.ts
   * `writingChains`): that sign-in never confirms them. A hook that throws is ignored.
   */
  writing?(chains: readonly FingerprintChain[]): void;
}

/** What one write would send: the entries to write and the chains to report. Exported for tests. */
export interface EarlyWriteWork {
  entries: { chain: FingerprintChain; entry: Uint8Array }[];
  withdraw: FingerprintChain[];
}

/**
 * Works out the write from the record's rows (pure; zeroes every salt it was given). Only `pending` rows whose address
 * is exactly the key's, canonical, for a chain not in `plan.skip`; entries in the fixed order, never all zeros.
 */
export function planEntries(rows: RecordFingerprintRow[], plan: EarlyWritePlan, s: Pick<EarlyWriteSession, 'signer' | 'path' | 'addresses'>): EarlyWriteWork {
  const work: EarlyWriteWork = { entries: [], withdraw: [] };
  try {
    for (const chain of FINGERPRINT_CHAINS) {
      const row = rows.find((r) => r.chain === chain);
      const derived = s.addresses[chain];
      if (!row || typeof derived !== 'string' || !isCanonicalFingerprintAddress(chain, derived)) continue;
      if (row.state === 'pending') {
        if (plan.skip.includes(chain) || row.address !== derived || !row.salt) continue;
        const entry = walletFingerprint({ signer: s.signer, path: s.path, generation: FINGERPRINT_GENERATION, derivationVersion: EARLY_DERIVATION_VERSION, chain, address: derived, salt: row.salt });
        if (entry.every((b) => b === 0)) continue;
        work.entries.push({ chain, entry });
      } else if ((row.state === 'on_chain' || row.state === 'confirmed') && row.address !== derived) {
        work.withdraw.push(chain);
      }
    }
  } catch {
    work.entries = [];
  } finally {
    for (const r of rows) r.salt?.fill(0);
  }
  return work;
}

/**
 * One sign-in's record write. `recordAnswered` (the wallet record's answer, or null) and `signedIn` (the sign-in is
 * done) may come in either order; the write starts once both have, at most once. Never throws.
 */
export class EarlyWriter {
  private answer: unknown = undefined;
  private done = false;
  private started = false;
  private readonly timers: Timers;

  constructor(
    private readonly plan: EarlyWritePlan,
    private readonly s: EarlyWriteSession,
    private readonly deps: EarlyWriteDeps,
  ) {
    this.timers = deps.timers ?? realTimers;
  }

  recordAnswered(answer: unknown): void {
    if (this.answer !== undefined) return;
    this.answer = answer ?? null;
    this.maybeStart();
  }

  signedIn(): void {
    this.done = true;
    this.maybeStart();
  }

  private maybeStart(): void {
    if (this.started || !this.done || this.answer === undefined) return;
    this.started = true;
    const work = this.run().catch(() => undefined);
    try {
      this.deps.track?.(work);
    } catch {
      // Tests only.
    }
  }

  private async run(): Promise<void> {
    const rows = parseRecordFingerprints(this.answer);
    this.answer = null;
    if (!rows || this.plan.path !== this.s.path || !this.deps.live()) {
      for (const r of rows ?? []) r.salt?.fill(0);
      return;
    }
    const work = planEntries(rows, this.plan, this.s);
    const sends: Promise<unknown>[] = [];
    if (work.entries.length > 0) {
      try {
        this.deps.writing?.(work.entries.map((e) => e.chain));
      } catch {
        // Never touches the write.
      }
      sends.push(this.write(work.entries));
    }
    for (const chain of work.withdraw) sends.push(this.withdraw(chain));
    await Promise.all(sends.map((p) => this.bounded(p)));
  }

  private async write(entries: { chain: FingerprintChain; entry: Uint8Array }[]): Promise<void> {
    const message = walletFingerprintWriteMessage({ signer: this.s.signer, path: this.s.path, generation: FINGERPRINT_GENERATION, derivationVersion: EARLY_DERIVATION_VERSION, entries });
    const signature = await this.s.sign(message);
    if (!this.deps.live()) return;
    await this.deps.api.earlyWrite({ sessionPublicKey: Array.from(this.s.sessionPublicKey), entries: entries.map((e) => ({ chain: e.chain, entry: Array.from(e.entry) })), signature: Array.from(signature) });
  }

  private async withdraw(chain: FingerprintChain): Promise<void> {
    const w = { chain, address: this.s.addresses[chain], sentToPage: false, shownInWindow: false };
    const issuedAtMs = Math.floor(this.s.now());
    const ctx = { env: this.s.envName, signer: this.s.signer, appId: this.s.appId, scopeId: this.s.scopeId, sessionPublicKey: Uint8Array.from(this.s.sessionPublicKey), issuedAtMs };
    const signature = await this.s.sign(walletWithdrawMessage(ctx, w));
    if (!this.deps.live()) return;
    await this.deps.api.earlyWithdraw({ sessionPublicKey: Array.from(this.s.sessionPublicKey), issuedAtMs, ...w, signature: Array.from(signature) });
  }

  /** `p`, or nothing after EARLY_WRITE_TIMEOUT_MS (real time). Never rejects. */
  private bounded(p: Promise<unknown>): Promise<void> {
    return new Promise<void>((resolve) => {
      const timer = this.timers.setTimeout(resolve, EARLY_WRITE_TIMEOUT_MS);
      const end = () => {
        this.timers.clearTimeout(timer);
        resolve();
      };
      p.then(end, end);
    });
  }
}
