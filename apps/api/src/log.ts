// Structured JSON logs. Only the fields below can be logged: never JWTs, signatures, request bodies, keys,
// CKD responses or contract panic text (which can echo inputs).

export interface LogFields {
  event: string;
  requestId?: string;
  appId?: string;
  /** Batch C's RPC calls (rpc/common.ts): the caller's org and actor kind (never the actor's id or email). */
  orgId?: string;
  actorKind?: string;
  endpoint?: string;
  method?: string;
  outcome?: 'ok' | 'rejected' | 'error';
  status?: number;
  code?: string;
  latencyMs?: number;
  /** D935: how far ahead of a rate limiter object's own clock a caller's time was (the clamp's log). */
  aheadMs?: number;
  /** Milliseconds per stage of a request (see handlers.ts `lap`). */
  phases?: Record<string, number>;
  /** Cloudflare data center that ran the request (e.g. SIN). */
  colo?: string;
  /** POST /v1/login's check before a new wallet (one-wallet.ts): `open`, `listed` or the reason it was refused. */
  walletCheck?: string;
  /** The relayer key object instance that served a relay (see relayer-key.ts RelayInstance). */
  relayInstance?: { cold: boolean; coldChainRead: boolean; blockRefresh: boolean; served: number; ageMs: number; warmed?: boolean };
  nearTx?: string;
  pool?: string;
  keyIndex?: number;
  nonce?: string;
  attempt?: number;
  added?: number;
  removed?: number;
  kids?: string[];
  /** Issuer key changes (issuer-keys.ts): a change id, and how many matured changes a run executed. */
  changeId?: number;
  executed?: number;
  /** Vault maintenance (vault/cron.ts): shares pruned, re-wrapped, unreadable, and under an unknown KEK id; `passkey_late_pruned_unrecorded`: pending rows pruned. */
  pruned?: number;
  /** Instant sign-in's hourly count of records written (fingerprints/volume.ts): a count, never a wallet. */
  records?: number;
  /** The one-wallet job (one-wallet-job.ts): directory rows it could not send because a value is out of shape. */
  skipped?: number;
  /** Consents deleted by the same run (vault/consent-store.ts `pruneConsents`). */
  prunedConsents?: number;
  /** vault_maintenance: dead shares whose wrapped key was blanked this run (D1008). */
  blanked?: number;
  rewrapped?: number;
  unreadable?: number;
  unknownKek?: number;
  /** The identity token's signing key (RFC 7638 thumbprint, public). */
  kid?: string;
  /** Why a stored auto-approve policy was refused (vault/settings.ts): validator paths and limits, at most 5. */
  problems?: string[];
  /** The hourly guarded-change job (guarded/cron.ts): a change id (`gc_…`), what failed, and the run's counts. */
  guardedChangeId?: string;
  /** D894: a partner label version (`lc_…`). */
  labelChangeId?: string;
  /** D918: a platform key's id (`pkc_…`), never the key or its thumbprint. */
  platformKeyId?: string;
  /** D927: a platform request's caller as an IPv4 /24 or IPv6 /48 (never the full address). */
  ipPrefix?: string;
  lapsed?: number;
  what?: string;
  /**
   * Instant sign-in's withdrawal trail (D982; review of PR 246, item 7: fingerprints/withdraw.ts `trail`): the scope, the
   * wallet's Support ID (never an address or a `sub`), the chain, what happened, who reported and when; and the hour a
   * trail cap or a summary covers.
   */
  scopeId?: string;
  supportId?: string | null;
  chain?: string;
  trail?: 'withdrawn' | 'disputed' | 'pending_deleted' | 'pending_disputed' | 'report_on_disputed';
  source?: string;
  at?: number;
  windowStart?: number;
  activated?: number;
  superseded?: number;
  expired?: number;
  /** The hourly identity-count copy to the usage ledger (usage/identity-sync.ts): rows sent. */
  synced?: number;
  /**
   * `near_rpc_failover` (near/rpc.ts, D435): the endpoint passed over and the one asked next, as indexes into
   * NEAR_RPC followed by NEAR_RPC_FALLBACKS (0 is NEAR_RPC). Never the URL, which can carry a provider's API key.
   */
  rpcEndpoint?: number;
  nextRpcEndpoint?: number;
  /** EVM gas sponsorship (evm/sponsor-chain.ts, evm-relayer.ts, D851): the chain, and a relayer transaction's public hash. */
  chainId?: number;
  /** `evm_sponsor_rpc_missing` (evm/sponsor.ts): the sponsored chains without their trusted read endpoint secret. */
  chainIds?: number[];
  evmTx?: string;
  /** The relayer's CPU-relevant work in one send, alarm run or staff call (evm-relayer.ts, D851): counts, never timings. */
  evmOps?: { signatures: number; recoveries: number; fetches: number; keyDerivations: number };
  /** The mainnet demo's price refresh (mainnet-demo-prices.ts, D436): which CoinGecko attempt. Never a URL or key. */
  priceSource?: 'pro' | 'demo' | 'public';
  /** The login relay (login-relay.ts, D984): which route carried the relayId (never the relayId itself). */
  relayIdIn?: 'header' | 'path';
  /**
   * D1077, the owner's "end every session" floor (vault/floor.ts): the stored floor and the one before it (chain times,
   * ms, public on chain), the age of the last good read, how many providers' reads failed (counts, never a URL), and
   * the shares a sweep ended.
   */
  floorMs?: number;
  previousFloorMs?: number;
  floorAgeMs?: number;
  failedReads?: number;
  ended?: number;
  /**
   * D1082, `sessions_floor_provider_failed`: the provider's host (never its URL: the path or query can carry an API key),
   * the call its read stopped at, its block's age (`old_block`) and how many 429s were retried. With `rpcEndpoint`,
   * `code` (the reason) and `status` (the HTTP status, when there was one).
   */
  rpcHost?: string;
  /** Which read it was (`cron`: the minute's run or staff's, `request`: a request's own) and its bound in ms (8000, 1500). */
  floorRun?: 'cron' | 'request';
  boundMs?: number;
  floorStep?: 'view' | 'block';
  blockAgeMs?: number;
  retries?: number;
  /** D1141, the API cron's call budget: how many of a job's units (records, keys, rows, changes) wait for its next run. */
  deferred?: number;
  /**
   * D1141 phase 2, `api_cron_budget`: one run's shared budget, each job's ceiling, share, use and refusals (counts only),
   * and the jobs that left work for their next run.
   */
  cronBudget?: { total: number; used: number; jobs: Record<string, { ceiling: number; share: number; used: number; refused: number }>; deferred: string[] };
  /** D1097: a passkey refusal recorded by the late-outcome queue's cron, after its request was gone. */
  late?: boolean;
  /** D1097, `passkey_late_outcomes`: one cron run's counts (rows read, recorded, no verdict, waiting, given up, unreadable, left for the next run). */
  lateOutcomes?: { read: number; recorded: number; noVerdict: number; waiting: number; gaveUp: number; unreadable: number; deferred: number };
  /** D1162, `passkey_removal_cutoff`: one cron run's counts (rows read, shares ended, ended with the row kept until the chain records it, cancelled, still waiting, unanswered, left for a later run, given up). */
  removalCutoff?: { read: number; ended: number; unrecorded: number; cancelled: number; waiting: number; failed: number; deferred: number; expired: number };
  /** D1132, `usage_rollup`: one hourly run's counts (apps, ledger rows, rows written, rows made final); counts only. */
  rollup?: { apps: number; slices: number; rows: number; written: number; finalized: number };
  /** D1132, `usage_rollup_stale`: whole hours since the last good run. */
  hours?: number;
}

/**
 * Field names dropped from every log line, wherever they are nested: Hana Home's identity header (it carries a token), a
 * user's `sub`, a path hash, any token, and the login relay's id and read key (D984), however a value reaches `log`.
 * `LogFields` already refuses them at compile time; this is the runtime backstop for a spread of untyped fields
 * (docs/hana-home-spec.md, "Logs never contain…").
 */
const REDACTED_FIELDS: ReadonlySet<string> = new Set(['x-hana-home', 'xHanaHome', 'x-hana-consent', 'consentId', 'sub', 'pathHash', 'path_hash', 'jwt', 'token', 'idToken', 'id_token', 'x-hana-relay-id', 'x-hana-relay-key', 'relayId']);
const redact = (key: string, value: unknown): unknown => (REDACTED_FIELDS.has(key) ? undefined : value);

export function log(fields: LogFields, level: 'info' | 'warn' | 'error' = 'info'): void {
  const line = JSON.stringify({ level, ts: new Date().toISOString(), ...fields }, redact);
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}

/** `onStaleKeys` for @hana-id/oidc verifyIdToken: an expired Google JWKS was served because its refetch failed. */
export const logStaleJwks = (): void => log({ event: 'jwks_stale', code: 'issuer_keys_unavailable' }, 'warn');
