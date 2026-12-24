// The stack's port base and ports (no side effects, no Node imports): stack.ts reads this run's PORTS from them, and
// checkout-port.ts picks a checkout's default base before stack.ts is first imported (port-env.ts).

/** The default HANA_E2E_PORT_BASE. */
export const DEFAULT_PORT_BASE = 4410;

/**
 * The first of the stack's ports, from HANA_E2E_PORT_BASE (default 4410); the stack uses base … base + 50. The entry
 * points (playwright.config.ts, src/server/main.ts, src/build.ts) set it first to the checkout's default when unset
 * (port-env.ts: 4410 in the main checkout, a base of its own in each linked worktree), and Playwright passes its
 * environment to the webServer, so the build, the servers and the tests all see the same value.
 */
export function portBase(value: string | undefined = process.env.HANA_E2E_PORT_BASE): number {
  if (value === undefined || value.trim() === '') return DEFAULT_PORT_BASE;
  const n = Number(value);
  if (!/^\d+$/u.test(value.trim()) || !Number.isSafeInteger(n) || n < 1024 || n + 50 > 65535) {
    throw new Error(`HANA_E2E_PORT_BASE must be an integer from 1024 to 65485 (the stack uses base … base + 50), not ${JSON.stringify(value)}`);
  }
  const blocked = Object.values(portsFrom(n)).filter((p) => BROWSER_BLOCKED_PORTS.has(p));
  if (blocked.length) {
    throw new Error(`HANA_E2E_PORT_BASE ${n} puts the stack on port ${blocked.join(', ')}, which browsers refuse to connect to (the Fetch standard's bad ports): pick another base`);
  }
  return n;
}

/**
 * The Fetch standard's "bad ports" at or above 1024 (https://fetch.spec.whatwg.org/#port-blocking): every browser
 * refuses requests to them, so a stack port there fails its tests (base 5010 puts the EVM RPC on 5060, SIP).
 */
export const BROWSER_BLOCKED_PORTS: ReadonlySet<number> = new Set([1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]);

/** The stack's ports for `base`. */
export function portsFrom(base: number) {
  return Object.freeze({
    partner: base,
    /**
     * A second partner site, neither localhost nor the Hana pages' 127.0.0.1: the storage-partitioning case, where
     * two partner sites are each cross-site to the vault. A `*.localhost` name (browsers resolve it to loopback and
     * treat it as potentially trustworthy) rather than [::1]: CSP source expressions have no IPv6 form, so no
     * browser lets a [::1] page embed the vault through its frame-ancestors.
     */
    siteB: base + 1,
    /** The hosted demo (apps/demo), served by its own Worker handler over its e2e build. */
    demo: base + 2,
    /** The stamps site (apps/stamps), served by its own Worker handler over its e2e build. */
    stamps: base + 3,
    vault: base + 10,
    /** Live mode's vault, auth and API hosts (LIVE_ENV): reached only through the test's routes from https origins. */
    liveVault: base + 11,
    /**
     * The early-layout env (EARLY_LAYOUT_ENV, D1245): E2E_ENV with `earlyLayout` on, its vault and its auth pages (the
     * switch is in both), served behind E2E_ENV's own origins; a spec's browser context routes the two here
     * (tests/approval-early-layout.spec.ts), and every other spec keeps the switch off.
     */
    earlyLayoutVault: base + 12,
    earlyLayoutAuth: base + 13,
    /**
     * The auth pages with the logos switch on (LOGOS_ENV, D1244), and with every switch a window can have beside it
     * (LOGOS_ALL_ENV): served behind E2E_ENV's auth origin, for the specs that ask for them; every other spec keeps it off.
     */
    logosAuth: base + 14,
    logosAllAuth: base + 15,
    auth: base + 20,
    liveAuth: base + 21,
    /**
     * The auth pages of the preview env (PREVIEW_ENV, D976 phase 2): the e2e env with the EVM transaction preview
     * switched on, so the approval window's preview has a build of its own and every other spec keeps the switch off.
     */
    previewAuth: base + 22,
    /**
     * The auth pages of the passkey env (PASSKEY_ENV, piece 6-2): the e2e env with a passkey domain, on `localhost`
     * (a WebAuthn domain can't be an IP address), so the sign-in window's passkey step has a build of its own and every
     * other spec keeps passkeys off.
     */
    passkeyAuth: base + 23,
    /**
     * The auth pages of the reject-first env (REJECT_FIRST_ENV, D1049): E2E_ENV's own pages built with
     * `rejectMainOnRed` on, served behind E2E_ENV's auth origin (src/server/main.ts `servedAt`); a spec's browser context
     * routes that origin here (tests/approvals-reject-first.spec.ts), and every other spec keeps the switch off.
     */
    rejectFirstAuth: base + 24,
    /**
     * The auth pages of the second_request env (SECOND_REQUEST_ENV, D254): E2E_ENV's pages built with the fallback
     * Google flow compiled in, served behind E2E_ENV's auth origin like the reject-first env's; a spec's browser
     * context routes that origin here (tests/second-request.spec.ts), and every other spec keeps token_first.
     */
    secondRequestAuth: base + 25,
    /**
     * The auth pages of the sign-in-first env (SIGNIN_FIRST_ENV, D1057): E2E_ENV's pages built with
     * SIGNIN_FIRST_FOR_RETURNING on, served behind E2E_ENV's auth origin like the reject-first env's; a spec's browser
     * context routes that origin here (tests/signin-first.spec.ts), and every other spec keeps the switch off.
     */
    signinFirstAuth: base + 26,
    /**
     * The auth pages of the queue-line env (QUEUE_LINE_ENV, D1056): the reject-first env with `queueLine` on too, so
     * the line for queued requests is tested with the red form in the real flow; served behind E2E_ENV's auth origin
     * like the reject-first pages (tests/approvals-queue-line.spec.ts routes that origin here).
     */
    queueLineAuth: base + 27,
    /**
     * The auth pages of the shorter automatic-approvals window's env (SIMPLER_CONSENT_ENV, D1058): E2E_ENV's own pages
     * built with `simplerConsent` on, served behind E2E_ENV's auth origin like the reject-first pages; a spec's browser
     * context routes that origin here (tests/consent-fold.spec.ts), and every other spec keeps the switch off.
     */
    simplerConsentAuth: base + 28,
    /** The same with piece 3's switch on too (SIMPLER_CONSENT_REJECT_FIRST_ENV, D1058: both switches, independent). */
    simplerConsentRejectFirstAuth: base + 29,
    api: base + 30,
    liveApi: base + 31,
    /** The email issuer (apps/email-issuer's Worker), on its own origin as on sandbox-dev (D230). */
    issuer: base + 32,
    /**
     * The staff admin portal (apps/admin's Worker and SPA) behind the stack's Cloudflare Access stand-in, one lane each
     * (src/server/admin-lane.ts): the hand-test lane, then one per browser project, so the browsers' runs never share a
     * relayer. A lane starts on its first request.
     */
    admin: base + 33,
    adminChromium: base + 34,
    adminFirefox: base + 35,
    adminWebkit: base + 36,
    /**
     * The partner console (apps/console's Worker and SPA) in each browser project's admin lane (D899,
     * src/server/lane-console.ts), and its auth origin (the fresh sign-in's /start and /callback).
     */
    consoleChromium: base + 37,
    consoleFirefox: base + 38,
    consoleWebkit: base + 39,
    consoleAuthChromium: base + 42,
    consoleAuthFirefox: base + 43,
    consoleAuthWebkit: base + 44,
    near: base + 40,
    /**
     * A second NEAR RPC on the same mocked chain: the env's `rpcFallback`, the independent provider a member's path is
     * confirmed on (D263).
     */
    nearFallback: base + 41,
    /**
     * The auth pages of the reviewed-programs env (REVIEWED_PROGRAMS_ENV, D1078, simpler approvals piece 6 piece C):
     * the reject-first env with `reviewedPrograms` on, built from a copy of @hana-id/web whose window list has its
     * entries test-signed (src/stack.ts `withSignedReviewedCalls`), so the card can be seen running while every real
     * entry is unsigned; served behind E2E_ENV's auth origin like the reject-first pages
     * (tests/approval-reviewed-programs.spec.ts routes that origin here).
     */
    reviewedProgramsAuth: base + 45,
    /**
     * The Solana and Sui mainnet demo env (SOLSUI_ENV): E2E_ENV with the `solana` and `sui` blocks, their mainnet
     * providers and both `demoSends` flags on (this test env only; no manifest sets them). Its vault, its auth pages and an
     * API Worker with the two chains' wallets on, each served as if at E2E_ENV's own origin; a spec's browser context
     * routes those origins here (tests/mainnet-demo-solsui.spec.ts), and every other spec keeps E2E_ENV's.
     */
    solsuiVault: base + 46,
    solsuiAuth: base + 47,
    solsuiApi: base + 48,
    /**
     * The preview env's auth pages (PREVIEW_ENV's build, the EVM preview switched on) served behind E2E_ENV's own auth
     * origin, like the reject-first pages: the live smoke runner's own test (apps/live-smoke runner/e2e) routes that
     * origin here, so the test calls page's real flow (page → SDK → vault → this window) runs with the preview on.
     */
    liveSmokePreviewAuth: base + 49,
    /**
     * The auth pages of the Sonic switch-on env (PREVIEW_SONIC_ENV): PREVIEW_ENV with Sonic's one switch on, its
     * `evmMainnetPreview` naming 146 beside Base, so the window's Sonic swap, its bridge and their preview have a build of
     * their own (tests/approval-preview-mainnet-demo-sonic.spec.ts), and PREVIEW_ENV keeps Sonic off.
     */
    previewSonicAuth: base + 4,
    evm: base + 50,
  });
}
