/**
 * One env's build constants for the Hana pages (vault, login, callback, approve, export), generated into
 * envs.generated.ts by scripts/gen-envs.ts from envs/<name>.json. The pages are built per env with these values and
 * never read them at runtime: `signer`, `relayer` and `ckdNetworkKey` are pinned, and any inlined, API-supplied or
 * opener-supplied value that differs stops the flow. Public values only.
 */
export interface HanaEnv {
  readonly name: string;
  readonly network: 'testnet';
  readonly apiUrl: string;
  /** Origin of the key vault page (hidden iframe in partner pages). */
  readonly vaultOrigin: string;
  /** Origin of the login, callback, approval and export pages; Google redirects to `{authOrigin}/login/callback`. */
  readonly authOrigin: string;
  /** hana-signer account (`SIGNER`): in every session nonce, CKD `app_id` and vault record. */
  readonly signer: string;
  /** Relayer account (`RELAYER`), used only as `sender_account_id` when polling transactions. */
  readonly relayer: string;
  readonly rpc: string;
  /**
   * Manifest `rpcFallback` (https), when set: a second NEAR RPC the vault and the export window read from when `rpc`
   * fails or times out (never mixing answers within one read; src/near-call.ts).
   */
  readonly rpcFallback?: string;
  /**
   * Manifest `rpcFallbackSpares`, when set: more second providers, asked after `rpcFallback` only when it FAILED a
   * read that must come from two providers (a linked identity's path, a passkey, a partner's contract code hash, a
   * test app's block and key reads). Never for the plain fallback. In the vault's and the export and home pages'
   * connect-src.
   */
  readonly rpcFallbackSpares?: readonly string[];
  /** Pinned MPC CKD public key (`bls12381g2:…`). */
  readonly ckdNetworkKey: string;
  /** `isDevEnv(name)` from @hana-id/env (`local*`/`sandbox*`): dev-only privileges such as same-site Hana origins. */
  readonly devEnv: boolean;
  /**
   * Email login (manifest `emailIssuer`): the issuer's origin, which `/login/email` calls (its CSP `connect-src`),
   * and the email tokens' pinned `iss`, which the vault checks. Both or neither; without them the vault offers Google
   * only, whatever the app's `loginMethods` say.
   */
  readonly emailIssuerUrl?: string;
  readonly emailIss?: string;
  /**
   * Manifest `files.origin`, where app logos live (core logo.ts). The auth pages that show the app's name
   * show its logo only from here, and their CSP `img-src` adds this origin (src/auth/pages.ts). Unset in an env without
   * the dashboard blocks: no logo, and `img-src` stays 'self' data:.
   */
  readonly filesOrigin?: string;
  /**
   * EVM gas sponsorship, by decimal chain ID: the delegate contract the vault may authorize (EIP-7702) and the relayer
   * every signed batch names, and the chain's public RPC endpoints (manifest `rpc`, `rpcFallback`: no keys), from which
   * the vault reads the account's code and transaction count itself before it signs an authorization (a chain
   * without `rpc` is not sponsored by the vault). Generated only after the delegate was checked against the pinned,
   * reviewed delegates.
   * Absent: no chain is sponsored in this env.
   */
  readonly evmSponsor?: Readonly<Record<string, { readonly delegate: string; readonly relayer: string; readonly rpc?: string; readonly rpcFallback?: string }>>;
  /**
   * Journear's reviewed NEAR contracts in this env, by contract: the manifest's `near.demoStamps` and
   * `near.demoGuestbook`, generated only for an env where core records them as deployed from the reviewed source and
   * locked (`REVIEWED_NEAR_DEPLOYS`). The approval window reads exactly their reviewed calls in plain words, naming
   * the contract as checked by Journear. Absent: every NEAR call reads as any other.
   */
  readonly nearReviewed?: Readonly<{ readonly stamps?: string; readonly guestbook?: string }>;
  /**
   * The approval window's EVM transaction preview (manifest `evm.preview`), by decimal chain ID: the two
   * public providers, run by different companies, the window asks to try a transaction out before the user approves
   * it (no keys). The window's CSP `connect-src` names exactly their origins. Absent: the switch is off; the window
   * shows no preview, fetches nothing for it, and its CSP is as without it.
   */
  readonly evmPreview?: Readonly<Record<string, { readonly rpc: string; readonly rpcFallback: string }>>;
  /**
   * The same preview on the staff mainnet demo's mainnets (manifest `evm.mainnet.preview`), by decimal chain ID: two
   * public mainnet providers, run by different companies. A build constant, only in a testnet dev build. The window
   * asks them only for a request it has itself found to be the demo's: the vault opened it under the mainnet demo, and
   * the window's own assessment of the bytes accepts it (approve-page.ts). It never blocks Approve: as on the test
   * networks, a press may wait up to 2 to 3 s for a run and be asked once more when the result got worse, and it never
   * changes the demo's decision. `/approve`'s CSP `connect-src` names their origins. Absent (every build today): no mainnet
   * preview, no fetch for one, and the window's CSP is as without it.
   */
  readonly evmMainnetPreview?: Readonly<Record<string, { readonly rpc: string; readonly rpcFallback: string }>>;
  /**
   * Passkey sign-in (the env manifest's `passkey` block): the passkey domain, always `authOrigin`'s exact host.
   * Absent: passkeys are off in this env, and no page reaches any passkey code. One of the window's two locks on its
   * passkey button (the other: the app's methods); nothing reads it yet.
   */
  readonly passkey?: Readonly<{ readonly rpId: string }>;
  /**
   * "Reject" first on red windows (the env manifest's `approvalWindow.rejectMainOnRed`): on an approval window with a
   * red line, "Reject" (or "Don't allow") is the main button and the other reads "Approve anyway" (or "Allow anyway").
   * A build constant: no page, vault message or partner can change it. Absent: the buttons are as before.
   */
  readonly rejectMainOnRed?: true;
  // Internal: the env manifest's `approvalWindow.simplerConsent` (D1058).
  /**
   * The shorter automatic-approvals window: a short main view, and the window's rows word for word under "More
   * details". A build constant: no page, vault message or partner can change it. Absent: the window is as before.
   */
  readonly simplerConsent?: true;
  /**
   * The line for queued requests (the env manifest's `approvalWindow.queueLine`): on a request window with more
   * waiting, "{n} more after this." as the header's last row; "New request." on every request after the first; the
   * screen between two requests says "Loading the request…". A build constant: no page, vault message or partner can
   * change it. Absent: the windows are as before.
   */
  readonly queueLine?: true;
  // The signer is the Tech Lead.
  /**
   * Journear's reviewed program calls (the env manifest's `approvalWindow.reviewedPrograms`): the approval
   * window reads a request against core's reviewed list (reviewed-programs.ts) with the vault's `ownAddresses`. Only
   * an entry with a signed review counts, so with every entry unsigned nothing on screen changes. A build
   * constant: no page, vault message or partner can change it. Absent: the window is as before.
   */
  readonly reviewedPrograms?: true;
  /**
   * The approval window's layout while the wallet loads (the env manifest's `approvalWindow.earlyLayout`): a window
   * opened during a sign-in shows who is asking, grey bars, Cancel and Approve with a spinner, and fills in when its
   * request arrives; after Cancel, or once that window is closed, the vault refuses the request that follows by itself,
   * once. A build constant, of the vault and the window: no page or partner can change it. Absent: both are as before.
   */
  readonly earlyLayout?: true;
  /**
   * The logos of listed coins and networks in the approval windows (the env manifest's `approvalWindow.logos`), and what
   * came with them: "Bridged USDT" and "Wrapped ETH" for the copies, the app's tile on the windows that say who is asking
   * in a sentence, amounts under their token in a very narrow window, and Passport Home's trademark notices. A build
   * constant of the auth pages: no page, vault message or partner can change it. Absent: all of them are as before.
   */
  readonly logos?: true;
  /**
   * Solana (the env manifest's `solana` block): the switch for the Solana row and the devnet providers the vault asks
   * about a transaction's recent blockhash before any popup (`rpc`, then `rpcFallback` when set; every one must
   * answer, and agree). A build constant: no page, vault message or partner can change it. Absent: the vault derives
   * and reports no Solana address, refuses every Solana request and export, and fetches nothing for Solana.
   */
  readonly solana?: Readonly<{ readonly network: 'devnet'; readonly rpc: string; readonly rpcFallback?: string }>;
  /**
   * Sui (the env manifest's `sui` block): the switch for the Sui row and the testnet GraphQL providers the vault asks
   * about a transaction's gas coins before any popup (`graphql`, then `graphqlFallback` when set; every one must
   * answer, and agree). A build constant: no page, vault message or partner can change it. Absent: the vault derives
   * and reports no Sui address, refuses every Sui request and export, and fetches nothing for Sui.
   */
  readonly sui?: Readonly<{ readonly network: 'testnet'; readonly graphql: string; readonly graphqlFallback?: string }>;
  /**
   * The approval window's test run of a plain SOL send (the env manifest's `solana.preview`): the two public devnet
   * providers, run by different companies, the window asks to try the send out before the user approves it (no keys;
   * nothing is sent). It never gates signing: the vault never calls them. The window's CSP `connect-src` names exactly
   * their origins. Absent: no test run, no fetch, and the window's CSP is as without it.
   */
  readonly solanaPreview?: Readonly<{ readonly rpc: string; readonly rpcFallback: string }>;
  /**
   * The approval window's test run of a plain SUI send (the env manifest's `sui.preview`): the two public
   * testnet gRPC-web providers, run by different companies, the window asks to try the send out before the user
   * approves it (no keys; nothing is sent or signed). It never gates signing: the vault never calls them. The window's
   * CSP `connect-src` names exactly their origins. Absent: no test run, no fetch, and the window's CSP is as without it.
   */
  readonly suiPreview?: Readonly<{ readonly grpc: string; readonly grpcFallback: string }>;
  /**
   * Solana mainnet (the env manifest's `solana.mainnet`): the public mainnet providers the vault will ask whether a
   * transaction's recent blockhash is mainnet's: two, run by different companies (both must answer, and agree), or in
   * the staff mainnet demo only one (`rpcFallback` absent; the manifest refuses that anywhere else, and the vault's
   * view takes one only in a demo build). A build constant: no page, vault message or partner can change it.
   * The vault builds its mainnet view from it only in a demo build (a test app in a dev testnet env), and no request
   * reaches that view yet: the port still takes only `devnet`. Absent: no mainnet check, no fetch, no origin.
   */
  readonly solanaMainnet?: Readonly<{ readonly rpc: string; readonly rpcFallback?: string }>;
  /**
   * Sui mainnet (the env manifest's `sui.mainnet`): the two public mainnet gRPC-web providers, run by
   * different companies, the vault will ask about a transaction's coins (both must answer, and agree; never one). A
   * build constant. A Sui mainnet request reaches its view only under the staff mainnet demo's rule (with
   * `suiMainnetSends`). Absent: no mainnet check, no fetch.
   */
  readonly suiMainnet?: Readonly<{ readonly grpc: string; readonly grpcFallback: string }>;
  /**
   * The approval window's mainnet test run of a Solana send (the env manifest's `solana.mainnet.preview`): two
   * public mainnet providers, two companies, or in the staff mainnet demo only one (`rpcFallback` absent; the window
   * builds a one-provider source only in a demo build). It never gates signing. `/approve`'s CSP
   * `connect-src` names their origins. Absent: no mainnet test run, no fetch, and the window's CSP is as without it.
   */
  readonly solanaMainnetPreview?: Readonly<{ readonly rpc: string; readonly rpcFallback?: string }>;
  /**
   * The approval window's mainnet test run of a Sui send (the env manifest's `sui.mainnet.preview`): two public
   * mainnet gRPC-web providers, two companies. It never gates signing. `/approve`'s CSP `connect-src` names their
   * origins. Absent: no mainnet test run, no fetch, and the window's CSP is as without it.
   */
  readonly suiMainnetPreview?: Readonly<{ readonly grpc: string; readonly grpcFallback: string }>;
  // Plan piece M3d.
  /**
   * The env manifest's `solana.mainnet.demoSends`: the staff mainnet demo may sign Solana mainnet sends in this
   * build. A build constant. The vault takes it only in a demo build (a test app in a dev testnet env) that also has
   * `solanaMainnet`'s view and the test-send check wired; each app still needs the staff switch, confirmed fresh.
   * Absent (every manifest today): every Solana mainnet request is refused before any popup.
   */
  readonly solanaMainnetSends?: true;
  // Plan piece M3e.
  /** As solanaMainnetSends, for `sui.mainnet.demoSends`: the staff mainnet demo may sign Sui mainnet sends. */
  readonly suiMainnetSends?: true;
}
