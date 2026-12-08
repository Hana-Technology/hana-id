// The write path's step 2 (D982; docs/instant-signin-spec.md "The write path"): after POST /v1/wallets/record has
// checked and written the wallet directory (directory/record.ts, all its checks unchanged), the API makes a `pending`
// fingerprint row with its salt for each chain the record proved, and answers with the wallet's rows as they now are.
//
// Only where all hold, else nothing here runs and the record's answer is exactly as before:
//   - the env's switch is on (fingerprints/settings.ts; read at most once every 10 s per API instance, so with it off
//     a record costs no statement more than before);
//   - the session's key index is 0 (the only one the API relays fingerprints for);
//   - FINGERPRINT_SALT_KEY is set (fingerprints/salt.ts);
//   - the env's contract has the fingerprint views (fingerprints/chain.ts: a v4 signer gets nothing).
//
// The rows: Stellar and EVM always (every record proves both), NEAR only when its directory row landed (`near: true`).
// A chain with no row gets a `pending` one; a `pending` row whose address differs from the one this record proved has
// its address replaced (the salt is the path's and chain's, so it stays; `writer_session_pk` is cleared: a row is
// fixed only once it is on chain, so nobody can block a wallet by getting a row in first). A row in any other state is
// never changed here (the migration's triggers refuse it too).
//
// The answer gains `fingerprints: [{chain, address, state, salt?}]`, every row of the wallet in the fixed chain order;
// `salt` (64 hex characters) only on `pending` rows, the only ones the vault computes an entry for. A row in another
// state with another address tells the vault that other addresses were recorded before: it reports that chain
// (fingerprints/withdraw.ts) and signs nothing for it. Any failure here is logged and leaves the answer as before: the
// wallet record never fails for its fingerprints.
import { FINGERPRINT_GENERATION, type FingerprintChain } from '@hana-id/core/wallet-fingerprint';
import type { Env } from '../env.ts';
import { log } from '../log.ts';
import { fingerprintsSupported } from './chain.ts';
import { fingerprintSalt, fingerprintSaltKey } from './salt.ts';
import { readInstantSigninForRecord } from './settings.ts';
import { FINGERPRINT_DERIVATION_VERSION, FINGERPRINT_KEY_INDEX, hexOf, walletRows } from './store.ts';

export interface FingerprintAnswerRow {
  chain: FingerprintChain;
  address: string;
  state: string;
  salt?: string;
}

export interface RecordedWallet {
  userId: string;
  path: string;
  keyIndex: number;
  /** The addresses the record proved and wrote, by chain. */
  addresses: Partial<Record<FingerprintChain, string>>;
  now: number;
}

/** The rows after this record, for its answer; null when instant sign-in doesn't apply here (the answer is unchanged). */
export async function fingerprintRowsAfterRecord(env: Env, w: RecordedWallet, log_: { requestId: string; endpoint: string; appId: string }): Promise<FingerprintAnswerRow[] | null> {
  if (w.keyIndex !== FINGERPRINT_KEY_INDEX) return null;
  if (!(await readInstantSigninForRecord(env, w.now)).on) return null;
  const key = await fingerprintSaltKey(env);
  if (!key) return null;
  if (!(await fingerprintsSupported(env, w.now))) return null;
  try {
    const writes: D1PreparedStatement[] = [];
    for (const chain of ['stellar', 'evm', 'near'] as const) {
      const address = w.addresses[chain];
      if (address === undefined) continue;
      const salt = await fingerprintSalt(key, { signer: env.SIGNER_ACCOUNT, path: w.path, generation: FINGERPRINT_GENERATION, derivationVersion: FINGERPRINT_DERIVATION_VERSION, chain });
      writes.push(
        env.DB.prepare(
          `INSERT INTO wallet_fingerprints (user_id, key_index, generation, derivation_version, chain, address, salt, state, created_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'pending', ?8)
           ON CONFLICT (user_id, key_index, generation, derivation_version, chain) DO UPDATE SET address = excluded.address, writer_session_pk = NULL
           WHERE wallet_fingerprints.state = 'pending' AND wallet_fingerprints.address <> excluded.address`,
        ).bind(w.userId, FINGERPRINT_KEY_INDEX, FINGERPRINT_GENERATION, FINGERPRINT_DERIVATION_VERSION, chain, address, salt, w.now),
      );
    }
    if (writes.length) await env.DB.batch(writes);
    const rows = await walletRows(env.DB, w.userId);
    return rows.map((r) => ({ chain: r.chain, address: r.address, state: r.state, ...(r.state === 'pending' ? { salt: hexOf(r.salt) } : {}) }));
  } catch {
    log({ event: 'fingerprint_rows_failed', requestId: log_.requestId, endpoint: log_.endpoint, appId: log_.appId, code: 'internal' }, 'error');
    return null;
  }
}
