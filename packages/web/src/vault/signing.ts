// What the vault signs (docs/batch-b-spec.md "Signing and approval", "What gets signed"). A sign request first becomes
// an approval subject (@hana-id/core protocol.ts approvalContent: exactly the bytes that get signed, or hashed into what
// gets signed, plus the network context); the approval popup decodes those bytes itself and the approval digest binds
// them. After an approval (or an accepted auto-approve policy) the vault signs from the same parsed request. Each chain
// key is derived from PRK per signature (withChainKey, HKDF-Expand) and zeroed in `finally`.
import {
  APPROVAL_KIND,
  type ApprovalSubject,
  ErrorCode,
  type PortRequest,
  type PortResultMap,
  type SignMethod,
  approvalChain,
  approvalContent,
  bytesEqual,
  from0xHex,
  HASH_MESSAGE_OFF_RULE,
  TEST_APP_HASH_RULE,
  TEST_APP_NETWORK_RULE,
  mainnetNotAllowedLine,
  TEST_APP_RAW_RULE,
  isBlindHashRequest,
  hashTypedData,
  mainnetOfRequest,
  normalizeTypedData,
  personalSign,
  signEvmDigest,
  signEvmTransaction,
  base64Decode,
  decodeNearDelegateAction,
  decodeNearTransaction,
  isNearImplicitAccountId,
  nearImplicitPublicKey,
  nearRelaysDelegate,
  nearTestAppDelegateProblem,
  type NearDelegateAction,
  signNearDelegateAction,
  signNearTransaction,
  signNep413Message,
  type NearPublicKey,
  classifySolanaMessage,
  decodeSolanaMessage,
  isSolanaAddress,
  solanaSodaxDataAllowed,
  solanaSodaxTransaction,
  type SolanaSodaxOptions,
  SOLANA_REFUSALS,
  SOLANA_TOKEN_REFUSALS,
  signSolanaMessage,
  signSolanaTransfer,
  solanaTransaction,
  type SolanaNetwork,
  isSolanaNetwork,
  type SuiNetwork,
  isSuiNetwork,
  decodeSuiTransactionData,
  classifySuiMessage,
  isSuiAddress,
  signSuiPersonalMessage,
  signSuiTransfer,
  SUI_MAINNET_CHAIN_IDENTIFIER,
  SUI_TOKEN_REFUSALS,
  type SodaxSuiWholeCoinAmount,
  type SuiSodaxOptions,
  suiTransaction,
} from '@hana-id/core';
import { withChainKey } from '@hana-id/core/derivation';
import { type WalletProof, type WalletProofContext, signWalletProof, walletProofMessage } from '@hana-id/core/identity';
import { isSponsorDomain } from '@hana-id/core/evm-sponsor';
import { type DemoAssessment, MAINNET_DEMO, MAINNET_DEMO_SWAP_FLOOR_PERCENT, type MainnetDemoPriceBook, assessMainnetDemo, formatUsd, mainnetDemoConfig, usdMicrosToString } from '@hana-id/core/mainnet-demo';
import {
  parseStellarAuthPreimage,
  parseStellarEnvelope,
  signStellarAuthEntry,
  signStellarMessage,
  signStellarRaw,
  signStellarTransaction,
} from '@hana-id/core/signers/stellar';
import { REQUEST_NOT_SIGNED, VaultError } from './errors.ts';

/**
 * The session's addresses: Stellar and EVM, NEAR's implicit account id (D720; absent only in old test doubles), and
 * the Solana address (only in a build with the manifest's `solana` switch on), and the Sui address (only with the
 * `sui` switch on).
 */
export interface SigningAddresses {
  stellar: string;
  evm: string;
  near?: string;
  solana?: string;
  sui?: string;
}

export type SignRequest = Extract<PortRequest, { method: SignMethod }>;

/** The account under the path's key_index (fixed at 0 in the MVP; other values reserved). */
const ACCOUNT = 0;

const sameEvm = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

export interface SubjectRules {
  /** The app's raw-signing setting in force (the vault re-reads it before a raw request or a blind hash message). */
  rawSign: 'off' | 'approval';
  /** A pk_test_ app: mainnet chains are refused (docs/decisions.md D39, @hana-id/core networks.ts). */
  testApp: boolean;
  /**
   * The mainnet demo exception (D428): set only when this vault's build is a dev testnet build and the app's
   * `mainnetDemo` was confirmed on (vault.ts freshMainnetDemo); `nowMs` is the server-corrected time a fixed price's
   * validity is checked against, `prices` the book the request is valued with (D436). Null: every mainnet is refused
   * for a test app, by the test-app network rule. `sonic`: the vault's one Sonic switch (core mainnetDemoSonicOn); only exactly `true`
   * reads the request with the Sonic config (146 and the listing's Sonic member); else 146 is any other mainnet.
   */
  mainnetDemo?: { nowMs: number; prices: MainnetDemoPriceBook; sonic?: boolean } | null;
  /**
   * EVM digests a raw request may never be (D179): the session's own identity wallet-proof digest, so an approved raw
   * signature can't stand in for a wallet proof.
   */
  reservedEvmDigests?: readonly Uint8Array[];
  /**
   * Solana phase 3 (D1113 points 5 and 7): set only when this build can run the token-send check that holds Approve
   * (phase 3b: a build with the manifest's `solana.preview` providers, and a window that keeps Approve off until both
   * agree the send is exact). Absent, every token send is refused before any popup (`solana_token_check_off`), so the
   * rule can't be switched off by leaving the providers out. Set by vault.ts `solanaTokenRules` (phase 3b) in a build
   * with `solana.preview`.
   */
  solanaTokenSends?: true;
  /**
   * Sui phase 3, as Solana's: set only when this build can run the token-send check that holds Approve (phase 3b: a
   * build with the manifest's `sui.preview` providers, and a window that keeps Approve off until both agree the send
   * is exact). Absent, every Sui token send is refused before any popup (`sui_token_check_off`), after the rule's own
   * refusals, so the rule can't be switched off by leaving the providers out. Set by vault.ts `suiTokenRules` (phase
   * 3b) in a build with `sui.preview`.
   */
  suiTokenSends?: true;
  /**
   * M3d: set only by a demo build (a test app in a dev testnet env) whose env has the `solana.mainnet.demoSends` flag,
   * a working Solana mainnet view, and the test-send check (D1165) wired for Solana (vault.ts solanaMainnetRules).
   * Absent, every Solana request naming mainnet is refused before any popup (`mainnet_not_allowed`), for every app.
   */
  solanaMainnet?: true;
  /**
   * M3e, as `solanaMainnet` for Sui: set only by a demo build whose env has the `sui.mainnet.demoSends` flag, a working
   * Sui mainnet view, and the test-send check wired for Sui (vault.ts suiMainnetRules). Absent, every Sui request naming
   * mainnet is refused before any popup (`mainnet_not_allowed`), for every app.
   */
  suiMainnet?: true;
  /**
   * M5f: the staff demo's Sodax deposits from Sui. Set only by vault.ts suiSodaxRules: a demo build whose env has `sui`
   * and Sui mainnet's view, with the build's `suiMainnet` rule, while the app's staff switch is on (sign(), read fresh)
   * or its decision waits for sign() (the early check). `nowMs` is the server-corrected time a swap's deadline is
   * checked against. With it, and only for a Sui mainnet request the demo's rule lets on (suiMainnetAllowed), the
   * signing rule also reads a Sodax swap or bridge from the session's own Sui address, its payout bound to the
   * session's own wallets (suiSodaxOptions); the demo then signs it only under a live, signed entry and its cap.
   * Absent: the plain and token rules only, as before (a Sodax deposit is `sui_move_call`).
   * M5g: `wholeCoin`, only as vault.ts read it (chain-network.ts readSuiWholeCoin: both mainnet providers, each balance
   * bound to the coin's digest): the amount of a deposit that hands over whole coins, for exactly those coins. Without
   * it such a deposit is refused (`sui_move_call`), except by the early check (`mainnetDeferred`), which leaves it to
   * sign(); with it, it is read, valued, capped and shown with that amount.
   */
  sodaxSui?: { readonly nowMs: number; readonly wholeCoin?: SodaxSuiWholeCoinAmount };
  /**
   * M6g: the staff demo's Sodax deposits from Solana. Set only by vault.ts solanaSodaxRules: a demo build whose env has
   * `solana`, Solana mainnet's view, the build's `solanaMainnet` rule and the window's mainnet check
   * (`solanaMainnetPreview`), while the app's staff switch is on (sign(), read fresh) or its decision waits for sign()
   * (the early check). `nowMs` is the server-corrected time a swap's deadline is checked against. With it, and only for
   * a Solana mainnet request the demo's rule lets on (solanaMainnetAllowed), the signing rule also reads a Sodax swap or
   * bridge from the session's own Solana address with the request's details (`sodaxData`), its payout bound to the
   * session's own wallets (solanaSodaxOptions); the demo then signs it only under live, signed entries and its cap.
   * Absent: the plain and token rules only, as before (a Sodax deposit is refused as another program's).
   */
  sodaxSolana?: { readonly nowMs: number };
  /**
   * M3d: the early check (vault.ts refuseEarly) of a demo build's mainnet request, whose demo decision waits for sign()
   * (which reads the staff switch fresh and passes `mainnetDemo`). Lets a Solana (M3e: or Sui) mainnet request past the
   * any-app rule there, with the chain's `solanaMainnet` / `suiMainnet` still required; sign() never sets it.
   *
   * Invariant: set only for a test app. refuseEarly sets it only in a demo build (a test app in a dev testnet env), and
   * then passes `testApp: false` on purpose, so the test-app mainnet check waits for sign() instead of refusing for want of the
   * staff switch; `testApp` can't also be required here without breaking that deferral. Every path it opens is run
   * again in full by sign() with `testApp` and `mainnetDemo` before anything is signed, and the chain's mainnet rule it
   * still needs is itself set only in a demo build.
   */
  mainnetDeferred?: true;
}

/**
 * M3d: whether a Solana request naming mainnet may go on to the D39 block (which values it under the demo's cap), for
 * any app: only with the build's `solanaMainnet` rule, and either a test app under the mainnet demo (sign()) or the
 * early check that defers the demo decision to sign(). A live app, a production build, an env without `demoSends`,
 * without the mainnet view or without the test-send check never sets `solanaMainnet`, so the request is refused here.
 */
function solanaMainnetAllowed(rules: SubjectRules): boolean {
  return rules.solanaMainnet === true && demoMayGoOn(rules);
}

/** M3e: as solanaMainnetAllowed, for a Sui request naming mainnet, with the build's `suiMainnet` rule. */
function suiMainnetAllowed(rules: SubjectRules): boolean {
  return rules.suiMainnet === true && demoMayGoOn(rules);
}

/**
 * M5f: the Sodax option a Sui mainnet request is read and signed with, or undefined: only with the rules' `sodaxSui`,
 * under the demo's Sui mainnet rule, for a session with a Sui address. The receivers are the session's own wallets
 * (never the display-only `'shown'`, which the signer refuses); the listing is the demo's.
 */
export function suiSodaxOptions(rules: SubjectRules, addresses: SigningAddresses): SuiSodaxOptions | undefined {
  if (!rules.sodaxSui || !suiMainnetAllowed(rules) || addresses.sui === undefined || !isSuiAddress(addresses.sui)) return undefined;
  const wallets = {
    evm: addresses.evm,
    stellar: addresses.stellar,
    sui: addresses.sui,
    ...(addresses.solana !== undefined ? { solana: addresses.solana } : {}),
  };
  const wholeCoin = rules.sodaxSui.wholeCoin;
  return { chainIdentifier: SUI_MAINNET_CHAIN_IDENTIFIER, listing: MAINNET_DEMO, receivers: { wallets }, nowMs: rules.sodaxSui.nowMs, ...(wholeCoin ? { wholeCoin } : {}) };
}

/** What the vault's build gives suiSodaxRules (vault.ts): each must hold for the Sodax option. */
export interface SuiSodaxBuild {
  /** A test app in a dev testnet env (vault.ts demoBuild). */
  readonly demoBuild: boolean;
  /** The env has `sui`. */
  readonly sui: boolean;
  /** Sui mainnet's view was built (not refused at start-up). */
  readonly suiMainnetView: boolean;
  /** The build's Sui mainnet rule is set (vault.ts suiMainnetRules). */
  readonly suiMainnetRule: boolean;
}

/**
 * M5f: SubjectRules.sodaxSui for a request: only a Sui mainnet transaction, in a build where every one of `build`
 * holds, and only with `nowMs` (sign() gives it when the staff switch was confirmed on, the early check when it defers
 * that decision to sign(); null otherwise). Else nothing.
 */
export function suiSodaxRules(build: SuiSodaxBuild, request: SignRequest, nowMs: number | null): { sodaxSui?: { nowMs: number } } {
  if (nowMs === null || request.method !== 'sui_signTransaction' || request.params.network !== 'mainnet') return {};
  if (!build.demoBuild || !build.sui || !build.suiMainnetView || !build.suiMainnetRule) return {};
  return { sodaxSui: { nowMs } };
}

/**
 * M6g: a Solana request's details (`sodaxData`), converted once from the port's hex (lowercase, at most 8 KiB, the
 * port's check), or undefined when the request carries none. Presence is `!== undefined`: `0x` (empty details) is
 * present. Every reader in the vault (the rule, the demo, the window's field, the signer) takes these same bytes.
 */
export function requestSodaxData(request: SignRequest): Uint8Array | undefined {
  if (request.method !== 'solana_signTransaction') return undefined;
  const hex = request.params.sodaxData;
  return hex !== undefined ? from0xHex(hex) : undefined;
}

/**
 * M6g: the Sodax option a Solana mainnet request is read with, or undefined: only with the rules' `sodaxSolana`, under
 * the demo's Solana mainnet rule, for a session with a Solana address. The receivers are the session's own wallets
 * (never the display-only `'shown'`, which the signer refuses); the listing is the demo's; `data` the request's details.
 */
export function solanaSodaxOptions(rules: SubjectRules, addresses: SigningAddresses, data: Uint8Array | undefined): SolanaSodaxOptions | undefined {
  if (!rules.sodaxSolana || !solanaMainnetAllowed(rules) || addresses.solana === undefined || !isSolanaAddress(addresses.solana)) return undefined;
  const wallets = {
    evm: addresses.evm,
    stellar: addresses.stellar,
    solana: addresses.solana,
    ...(addresses.sui !== undefined ? { sui: addresses.sui } : {}),
  };
  return { listing: MAINNET_DEMO, receivers: { wallets }, nowMs: rules.sodaxSolana.nowMs, ...(data !== undefined ? { data } : {}) };
}

/** What the vault's build gives solanaSodaxRules (vault.ts): each must hold for the Sodax option. */
export interface SolanaSodaxBuild {
  /** A test app in a dev testnet env (vault.ts demoBuild). */
  readonly demoBuild: boolean;
  /** The env has `solana`. */
  readonly solana: boolean;
  /** Solana mainnet's view was built (not refused at start-up). */
  readonly solanaMainnetView: boolean;
  /** The build's Solana mainnet rule is set (vault.ts solanaMainnetRules). */
  readonly solanaMainnetRule: boolean;
  /** The window's mainnet check (the env's `solanaMainnetPreview`): the test run that holds Approve. */
  readonly solanaMainnetPreview: boolean;
}

/**
 * M6g: SubjectRules.sodaxSolana for a request: only a Solana mainnet transaction, in a build where every one of `build`
 * holds, and only with `nowMs` (sign() gives it when the staff switch was confirmed on, the early check when it defers
 * that decision to sign(); null otherwise). Else nothing.
 */
export function solanaSodaxRules(build: SolanaSodaxBuild, request: SignRequest, nowMs: number | null): { sodaxSolana?: { nowMs: number } } {
  if (nowMs === null || request.method !== 'solana_signTransaction' || request.params.network !== 'mainnet') return {};
  if (build.demoBuild !== true || build.solana !== true || build.solanaMainnetView !== true || build.solanaMainnetRule !== true || build.solanaMainnetPreview !== true) return {};
  return { sodaxSolana: { nowMs } };
}

/**
 * M6g: the Sodax option when `request` reads, with it, as a Sodax swap or bridge from the session's own Solana address
 * (the same rule approvalSubject ran); null for anything else (a plain or token send, any other request). The vault
 * asks gate 1 and sends the details to the window only then.
 */
export function solanaSodaxDeposit(request: SignRequest, subject: ApprovalSubject, rules: SubjectRules, addresses: SigningAddresses): SolanaSodaxOptions | null {
  if (request.method !== 'solana_signTransaction' || subject.kind !== 'solana_tx' || subject.address !== addresses.solana) return null;
  const network = 'solanaNetwork' in subject.context ? subject.context.solanaNetwork : undefined;
  if (network !== 'mainnet') return null;
  const sodax = solanaSodaxOptions(rules, addresses, requestSodaxData(request));
  if (!sodax) return null;
  try {
    const r = solanaSodaxTransaction(decodeSolanaMessage(subject.bytes), subject.address, 'mainnet', { sodax });
    return r.ok && r.send === 'sodax' ? sodax : null;
  } catch {
    return null;
  }
}

/** The demo half of the any-app rule: a test app under the fresh staff switch (sign()), or the early check's deferral. */
function demoMayGoOn(rules: SubjectRules): boolean {
  return rules.mainnetDeferred === true || (rules.testApp === true && rules.mainnetDemo != null);
}

/** Hana's own signing domains start with this; raw Stellar bytes that do are refused (D179). */
export const RESERVED_RAW_PREFIX = 'hana-id';
const RESERVED_RAW_PREFIX_BYTES = new TextEncoder().encode(RESERVED_RAW_PREFIX);

/** Refuses a raw request that could double as a Hana-domain signature (a wallet proof, a session proof). */
function refuseReservedRaw(request: SignRequest, rules: SubjectRules): void {
  if (request.method !== 'hana_signRaw') return;
  const p = request.params;
  const reserved =
    p.chain === 'stellar'
      ? p.bytes.length >= RESERVED_RAW_PREFIX_BYTES.length && bytesEqual(p.bytes.subarray(0, RESERVED_RAW_PREFIX_BYTES.length), RESERVED_RAW_PREFIX_BYTES)
      : (rules.reservedEvmDigests ?? []).some((d) => bytesEqual(d, p.digest));
  if (reserved) throw new VaultError(ErrorCode.unauthorized, 'This raw request is in one of Journear Passport’s own signing domains and is never signed', { reason: 'raw_reserved_domain' });
}

/**
 * A message that is a blind hash (`isBlindHashRequest`) follows the raw-signing rule: refused for a test app (reason
 * `hash_message_not_allowed_for_test_apps`), and for a live app while its raw signing is off (reason `hash_message_off`).
 */
function refuseBlindHash(request: SignRequest, rules: SubjectRules): void {
  if (!isBlindHashRequest(request)) return;
  if (rules.testApp) throw new VaultError(ErrorCode.unauthorized, TEST_APP_HASH_RULE, { reason: 'hash_message_not_allowed_for_test_apps' });
  if (rules.rawSign !== 'approval') throw new VaultError(ErrorCode.unauthorized, HASH_MESSAGE_OFF_RULE, { reason: 'hash_message_off' });
}

/**
 * The approval subject of a sign request for this vault's addresses. Throws VaultError 4100 when the request names
 * another address, when raw signing is off (for a raw request, or a message that is a blind hash: reason
 * `hash_message_off`), when a test app asks for a mainnet (reason `mainnet_not_allowed`), for a raw signature (reason
 * `raw_not_allowed_for_test_apps`) or for a blind hash message (reason `hash_message_not_allowed_for_test_apps`), or when
 * the request can't be signed as given (malformed typed data, non-canonical XDR, an envelope that doesn't parse for its
 * network).
 */
/**
 * evm_sendSponsored never goes through approvalSubject or signRequest: its subject is built from the API's prepare
 * answer and the build (vault/evm-sponsor.ts, D855). Refused here (4200) so no path can sign one generically.
 */
export const SPONSORED_ELSEWHERE = 'A sponsored action has its own flow';

/**
 * Why typed data in a pinned delegate's EIP-712 domain is refused on eth_signTypedData_v4 (D833, reason
 * `sponsor_domain_reserved`): once an account is delegated, such a signature would run calls as it, outside the
 * sponsored approval. Refused before any popup or policy, on the same normalized object the signer hashes.
 */
export const SPONSOR_DOMAIN_RULE = 'Journear doesn’t sign typed data for its account helper’s domain here: sponsored actions have their own approval';

const sponsorDomainRefusal = (): VaultError => new VaultError(ErrorCode.unauthorized, SPONSOR_DOMAIN_RULE, { reason: 'sponsor_domain_reserved' });

export function approvalSubject(request: SignRequest, addresses: SigningAddresses, rules: SubjectRules): ApprovalSubject {
  // Before anything else: a sponsored action is never built or signed here (D855). Refused like an unknown method.
  if (request.method === 'evm_sendSponsored') throw new VaultError(ErrorCode.unsupportedMethod, SPONSORED_ELSEWHERE);
  // A test app never signs raw (D39): a raw digest can be a mainnet transaction's hash. Before the app's setting.
  if (request.method === 'hana_signRaw' && rules.testApp) throw new VaultError(ErrorCode.unauthorized, TEST_APP_RAW_RULE, { reason: 'raw_not_allowed_for_test_apps' });
  if (request.method === 'hana_signRaw' && rules.rawSign !== 'approval') throw new VaultError(ErrorCode.unauthorized, 'Raw signing is off for this app', { reason: 'raw_sign_off' });
  // A message that is a blind hash (32 bytes, or text that is only a 32-byte hash in hex) follows the same rule: it can
  // authorise anything its verifier ties to it, a mainnet action included, and the window can't say what. EVM and
  // Stellar here; Solana and Sui after their own message rule (below), whose refusals come first.
  if (request.method !== 'solana_signMessage' && request.method !== 'sui_signPersonalMessage') refuseBlindHash(request, rules);
  refuseReservedRaw(request, rules);
  const chain = approvalChain(request);
  if (chain === 'near' && !isNearImplicitAccountId(addresses.near)) throw new VaultError(ErrorCode.unsupportedMethod, 'This session has no NEAR account');
  if (chain === 'solana' && (addresses.solana === undefined || !isSolanaAddress(addresses.solana))) throw new VaultError(ErrorCode.unsupportedMethod, 'This session has no Solana address');
  if (chain === 'sui' && (addresses.sui === undefined || !isSuiAddress(addresses.sui))) throw new VaultError(ErrorCode.unsupportedMethod, 'This session has no Sui address');
  const address =
    chain === 'stellar' ? addresses.stellar : chain === 'near' ? (addresses.near as string) : chain === 'solana' ? (addresses.solana as string) : chain === 'sui' ? (addresses.sui as string) : addresses.evm;
  switch (request.method) {
    case 'stellar_signTransaction':
    case 'stellar_signAuthEntry':
    case 'stellar_signMessage':
      if (request.params.address !== undefined && request.params.address !== addresses.stellar) throw addressMismatch();
      break;
    case 'personal_sign':
      if (!sameEvm(request.params[1], addresses.evm)) throw addressMismatch();
      break;
    case 'eth_signTypedData_v4':
      if (!sameEvm(request.params[0], addresses.evm)) throw addressMismatch();
      break;
    case 'eth_signTransaction': {
      const from = (request.params.tx as { from?: unknown }).from;
      if (from !== undefined && (typeof from !== 'string' || !sameEvm(from, addresses.evm))) throw addressMismatch();
      break;
    }
    default:
      break;
  }
  let content: ReturnType<typeof approvalContent>;
  let sponsorDomain = false;
  try {
    content = approvalContent(request);
    // Refuse what the signer would refuse before anything is shown: typed data must normalize, and Stellar XDR must be
    // canonical for its network (the popup decodes these same bytes).
    if (request.method === 'eth_signTypedData_v4') sponsorDomain = isSponsorDomain(normalizeTypedData(request.params[1]));
    if (request.method === 'stellar_signTransaction') parseStellarEnvelope(request.params.xdr, request.params.networkPassphrase);
    if (request.method === 'stellar_signAuthEntry') parseStellarAuthPreimage(request.params.preimageXdr, request.params.networkPassphrase);
  } catch {
    throw new VaultError(ErrorCode.unauthorized, 'The request is malformed', { reason: 'invalid_request' });
  }
  if (sponsorDomain) throw sponsorDomainRefusal();
  // Solana: only a plain SOL send (phase 1) or a token send (phase 3) from this address, refused here before any popup
  // in the rule's words (solana/token.ts solanaTransaction; the window and the signer check the same rule again). A
  // token send also needs the build's check (rules.solanaTokenSends): without it, no token send.
  if (request.method === 'solana_signTransaction') {
    // M3d, for every app, before the bytes are read: a mainnet request goes on only under the demo's rule. The D39 block
    // below then values it (a test app's only; `mainnetDeferred` is the early check's, which sign() repeats in full).
    if (request.params.network === 'mainnet' && !solanaMainnetAllowed(rules)) {
      throw new VaultError(ErrorCode.unauthorized, mainnetNotAllowedLine('solana'), { reason: 'mainnet_not_allowed', chain: 'solana', network: 'mainnet' });
    }
    const message = decodeSolanaMessage(content.bytes);
    // The details, converted once (requestSodaxData): what this rule, the demo below and the signer all read.
    const data = requestSodaxData(request);
    // A Sodax deposit's details (`sodaxData`) beside anything but a call to Sodax's asset manager on mainnet: refused in
    // the rule's words (core solanaSodaxDataAllowed, the rule's own test), whatever else the message is.
    if (data !== undefined && !solanaSodaxDataAllowed(message, request.params.network)) {
      throw new VaultError(ErrorCode.unauthorized, SOLANA_REFUSALS.solana_other_program, { reason: 'solana_other_program', chain: 'solana' });
    }
    // M6g: a Sodax swap or bridge from Solana only with the demo's Sodax option (solanaSodaxOptions), read whole with the
    // details; the demo's block below then signs it only under live, signed entries and the cap. Without the option every
    // request is read exactly as before (a deposit is another program's, with or without its details). No details:
    // `solana_sodax_needs_data`, the Tech Lead's line, before any popup.
    const sodax = request.params.network === 'mainnet' ? solanaSodaxOptions(rules, addresses, data) : undefined;
    const checked = sodax ? solanaSodaxTransaction(message, address, 'mainnet', { sodax }) : solanaTransaction(message, address, request.params.network);
    if (!checked.ok) {
      // A Sodax deposit the reader read but couldn't accept (a payout to another wallet, a foreign hub wallet, an
      // unlisted asset, …) is refused in the demo's own words and reason, as its assessment maps the reading.
      if (sodax && 'unread' in checked && checked.unread) {
        const assessed = assessMainnetDemo({ kind: APPROVAL_KIND[request.method], chain, address, ...content }, sodax.nowMs, rules.mainnetDemo?.prices, sodax.receivers, undefined, data);
        if (!assessed.ok) throw demoRefusal(assessed, { chain: 'solana', network: 'mainnet' });
      }
      throw new VaultError(ErrorCode.unauthorized, checked.message, { reason: checked.reason, chain: 'solana' });
    }
    if (checked.send === 'token' && rules.solanaTokenSends !== true) throw new VaultError(ErrorCode.unauthorized, SOLANA_TOKEN_REFUSALS.solana_token_check_off, { reason: 'solana_token_check_off', chain: 'solana' });
  }
  // Solana, phase 2a: only readable text or an off-chain message for this address alone, refused here before any popup
  // in the rule's words (solana/message.ts classifySolanaMessage; the window and the signer check the same rule again).
  if (request.method === 'solana_signMessage') {
    const checked = classifySolanaMessage(content.bytes, address);
    if (!checked.ok) throw new VaultError(ErrorCode.unauthorized, checked.message, { reason: checked.reason, chain: 'solana' });
    refuseBlindHash(request, rules);
  }
  // Sui: only a plain SUI send (phase 1) or a token send (phase 3) from this address, its fee from its own coins or
  // testnet SUI balance, refused before any popup in the rule's words (sui/token.ts suiTransaction; the window and the
  // signer check the same rule again). A token send also needs the build's check (rules.suiTokenSends): without it, no
  // token send.
  if (request.method === 'sui_signTransaction') {
    // M3e, as Solana's (M3d), for every app, before the bytes are read: a mainnet request goes on only under the demo's
    // rule. The D39 block below then values it (a test app's only; `mainnetDeferred` is the early check's, which sign()
    // repeats in full).
    if (request.params.network === 'mainnet' && !suiMainnetAllowed(rules)) {
      throw new VaultError(ErrorCode.unauthorized, mainnetNotAllowedLine('sui'), { reason: 'mainnet_not_allowed', chain: 'sui', network: 'mainnet' });
    }
    let tx: ReturnType<typeof decodeSuiTransactionData>;
    try {
      tx = decodeSuiTransactionData(content.bytes);
    } catch {
      throw new VaultError(ErrorCode.unauthorized, 'The request is malformed', { reason: 'invalid_request' });
    }
    // M5f: a Sodax swap or bridge from Sui only with the demo's Sodax option (suiSodaxOptions); the demo's block below
    // then signs it only under a live, signed entry and the cap. Every other request is read exactly as before.
    const sodax = request.params.network === 'mainnet' ? suiSodaxOptions(rules, addresses) : undefined;
    const checked = sodax ? suiTransaction(tx, address, 'mainnet', { sodax }) : suiTransaction(tx, address, request.params.network);
    if (!checked.ok) {
      // A Sodax deposit the reader read but couldn't accept (a payout to another wallet, a foreign hub wallet, an
      // unlisted asset, …) is refused in the demo's own words and reason, as its assessment maps the reading
      // (mainnet_demo_wrong_destination, mainnet_demo_unpriced, mainnet_demo_unknown_call), not as a plain Move call.
      if (sodax && checked.unread) {
        const assessed = assessMainnetDemo({ kind: APPROVAL_KIND[request.method], chain, address, ...content }, sodax.nowMs, rules.mainnetDemo?.prices, sodax.receivers, sodax.wholeCoin);
        if (!assessed.ok) throw demoRefusal(assessed, { chain: 'sui', network: 'mainnet' });
      }
      // M5g: a deposit of whole coins whose amount isn't read yet goes on only from the early check, which leaves it to
      // sign() (that reads the amount from both providers first); anywhere else it is refused as before.
      const later = sodax && checked.wholeCoin && !sodax.wholeCoin && rules.mainnetDeferred === true;
      if (!later) throw new VaultError(ErrorCode.unauthorized, checked.message, { reason: checked.reason, chain: 'sui' });
    } else if (checked.send === 'token' && rules.suiTokenSends !== true) throw new VaultError(ErrorCode.unauthorized, SUI_TOKEN_REFUSALS.sui_token_check_off, { reason: 'sui_token_check_off', chain: 'sui' });
  }
  // Sui, phase 2a: only readable text, and a sign-in only for this address (D1120), refused here before any popup in
  // the rule's words (sui/message.ts classifySuiMessage; the window and the signer check the same rule again).
  if (request.method === 'sui_signPersonalMessage') {
    const checked = classifySuiMessage(content.bytes, address);
    if (!checked.ok) throw new VaultError(ErrorCode.unauthorized, checked.message, { reason: checked.reason, chain: 'sui' });
    refuseBlindHash(request, rules);
  }
  // NEAR: the bytes must decode (codec.ts, strict), and name this account and its key as the signer (D722).
  if (request.method === 'near_signTransaction' || request.method === 'near_signDelegateAction') {
    let signer: { account: string; key: NearPublicKey };
    let relays = false;
    let delegate: NearDelegateAction | null = null;
    try {
      if (request.method === 'near_signTransaction') {
        const tx = decodeNearTransaction(content.bytes);
        signer = { account: tx.signerId, key: tx.publicKey };
        relays = nearRelaysDelegate(tx);
      } else {
        const da = decodeNearDelegateAction(content.bytes);
        signer = { account: da.senderId, key: da.publicKey };
        delegate = da;
      }
    } catch {
      throw new VaultError(ErrorCode.unauthorized, 'The request is malformed', { reason: 'invalid_request' });
    }
    if (signer.account !== address || signer.key.type !== 'ed25519' || !bytesEqual(signer.key.bytes, nearImplicitPublicKey(address))) throw addressMismatch();
    // H1 of the review: the signer of a transaction relaying a delegate action prepays the delegate's deposits.
    if (relays) throw new VaultError(ErrorCode.unauthorized, NEAR_RELAYED_DELEGATE_RULE, { reason: 'near_relayed_delegate' });
    // A test app's delegate action names no network and could be kept and replayed elsewhere (D729): only calls and
    // transfers to *.testnet accounts, which a replay on mainnet can't reach (nearTestAppDelegateProblem).
    if (delegate && rules.testApp) {
      const problem = nearTestAppDelegateProblem(delegate);
      if (problem) throw new VaultError(ErrorCode.unauthorized, `${problem.message}. ${TEST_APP_NETWORK_RULE}`, { reason: problem.reason, chain: 'near' });
    }
  }
  const subject: ApprovalSubject = { kind: APPROVAL_KIND[request.method], chain, address, ...content };
  // Before any popup or policy: a test app's keys come from the testnet MPC and must never sign for a mainnet, except
  // under the mainnet demo (D428), which signs only what it can value under its cap.
  if (rules.testApp) {
    const mainnet = mainnetOfRequest(request);
    if (mainnet) {
      // The mainnet demo covers Base, Arbitrum, Sonic under its switch, Stellar's public network and, with the build's rule (checked above),
      // Solana and Sui mainnet: NEAR mainnet is always refused (D726).
      if (!rules.mainnetDemo || mainnet.chain === 'near') throw new VaultError(ErrorCode.unauthorized, mainnetNotAllowedLine(mainnet.chain), { reason: 'mainnet_not_allowed', ...mainnet });
      // The session's own addresses (EVM and Stellar, plus Solana and Sui where it has them); this call binds them: a Sodax bridge or swap must deliver to this user's own wallet on the other chain.
      // M5g: a Sui deposit of whole coins is valued with the amount both providers gave for exactly its coins.
      // M6g: a Solana deposit is valued with the request's details (the same bytes the rule read above).
      const assessed = assessMainnetDemo(subject, rules.mainnetDemo.nowMs, rules.mainnetDemo.prices, { wallets: addresses }, rules.sodaxSui?.wholeCoin, requestSodaxData(request), mainnetDemoConfig(rules.mainnetDemo.sonic));
      if (!assessed.ok) throw demoRefusal(assessed, mainnet);
    }
  }
  return subject;
}

/**
 * The 4100 a mainnet demo refusal answers: the reason, the network and, over the cap, the value and the cap; a Solana
 * or Sui refusal's short line keeps its case in `detail` and the unpriced token in `token`, for developers (M3c); under
 * a swap's floor (D1174), the deposit's value (rounded up), the minimum's (rounded down), both exact dollars, the
 * minimum as a percentage of the deposit (rounded down) and the floor, for a developer: never in the user's sentence.
 */
export function demoRefusal(a: Extract<DemoAssessment, { ok: false }>, mainnet: NonNullable<ReturnType<typeof mainnetOfRequest>>): VaultError {
  const message = a.reason === 'mainnet_not_allowed' ? mainnetNotAllowedLine(mainnet.chain) : a.message;
  return new VaultError(ErrorCode.unauthorized, message, {
    reason: a.reason,
    ...mainnet,
    ...(a.usdMicros !== undefined ? { usd: formatUsd(a.usdMicros), capUsd: formatUsd(MAINNET_DEMO.txCapUsdMicros) } : {}),
    ...(a.detail !== undefined ? { detail: a.detail } : {}),
    ...(a.token !== undefined ? { token: a.token } : {}),
    ...(a.swapFloor
      ? {
          inputUsd: usdMicrosToString(a.swapFloor.inputUsdMicros),
          minimumUsd: usdMicrosToString(a.swapFloor.minimumUsdMicros),
          minimumPercent: `${(a.swapFloor.ratioBps / 100n).toString()}.${(a.swapFloor.ratioBps % 100n).toString().padStart(2, '0')}`,
          floorPercent: MAINNET_DEMO_SWAP_FLOOR_PERCENT.toString(),
        }
      : {}),
  });
}

/** The reasons a mainnet demo refusal carries (`mainnet_not_allowed` stays D39's). */
export const MAINNET_DEMO_REFUSALS: ReadonlySet<string> = new Set(['mainnet_demo_unknown_call', 'mainnet_demo_unpriced', 'mainnet_demo_wrong_destination', 'mainnet_demo_over_cap', 'mainnet_demo_prices_stale', 'mainnet_demo_low_minimum']);

/** What the launcher flashes when the vault refuses a mainnet demo request (in Journear Passport's own UI, at most 80 characters). */
export function demoRefusalFlash(reason: string): string {
  switch (reason) {
    case 'mainnet_demo_over_cap':
      return `Refused: over Journear’s ${formatUsd(MAINNET_DEMO.txCapUsdMicros)} mainnet demo limit per transaction`;
    case 'mainnet_demo_unpriced':
      return 'Refused: Journear has no price for an asset this moves (mainnet demo)';
    case 'mainnet_demo_prices_stale':
      return 'Refused: Journear’s mainnet demo prices need a review';
    case 'mainnet_demo_wrong_destination':
      return 'Refused: this sends funds to a wallet that isn’t yours (mainnet demo)';
    case 'mainnet_demo_low_minimum':
      return 'Refused: this swap could return much less than it takes.';
    default:
      return 'Refused: Journear can’t tell how much this mainnet request moves';
  }
}

/** Why a NEAR transaction that relays a delegate action is refused (`near_relayed_delegate`). */
export const NEAR_RELAYED_DELEGATE_RULE = 'Journear doesn’t sign a NEAR transaction that relays a delegate action: its signer pays every deposit inside it';

const addressMismatch = (): VaultError => new VaultError(ErrorCode.unauthorized, 'The request names another address');

/**
 * The network a Solana or Sui transaction is signed for (M3c, PR 542's review): the approved subject's context, never
 * the page's request alone. The request is re-read at signing time, so it must still name the same network; if it
 * doesn't, nothing is signed.
 */
function approvedSolanaNetwork(subject: ApprovalSubject, requested: string): SolanaNetwork {
  const n = 'solanaNetwork' in subject.context ? subject.context.solanaNetwork : undefined;
  if (n === undefined || !isSolanaNetwork(n) || n !== requested) throw new Error('The request changed after approval');
  return n;
}
function approvedSuiNetwork(subject: ApprovalSubject, requested: string): SuiNetwork {
  const n = 'suiNetwork' in subject.context ? subject.context.suiNetwork : undefined;
  if (n === undefined || !isSuiNetwork(n) || n !== requested) throw new Error('The request changed after approval');
  return n;
}

/**
 * M3d: the mainnet demo's wallet proof of a Solana (M3e: or Sui) mainnet signature (the M3 plan, section 1.6): made by
 * the same key, in the same derivation, as the signature, for `ctx` (the session's), and handed to `take` as public
 * bytes. It proves the session controls the address; it is not tied to the transaction. Only for a Solana or Sui
 * transaction whose approved network is mainnet; nothing else asks for one.
 */
export interface DemoProofRequest {
  readonly ctx: WalletProofContext;
  readonly take: (proof: WalletProof) => void;
}

/**
 * Signs `request` with the key derived from `prk`. `subject` is the approved (or auto-approved) subject; the request is
 * re-checked against it, so the signature covers exactly the approved bytes and network. `demoProof` (M3d): for an
 * approved Solana or Sui mainnet transaction, the wallet proof the demo's report carries, made with the same key.
 * `suiSodax` (M5f): the Sodax option checkSuiNetwork returned for this subject, only after both mainnet providers
 * vouched; never built here. `solanaSodax` (M6g): for a Sodax deposit from Solana, after gate 1 passed twice; the demo's
 * assessment then runs again here on the same bytes and details before the key is derived.
 */
/**
 * M6g: what the vault gives the signer for a Sodax deposit from Solana: the receivers of the option its rule and gate 1
 * ran with (the session's own wallets, never `'shown'`), and the demo's time and prices read fresh after the popup, the
 * cap's inputs. Never the details: the signer takes them from the request itself (requestSodaxData).
 */
export interface SolanaSodaxSigning {
  readonly receivers: SolanaSodaxOptions['receivers'];
  readonly nowMs: number;
  readonly prices: MainnetDemoPriceBook;
}

export function signRequest(prk: Uint8Array, request: SignRequest, subject: ApprovalSubject, demoProof?: DemoProofRequest, suiSodax?: SuiSodaxOptions | null, solanaSodax?: SolanaSodaxSigning | null): PortResultMap[SignMethod] {
  const again = approvalContent(request);
  if (!bytesEqual(again.bytes, subject.bytes)) throw new Error('The request changed after approval');
  try {
    switch (request.method) {
      case 'stellar_signTransaction': {
        const { xdr, networkPassphrase } = request.params;
        return withChainKey(prk, 'stellar', ACCOUNT, (seed) => signStellarTransaction(seed, xdr, networkPassphrase));
      }
      case 'stellar_signAuthEntry': {
        const { preimageXdr, networkPassphrase } = request.params;
        return withChainKey(prk, 'stellar', ACCOUNT, (seed) => signStellarAuthEntry(seed, preimageXdr, networkPassphrase));
      }
      case 'stellar_signMessage': {
        const message = request.params.message;
        return withChainKey(prk, 'stellar', ACCOUNT, (seed) => signStellarMessage(seed, typeof message === 'string' ? message : Uint8Array.from(message)));
      }
      case 'eth_signTransaction': {
        const tx = request.params.tx;
        return withChainKey(prk, 'evm', ACCOUNT, (d) => signEvmTransaction(d, tx));
      }
      case 'personal_sign': {
        const message = from0xHex(request.params[0]);
        return withChainKey(prk, 'evm', ACCOUNT, (d) => personalSign(d, message));
      }
      case 'eth_signTypedData_v4': {
        // The single EIP-712 parser: the vault hashes the same normalized object the popup rendered, and checks that
        // very object against the delegate's domain (D833) once more.
        const normalized = normalizeTypedData(request.params[1]);
        if (isSponsorDomain(normalized)) throw sponsorDomainRefusal();
        const digest = hashTypedData(normalized);
        return withChainKey(prk, 'evm', ACCOUNT, (d) => `0x${Array.from(signEvmDigest(d, digest), (b) => b.toString(16).padStart(2, '0')).join('')}` as `0x${string}`);
      }
      case 'hana_signRaw': {
        const params = request.params;
        if (params.chain === 'stellar') return { signature: withChainKey(prk, 'stellar', ACCOUNT, (seed) => signStellarRaw(seed, params.bytes)) };
        return { signature: withChainKey(prk, 'evm', ACCOUNT, (d) => signEvmDigest(d, params.digest)) };
      }
      case 'near_signTransaction': {
        const bytes = base64Decode(request.params.transaction);
        return withChainKey(prk, 'near', ACCOUNT, (seed) => signNearTransaction(seed, bytes));
      }
      case 'near_signDelegateAction': {
        const bytes = base64Decode(request.params.delegateAction);
        return withChainKey(prk, 'near', ACCOUNT, (seed) => signNearDelegateAction(seed, bytes));
      }
      case 'near_signMessage': {
        // The approved bytes: NEP-413's tag and payload, rebuilt from the request just above and compared.
        const bytes = again.bytes;
        const signed = withChainKey(prk, 'near', ACCOUNT, (seed) => signNep413Message(seed, bytes));
        if (signed.accountId !== subject.address) throw new Error('The NEAR key is not the session’s account');
        return signed;
      }
      case 'solana_signTransaction': {
        // The approved bytes: the message, re-decoded and re-checked by the signer against the plain-send and token-send
        // rules from this key's own address, so it signs only a message whose fee payer is the key's (the subject's)
        // address. (The token-send check, rules.solanaTokenSends, was required by approvalSubject before the popup.)
        // The network is the approved subject's (approvedSolanaNetwork): it picks the token list and the offline
        // other-network refusal; the binding to a cluster was the provider check before the popup.
        const bytes = again.bytes;
        const network = approvedSolanaNetwork(subject, request.params.network);
        // M6g: the details from this same request, converted once; the cap below and the signer read these bytes.
        const data = requestSodaxData(request);
        let options: { sodax?: SolanaSodaxOptions } = {};
        if (data !== undefined || solanaSodax) {
          // Details, or the Sodax option, only for a mainnet request with the option the vault built from the session's
          // own wallets: anything else (details without the option, the option off mainnet, display-only receivers) is
          // refused before the key is derived, as before M6g.
          if (!solanaSodax || network !== 'mainnet' || solanaSodax.receivers === 'shown') throw new Error(SOLANA_REFUSALS.solana_other_program);
          const sodax: SolanaSodaxOptions = { listing: MAINNET_DEMO, receivers: solanaSodax.receivers, nowMs: solanaSodax.nowMs, ...(data !== undefined ? { data } : {}) };
          // The demo's whole assessment (its reading, live entries, the cap with the fee, a swap's floor) on these bytes
          // and these details, with the session's wallets, immediately before the signer: the signer itself has no cap.
          const assessed = assessMainnetDemo(subject, solanaSodax.nowMs, solanaSodax.prices, solanaSodax.receivers, undefined, data);
          if (!assessed.ok) throw demoRefusal(assessed, { chain: 'solana', network: 'mainnet' });
          options = { sodax };
        }
        return withChainKey(prk, 'solana', ACCOUNT, (seed) => {
          const signed = signSolanaTransfer(seed, bytes, network, options);
          // The signer checked the fee payer is this key's address, the subject's: the proof is of that address. A proof
          // starts with the identity domain, which no Solana transaction message can (its first byte is the header).
          if (demoProof && network === 'mainnet') demoProof.take({ address: subject.address, signature: signWalletProof('solana', seed, walletProofMessage(demoProof.ctx, 'solana', subject.address)) });
          return signed;
        });
      }
      case 'solana_signMessage': {
        // The approved bytes, re-checked by the signer against the message rule from this key's own address.
        const bytes = again.bytes;
        const signed = withChainKey(prk, 'solana', ACCOUNT, (seed) => signSolanaMessage(seed, bytes));
        if (signed.address !== subject.address) throw new Error('The Solana key is not the session’s address');
        return signed;
      }
      case 'sui_signTransaction': {
        // The approved bytes: the transaction, re-decoded and re-checked by the signer against the plain-send and
        // token-send rules from this key's own address, so it signs only a transaction whose sender and gas owner is the
        // key's address. (The token-send check, rules.suiTokenSends, was required by approvalSubject before the popup.)
        // The network is the approved subject's (approvedSuiNetwork): it ties a reservation or an expiry to it.
        const bytes = again.bytes;
        const network = approvedSuiNetwork(subject, request.params.network);
        // M5f: the Sodax option only as the vault's network check gave it back (chain-network.ts checkSuiNetwork: the
        // demo's rules, then both mainnet providers vouching for every coin); the signer reads the deposit again with
        // it and requires the live entry. Without it a Sodax deposit is refused here as before.
        const sodax = network === 'mainnet' && suiSodax ? { sodax: suiSodax } : {};
        return withChainKey(prk, 'sui', ACCOUNT, (seed) => {
          const signed = signSuiTransfer(seed, bytes, network, sodax);
          // M3e: the signer checked the sender and gas owner are this key's address, the subject's: the proof is of that
          // address. A proof is a plain Ed25519 signature of a message starting with the identity domain; a Sui
          // transaction or personal message is signed only under its intent's digest, and a personal message starting
          // with the domain is refused (sui/message.ts SUI_MESSAGE_RESERVED_PREFIX).
          if (demoProof && network === 'mainnet') demoProof.take({ address: subject.address, signature: signWalletProof('sui', seed, walletProofMessage(demoProof.ctx, 'sui', subject.address)) });
          return signed;
        });
      }
      case 'sui_signPersonalMessage': {
        // The approved bytes, re-checked by the signer against the message rule, signed under the personal-message
        // intent only (sui/sign.ts).
        const bytes = again.bytes;
        const signed = withChainKey(prk, 'sui', ACCOUNT, (seed) => signSuiPersonalMessage(seed, bytes));
        if (signed.address !== subject.address) throw new Error('The Sui key is not the session’s address');
        return signed;
      }
      case 'evm_sendSponsored':
        // Never reached: approvalSubject refuses it; vault/evm-sponsor.ts signs sponsored actions.
        throw new VaultError(ErrorCode.unsupportedMethod, SPONSORED_ELSEWHERE);
    }
  } catch (e) {
    if (e instanceof VaultError) throw e;
    throw new VaultError(ErrorCode.unauthorized, REQUEST_NOT_SIGNED, { reason: 'invalid_request' });
  }
}
