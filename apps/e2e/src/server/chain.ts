// The mocked NEAR side: hana-signer's sessions, relayed transactions and a test MPC (real BLS12-381, so the vault's
// pairing check against the pinned network key runs exactly as on testnet), plus the NEAR JSON-RPC that the vault and
// the export window (`get_session`, `EXPERIMENTAL_tx_status`, and the vault's registry check at login: `get_scope` or
// `scope_for_client`) and apps/api's Worker (`get_session` for share creation, `get_scope` and `get_config` for GET
// /v1/app) read. Every scope allows shared login with the stack's shared Google client; no scope has a Google client of
// its own. Email login (batch 8a): every scope holds its email client `("email", "email:<scope>")` (GET /v1/app offers
// email only to an app whose D1 `login_methods` include it), and the email issuer's key is the active `email` key of
// signer `hana` (`get_issuer_keys` / `get_self_issued`), as on testnet after batch 6's setup.
import { bls12_381 as bls } from '@noble/curves/bls12-381';
import { base58 } from '@scure/base';
import { CKD_DST, base64Decode, base64Encode, ckdAppId, fromUtf8, identityKeyHex, toHex, utf8 } from '@hana-id/core';
import { E2E_ENV, E2E_GUESTBOOK, E2E_STAMPS, EXIT_CLIENT_ID, GOOGLE_CLIENT_ID, TEST_MPC_MSK } from '../stack.ts';
import { type Handler, json } from './http.ts';
import { StampsContract } from './stamps-contract.ts';

/** The mocked testnet's height and its one known block (the users' NEAR wallets, the demo's NEAR card). */
export const NEAR_HEIGHT = 200_000_000n;
export const NEAR_BLOCK_HASH = base58.encode(new Uint8Array(32).fill(0x2a));

const G1 = bls.G1.ProjectivePoint;
const G2 = bls.G2.ProjectivePoint;
const NETWORK_KEY_BYTES = G2.BASE.multiply(TEST_MPC_MSK).toRawBytes(true);

const g1 = (p: InstanceType<typeof G1>): string => `bls12381g1:${base58.encode(p.toRawBytes(true))}`;

/** The MPC's CKD answer: (Y, C) = (y·G1, msk·H(pk ‖ app_id) + y·A), for the app key `pk1` and the session's path. */
export function mpcAnswer(pk1: string, path: string, signer: string = E2E_ENV.signer): { big_y: string; big_c: string } {
  const appId = ckdAppId(signer, path);
  const h = G1.fromAffine(bls.G1.hashToCurve(Uint8Array.from([...NETWORK_KEY_BYTES, ...appId]), { DST: CKD_DST }).toAffine());
  const y = bls.G1.normPrivateKeyToScalar(bls.utils.randomPrivateKey());
  const a = G1.fromHex(base58.decode(pk1.slice('bls12381g1:'.length)));
  return { big_y: g1(G1.BASE.multiply(y)), big_c: g1(h.multiply(TEST_MPC_MSK).add(a.multiply(y))) };
}

export interface ChainSession {
  path: string;
  scope_id: string;
  expires_at_ms: number;
  max_uses: number;
  used: number;
}

/** An identity: its provider and `sub`. */
export interface IdentityRef {
  provider: string;
  sub: string;
}

/** A relayed transaction that carried ID tokens (Chain.relayed). */
export interface RelayedTx {
  method: string;
  tokens: { provider: string; sub: string; claims: string[] }[];
}

/** A member of an account (contract v3 `Member`, plus its `sub` for the mock's own use). */
interface Member {
  key: string;
  provider: string;
  sub: string;
  effective_at_ms: number;
  active: boolean;
  auto: boolean;
}

interface Account {
  root: IdentityRef;
  members: Member[];
  epoch: number;
  unlinked: string[];
}

/** A pending link's wait in the stack (sandbox-dev's `change_delay_ms` is 24 h too). */
export const CHANGE_DELAY_MS = 24 * 3_600_000;

/** The block every contract view answers from (the signer's views), known to `block` by hash. */
const VIEW_BLOCK_HASH = '11111111111111111111111111111111';

export class Chain {
  /** The email issuer's active key (`get_issuer_keys("email")`), or none: no email issuer on chain. */
  emailKey: { kid: string; n: string; e: string } | null = null;
  /**
   * The kid of the stack's Google signing key (google-backend.ts), active on chain (`get_issuer("google")`): the
   * Worker's own POST /v1/home/login refuses a token whose kid the chain doesn't list (`issuer_key_pending`).
   */
  googleKid: string | null = null;
  /**
   * `get_config`'s `console_audiences` in force (provider, aud): none on the stack's chain (it has no partner console).
   * An admin lane's chain lists its own console audience, so the API verifies the lane's step-up tokens (D894's
   * partner labels, admin-lane-worker.ts).
   */
  consoleAudiences: [string, string][] = [];
  /** `get_scope`'s `owners` by scope (contract `Owner` values, e.g. `{Oidc: {provider, sub}}`); a scope not listed has none. */
  readonly scopeOwners = new Map<string, unknown[]>();
  /**
   * The scopes whose passkey client (`("passkey", "passkey:<scope_id>")`) is in force (`get_scope`'s `clients`): the
   * API's GET /v1/app lists a passkey only for these (passkey piece 6-3; `newApp({loginMethods})` with `passkey`).
   */
  readonly passkeyScopes = new Set<string>();
  /** The scopes with shared login off (`get_scope`'s `allow_shared`): no Google token opens a wallet there. */
  readonly sharedLoginOff = new Set<string>();
  /**
   * Contract layout v6's passkey records, `get_passkey(cred, key_id)`: `{alg, key}` (hex) by `<cred hex>|<key id hex>`
   * (put there by tests, `POST /__e2e/passkeys/record`). With the passkey domain pair of this env's auth origin
   * (`get_passkey_config`), a passkey wallet's own proof is checked here as on testnet (`hana.linkAccount()` on a
   * passkey wallet). The browser holds the passkey only in the spec that put it here (WebAuthn refuses this stack's
   * IP-address domain, so that spec signs in the page itself).
   */
  readonly passkeyRecords = new Map<string, { alg: number; key: string }>();
  /**
   * Contract v3's accounts and links (build plan batches 7 and 8b), as packages/web's vault test harness models them:
   * identity keys whose own path was derived (`opened`, D130) and accounts by root identity key.
   */
  readonly opened = new Set<string>();
  readonly accounts = new Map<string, Account>();

  /**
   * Contract layout v7's removal of an account's root (a passkey), by the root's identity key, as `retire_root` leaves
   * it (passkey piece 6-5b; put there by tests, `POST /__e2e/links/passkey-wallet`): the two account views carry it as
   * `retirement`, in force once its time has come. `staleRemovals`: roots whose removal the env's `rpcFallback` goes on
   * showing after it was stopped (two providers that disagree; tests only).
   */
  readonly removals = new Map<string, { requested_by: string; requested_at_ms: number; effective_at_ms: number }>();
  readonly staleRemovals = new Map<string, { requested_by: string; requested_at_ms: number; effective_at_ms: number } | null>();

  /** `retirement` of `get_identity` and `get_account` for the account of `rootKey`, as `endpoint` answers it; undefined for none. */
  removalView(rootKey: string, endpoint: 'primary' | 'fallback' = 'primary'): Record<string, unknown> | undefined {
    const r = this.removals.get(rootKey) ?? (endpoint === 'fallback' ? (this.staleRemovals.get(rootKey) ?? undefined) : undefined);
    if (!r) return undefined;
    const inForce = r.effective_at_ms <= Date.now();
    return { ...r, in_force: inForce, in_force_at_ms: inForce ? r.effective_at_ms : null, recorded: false };
  }

  /**
   * `cancel_retire_root` as retire.rs applies it once the proof is checked: the epoch must be the account's, a removal
   * must wait and not be in force; then it is gone and the epoch moves. The contract's refusal otherwise.
   */
  cancelRemoval(rootKey: string, epoch: number): 'stopped' | 'wrong_epoch' | 'no_removal' | 'in_force' {
    const a = this.accounts.get(rootKey);
    if (!a || a.epoch !== epoch) return 'wrong_epoch';
    const r = this.removals.get(rootKey);
    if (!r) return 'no_removal';
    if (r.effective_at_ms <= Date.now()) return 'in_force';
    this.removals.delete(rootKey);
    // A root marked stale keeps showing this removal on the fallback provider.
    if (this.staleRemovals.has(rootKey)) this.staleRemovals.set(rootKey, r);
    a.epoch += 1;
    return 'stopped';
  }

  /** The account an identity key is in (as root or member). */
  accountOf(key: string): { rootKey: string; account: Account } | null {
    for (const [rootKey, account] of this.accounts) if (rootKey === key || account.members.some((m) => m.key === key)) return { rootKey, account };
    return null;
  }

  /** `get_identity` as the contract answers it (lazy activation of a pending member past its time included). */
  identityView(scopeId: string, provider: string, sub: string, endpoint: 'primary' | 'fallback' = 'primary'): Record<string, unknown> {
    const key = identityKeyHex(scopeId, provider, sub);
    const found = this.accountOf(key);
    const m = found?.account.members.find((x) => x.key === key);
    // Layout v7 (links.rs): the removal of the account's root, on the root's own view and on each member's.
    const removal = found ? this.removalView(found.rootKey, endpoint) : undefined;
    if (found && m) {
      return { key, status: this.isActive(m) ? 'member' : 'pending', opened: this.opened.has(key), root: found.account.root, effective_at_ms: m.effective_at_ms, account_epoch: found.account.epoch, ...(removal ? { retirement: removal } : {}) };
    }
    return { key, status: 'own', opened: this.opened.has(key), account_epoch: found?.account.epoch ?? 0, ...(removal ? { retirement: removal } : {}) };
  }

  accountView(scopeId: string, provider: string, sub: string, endpoint: 'primary' | 'fallback' = 'primary'): Record<string, unknown> | null {
    const found = this.accountOf(identityKeyHex(scopeId, provider, sub));
    if (!found) return null;
    const a = found.account;
    const removal = this.removalView(found.rootKey, endpoint);
    return {
      root: a.root,
      members: a.members.map((m) => ({ key: m.key, provider: m.provider, effective_at_ms: m.effective_at_ms, active: this.isActive(m), auto: m.auto })),
      epoch: a.epoch,
      unlinked: a.unlinked,
      ...(removal ? { retirement: removal } : {}),
    };
  }

  /** A member is active once marked, or past its time (the contract's `member_active`: views count it at once). */
  isActive(m: Member): boolean {
    return m.active || m.effective_at_ms <= Date.now();
  }

  /**
   * Tests only (`POST /__e2e/links/expire`): the waiting period of every pending member of the accounts whose root is
   * `rootSub` ends now, as if `change_delay_ms` had passed. Returns how many members it moved.
   */
  expirePending(rootSub: string): number {
    let moved = 0;
    for (const a of this.accounts.values()) {
      if (a.root.sub !== rootSub) continue;
      for (const m of a.members) {
        if (this.isActive(m)) continue;
        m.effective_at_ms = Date.now() - 1;
        moved += 1;
      }
    }
    return moved;
  }

  /**
   * Tests only (`POST /__e2e/links/age`): every member of the accounts whose root is `rootSub` started opening the
   * wallet `ageMs` ago (so it is active, and past the sign-in window's 7 days when `ageMs` says so, D875). Returns how
   * many members it moved.
   */
  ageMembers(rootSub: string, ageMs: number): number {
    let moved = 0;
    for (const a of this.accounts.values()) {
      if (a.root.sub !== rootSub) continue;
      for (const m of a.members) {
        m.effective_at_ms = Date.now() - ageMs;
        moved += 1;
      }
    }
    return moved;
  }

  /** Adds `member` to `root`'s account (creating it), bumping its epoch. */
  link(scopeId: string, root: IdentityRef, member: IdentityRef, o: { active: boolean; effectiveAtMs: number; auto: boolean }): void {
    const rootKey = identityKeyHex(scopeId, root.provider, root.sub);
    const a = this.accounts.get(rootKey) ?? { root, members: [], epoch: 0, unlinked: [] };
    a.members.push({ key: identityKeyHex(scopeId, member.provider, member.sub), provider: member.provider, sub: member.sub, effective_at_ms: o.effectiveAtMs, active: o.active, auto: o.auto });
    a.epoch += 1;
    this.accounts.set(rootKey, a);
  }

  /** Removes a member (cancel_link, unlink_identity); false when there is none. */
  unlink(memberKey: string, mark: boolean): boolean {
    for (const a of this.accounts.values()) {
      const i = a.members.findIndex((m) => m.key === memberKey);
      if (i < 0) continue;
      a.members.splice(i, 1);
      a.epoch += 1;
      if (mark) a.unlinked.push(memberKey);
      return true;
    }
    return false;
  }

  /** Lazy activation (sessions.rs): a pending member past its time becomes active at its next session. */
  private activate(key: string): void {
    const m = this.accountOf(key)?.account.members.find((x) => x.key === key);
    if (m && !m.active && m.effective_at_ms <= Date.now()) m.active = true;
  }

  /** The path identity of a session of `who` (an active member opens its root's path), or 'pending'. */
  pathIdentity(scopeId: string, who: IdentityRef): IdentityRef | 'pending' {
    this.activate(identityKeyHex(scopeId, who.provider, who.sub));
    const v = this.identityView(scopeId, who.provider, who.sub);
    if (v.status === 'pending') return 'pending';
    return v.status === 'member' ? (v.root as IdentityRef) : who;
  }

  /**
   * `auto_link` in `create_session_and_derive` (links.rs, the four cases as the contract judges them, simplified): the
   * link identity has a wallet (case A) → the session identity joins its account at once (immediate only); else the
   * link identity joins the session identity's account, at once or after CHANGE_DELAY_MS. A reason when refused.
   */
  autoLink(scopeId: string, x: IdentityRef, e: IdentityRef, immediate: boolean): string | null {
    const xKey = identityKeyHex(scopeId, x.provider, x.sub);
    const eKey = identityKeyHex(scopeId, e.provider, e.sub);
    if (xKey === eKey) return 'same_identity';
    const xFound = this.accountOf(xKey);
    const eFound = this.accountOf(eKey);
    if (xFound && eFound && xFound.rootKey === eFound.rootKey) return 'already_linked';
    const reaches = (key: string, found: typeof xFound) => (found !== null && found.rootKey !== key && found.account.members.some((m) => m.key === key && m.active)) || this.opened.has(key);
    const xHas = reaches(xKey, xFound);
    const eHas = reaches(eKey, eFound);
    if (xHas && eHas) return 'both_wallets';
    if (eHas) {
      if (!immediate) return 'link_mismatch';
      if (xFound) return 'already_linked';
      this.link(scopeId, eFound ? eFound.account.root : e, x, { active: true, effectiveAtMs: Date.now(), auto: true });
      return null;
    }
    if (eFound) return 'already_linked';
    this.link(scopeId, xFound ? xFound.account.root : x, e, immediate ? { active: true, effectiveAtMs: Date.now(), auto: true } : { active: false, effectiveAtMs: Date.now() + CHANGE_DELAY_MS, auto: true });
    return null;
  }

  /** By session public key (hex). */
  readonly sessions = new Map<string, ChainSession>();
  /** Relayed transactions by hash: the CKD result of a login or derive. */
  readonly txs = new Map<string, unknown>();
  /**
   * Every transaction the relayer sent to hana-signer that carried an ID token, in order: the method and, per token,
   * its identity and claim names (never the token). What "reached the chain" means for the tests (`GET /__e2e/chain`).
   */
  readonly relayed: RelayedTx[] = [];

  newTxHash(): string {
    return base58.encode(crypto.getRandomValues(new Uint8Array(32)));
  }

  session(sessionPublicKey: Uint8Array): ChainSession | null {
    const s = this.sessions.get(toHex(sessionPublicKey));
    return s && s.expires_at_ms > Date.now() ? s : null;
  }

  /**
   * D982: contract v5's wallet fingerprints, by path (the view `get_wallet_fingerprints(path, derivation_version)`, both
   * providers alike). Written by `record_wallet_fingerprints` through the relay stand-in (api.ts); a path with none answers no entries, as the contract does.
   */
  readonly fingerprints = new Map<string, { generation: number; entries: { chain: string; entry: number[] }[] }>();

  /**
   * D982 piece 4c: when each session was opened (ms), by session key hex, as contract v5 stores it for
   * `get_session_opened` (the confirm's rule 3). Kept beside `sessions`, whose objects are the view's exact shape.
   */
  readonly sessionOpened = new Map<string, number>();

  /**
   * D982 piece 4c: the session pool's public keys (`ed25519:…`), each a function-call key on the relayer account for the
   * signer with `record_wallet_fingerprints` in its list, as `deploy-contract` leaves them (the API's pre-flight reads
   * `view_access_key_list`). Each of the stack's APIs (api.ts) adds its own.
   */
  readonly sessionPoolKeys: string[] = [];

  /**
   * D982 piece 4c: `record_wallet_fingerprints` as contract v5 applies it, the caller's signature already checked by the
   * relay stand-in: each entry written if the chain has none at that path, `same` for the same bytes, `different` (and
   * nothing changed) for others.
   */
  recordFingerprints(path: string, entries: { chain: string; entry: number[] }[]): ('recorded' | 'same' | 'different')[] {
    const held = this.fingerprints.get(path) ?? { generation: 1, entries: [] };
    const out = entries.map((e) => {
      const there = held.entries.find((x) => x.chain === e.chain);
      if (!there) {
        held.entries.push({ chain: e.chain, entry: [...e.entry] });
        return 'recorded' as const;
      }
      return there.entry.every((b, i) => b === e.entry[i]) ? ('same' as const) : ('different' as const);
    });
    const order = ['stellar', 'evm', 'near'];
    held.entries.sort((a, b) => order.indexOf(a.chain) - order.indexOf(b.chain));
    this.fingerprints.set(path, held);
    return out;
  }

  /** The contract's view methods the stack's callers use, or undefined for any other. */
  private view(method: unknown, args: Record<string, unknown>, endpoint: 'primary' | 'fallback' = 'primary'): { value: unknown } | undefined {
    switch (method) {
      case 'get_session':
        return { value: Array.isArray(args.session_public_key) ? this.session(Uint8Array.from(args.session_public_key as number[])) : null };
      case 'session_key_in_use':
        return { value: Array.isArray(args.session_public_key) && this.session(Uint8Array.from(args.session_public_key as number[])) !== null };
      case 'get_issuer':
        return { value: args.provider === 'google' && this.googleKid ? { kids: [this.googleKid] } : null };
      case 'get_scope':
        return {
          value:
            typeof args.scope_id === 'string'
              ? {
                  id: args.scope_id,
                  owners: this.scopeOwners.get(args.scope_id) ?? [],
                  clients: [...(this.emailKey ? [['email', `email:${args.scope_id}`]] : []), ...(this.passkeyScopes.has(args.scope_id) ? [['passkey', `passkey:${args.scope_id}`]] : [])],
                  pending: [],
                  action_nonce: 0,
                  allow_shared: !this.sharedLoginOff.has(args.scope_id),
                }
              : null,
        };
      case 'scope_for_client':
        if (args.provider === 'passkey') return { value: typeof args.aud === 'string' && args.aud.startsWith('passkey:') && this.passkeyScopes.has(args.aud.slice('passkey:'.length)) ? args.aud.slice('passkey:'.length) : null };
        return { value: this.emailKey && args.provider === 'email' && typeof args.aud === 'string' && args.aud.startsWith('email:') ? args.aud.slice('email:'.length) : null };
      case 'get_passkey_config':
        return { value: { origins: E2E_ENV.passkey ? [[E2E_ENV.passkey.rpId, new URL(E2E_ENV.authOrigin).origin]] : [], pending_origins: [] } };
      case 'get_passkey':
        return typeof args.cred === 'string' && typeof args.key_id === 'string' ? { value: this.passkeyRecords.get(`${args.cred}|${args.key_id}`) ?? null } : undefined;
      case 'get_rsa_passkeys':
        return { value: [] };
      case 'get_issuer_keys':
        return { value: args.provider === 'email' ? (this.emailKey ? [this.emailKey] : null) : null };
      case 'get_self_issued':
        return { value: args.provider === 'email' && this.emailKey ? { provider: 'email', signers: [{ id: 'hana', kids: [this.emailKey.kid] }], required: 1, overlap_until_ms: null } : null };
      case 'get_config':
        // A v3 contract created with `new` (or after `accept_unrecorded_wallets`): links are open (D135). Contract v4's exit
        // list (H6): Hana Home's exit Google client and the email exit, in force, as on sandbox-dev.
        return {
          value: {
            console_audiences: this.consoleAudiences,
            shared_clients: [['google', GOOGLE_CLIENT_ID]],
            pending_shared_clients: [],
            unrecorded_wallets: false,
            exit_clients: [
              ['google', EXIT_CLIENT_ID],
              ['email', 'hana-home'],
            ],
            pending_exit_clients: [],
            // Contract v5's storage sponsors: the stack's relayer, so the API's write pre-flight relays (D982 piece 4c).
            sponsors: [E2E_ENV.relayer],
            // The owner's "end every session" time: never raised on the stack. The API reads it every minute and on an
            // unlock whose stored copy is stale (D1077), and refuses the unlock while it can't read it.
            sessions_valid_from_ms: 0,
          },
        };
      case 'get_identity':
        return typeof args.scope_id === 'string' && typeof args.provider === 'string' && typeof args.sub === 'string' ? { value: this.identityView(args.scope_id, args.provider, args.sub, endpoint) } : undefined;
      case 'get_wallet_fingerprints':
        return typeof args.path === 'string' && args.derivation_version === 1 ? { value: this.fingerprints.get(args.path) ?? { generation: 1, entries: [] } } : undefined;
      case 'get_session_opened': {
        // Contract v5: a live session's opening time, else null.
        if (!Array.isArray(args.session_public_key)) return undefined;
        const key = Uint8Array.from(args.session_public_key as number[]);
        return { value: this.session(key) ? (this.sessionOpened.get(toHex(key)) ?? null) : null };
      }
      case 'get_account':
        return typeof args.scope_id === 'string' && typeof args.provider === 'string' && typeof args.sub === 'string' ? { value: this.accountView(args.scope_id, args.provider, args.sub, endpoint) } : undefined;
      default:
        return undefined;
    }
  }

  // ---- the users' NEAR wallets and the demo guestbook (apps/demo's NEAR card) ----

  /** Users' implicit accounts that exist on the mocked testnet, by account id: their key's nonce. */
  readonly nearAccounts = new Map<string, bigint>();
  /** The demo guestbook's messages (contracts/hana-guestbook), oldest first. */
  readonly guestbook: { account_id: string; text: string; block_timestamp_ms: number }[] = [];
  /**
   * D900: contract accounts a partner label may describe, by account: the code hash `view_account` answers on the env's
   * `rpc` (`primary`) and on its `rpcFallback` (`fallback`, the same unless a test sets another: two providers that
   * disagree). Set by tests (`/__e2e/near-code`); test only, never deployed.
   */
  readonly contractCode = new Map<string, { primary: string; fallback: string }>();
  /** The stamps site's contract (contracts/hana-stamps). */
  readonly stamps = new StampsContract(E2E_STAMPS);
  /**
   * D941: how long a new account's key stays invisible at `final` finality after its creation, per account, on the
   * env's `rpc` (`primary`) and its `rpcFallback` (`fallback`), as testnet's providers lag optimistic finality by a block
   * or two (and one provider another): optimistic reads see it at once. Set by tests before the account is created
   * (`/__e2e/near-final-lag`); test only, never deployed.
   */
  readonly finalLag = new Map<string, { primaryMs: number; fallbackMs: number }>();
  /** When each account was created here (the lag counts from it). */
  private readonly createdAt = new Map<string, number>();

  /**
   * The test-only JSON-RPC methods (never on NEAR): what the relayer would do, for a test that mocks
   * POST /v1/near/activate and /v1/near/relay at the network layer. `e2e_near_activate` creates an implicit account
   * (its key's nonce: the creation height × 10^6, as nearcore sets it); `e2e_guestbook_add` stores a message as the
   * guestbook would under a relayed delegate action, and bumps the sender's key nonce. `e2e_stamps_collect` applies
   * `collect(args)` from the sender as the stamps contract would (`sponsored`: in a relayed delegate action), bumps
   * the key nonce and answers the panic (`ERR_*`) or null.
   */
  private e2e(method: string, p: Record<string, unknown>): unknown {
    const account = String(p.account_id);
    if (method === 'e2e_stamps_collect') {
      let args: Record<string, unknown>;
      try {
        args = JSON.parse(String(p.args)) as Record<string, unknown>;
      } catch {
        return { panic: 'Failed to deserialize input from JSON.' };
      }
      const panic = this.stamps.collect(account, p.sponsored === true, args);
      if (typeof p.nonce === 'string' && this.nearAccounts.has(account)) this.nearAccounts.set(account, BigInt(p.nonce));
      return { panic };
    }
    if (method === 'e2e_near_activate') {
      const created = !this.nearAccounts.has(account);
      if (created) {
        this.nearAccounts.set(account, (NEAR_HEIGHT - 1n) * 1_000_000n);
        this.createdAt.set(account, Date.now());
      }
      // The relayer's answer (apps/api's POST /v1/near/activate): the key's nonce and the height it was read at.
      return { created, accountId: account, accessKeyNonce: String(this.nearAccounts.get(account)), blockHeight: Number(NEAR_HEIGHT) };
    }
    const text = String(p.text).trim();
    this.guestbook.push({ account_id: account, text, block_timestamp_ms: Date.now() });
    if (typeof p.nonce === 'string') this.nearAccounts.set(account, BigInt(p.nonce));
    return { index: this.guestbook.length - 1 };
  }

  /** D941: whether `account`'s creation is still within its final-finality lag on `endpoint` (a `final` read only). */
  private notFinalYet(account: string, finality: unknown, endpoint: 'primary' | 'fallback'): boolean {
    const lag = this.finalLag.get(account);
    const at = this.createdAt.get(account);
    if (finality !== 'final' || lag === undefined || at === undefined) return false;
    return Date.now() - at < (endpoint === 'primary' ? lag.primaryMs : lag.fallbackMs);
  }

  /** NEAR JSON-RPC (only what the Hana pages, the API and the demo page call). */
  rpc(body: unknown, endpoint: 'primary' | 'fallback' = 'primary'): Response {
    const req = body as { id?: unknown; method?: unknown; params?: Record<string, unknown> } | null;
    const id = req?.id ?? null;
    const ok = (result: unknown) => json(200, { jsonrpc: '2.0', id, result });
    const err = (name: string) => json(200, { jsonrpc: '2.0', id, error: { name, cause: { name }, code: -32000, message: name } });
    if (req?.method === 'e2e_near_activate' || req?.method === 'e2e_guestbook_add' || req?.method === 'e2e_stamps_collect') return ok(this.e2e(req.method, req.params ?? {}));
    if (req?.method === 'block') {
      // The latest final block, or one by hash (the vault checks a testnet transaction's block hash is known), with the
      // time it is read as its time. The contract views' block (VIEW_BLOCK_HASH) answers too: the API's fingerprint write
      // takes a record's on-chain time from the block its final view was read in (PR 258, item 2).
      const time = { timestamp_nanosec: String(BigInt(Date.now()) * 1_000_000n) };
      if (req.params?.finality === 'final' || req.params?.block_id === NEAR_BLOCK_HASH) return ok({ header: { height: Number(NEAR_HEIGHT), hash: NEAR_BLOCK_HASH, ...time } });
      if (req.params?.block_id === VIEW_BLOCK_HASH) return ok({ header: { height: 1, hash: VIEW_BLOCK_HASH, ...time } });
      return err('UNKNOWN_BLOCK');
    }
    if (req?.method === 'query' && req.params?.request_type === 'view_account' && this.contractCode.has(String(req.params.account_id))) {
      const code = this.contractCode.get(String(req.params.account_id))!;
      return ok({ amount: '0', locked: '0', code_hash: code[endpoint], storage_usage: 500, storage_paid_at: 0, global_contract_hash: null, global_contract_account_id: null, block_height: Number(NEAR_HEIGHT), block_hash: NEAR_BLOCK_HASH });
    }
    if (req?.method === 'query' && req.params?.request_type === 'view_access_key_list' && req.params.account_id === E2E_ENV.relayer) {
      // D982 piece 4c: the session pool's keys, able to call the write (the API's pre-flight, fingerprints/pool.ts).
      const keys = this.sessionPoolKeys.map((public_key) => ({ public_key, access_key: { nonce: 1, permission: { FunctionCall: { allowance: null, receiver_id: E2E_ENV.signer, method_names: ['record_wallet_fingerprints'] } } } }));
      return ok({ keys, block_height: Number(NEAR_HEIGHT), block_hash: NEAR_BLOCK_HASH });
    }
    if (req?.method === 'query' && (req.params?.request_type === 'view_access_key' || req.params?.request_type === 'view_account')) {
      const nonce = this.nearAccounts.get(String(req.params.account_id));
      if (nonce === undefined || this.notFinalYet(String(req.params.account_id), req.params.finality, endpoint)) return err('UNKNOWN_ACCOUNT');
      if (req.params.request_type === 'view_account') return ok({ amount: '0', locked: '0', storage_usage: 182, block_height: Number(NEAR_HEIGHT), block_hash: NEAR_BLOCK_HASH });
      return ok({ nonce: Number(nonce), permission: 'FullAccess', block_height: Number(NEAR_HEIGHT), block_hash: NEAR_BLOCK_HASH });
    }
    if (req?.method === 'query' && req.params?.request_type === 'call_function' && req.params.account_id === E2E_GUESTBOOK) {
      if (req.params.method_name !== 'get_messages') return err('MethodResolveError');
      const list = this.guestbook.map((m, index) => ({ index, ...m })).reverse().slice(0, 50);
      return ok({ result: Array.from(utf8(JSON.stringify(list))), logs: [], block_height: Number(NEAR_HEIGHT), block_hash: NEAR_BLOCK_HASH });
    }
    if (req?.method === 'query' && req.params?.request_type === 'call_function' && req.params.account_id === E2E_STAMPS) {
      let args: Record<string, unknown>;
      try {
        args = JSON.parse(fromUtf8(base64Decode(String(req.params.args_base64))) || '{}') as Record<string, unknown>;
      } catch {
        return err('PARSE_ERROR');
      }
      const value = this.stamps.view(String(req.params.method_name), args ?? {});
      if (value === undefined) return err('MethodResolveError');
      return ok({ result: Array.from(utf8(JSON.stringify(value))), logs: [], block_height: Number(NEAR_HEIGHT), block_hash: NEAR_BLOCK_HASH });
    }
    if (req?.method === 'query' && req.params?.request_type === 'call_function') {
      if (req.params.account_id !== E2E_ENV.signer) return err('UNKNOWN_ACCOUNT');
      let args: Record<string, unknown>;
      try {
        args = JSON.parse(fromUtf8(base64Decode(String(req.params.args_base64)))) as Record<string, unknown>;
      } catch {
        return err('PARSE_ERROR');
      }
      const v = this.view(req.params.method_name, args ?? {}, endpoint);
      if (!v) return err('MethodResolveError');
      return ok({ result: Array.from(utf8(JSON.stringify(v.value))), logs: [], block_height: 1, block_hash: VIEW_BLOCK_HASH });
    }
    if (req?.method === 'EXPERIMENTAL_tx_status') {
      if (req.params?.sender_account_id !== E2E_ENV.relayer) return err('UNKNOWN_TRANSACTION');
      const v = this.txs.get(String(req.params?.tx_hash));
      if (v === undefined) return err('UNKNOWN_TRANSACTION');
      return ok({ status: { SuccessValue: base64Encode(utf8(JSON.stringify(v))) }, receipts_outcome: [] });
    }
    return json(200, { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
  }

  /** The RPC over HTTP, with CORS for the pages: `endpoint` says which of the env's two it serves (D900's disagreement). */
  handler(endpoint: 'primary' | 'fallback' = 'primary'): Handler {
    return async (request) => {
      const cors = { 'access-control-allow-origin': request.headers.get('origin') ?? '*', 'access-control-allow-methods': 'POST, OPTIONS', 'access-control-allow-headers': 'content-type' };
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
      if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });
      const res = this.rpc(await request.json().catch(() => null), endpoint);
      for (const [k, v] of Object.entries(cors)) res.headers.set(k, v);
      return res;
    };
  }
}
