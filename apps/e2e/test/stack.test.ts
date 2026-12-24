// The e2e stack's own behaviour: the test MPC, the Google stub, the D1 shim with apps/api's code on it, and the Hana
// API as the stack serves it (apps/api's Worker on the shims, with /v1/login and /v1/derive mocked). If these drift
// from the real services, the Playwright suite proves nothing, so each is checked against @hana-id/core (the same code
// the vault runs) or against apps/api's own rules.
import { bls12_381 as bls } from '@noble/curves/bls12-381';
import { ed25519 } from '@noble/curves/ed25519';
import { base58 } from '@scure/base';
import {
  ckdAppId,
  ckdKeyProblem,
  decryptCkd,
  decryptRelayPayload,
  isScopeId,
  encryptRelayPayload,
  newAppKey,
  newSessionKey,
  randomBytes,
  relayIdFor,
  base64UrlEncode,
  base64Encode,
  encodeNep413Message,
  nep413Hash,
  sessionNonce,
  signDerive,
  signVaultMessage,
  toHex,
  vaultPayload,
  verifyGoogleIdToken,
} from '@hana-id/core';
import { existsSync, readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { stackFingerprint } from '../src/fingerprint.ts';
import { CALLBACK_URL, CALLBACK_URLS, GOOGLE_AUTH_URL, GoogleStub, checkAuthRequest } from '../src/google-stub.ts';
import { MockApi } from '../src/server/api.ts';
import { type ApiModules, loadApiModules } from '../src/server/api-modules.ts';
import { Chain, NEAR_BLOCK_HASH, NEAR_HEIGHT, mpcAnswer } from '../src/server/chain.ts';
import { D1Shim } from '../src/server/d1.ts';
import { newAccessKeys } from '../src/server/access.ts';
import { LocalIssuer, newIssuerKey } from '../src/server/issuer.ts';
import { serve, servedAt } from '../src/server/http.ts';
import { MemoryNamespace, type MemoryStorage } from '../src/server/workers.ts';
import { parseEvmSponsorConfig } from '../../api/src/evm/sponsor-config.ts';
import { SPONSOR_DELEGATES } from '@hana-id/core/evm-sponsor';
import { PREVIEW_CHAINS, isEndpointUrl } from '@hana-id/core/evm-preview';
// The manifest's own rules for the block (apps/e2e doesn't depend on @hana-id/env: read from its source).
import { evmMainnetPreviewProblems, evmPreviewOrigins, evmPreviewProblems } from '../../../packages/env/src/evm-preview.ts';
import { passkeyProblems } from '../../../packages/env/src/schema.ts';
import { e2eRelayer } from '../src/relayer-key.ts';
import {
  ADMIN_LANES,
  API_URL,
  AUTH_ORIGIN,
  DEFAULT_PORT_BASE,
  DEMO_ORIGIN,
  E2E_ENV,
  E2E_GUESTBOOK,
  E2E_STAMPS,
  GOOGLE_CLIENT_ID,
  ISSUER_URL,
  LIVE_API_URL,
  LIVE_AUTH_ORIGIN,
  LIVE_ENV,
  LIVE_ENV_NAME,
  LIVE_EVM_RPC,
  LIVE_NEAR_RPC,
  LIVE_PARTNER_ORIGIN,
  LIVE_SCOPE_ID,
  LIVE_UPSTREAMS,
  LIVE_VAULT_ORIGIN,
  LOGOS_ALL_ENV,
  LOGOS_ALL_ENV_NAME,
  LOGOS_ALL_UPSTREAM,
  LOGOS_ENV,
  LOGOS_ENV_NAME,
  LOGOS_UPSTREAM,
  NEAR_RPC,
  EVM_RPC,
  PARTNER_ORIGIN,
  PORTS,
  PASSKEY_AUTH_ORIGIN,
  PASSKEY_ENV,
  PASSKEY_ENV_NAME,
  PREVIEW_AUTH_ORIGIN,
  PREVIEW_ENV,
  PREVIEW_ENV_NAME,
  PREVIEW_ORIGINS,
  QUEUE_LINE_ENV,
  QUEUE_LINE_ENV_NAME,
  QUEUE_LINE_UPSTREAM,
  REVIEWED_PROGRAMS_ENV,
  REVIEWED_PROGRAMS_ENV_NAME,
  REVIEWED_PROGRAMS_UPSTREAM,
  REVIEWED_CALLS_FIXTURE,
  WINDOW_LIST_LINES,
  WINDOW_LIST_SIGNED,
  withSignedReviewedCalls,
  REJECT_FIRST_ENV,
  REJECT_FIRST_ENV_NAME,
  REJECT_FIRST_UPSTREAM,
  SIMPLER_CONSENT_ENV,
  SIMPLER_CONSENT_ENV_NAME,
  SIMPLER_CONSENT_REJECT_FIRST_ENV,
  SIMPLER_CONSENT_REJECT_FIRST_ENV_NAME,
  SIMPLER_CONSENT_REJECT_FIRST_UPSTREAM,
  SIMPLER_CONSENT_UPSTREAM,
  SECOND_REQUEST_ENV,
  SECOND_REQUEST_ENV_NAME,
  SECOND_REQUEST_UPSTREAM,
  FLOW_IN_FORCE,
  withSecondRequest,
  SIGNIN_FIRST_ENV,
  SIGNIN_FIRST_ENV_NAME,
  SIGNIN_FIRST_OFF,
  SIGNIN_FIRST_ON,
  SIGNIN_FIRST_UPSTREAM,
  withSigninFirst,
  SITE_B_ORIGIN,
  STAMPS_ORIGIN,
  TEST_CKD_NETWORK_KEY,
  VAULT_ORIGIN,
  portBase,
  portsFrom,
  ENV_NAME,
  EVM_CHAIN_ID,
  e2eEvmSponsorVar,
} from '../src/stack.ts';

let modules: ApiModules;
beforeAll(async () => {
  modules = await loadApiModules();
});

describe('the e2e env', () => {
  it('pins a usable CKD key and loopback Hana origins on different ports', () => {
    expect(ckdKeyProblem(E2E_ENV)).toBeNull();
    expect(E2E_ENV.devEnv).toBe(true);
    // Passkeys on for the stack's pages (passkey piece 6-3): the domain is the auth origin's exact host.
    expect(E2E_ENV.passkey).toEqual({ rpId: new URL(E2E_ENV.authOrigin).hostname });
    expect(new Set([E2E_ENV.vaultOrigin, E2E_ENV.authOrigin, E2E_ENV.apiUrl, E2E_ENV.rpc]).size).toBe(4);
  });

  it('puts the two partner sites on different hosts from each other and from the Hana pages (cross-site, as deployed)', () => {
    const host = (o: string) => new URL(o).hostname;
    const hana = [host(VAULT_ORIGIN), host(AUTH_ORIGIN)];
    for (const partner of [PARTNER_ORIGIN, SITE_B_ORIGIN]) expect(hana).not.toContain(host(partner));
    expect(host(SITE_B_ORIGIN)).not.toBe(host(PARTNER_ORIGIN));
    // A *.localhost name: loopback and potentially trustworthy, and expressible in frame-ancestors (an IPv6 literal is not).
    expect(host(SITE_B_ORIGIN)).toMatch(/^[a-z0-9-]+\.localhost$/u);
  });

  it('takes its ports from HANA_E2E_PORT_BASE (4410 by default), so worktrees can run side by side', () => {
    // portBase's parameter defaults to process.env.HANA_E2E_PORT_BASE, and a default parameter applies to an explicit
    // undefined too: so "unset" is the variable unset, not the ambient value this run was started with (a linked
    // worktree's own base, or one the caller chose).
    for (const unset of [undefined, '', '  ']) {
      vi.stubEnv('HANA_E2E_PORT_BASE', unset);
      try {
        expect(portBase()).toBe(DEFAULT_PORT_BASE);
        expect(portBase(undefined)).toBe(DEFAULT_PORT_BASE);
        expect(portBase(unset)).toBe(DEFAULT_PORT_BASE);
      } finally {
        vi.unstubAllEnvs();
      }
    }
    vi.stubEnv('HANA_E2E_PORT_BASE', '4610');
    try {
      expect(portBase()).toBe(4610);
      // An explicit value wins over the variable.
      expect(portBase('4510')).toBe(4510);
    } finally {
      vi.unstubAllEnvs();
    }
    expect(portBase('')).toBe(DEFAULT_PORT_BASE);
    expect(portBase('4510')).toBe(4510);
    expect(portsFrom(4510)).toEqual({ partner: 4510, siteB: 4511, demo: 4512, stamps: 4513, previewSonicAuth: 4514, vault: 4520, liveVault: 4521, earlyLayoutVault: 4522, earlyLayoutAuth: 4523, logosAuth: 4524, logosAllAuth: 4525, auth: 4530, liveAuth: 4531, previewAuth: 4532, passkeyAuth: 4533, rejectFirstAuth: 4534, secondRequestAuth: 4535, signinFirstAuth: 4536, queueLineAuth: 4537, simplerConsentAuth: 4538, simplerConsentRejectFirstAuth: 4539, api: 4540, liveApi: 4541, issuer: 4542, admin: 4543, adminChromium: 4544, adminFirefox: 4545, adminWebkit: 4546, consoleChromium: 4547, consoleFirefox: 4548, consoleWebkit: 4549, consoleAuthChromium: 4552, consoleAuthFirefox: 4553, consoleAuthWebkit: 4554, reviewedProgramsAuth: 4555, solsuiVault: 4556, solsuiAuth: 4557, solsuiApi: 4558, liveSmokePreviewAuth: 4559, near: 4550, nearFallback: 4551, evm: 4560 });
    for (const bad of ['80', '65500', '45.5', '4510x', '-1', ' 0x1000']) expect(() => portBase(bad)).toThrow(/HANA_E2E_PORT_BASE/u);
    // A base that puts a port on one browsers refuse (5010 + 50 = 5060, SIP) fails at once, not in the tests.
    expect(() => portBase('5010')).toThrow(/port 5060, which browsers refuse/u);
    expect(() => portBase('5059')).toThrow(/port 5060, 5061/u);
    expect(portBase('5110')).toBe(5110);
    // This run's origins follow its base.
    const base = portBase();
    expect([PARTNER_ORIGIN, SITE_B_ORIGIN, VAULT_ORIGIN, AUTH_ORIGIN, API_URL].map((o) => Number(new URL(o).port))).toEqual([base, base + 1, base + 10, base + 20, base + 30]);
    expect(Number(new URL(DEMO_ORIGIN).port)).toBe(base + 2);
    expect(Number(new URL(STAMPS_ORIGIN).port)).toBe(base + 3);
    // The admin portal's lanes (D873): the hand-test lane, then one per browser project.
    expect(Object.values(ADMIN_LANES).map((o) => Number(new URL(o).port))).toEqual([base + 33, base + 34, base + 35, base + 36]);
    expect(new Set(Object.values(PORTS)).size).toBe(42);
  });

  it('gives live mode an env of its own whose every origin is https, not loopback, and routed to the stack', () => {
    const live = [LIVE_PARTNER_ORIGIN, LIVE_VAULT_ORIGIN, LIVE_AUTH_ORIGIN, LIVE_API_URL, LIVE_NEAR_RPC, LIVE_EVM_RPC];
    for (const o of live) {
      const u = new URL(o);
      expect(u.origin).toBe(o);
      expect(u.protocol).toBe('https:');
      // A reserved `.test` name: no browser treats it as the local machine, and apps/api's loopback rule doesn't match it.
      expect(u.hostname).toMatch(/^[a-z0-9-]+\.[a-z0-9-]+\.test$/u);
      expect(modules.isLoopbackOrigin(o)).toBe(false);
    }
    expect(new Set(live).size).toBe(live.length);
    // The partner is cross-site to both Hana pages (its registrable domain differs), as deployed.
    const site = (o: string) => new URL(o).hostname.split('.').slice(-2).join('.');
    expect([site(LIVE_VAULT_ORIGIN), site(LIVE_AUTH_ORIGIN)]).not.toContain(site(LIVE_PARTNER_ORIGIN));
    expect(Object.keys(LIVE_UPSTREAMS).sort()).toEqual([...live].sort());
    expect(LIVE_UPSTREAMS[LIVE_PARTNER_ORIGIN]).toBe(PARTNER_ORIGIN);
    expect(LIVE_UPSTREAMS[LIVE_NEAR_RPC]).toBe(NEAR_RPC);
    expect(LIVE_UPSTREAMS[LIVE_EVM_RPC]).toBe(EVM_RPC);
    for (const o of [LIVE_VAULT_ORIGIN, LIVE_AUTH_ORIGIN, LIVE_API_URL]) expect(LIVE_UPSTREAMS[o]).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/u);
    // The same chain, accounts and test MPC as the e2e env; its own name and origins.
    const { emailIssuerUrl: _u, emailIss: _i, rpcFallback: _f, passkey: _p, ...noEmail } = E2E_ENV;
    // Live mode runs no email issuer (so no link), no second RPC and no passkeys (its auth host isn't E2E_ENV's).
    expect(LIVE_ENV).toEqual({ ...noEmail, name: LIVE_ENV_NAME, apiUrl: LIVE_API_URL, vaultOrigin: LIVE_VAULT_ORIGIN, authOrigin: LIVE_AUTH_ORIGIN, rpc: LIVE_NEAR_RPC });
    expect(ckdKeyProblem(LIVE_ENV)).toBeNull();
    expect(isScopeId(LIVE_SCOPE_ID)).toBe(true);
    expect(LIVE_SCOPE_ID).not.toBe('e2e');
  });

  it('gives passkeys an env of their own (piece 6-2): E2E_ENV with a passkey domain, its auth pages at localhost on their own port', () => {
    // E2E_ENV's own passkey domain (piece 6-3) is its auth origin's host, an IP address WebAuthn refuses; live mode and
    // the preview have none.
    expect(E2E_ENV.passkey).toEqual({ rpId: new URL(E2E_ENV.authOrigin).hostname });
    for (const e of [LIVE_ENV, PREVIEW_ENV]) expect(e).not.toHaveProperty('passkey');
    const { name: _n, authOrigin: _a, passkey, ...rest } = PASSKEY_ENV;
    const { name: _en, authOrigin: _ea, passkey: _ep, ...e2eRest } = E2E_ENV;
    expect(rest).toEqual(e2eRest);
    expect(PASSKEY_ENV.name).toBe(PASSKEY_ENV_NAME);
    expect(Number(new URL(PASSKEY_AUTH_ORIGIN).port)).toBe(PORTS.passkeyAuth);
    // WebAuthn refuses an IP address as its domain; the manifest's rule: exactly the auth origin's host, a second RPC.
    expect(passkey).toEqual({ rpId: 'localhost' });
    expect(new URL(PASSKEY_AUTH_ORIGIN).hostname).toBe('localhost');
    expect(passkeyProblems(PASSKEY_ENV)).toEqual([]);
  });

  it('gives the EVM preview an env of its own (D976 phase 2): E2E_ENV with the switch on, its auth pages on their own port', () => {
    // E2E_ENV keeps the switch off, so every other spec sees today's approval window.
    expect(E2E_ENV).not.toHaveProperty('evmPreview');
    expect(LIVE_ENV).not.toHaveProperty('evmPreview');
    const { name: _n, authOrigin: _a, evmPreview, evmMainnetPreview, ...rest } = PREVIEW_ENV;
    // …and no passkeys (passkey piece 6-3): the passkey domain is E2E_ENV's auth host alone.
    const { name: _en, authOrigin: _ea, passkey: _ep, ...e2eRest } = E2E_ENV;
    expect(rest).toEqual(e2eRest);
    expect(PREVIEW_ENV).not.toHaveProperty('passkey');
    expect(PREVIEW_ENV.name).toBe(PREVIEW_ENV_NAME);
    expect(Number(new URL(PREVIEW_AUTH_ORIGIN).port)).toBe(PORTS.previewAuth);
    expect(PREVIEW_AUTH_ORIGIN).not.toBe(AUTH_ORIGIN);
    // Both of the engine's chains, each with endpoints the engine and the manifest's rules accept.
    expect(Object.keys(evmPreview!).map(Number).sort()).toEqual(Object.keys(PREVIEW_CHAINS).map(Number).sort());
    for (const c of Object.values(evmPreview!)) for (const u of [c.rpc, c.rpcFallback]) expect(isEndpointUrl(u), u).toBe(true);
    const block = { chains: evmPreview! };
    expect(evmPreviewProblems({ name: 'sandbox-e2e', network: 'testnet', evm: { preview: block } })).toEqual([]);
    // The staff mainnet demo's preview too: Base mainnet, with endpoints the engine and the manifest's rules accept.
    expect(E2E_ENV).not.toHaveProperty('evmMainnetPreview');
    expect(Object.keys(evmMainnetPreview!)).toEqual(['8453']);
    const mainnetBlock = { chains: evmMainnetPreview! };
    for (const c of Object.values(evmMainnetPreview!)) for (const u of [c.rpc, c.rpcFallback]) expect(isEndpointUrl(u), u).toBe(true);
    expect(evmMainnetPreviewProblems({ name: 'sandbox-e2e', network: 'testnet', evm: { preview: block, mainnet: { preview: mainnetBlock } } })).toEqual([]);
    // EVM_PREVIEW_ORIGINS as a deploy writes it.
    expect(PREVIEW_ORIGINS).toEqual([...new Set([...evmPreviewOrigins(block), ...evmPreviewOrigins(mainnetBlock)])].sort());
    // Nothing resolves them: reserved `.test` names, answered by the spec's routes.
    for (const o of PREVIEW_ORIGINS) expect(new URL(o).hostname.endsWith('.test')).toBe(true);
  });

  it('gives "Reject" first on red windows an env of its own (D1049): E2E_ENV with the switch on and nothing else, served behind its auth origin', () => {
    // Every other env keeps the switch off, so every other spec sees today's buttons.
    for (const e of [E2E_ENV, LIVE_ENV, PREVIEW_ENV, PASSKEY_ENV, SIMPLER_CONSENT_ENV]) expect(e).not.toHaveProperty('rejectMainOnRed');
    const { name, rejectMainOnRed, ...rest } = REJECT_FIRST_ENV;
    const { name: _en, ...e2eRest } = E2E_ENV;
    // The same auth origin (and so the same vault, SDK and API): only the switch and the build's folder differ.
    expect(rest).toEqual(e2eRest);
    expect(rejectMainOnRed).toBe(true);
    expect(name).toBe(REJECT_FIRST_ENV_NAME);
    expect(Number(new URL(REJECT_FIRST_UPSTREAM).port)).toBe(PORTS.rejectFirstAuth);
  });

  it('gives the shorter automatic-approvals window envs of its own (D1058): E2E_ENV with the switch on (and with "Reject" first too), served behind its auth origin', () => {
    // Every other env keeps the switch off, so every other spec sees today's window.
    for (const e of [E2E_ENV, LIVE_ENV, PREVIEW_ENV, PASSKEY_ENV, REJECT_FIRST_ENV]) expect(e).not.toHaveProperty('simplerConsent');
    const { name: _en, ...e2eRest } = E2E_ENV;
    const { name, simplerConsent, ...rest } = SIMPLER_CONSENT_ENV;
    expect(rest).toEqual(e2eRest);
    expect([name, simplerConsent]).toEqual([SIMPLER_CONSENT_ENV_NAME, true]);
    const { name: name2, simplerConsent: s2, rejectMainOnRed: r2, ...rest2 } = SIMPLER_CONSENT_REJECT_FIRST_ENV;
    expect(rest2).toEqual(e2eRest);
    expect([name2, s2, r2]).toEqual([SIMPLER_CONSENT_REJECT_FIRST_ENV_NAME, true, true]);
    expect(Number(new URL(SIMPLER_CONSENT_UPSTREAM).port)).toBe(PORTS.simplerConsentAuth);
    expect(Number(new URL(SIMPLER_CONSENT_REJECT_FIRST_UPSTREAM).port)).toBe(PORTS.simplerConsentRejectFirstAuth);
  });

  it('gives the coin and network logos envs of their own (D1244): E2E_ENV with the switch on (and with the other window switches too), served behind its auth origin', () => {
    // Every other env keeps the switch off, so every other spec sees the windows without them.
    for (const e of [E2E_ENV, LIVE_ENV, PREVIEW_ENV, PASSKEY_ENV, REJECT_FIRST_ENV, SIMPLER_CONSENT_ENV, QUEUE_LINE_ENV]) expect(e).not.toHaveProperty('logos');
    const { name: _en, ...e2eRest } = E2E_ENV;
    const { name, logos, ...rest } = LOGOS_ENV;
    expect(rest).toEqual(e2eRest);
    expect([name, logos]).toEqual([LOGOS_ENV_NAME, true]);
    expect(LOGOS_ALL_ENV).toEqual({ ...E2E_ENV, name: LOGOS_ALL_ENV_NAME, logos: true, simplerConsent: true, queueLine: true, earlyLayout: true });
    expect(Number(new URL(LOGOS_UPSTREAM).port)).toBe(PORTS.logosAuth);
    expect(Number(new URL(LOGOS_ALL_UPSTREAM).port)).toBe(PORTS.logosAllAuth);
  });

  it('gives the fallback Google flow (second_request, D254) an env of its own: E2E_ENV under another name, served behind its auth origin', () => {
    const { name, ...rest } = SECOND_REQUEST_ENV;
    const { name: _en, ...e2eRest } = E2E_ENV;
    expect(rest).toEqual(e2eRest);
    expect(name).toBe(SECOND_REQUEST_ENV_NAME);
    expect(Number(new URL(SECOND_REQUEST_UPSTREAM).port)).toBe(PORTS.secondRequestAuth);
  });

  it('builds second_request from a copy of google.ts with only the flow constant changed, and refuses a google.ts without that line once', () => {
    const real = readFileSync(fileURLToPath(new URL('../../../packages/web/src/auth/google.ts', import.meta.url)), 'utf8');
    const copy = withSecondRequest(real);
    expect(copy).toContain("export const GOOGLE_EMAIL_FLOW: GoogleEmailFlow = 'second_request';");
    expect(copy).not.toContain(FLOW_IN_FORCE);
    // One line differs, nothing else.
    const a = real.split('\n');
    const b = copy.split('\n');
    expect(b.length).toBe(a.length);
    expect(a.filter((line, i) => line !== b[i])).toEqual([FLOW_IN_FORCE]);
    expect(() => withSecondRequest(real.replace(FLOW_IN_FORCE, ''))).toThrow(/exactly once/u);
    expect(() => withSecondRequest(`${real}\n${FLOW_IN_FORCE}`)).toThrow(/exactly once/u);
  });

  it('gives sign-in first, email permission second (D1057) an env of its own: E2E_ENV under another name, served behind its auth origin', () => {
    const { name, ...rest } = SIGNIN_FIRST_ENV;
    const { name: _en, ...e2eRest } = E2E_ENV;
    expect(rest).toEqual(e2eRest);
    expect(name).toBe(SIGNIN_FIRST_ENV_NAME);
    expect(Number(new URL(SIGNIN_FIRST_UPSTREAM).port)).toBe(PORTS.signinFirstAuth);
  });

  it('builds sign-in first from a copy of signin-first.ts with only the switch changed; a source already switched on (as it ships) builds as it is; anything else is refused', () => {
    const real = readFileSync(fileURLToPath(new URL('../../../packages/web/src/auth/signin-first.ts', import.meta.url)), 'utf8');
    // Switched on as it ships (operations.md step 4, the go-live's one-line change): the copy is the source.
    expect(real).toContain(SIGNIN_FIRST_ON);
    expect(real).not.toContain(SIGNIN_FIRST_OFF);
    expect(withSigninFirst(real)).toBe(real);
    // Switched off again (the same one line): the copy changes that line only, back on.
    const off = real.replace(SIGNIN_FIRST_ON, SIGNIN_FIRST_OFF);
    const copy = withSigninFirst(off);
    expect(copy).toBe(real);
    const a = off.split('\n');
    const b = copy.split('\n');
    expect(b.length).toBe(a.length);
    expect(a.filter((line, i) => line !== b[i])).toEqual([SIGNIN_FIRST_OFF]);
    expect(() => withSigninFirst(off.replace(SIGNIN_FIRST_OFF, ''))).toThrow(/exactly once/u);
    expect(() => withSigninFirst(`${off}\n${SIGNIN_FIRST_OFF}`)).toThrow(/exactly once/u);
    expect(() => withSigninFirst(`${off}\n${SIGNIN_FIRST_ON}`)).toThrow(/exactly once/u);
    expect(() => withSigninFirst(`${real}\n${SIGNIN_FIRST_ON}`)).toThrow(/exactly once/u);
  });

  it('gives the line for queued requests an env of its own (D1056): reject-first’s env with `queueLine` on and nothing else, served behind its auth origin', () => {
    for (const e of [E2E_ENV, LIVE_ENV, PREVIEW_ENV, PASSKEY_ENV, REJECT_FIRST_ENV]) expect(e).not.toHaveProperty('queueLine');
    const { name, queueLine, ...rest } = QUEUE_LINE_ENV;
    const { name: _rn, ...rejectFirstRest } = REJECT_FIRST_ENV;
    expect(rest).toEqual(rejectFirstRest);
    expect(queueLine).toBe(true);
    expect(name).toBe(QUEUE_LINE_ENV_NAME);
    expect(Number(new URL(QUEUE_LINE_UPSTREAM).port)).toBe(PORTS.queueLineAuth);
  });

  it('gives the reviewed program calls an env of their own (D1078): reject-first’s env with `reviewedPrograms` on and nothing else, served behind its auth origin', () => {
    for (const e of [E2E_ENV, LIVE_ENV, PREVIEW_ENV, PASSKEY_ENV, REJECT_FIRST_ENV, QUEUE_LINE_ENV]) expect(e).not.toHaveProperty('reviewedPrograms');
    const { name, reviewedPrograms, ...rest } = REVIEWED_PROGRAMS_ENV;
    const { name: _rn, ...rejectFirstRest } = REJECT_FIRST_ENV;
    expect(rest).toEqual(rejectFirstRest);
    expect(reviewedPrograms).toBe(true);
    expect(name).toBe(REVIEWED_PROGRAMS_ENV_NAME);
    expect(Number(new URL(REVIEWED_PROGRAMS_UPSTREAM).port)).toBe(PORTS.reviewedProgramsAuth);
  });

  it('test-signs the window’s list in the e2e copy only, by re-exporting the test-only fixture in place of the two lines as built', () => {
    const real = readFileSync(new URL('../../../packages/web/src/auth/reviewed-list.ts', import.meta.url), 'utf8');
    expect(real.split(WINDOW_LIST_LINES)).toHaveLength(2);
    const copy = withSignedReviewedCalls(real);
    expect(copy).toContain(WINDOW_LIST_SIGNED);
    expect(copy).not.toContain(WINDOW_LIST_LINES);
    expect(existsSync(REVIEWED_CALLS_FIXTURE)).toBe(true);
    expect(() => withSignedReviewedCalls(real.replace(WINDOW_LIST_LINES, ''))).toThrow(/exactly once/u);
    expect(() => withSignedReviewedCalls(`${real}\n${WINDOW_LIST_LINES}`)).toThrow(/exactly once/u);
  });

  it('the fixture’s records pass the gate only with its own notes table, and name notes that don’t exist (so they can’t pass for real reviews)', async () => {
    const { WINDOW_REVIEWED_PROGRAMS, WINDOW_REVIEW_NOTES } = await import('../src/reviewed-calls-fixture.ts');
    const { PROGRAM_REVIEW_NOTES, REVIEWED_PROGRAMS, isLiveReviewedCall } = await import('@hana-id/core/decode');
    // Every built entry, in the build's order, each the same entry but for its waits and its record: an entry still
    // waiting on a piece not built yet (Sui's, Solana's) is signed here too, so its card can be seen once the piece lands.
    expect(WINDOW_REVIEWED_PROGRAMS.map((e) => e.id)).toEqual(REVIEWED_PROGRAMS.map((e) => e.id));
    WINDOW_REVIEWED_PROGRAMS.forEach((e, i) => {
      const { waitsOn: _w, review: _r, ...identity } = e;
      const { waitsOn: _rw, review: _rr, ...realIdentity } = REVIEWED_PROGRAMS[i]!;
      expect(identity, e.id).toEqual(realIdentity);
      expect(e.waitsOn, e.id).toEqual([]);
    });
    for (const e of WINDOW_REVIEWED_PROGRAMS) {
      expect(isLiveReviewedCall(e, WINDOW_REVIEW_NOTES), e.id).toBe(true);
      expect(isLiveReviewedCall(e, PROGRAM_REVIEW_NOTES), e.id).toBe(false);
      expect(isLiveReviewedCall(e), e.id).toBe(false);
      expect(existsSync(new URL(`../../../${e.review!.note}`, import.meta.url)), e.review!.note).toBe(false);
    }
    // Piece D: the swap entries' records cover the fee (the pinned reading); the bridges' don't.
    const { reviewCoversFees } = await import('@hana-id/core/decode');
    expect(WINDOW_REVIEWED_PROGRAMS.map((e) => [e.id, reviewCoversFees(e)])).toEqual([
      ['sodax-base-swap', true],
      ['sodax-base-bridge', false],
      ['sodax-stellar-swap', true],
      ['sodax-stellar-bridge', false],
      ['sodax-arbitrum-swap', true],
      ['sodax-arbitrum-bridge', false],
      ['sodax-optimism-swap', true],
      ['sodax-optimism-bridge', false],
      ['sodax-polygon-swap', true],
      ['sodax-polygon-bridge', false],
      ['sodax-bnb-swap', true],
      ['sodax-avalanche-swap', true],
      ['sodax-avalanche-bridge', false],
      ['sodax-ethereum-swap', true],
      ['sodax-ethereum-bridge', false],
      ['sodax-sui-swap', true],
      ['sodax-sui-bridge', false],
      ['sodax-solana-swap', true],
      ['sodax-solana-bridge', false],
    ]);
  });

  it("the stack's fingerprint covers the port base the bundles are built for", () => {
    const now = stackFingerprint();
    // Another valid base, whatever this run's is (this run's + 100 can be refused: 4910 + 100 puts the EVM RPC on 5060).
    vi.stubEnv('HANA_E2E_PORT_BASE', String(portBase() === 4510 ? 4610 : 4510));
    try {
      expect(stackFingerprint()).not.toBe(now);
    } finally {
      vi.unstubAllEnvs();
    }
    expect(stackFingerprint()).toBe(now);
  });
});

describe('test MPC', () => {
  it('answers a CKD that passes the pairing check for the requested path only', () => {
    const key = newAppKey();
    const { pk1 } = key.publicKey.AppPublicKeyPV;
    const path = 'e2e#google#123#0';
    const answer = mpcAnswer(pk1, path);
    const s = decryptCkd(answer, key.a, ckdAppId(E2E_ENV.signer, path), TEST_CKD_NETWORK_KEY);
    expect(s).toHaveLength(48);
    expect(() => decryptCkd(answer, key.a, ckdAppId(E2E_ENV.signer, 'e2e#google#456#0'), TEST_CKD_NETWORK_KEY)).toThrow();
    const other = `bls12381g2:${base58.encode(bls.G2.ProjectivePoint.BASE.multiply(7n).toRawBytes(true))}`;
    expect(() => decryptCkd(answer, key.a, ckdAppId(E2E_ENV.signer, path), other)).toThrow();
  });

  it('derives the same S for the same path with fresh app keys', () => {
    const path = 'e2e#google#123#0';
    const [k1, k2] = [newAppKey(), newAppKey()];
    const s1 = decryptCkd(mpcAnswer(k1.publicKey.AppPublicKeyPV.pk1, path), k1.a, ckdAppId(E2E_ENV.signer, path), TEST_CKD_NETWORK_KEY);
    const s2 = decryptCkd(mpcAnswer(k2.publicKey.AppPublicKeyPV.pk1, path), k2.a, ckdAppId(E2E_ENV.signer, path), TEST_CKD_NETWORK_KEY);
    expect(s1).toEqual(s2);
  });
});

describe('the mocked NEAR testnet for the demo’s NEAR card', () => {
  const call = async (chain: Chain, method: string, params: Record<string, unknown>) => (await chain.rpc({ jsonrpc: '2.0', id: 1, method, params }).json()) as { result?: Record<string, unknown>; error?: { cause: { name: string } } };
  const USER = 'ab'.repeat(32);

  it('a user account exists only after activation, with its key at the creation height × 10^6, and the latest block', async () => {
    const chain = new Chain();
    expect((await call(chain, 'query', { request_type: 'view_access_key', finality: 'final', account_id: USER, public_key: 'ed25519:x' })).error?.cause.name).toBe('UNKNOWN_ACCOUNT');
    expect((await call(chain, 'e2e_near_activate', { account_id: USER })).result).toMatchObject({ created: true, accountId: USER, accessKeyNonce: String((NEAR_HEIGHT - 1n) * 1_000_000n), blockHeight: Number(NEAR_HEIGHT) });
    expect((await call(chain, 'e2e_near_activate', { account_id: USER })).result).toMatchObject({ created: false });
    const key = (await call(chain, 'query', { request_type: 'view_access_key', finality: 'final', account_id: USER, public_key: 'ed25519:x' })).result!;
    expect(BigInt(key.nonce as number)).toBe((NEAR_HEIGHT - 1n) * 1_000_000n);
    expect((await call(chain, 'query', { request_type: 'view_account', finality: 'final', account_id: USER })).result).toMatchObject({ amount: '0' });
    const before = BigInt(Date.now()) * 1_000_000n;
    const final = (await call(chain, 'block', { finality: 'final' })).result as { header: { height: number; hash: string; timestamp_nanosec: string } };
    expect(final.header).toMatchObject({ height: Number(NEAR_HEIGHT), hash: NEAR_BLOCK_HASH });
    // Its time is the time it is read (the API's fingerprint write takes a record's on-chain time from a block).
    expect(BigInt(final.header.timestamp_nanosec) >= before).toBe(true);
    expect((await call(chain, 'block', { block_id: NEAR_BLOCK_HASH })).result).toBeDefined();
    // The block the contract views answer from is known by hash, with a time; any other hash is unknown.
    expect((await call(chain, 'block', { block_id: '11111111111111111111111111111111' })).result).toMatchObject({ header: { hash: '11111111111111111111111111111111' } });
    expect((await call(chain, 'block', { block_id: '22222222222222222222222222222222' })).error?.cause.name).toBe('UNKNOWN_BLOCK');
  });

  it('the guestbook lists what the relayer stored, newest first', async () => {
    const chain = new Chain();
    await call(chain, 'e2e_guestbook_add', { account_id: USER, text: ' first ', nonce: '5' });
    await call(chain, 'e2e_guestbook_add', { account_id: 'bob.testnet', text: 'second' });
    const r = (await call(chain, 'query', { request_type: 'call_function', finality: 'optimistic', account_id: E2E_GUESTBOOK, method_name: 'get_messages', args_base64: '' })).result!;
    const list = JSON.parse(new TextDecoder().decode(Uint8Array.from(r.result as number[]))) as { index: number; account_id: string; text: string }[];
    expect(list.map((m) => [m.index, m.account_id, m.text])).toEqual([
      [1, 'bob.testnet', 'second'],
      [0, USER, 'first'],
    ]);
    expect(chain.nearAccounts.get(USER)).toBe(5n);
  });

  it('the stamps contract: its rules, its views, and the signature stamp’s proof verified with ed25519 as on chain', async () => {
    const chain = new Chain();
    const secret = ed25519.utils.randomPrivateKey();
    const me = toHex(ed25519.getPublicKey(secret));
    const view = async (method: string, args: Record<string, unknown> = {}) => {
      const r = (await call(chain, 'query', { request_type: 'call_function', finality: 'optimistic', account_id: E2E_STAMPS, method_name: method, args_base64: base64Encode(new TextEncoder().encode(JSON.stringify(args))) })).result!;
      return JSON.parse(new TextDecoder().decode(Uint8Array.from(r.result as number[]))) as unknown;
    };
    const collect = async (args: Record<string, unknown>, sponsored = true, account = me) => ((await call(chain, 'e2e_stamps_collect', { account_id: account, args: JSON.stringify(args), sponsored })).result as { panic: string | null }).panic;
    expect(await view('get_passport', { account_id: me })).toBeNull();
    expect(await collect({ stamp: 'sponsored' })).toBe('ERR_NO_ARRIVAL');
    expect(await collect({ stamp: 'arrival' })).toBeNull();
    expect(await collect({ stamp: 'arrival' })).toBe('ERR_ALREADY');
    expect(await collect({ stamp: 'sponsored' }, false)).toBe('ERR_NOT_SPONSORED');
    expect(await collect({ stamp: 'own_fare' }, true)).toBe('ERR_NOT_OWN_FARE');
    expect(await collect({ stamp: 'postcard', note: '   ' })).toBe('ERR_BAD_NOTE');
    expect(await collect({ stamp: 'postcard', note: ' hi ' })).toBeNull();
    expect(await collect({ stamp: 'layover' })).toBe('ERR_TOO_SOON');
    const message = `Stamp my passport: ${me}`;
    const nonce = new Uint8Array(32).fill(3);
    const sign = (m: string, recipient: string) => base64Encode(ed25519.sign(nep413Hash(encodeNep413Message({ message: m, nonce, recipient, callbackUrl: null })), secret));
    const proof = { message, nonce: base64Encode(nonce), recipient: E2E_STAMPS, signature: sign(message, E2E_STAMPS) };
    expect(await collect({ stamp: 'signature', proof: { ...proof, recipient: 'other.testnet' } })).toBe('ERR_BAD_PROOF');
    expect(await collect({ stamp: 'signature', proof: { ...proof, signature: sign(message, 'other.testnet') } })).toBe('ERR_BAD_PROOF');
    expect(await collect({ stamp: 'signature', proof: { ...proof, message: 'Stamp my passport: someone' } })).toBe('ERR_BAD_PROOF');
    expect(await collect({ stamp: 'signature', proof })).toBeNull();
    expect(await collect({ stamp: 'arrival' }, true, 'alice.testnet')).toBeNull();
    expect(await collect({ stamp: 'signature', proof }, true, 'alice.testnet')).toBe('ERR_NOT_IMPLICIT');
    expect(await collect({ stamp: 'teleport' })).toBe('ERR_UNKNOWN_STAMP');
    const passport = (await view('get_passport', { account_id: me })) as { stamps: { stamp: string; note?: string }[] };
    expect(passport.stamps.map((s) => s.stamp)).toEqual(['arrival', 'postcard', 'signature']);
    expect(passport.stamps[1]!.note).toBe('hi');
    expect(((await view('recent', { limit: 2 })) as { stamp: string }[]).map((r) => r.stamp)).toEqual(['arrival', 'signature']);
    expect(await view('totals')).toEqual({ passports: 2, stamps: 4 });
    expect(Number(new URL(STAMPS_ORIGIN).port)).toBe(portBase() + 3);
  });
});

describe('Google stub', () => {
  const authUrl = (over: Record<string, string | null> = {}) => {
    const p: Record<string, string | null> = { client_id: 'c', redirect_uri: CALLBACK_URL, response_type: 'id_token', response_mode: 'fragment', scope: 'openid', nonce: 'n', state: 's', prompt: 'select_account', ...over };
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(p)) if (v !== null) q.set(k, v);
    return new URL(`${GOOGLE_AUTH_URL}?${q.toString()}`);
  };

  it('accepts the spec’s request (and max_age=0) and refuses anything else', () => {
    expect(checkAuthRequest(authUrl())).toMatchObject({ ok: true, request: { clientId: 'c', nonce: 'n', state: 's', maxAge: null, redirectUri: CALLBACK_URL } });
    // Each env's authOrigin callback is a registered redirect URI (live mode's included), nothing else.
    expect(CALLBACK_URLS).toEqual([CALLBACK_URL, `${LIVE_AUTH_ORIGIN}/login/callback`, `${PASSKEY_AUTH_ORIGIN}/login/callback`]);
    expect(checkAuthRequest(authUrl({ redirect_uri: `${LIVE_AUTH_ORIGIN}/login/callback` }))).toMatchObject({ ok: true, request: { redirectUri: `${LIVE_AUTH_ORIGIN}/login/callback` } });
    expect(checkAuthRequest(authUrl({ max_age: '0' }))).toMatchObject({ ok: true, request: { maxAge: '0' } });
    const bads: Record<string, string | null>[] = [{ scope: 'openid email' }, { response_type: 'code' }, { response_mode: 'query' }, { prompt: null }, { redirect_uri: `${AUTH_ORIGIN}/cb` }, { redirect_uri: `${LIVE_VAULT_ORIGIN}/login/callback` }, { redirect_uri: null }, { nonce: null }, { state: null }, { max_age: '60' }, { login_hint: 'x' }];
    for (const bad of bads) {
      expect(checkAuthRequest(authUrl(bad)).ok).toBe(false);
    }
  });

  it('signs tokens the vault’s verifier accepts, with only allow-listed claims', async () => {
    const g = new GoogleStub();
    const token = await g.idToken({ clientId: 'c', nonce: 'n', state: 's', maxAge: null, redirectUri: CALLBACK_URL }, { sub: '42', label: 'x' });
    const { keys } = await g.jwks();
    const r = await verifyGoogleIdToken(token, { clientId: 'c', nonce: 'n', nowMs: Date.now(), jwks: keys as never });
    expect(r).toMatchObject({ ok: true, token: { sub: '42' } });
    expect(await verifyGoogleIdToken(token, { clientId: 'other', nonce: 'n', nowMs: Date.now(), jwks: keys as never })).toMatchObject({ ok: false });
  });

  it('puts the email in the ID token only for an emailInIdToken account, which the vault’s verifier refuses', async () => {
    const g = new GoogleStub();
    const r = { clientId: 'c', nonce: 'n', state: 's', maxAge: null, redirectUri: CALLBACK_URL };
    const { keys } = await g.jwks();
    const clean = await g.idToken(r, { sub: '42', label: 'x', email: 'x@gmail.com', emailVerified: true });
    expect(await verifyGoogleIdToken(clean, { clientId: 'c', nonce: 'n', nowMs: Date.now(), jwks: keys as never })).toMatchObject({ ok: true });
    const leaky = await g.idToken(r, { sub: '43', label: 'y', email: 'y@gmail.com', emailVerified: true, emailInIdToken: true });
    expect(await verifyGoogleIdToken(leaky, { clientId: 'c', nonce: 'n', nowMs: Date.now(), jwks: keys as never })).toMatchObject({ ok: false, code: 'token_has_pii', claim: 'email' });
    expect(g.issued.map((t) => [t.sub, t.claims.includes('email'), t.claims.includes('email_verified')])).toEqual([
      ['42', false, false],
      ['43', true, true],
    ]);
  });

  it('serves a chooser whose links carry the state and a token, and a 400 for a bad request', async () => {
    const g = new GoogleStub();
    const ok = await g.authorize(authUrl());
    expect(ok.status).toBe(200);
    expect(ok.body).toContain('id="account-0"');
    expect(ok.body).toContain(`${CALLBACK_URL}#state=s&amp;id_token=`);
    expect(ok.body).toContain('error=access_denied');
    // The links go back to the callback the request named.
    const live = await g.authorize(authUrl({ redirect_uri: `${LIVE_AUTH_ORIGIN}/login/callback` }));
    expect(live.body).toContain(`${LIVE_AUTH_ORIGIN}/login/callback#state=s&amp;id_token=`);
    expect(live.body).not.toContain(CALLBACK_URL);
    g.coop = 'same-origin';
    expect((await g.authorize(authUrl())).headers['cross-origin-opener-policy']).toBe('same-origin');
    expect((await g.authorize(authUrl({ scope: 'openid profile' }))).status).toBe(400);
  });
});

describe('the Hana API: apps/api’s Worker, /v1/login and /v1/derive mocked', () => {
  // The Worker reads the chain over HTTP (share creation, GET /v1/app): the mocked chain's RPC on an ephemeral port.
  const chain = new Chain();
  let nearRpc = '';
  let close: () => Promise<void> = async () => undefined;
  beforeAll(async () => {
    const [server] = await serve(0, ['127.0.0.1'], chain.handler());
    nearRpc = `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
    close = () => new Promise((resolve) => server!.close(() => resolve()));
  });
  afterAll(() => close());

  const setup = () => {
    const d1 = new D1Shim();
    chain.sessions.clear();
    chain.relayed.length = 0;
    const api = new MockApi(d1, chain, modules, { nearRpc });
    return { d1, api };
  };
  const call = (api: MockApi, path: string, init: { method?: string; origin?: string; parent?: string; pk?: string; body?: unknown; headers?: Record<string, string> } = {}) => {
    const headers: Record<string, string> = { ...(init.headers ?? {}) };
    if (init.origin) headers.origin = init.origin;
    if (init.parent) headers['x-hana-parent-origin'] = init.parent;
    if (init.pk) headers['x-hana-key'] = init.pk;
    if (init.body !== undefined) headers['content-type'] = 'application/json';
    const req = new Request(`http://127.0.0.1/${path.replace(/^\//u, '')}`, { method: init.method ?? 'GET', headers, ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}) });
    return api.handle(req);
  };

  /** A spent one-use session via the mocked /v1/login, and the key that signs for it. */
  const loggedIn = async (api: MockApi, pk: string, parent = PARTNER_ORIGIN, extraClaims: Record<string, unknown> = {}) => {
    const session = await newSessionKey();
    const salt = randomBytes(32);
    const expiresAtMs = Date.now() + 3_600_000;
    const nonce = sessionNonce({ signer: E2E_ENV.signer, scopeId: 'e2e', sessionPublicKey: session.publicKey, expiresAtMs, keyIndex: 0, maxUses: 1, salt });
    const jwt = `x.${base64UrlEncode(new TextEncoder().encode(JSON.stringify({ sub: '42', nonce, ...extraClaims })))}.y`;
    const key = newAppKey();
    const { pk1, pk2 } = key.publicKey.AppPublicKeyPV;
    const body = { jwt, sessionPublicKey: Array.from(session.publicKey), expiresAtMs, salt: Array.from(salt), keyIndex: 0, maxUses: 1, signature: Array.from(await signDerive(session.keyPair.privateKey, 1, pk1, pk2)), pk1, pk2 };
    const res = await call(api, '/v1/login', { method: 'POST', origin: VAULT_ORIGIN, parent, pk, body });
    return { session, key, body, expiresAtMs, res };
  };

  it('stores apps that apps/api’s getAppByKey reads back, origins included', async () => {
    const { d1, api } = setup();
    const { appId, pk } = api.createApp({ origins: [PARTNER_ORIGIN, 'http://localhost:*'] });
    const app = await modules.getAppByKey(d1, pk);
    expect(app).toMatchObject({ id: appId, scope_id: 'e2e', status: 'active', scope_conflict: false });
    expect(app?.origins.sort()).toEqual([PARTNER_ORIGIN, 'http://localhost:*'].sort());
  });

  it('applies the Worker’s origin rule: an allowed parent from vaultOrigin, never an unlisted one or another origin', async () => {
    const { api } = setup();
    const { pk } = api.createApp({ origins: [PARTNER_ORIGIN] });
    const ok = await call(api, '/v1/app', { origin: VAULT_ORIGIN, parent: PARTNER_ORIGIN, pk });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('access-control-allow-origin')).toBe(VAULT_ORIGIN);
    // GET /v1/app is the Worker's: the scope's shared Google client from the mocked chain.
    expect(await ok.json()).toMatchObject({ scopeId: 'e2e', signer: E2E_ENV.signer, google: { clientId: GOOGLE_CLIENT_ID, mode: 'shared' }, name: 'E2E Partner' });
    expect((await call(api, '/v1/app', { origin: VAULT_ORIGIN, parent: SITE_B_ORIGIN, pk })).status).toBe(403);
    expect((await call(api, '/v1/app', { origin: PARTNER_ORIGIN, pk })).status).toBe(200);
    expect((await call(api, '/v1/app', { origin: SITE_B_ORIGIN, pk })).status).toBe(403);
    expect((await call(api, '/v1/vault/unlock', { method: 'POST', origin: AUTH_ORIGIN, parent: PARTNER_ORIGIN, pk, body: {} })).status).toBe(403);
    expect((await call(api, '/v1/app', { origin: VAULT_ORIGIN, parent: PARTNER_ORIGIN, pk: 'pk_test_1111111111111111111111' })).status).toBe(401);
    const { pk: suspended } = api.createApp({ origins: [PARTNER_ORIGIN], status: 'suspended' });
    expect(await (await call(api, '/v1/app', { origin: VAULT_ORIGIN, parent: PARTNER_ORIGIN, pk: suspended })).json()).toMatchObject({ code: 'app_suspended' });
  });

  it('passkey piece 6-3: GET /v1/app lists a passkey for the first passkey app of a scope at once, even with a view of the scope cached before it', async () => {
    const { api } = setup();
    const scopeId = `pkc${toHex(randomBytes(6))}`;
    const { pk: before } = api.createApp({ origins: [PARTNER_ORIGIN], scopeId, loginMethods: 'google,email' });
    const methods = async (pk: string) => ((await (await call(api, '/v1/app', { origin: VAULT_ORIGIN, parent: PARTNER_ORIGIN, pk })).json()) as { loginMethods?: string[] }).loginMethods;
    // The scope's view is now cached (views.ts, 10 s), without the passkey client.
    expect(await methods(before)).not.toContain('passkey');
    const { pk } = api.createApp({ origins: [PARTNER_ORIGIN], scopeId, loginMethods: 'google,email,passkey' });
    expect(await methods(pk)).toContain('passkey');
  });

  it('D896: a label seeded for an app is served by GET /v1/app on the vault’s read only, to that app only, until removed', async () => {
    const { api } = setup();
    const { appId, pk } = api.createApp({ origins: [PARTNER_ORIGIN] });
    const { pk: otherPk } = api.createApp({ origins: [PARTNER_ORIGIN] });
    const text = JSON.stringify({ schema: 'journear-labels/1', context: { stellar: { networkPassphrase: 'Test SDF Network ; September 2015' } }, metadata: { addressBook: [{ account: 'GDGXQACKG7AOXXIO4JFXPVAOUHWB2VBNI62EQ6HHYWWVCRDQX3OEH5GS', name: 'Coffee Club till' }] }, display: { formats: { payment: { call: { memo: 'none' }, intent: { verb: 'pay', object: 'the coffee' }, sentence: ['verb', 'object'], fields: [] } } } });
    const seeded = await call(api, '/__e2e/labels', { method: 'POST', body: { appId, text } });
    expect(seeded.status).toBe(201);
    const { labelId } = (await seeded.json()) as { labelId: string };
    const served = (await (await call(api, '/v1/app', { origin: VAULT_ORIGIN, parent: PARTNER_ORIGIN, pk })).json()) as { partnerLabels?: { id: string; text: string; sha256: string }[] };
    expect(served.partnerLabels).toEqual([expect.objectContaining({ id: labelId, text, version: 'journear-labels/1' })]);
    expect(served.partnerLabels![0]!.sha256).toMatch(/^[0-9a-f]{64}$/u);
    // Another app, and the partner page's own read: none.
    expect(((await (await call(api, '/v1/app', { origin: VAULT_ORIGIN, parent: PARTNER_ORIGIN, pk: otherPk })).json()) as { partnerLabels?: unknown }).partnerLabels).toEqual([]);
    expect(await (await call(api, '/v1/app', { origin: PARTNER_ORIGIN, pk })).json()).not.toHaveProperty('partnerLabels');
    // A page can't reach the control (it always sends an Origin).
    expect((await call(api, '/__e2e/labels', { method: 'POST', origin: PARTNER_ORIGIN, body: { appId, text } })).status).toBe(403);
    // The vault's reads are logged by key (the partner page's own read isn't the vault's).
    const reads = (await (await call(api, `/__e2e/app-reads?pk=${pk}`)).json()) as { reads: number[] };
    expect(reads.reads).toHaveLength(1);
    expect(await (await call(api, '/__e2e/labels/remove', { method: 'POST', body: { labelId } })).json()).toEqual({ removed: 1 });
    expect(((await (await call(api, '/v1/app', { origin: VAULT_ORIGIN, parent: PARTNER_ORIGIN, pk })).json()) as { partnerLabels?: unknown }).partnerLabels).toEqual([]);
  });

  it('gates the mocked /v1/login and /v1/derive with the Worker’s app gate', async () => {
    const { api } = setup();
    const { pk } = api.createApp({ origins: [PARTNER_ORIGIN] });
    // A partner page never calls /v1/login; a Hana page must name an allowed parent.
    const fromPartner = await call(api, '/v1/login', { method: 'POST', origin: PARTNER_ORIGIN, pk, body: {} });
    expect(fromPartner.status).toBe(403);
    expect(fromPartner.headers.get('access-control-allow-origin')).toBeNull();
    const badParent = await call(api, '/v1/login', { method: 'POST', origin: AUTH_ORIGIN, parent: SITE_B_ORIGIN, pk, body: {} });
    expect(await badParent.json()).toMatchObject({ code: 'origin_not_allowed' });
    // The auth origin can read why (its CORS is on the refusal too).
    expect(badParent.headers.get('access-control-allow-origin')).toBe(AUTH_ORIGIN);
    expect((await call(api, '/v1/derive', { method: 'POST', origin: AUTH_ORIGIN, parent: PARTNER_ORIGIN, pk, body: {} })).status).toBe(403);
    expect((await call(api, '/v1/login', { method: 'POST', origin: VAULT_ORIGIN, parent: PARTNER_ORIGIN, body: {} })).status).toBe(401);
    // Past the gate, the mock's own checks, with the Worker's CORS and request id.
    const bad = await call(api, '/v1/login', { method: 'POST', origin: VAULT_ORIGIN, parent: PARTNER_ORIGIN, pk, body: {} });
    expect(bad.status).toBe(400);
    expect(bad.headers.get('access-control-allow-origin')).toBe(VAULT_ORIGIN);
    expect(bad.headers.get('x-request-id')).toBeTruthy();
    // Preflights are the Worker's.
    const pre = await call(api, '/v1/login', { method: 'OPTIONS', origin: VAULT_ORIGIN });
    expect(pre.status).toBe(204);
    expect(pre.headers.get('access-control-allow-headers')).toContain('x-hana-parent-origin');
  });

  it('relays once through the Worker’s LoginRelay: authOrigin writes, the read key reads and consumes, a wrong key reads nothing', async () => {
    const { api } = setup();
    const readKey = randomBytes(32);
    const relayKey = randomBytes(32);
    const relayId = relayIdFor(readKey);
    const value = await encryptRelayPayload(relayKey, relayId, { idToken: 'a.b.c' });
    const read = (key: Uint8Array, query = '?wait=1') => call(api, `/v1/login-relay/${relayId}${query}`, { origin: VAULT_ORIGIN, headers: { 'x-hana-relay-key': base64UrlEncode(key) } });

    expect((await call(api, `/v1/login-relay/${relayId}`, { method: 'POST', origin: PARTNER_ORIGIN, body: value })).status).toBe(403);
    // The vault writes follow-up slots (batch 8b): another slot, one write.
    const followId = relayIdFor(randomBytes(32));
    const followValue = await encryptRelayPayload(relayKey, followId, { idToken: 'a.b.c' });
    expect((await call(api, `/v1/login-relay/${followId}`, { method: 'POST', origin: VAULT_ORIGIN, body: followValue })).status).toBe(204);
    // No `wait`: an empty slot answers at once.
    const started = Date.now();
    expect((await read(readKey, '')).status).toBe(204);
    expect(Date.now() - started).toBeLessThan(500);
    const pending = read(readKey, '?wait=5');
    expect((await call(api, `/v1/login-relay/${relayId}`, { method: 'POST', origin: AUTH_ORIGIN, body: value })).status).toBe(204);
    expect((await call(api, `/v1/login-relay/${relayId}`, { method: 'POST', origin: AUTH_ORIGIN, body: value })).status).toBe(409);
    const got = await pending;
    expect(got.status).toBe(200);
    expect(got.headers.get('access-control-allow-origin')).toBe(VAULT_ORIGIN);
    expect(await decryptRelayPayload(relayKey, relayId, (await got.json()) as never)).toEqual({ idToken: 'a.b.c' });
    expect((await read(readKey)).status).toBe(410);
    expect((await read(randomBytes(32))).status).toBe(403);
    expect((await call(api, '/v1/login-relay/short', { origin: VAULT_ORIGIN })).status).toBe(400);
    expect((await call(api, `/v1/login-relay/${relayId}`, { method: 'OPTIONS', origin: AUTH_ORIGIN })).status).toBe(204);
    expect((await call(api, `/v1/login-relay/${relayId}`, { method: 'OPTIONS', origin: PARTNER_ORIGIN })).status).toBe(403);
  });

  it('the fixed relay route (D984): the slot named in x-hana-relay-id, the same slot as the path route’s', async () => {
    const { api } = setup();
    const readKey = randomBytes(32);
    const relayKey = randomBytes(32);
    const relayId = relayIdFor(readKey);
    const value = await encryptRelayPayload(relayKey, relayId, { idToken: 'a.b.c' });
    const idHeader = { 'x-hana-relay-id': relayId };
    // An old callback page writes on the path route; a new vault reads on the fixed one.
    expect((await call(api, `/v1/login-relay/${relayId}`, { method: 'POST', origin: AUTH_ORIGIN, body: value })).status).toBe(204);
    expect((await call(api, '/v1/login-relay', { method: 'POST', origin: AUTH_ORIGIN, headers: idHeader, body: value })).status).toBe(409);
    const got = await call(api, '/v1/login-relay?wait=1', { origin: VAULT_ORIGIN, headers: { ...idHeader, 'x-hana-relay-key': base64UrlEncode(readKey) } });
    expect(got.status).toBe(200);
    expect(await decryptRelayPayload(relayKey, relayId, (await got.json()) as never)).toEqual({ idToken: 'a.b.c' });
    expect((await call(api, '/v1/login-relay', { origin: VAULT_ORIGIN, headers: { 'x-hana-relay-key': base64UrlEncode(readKey) } })).status).toBe(400);
    const pre = await call(api, '/v1/login-relay', { method: 'OPTIONS', origin: VAULT_ORIGIN });
    expect(pre.status).toBe(204);
    expect(pre.headers.get('access-control-allow-headers')).toContain('x-hana-relay-id');
    expect((await call(api, '/v1/login-relay', { method: 'OPTIONS', origin: PARTNER_ORIGIN })).status).toBe(403);
  });

  it('refuses a malformed or out-of-range relay `wait` with 400, as the Worker does', async () => {
    const { api } = setup();
    const readKey = randomBytes(32);
    const relayId = relayIdFor(readKey);
    for (const wait of ['0', 'abc', '26', '1.5', '-1', '']) {
      const res = await call(api, `/v1/login-relay/${relayId}?wait=${wait}`, { origin: VAULT_ORIGIN, headers: { 'x-hana-relay-key': base64UrlEncode(readKey) } });
      expect(res.status, `wait=${wait}`).toBe(400);
      expect(await res.json()).toMatchObject({ code: 'bad_request' });
    }
  });

  it('logs in, makes a KEK-wrapped share only for a spent session, unlocks with the next counter and refuses after revoke', async () => {
    const { d1, api } = setup();
    const { appId, pk } = api.createApp({ origins: [PARTNER_ORIGIN] });
    const vault = { origin: VAULT_ORIGIN, parent: PARTNER_ORIGIN, pk };
    const { session, key, body, expiresAtMs, res } = await loggedIn(api, pk);
    expect(res.status).toBe(200);
    const login = (await res.json()) as { result: { big_y: string; big_c: string }; nearTx: string };
    expect(decryptCkd(login.result, key.a, ckdAppId(E2E_ENV.signer, 'e2e#google#42#0'), TEST_CKD_NETWORK_KEY)).toHaveLength(48);
    expect(chain.txs.get(login.nearTx)).toEqual(login.result);
    expect((await call(api, '/v1/login', { method: 'POST', ...vault, body })).status).toBe(409);
    // A nonce that doesn't commit to the session is refused.
    expect((await call(api, '/v1/login', { method: 'POST', ...vault, body: { ...body, maxUses: 2 } })).status).toBe(401);

    const share = async (shareId: Uint8Array, counter: number, payload: Uint8Array) =>
      Array.from(await signVaultMessage(session.keyPair.privateKey, { signer: E2E_ENV.signer, appId, shareId, counter, payload }));
    const createBody = { sessionPublicKey: Array.from(session.publicKey), signature: await share(new Uint8Array(16), 0, vaultPayload.createShare(PARTNER_ORIGIN)) };
    // Signed for another parent: refused.
    const otherParent = { sessionPublicKey: createBody.sessionPublicKey, signature: await share(new Uint8Array(16), 0, vaultPayload.createShare(SITE_B_ORIGIN)) };
    expect(await (await call(api, '/v1/vault/shares', { method: 'POST', ...vault, body: otherParent })).json()).toMatchObject({ code: 'invalid_signature' });
    const created = await call(api, '/v1/vault/shares', { method: 'POST', ...vault, body: createBody });
    expect(created.status).toBe(201);
    expect(created.headers.get('access-control-allow-origin')).toBe(VAULT_ORIGIN);
    const { shareId, ks, absExpiresAtMs, idleUntilMs } = (await created.json()) as { shareId: number[]; ks: number[]; absExpiresAtMs: number; idleUntilMs: number };
    // This session lasts 1 h, under the app's limits (23 h 50 min for both, D967): the share ends with the session, and
    // its idle limit is capped at that end.
    expect(absExpiresAtMs).toBe(expiresAtMs);
    expect(idleUntilMs).toBe(absExpiresAtMs);
    // D1 holds K_s only wrapped under the stack's KEK.
    const row = d1.db.prepare('SELECT share_enc, kek_id FROM vault_shares').get() as { share_enc: Uint8Array; kek_id: number };
    expect(row.kek_id).toBe(1);
    expect(row.share_enc).toHaveLength(12 + 32 + 16);
    expect(toHex(row.share_enc)).not.toContain(toHex(Uint8Array.from(ks)));
    expect((await call(api, '/v1/vault/shares', { method: 'POST', ...vault, body: createBody })).status).toBe(409);

    const unlock = async (counter: number) => call(api, '/v1/vault/unlock', { method: 'POST', ...vault, body: { shareId, counter, signature: await share(Uint8Array.from(shareId), counter, vaultPayload.unlock()) } });
    const u1 = await unlock(1);
    expect(u1.status).toBe(200);
    expect(((await u1.json()) as { ks: number[] }).ks).toEqual(ks);
    expect(await (await unlock(1)).json()).toMatchObject({ code: 'bad_counter', expected: 2 });
    // D971: the share's row holds when it was last opened (the page load's unlock just now) and when a person last
    // pressed something (the sign-in), on the API's clock.
    const [opened] = api.shares(pk);
    expect(opened).toMatchObject({ counter: 1, revoked: false, partnerOrigin: PARTNER_ORIGIN });
    expect(opened!.lastApprovedAtMs).toEqual(expect.any(Number));
    expect(opened!.lastOpenedAtMs).toBeGreaterThanOrEqual(opened!.lastApprovedAtMs!);
    // A quiet tab's wake: the same call with `wake: true`, signed as `wake`. It hands back the key and writes neither time;
    // signed as a plain unlock, or sent to another share action, it is refused.
    const wake = (counter: number, payload: Uint8Array, path = '/v1/vault/unlock') =>
      share(Uint8Array.from(shareId), counter, payload).then((signature) => call(api, path, { method: 'POST', ...vault, body: { shareId, counter, signature, wake: true } }));
    expect((await wake(2, vaultPayload.unlock())).status).toBe(401);
    expect((await wake(2, vaultPayload.touch(), '/v1/vault/touch')).status).toBe(400);
    const w = await wake(2, vaultPayload.wake());
    expect(w.status).toBe(200);
    expect(((await w.json()) as { ks: number[] }).ks).toEqual(ks);
    expect(api.shares(pk)).toEqual([{ ...opened, counter: 2 }]);
    // The control that moves the stored press back (the Playwright person-check test): that time only.
    expect(api.ageLastApproved(pk, 7_260_000)).toBe(1);
    expect(api.shares(pk)).toEqual([{ ...opened, counter: 2, lastApprovedAtMs: opened!.lastApprovedAtMs! - 7_260_000 }]);
    expect((await call(api, `/__e2e/apps/${pk}/age-approved`, { method: 'POST', body: { ageMs: -1 } })).status).toBe(400);
    expect(await (await call(api, `/__e2e/apps/${pk}/age-approved`, { method: 'POST', body: { ageMs: 0 } })).json()).toEqual({ moved: 1 });
    expect(api.revokeApp(pk)).toBe(1);
    expect(api.revokeApp(pk)).toBe(0);
    expect(api.shares(pk)).toMatchObject([{ counter: 2, revoked: true, partnerOrigin: PARTNER_ORIGIN }]);
    expect(await (await unlock(3)).json()).toMatchObject({ code: 'share_revoked' });
  });

  it('refuses a Google token with a claim outside the allow-list (apps/api’s token_has_pii) before relaying it, and records what it relays', async () => {
    const { api } = setup();
    const { pk } = api.createApp({ origins: [PARTNER_ORIGIN] });
    const before = chain.relayed.length;
    const leaky = await loggedIn(api, pk, PARTNER_ORIGIN, { email: 'leak@gmail.com', email_verified: true });
    expect(leaky.res.status).toBe(400);
    expect(await leaky.res.json()).toMatchObject({ code: 'token_has_pii', data: { claim: 'email' } });
    expect(chain.relayed.length).toBe(before);
    expect(api.chainView('42')).toEqual({ relayed: [], sessions: 0 });
    const clean = await loggedIn(api, pk);
    expect(clean.res.status).toBe(200);
    expect(api.chainView('42')).toEqual({ relayed: [{ method: 'create_session_and_derive', tokens: [{ provider: 'google', sub: '42', claims: ['sub', 'nonce'] }] }], sessions: 1 });
    expect(api.chainView('43')).toEqual({ relayed: [], sessions: 0 });
  });

  it('refuses a share for a session that can still derive, and vault preflights from anywhere but vaultOrigin', async () => {
    const { api } = setup();
    const { appId, pk } = api.createApp({ origins: [PARTNER_ORIGIN] });
    const session = await newSessionKey();
    // A live two-use session with one use left, straight on the mocked chain.
    chain.sessions.set(toHex(session.publicKey), { path: 'e2e#google#42#0', scope_id: 'e2e', expires_at_ms: Date.now() + 3_600_000, max_uses: 2, used: 1 });
    const signature = Array.from(await signVaultMessage(session.keyPair.privateKey, { signer: E2E_ENV.signer, appId, shareId: new Uint8Array(16), counter: 0, payload: vaultPayload.createShare(PARTNER_ORIGIN) }));
    const res = await call(api, '/v1/vault/shares', { method: 'POST', origin: VAULT_ORIGIN, parent: PARTNER_ORIGIN, pk, body: { sessionPublicKey: Array.from(session.publicKey), signature } });
    expect(await res.json()).toMatchObject({ code: 'session_not_spent' });
    expect((await call(api, '/v1/vault/unlock', { method: 'OPTIONS', origin: VAULT_ORIGIN })).status).toBe(204);
    expect((await call(api, '/v1/vault/unlock', { method: 'OPTIONS', origin: PARTNER_ORIGIN })).status).toBe(403);
  });

  it('creates an app with a fixed key once and returns the same app after that (the demo bakes its key in)', () => {
    const { api } = setup();
    const first = api.createApp({ origins: [PARTNER_ORIGIN], publishableKey: 'pk_test_DemoE2eDemoE2eDemoE2e' });
    expect(first.pk).toBe('pk_test_DemoE2eDemoE2eDemoE2e');
    expect(api.createApp({ origins: ['http://other.test'], publishableKey: 'pk_test_DemoE2eDemoE2eDemoE2e' })).toEqual(first);
    expect(api.createApp({ origins: [PARTNER_ORIGIN] }).pk).not.toBe(first.pk);
    expect(() => api.createApp({ origins: [PARTNER_ORIGIN], publishableKey: 'pk_live_DemoE2eDemoE2eDemoE2e' })).toThrow(/pk_test_/u);
  });

  it('creates live apps: a pk_live_ key on the live scope, which test apps on the e2e scope never conflict with', async () => {
    const { d1, api } = setup();
    const live = api.createApp({ origins: [LIVE_PARTNER_ORIGIN], live: true, settings: { rawSign: 'approval' } });
    expect(live.pk).toMatch(/^pk_live_[1-9A-HJ-NP-Za-km-z]{16,64}$/u);
    expect(await modules.getAppByKey(d1, live.pk)).toMatchObject({ scope_id: LIVE_SCOPE_ID, scope_conflict: false });
    const test = api.createApp({ origins: [PARTNER_ORIGIN] });
    expect(await modules.getAppByKey(d1, test.pk)).toMatchObject({ scope_id: 'e2e', scope_conflict: false });
    // On a live app's scope, a test app is refused (D51): the hot DB's triggers (migration 0006) refuse the row, which
    // is why live apps get a scope of their own.
    expect(() => api.createApp({ origins: [PARTNER_ORIGIN], scopeId: LIVE_SCOPE_ID })).toThrow(/key prefix does not match the scope environment/u);
    expect(() => api.createApp({ origins: [LIVE_PARTNER_ORIGIN], live: true, publishableKey: 'pk_test_DemoE2eDemoE2eDemoE2e' })).toThrow(/fresh key/u);
    // The control endpoints take live keys too.
    expect(await (await call(api, `/__e2e/apps/${live.pk}/shares`)).json()).toEqual([]);
    expect(await (await call(api, `/__e2e/apps/${live.pk}/revoke`, { method: 'POST' })).json()).toEqual({ revoked: 0 });
  });

  it('serves live mode from a second Worker on the same D1, under the production origin rule for live keys', async () => {
    const { d1, api } = setup();
    const liveApi = new MockApi(d1, chain, modules, { nearRpc, serves: { envName: LIVE_ENV_NAME, vaultOrigin: LIVE_VAULT_ORIGIN, authOrigin: LIVE_AUTH_ORIGIN, apiUrl: LIVE_API_URL } });
    // A live app listing a loopback origin too: the rule (unchanged) still refuses it for a pk_live_ key.
    const { pk } = api.createApp({ origins: [LIVE_PARTNER_ORIGIN, PARTNER_ORIGIN], live: true });
    const ok = await call(liveApi, '/v1/app', { origin: LIVE_VAULT_ORIGIN, parent: LIVE_PARTNER_ORIGIN, pk });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('access-control-allow-origin')).toBe(LIVE_VAULT_ORIGIN);
    expect(await ok.json()).toMatchObject({ scopeId: LIVE_SCOPE_ID, rawSign: 'off' });
    expect((await call(liveApi, '/v1/app', { origin: LIVE_VAULT_ORIGIN, parent: PARTNER_ORIGIN, pk })).status).toBe(403);
    expect((await call(liveApi, '/v1/app', { origin: PARTNER_ORIGIN, pk })).status).toBe(403);
    expect((await call(api, '/v1/app', { origin: VAULT_ORIGIN, parent: PARTNER_ORIGIN, pk })).status).toBe(403);
    // Each Worker answers only its own env's Hana pages.
    expect((await call(liveApi, '/v1/app', { origin: VAULT_ORIGIN, parent: LIVE_PARTNER_ORIGIN, pk })).headers.get('access-control-allow-origin')).toBeNull();
    // The live Worker has no control endpoints: apps are created through the stack's default one.
    expect((await call(liveApi, '/__e2e/health')).status).toBe(404);
    expect((await call(liveApi, '/__e2e/apps', { method: 'POST', body: { origins: [] } })).status).toBe(404);
  });

  it('reports the fingerprint it was given on /__e2e/health, to requests without an Origin only', async () => {
    const api = new MockApi(new D1Shim(), chain, modules, { nearRpc, fingerprint: 'f00d' });
    expect(await (await call(api, '/__e2e/health')).json()).toEqual({ ok: true, fingerprint: 'f00d', clockOffsetMs: 0 });
    expect((await call(api, '/__e2e/health', { origin: PARTNER_ORIGIN })).status).toBe(403);
  });
});

describe('serve: idle connections', () => {
  it('never closes an idle connection itself (the client does), and says so by naming no idle limit', async () => {
    const [server] = await serve(0, ['127.0.0.1'], async () => new Response('ok'));
    try {
      expect(server!.keepAliveTimeout).toBe(0);
      const res = await fetch(`http://127.0.0.1:${(server!.address() as AddressInfo).port}/`, { method: 'POST', body: '{}' });
      expect(await res.text()).toBe('ok');
      // Node names its idle limit in `Keep-Alive: timeout=5` when it has one; a client then keeps the connection that long.
      expect(res.headers.get('keep-alive')).toBeNull();
    } finally {
      await new Promise((resolve) => server!.close(() => resolve(undefined)));
    }
  });
});

describe('servedAt (live mode’s TLS-terminating front)', () => {
  it('hands the handler the request at the https origin, with its method, headers, query and body', async () => {
    let seen: { url: string; method: string; origin: string | null; body: string } | null = null;
    const handler = servedAt(LIVE_API_URL, async (req) => {
      seen = { url: req.url, method: req.method, origin: req.headers.get('origin'), body: await req.text() };
      return new Response('ok');
    });
    const res = await handler(new Request('http://127.0.0.1:1234/v1/login?x=1', { method: 'POST', headers: { origin: LIVE_VAULT_ORIGIN }, body: '{"a":1}' }), new AbortController().signal);
    expect(await res.text()).toBe('ok');
    expect(seen).toEqual({ url: `${LIVE_API_URL}/v1/login?x=1`, method: 'POST', origin: LIVE_VAULT_ORIGIN, body: '{"a":1}' });
    await handler(new Request('http://127.0.0.1:1234/vault?pk=p'), new AbortController().signal);
    expect(seen).toMatchObject({ url: `${LIVE_API_URL}/vault?pk=p`, method: 'GET', body: '' });
  });
});

describe('in-memory Durable Objects', () => {
  class Counter {
    constructor(readonly state: { storage: MemoryStorage; id: string }) {}
    alarms = 0;
    async alarm(): Promise<void> {
      this.alarms += 1;
    }
  }

  it('gives one instance per name, stores clones and fires the alarm once', async () => {
    const ns = new MemoryNamespace(Counter, () => ({}));
    const a = ns.get(ns.idFromName('a'));
    expect(ns.get('a')).toBe(a);
    expect(ns.get('b')).not.toBe(a);
    const v = { n: 1 };
    a.state.storage.kv.put('k', v);
    v.n = 2;
    expect(a.state.storage.kv.get('k')).toEqual({ n: 1 });
    await a.state.storage.setAlarm(Date.now() + 5);
    await a.state.storage.setAlarm(Date.now() + 10);
    await new Promise((r) => setTimeout(r, 40));
    expect(a.alarms).toBe(1);
    await a.state.storage.deleteAll();
    expect(a.state.storage.kv.get('k')).toBeUndefined();
  });

  it('an alarm past Node’s longest timer (a 30-day staff log) waits, instead of firing at once again and again (D866)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      const ns = new MemoryNamespace(Counter, () => ({}));
      const a = ns.get(ns.idFromName('long'));
      const at = Date.now() + 30 * 86_400_000;
      await a.state.storage.setAlarm(at);
      await vi.advanceTimersByTimeAsync(1000);
      expect(a.alarms).toBe(0);
      expect(await a.state.storage.getAlarm()).toBe(at);
      await vi.advanceTimersByTimeAsync(30 * 86_400_000);
      expect(a.alarms).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  describe('soonAlarmMs: only a change from outside the handler fires soon (D882)', () => {
    const SOON = 250;
    /** As the EVM relayer: each run awaits (the network), then sets its own next alarm 15 s on. `gate` holds run 1. */
    class SelfScheduler {
      constructor(readonly state: { storage: MemoryStorage; id: string }) {}
      alarms = 0;
      gate: Promise<void> | null = null;
      syncInside = false;
      async alarm(): Promise<void> {
        this.alarms += 1;
        const gate = this.alarms === 1 ? this.gate : null;
        await new Promise((r) => setTimeout(r, 10));
        if (gate) await gate;
        if (this.syncInside) await this.state.storage.sync();
        await this.state.storage.setAlarm(Date.now() + 15_000);
      }
    }
    const make = (name: string) => new MemoryNamespace(SelfScheduler, () => ({}), { soonAlarmMs: SOON }).get(name);
    const fake = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });

    it('an alarm the handler sets itself at +15 s fires once per 15 s, not every soonAlarmMs; the stored time is the one asked', async () => {
      fake();
      try {
        const a = make('self');
        await a.state.storage.setAlarm(Date.now() + 15_000);
        await vi.advanceTimersByTimeAsync(SOON + 20);
        expect(a.alarms).toBe(1);
        const next = await a.state.storage.getAlarm();
        expect(next! - Date.now()).toBeGreaterThan(14_900);
        await vi.advanceTimersByTimeAsync(14_000);
        expect(a.alarms).toBe(1);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(a.alarms).toBe(2);
        // Each run takes 10 ms before it sets the next: runs at about 15.26 s, 30.27 s, 45.28 s, 60.29 s, 75.30 s.
        await vi.advanceTimersByTimeAsync(60_100);
        expect(a.alarms).toBe(6);
      } finally {
        vi.useRealTimers();
      }
    });

    it('one set from outside fires after soonAlarmMs; one asked for more than 15 s ahead keeps its time', async () => {
      fake();
      try {
        const a = make('outside');
        await a.state.storage.setAlarm(Date.now() + 15_000);
        await vi.advanceTimersByTimeAsync(SOON - 1);
        expect(a.alarms).toBe(0);
        await vi.advanceTimersByTimeAsync(1);
        expect(a.alarms).toBe(1);
        const b = make('later');
        await b.state.storage.setAlarm(Date.now() + 20_000);
        await vi.advanceTimersByTimeAsync(19_000);
        expect(b.alarms).toBe(0);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(b.alarms).toBe(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it('a set from outside while a run awaits is outside (soon), and makes that run’s own next alarm soon once', async () => {
      fake();
      try {
        const a = make('during');
        let release!: () => void;
        a.gate = new Promise<void>((r) => (release = r));
        await a.state.storage.setAlarm(Date.now() + 1_000);
        await vi.advanceTimersByTimeAsync(SOON + 20);
        expect(a.alarms).toBe(1); // run 1 holds at its gate
        // A request's set while run 1 awaits: not part of the run, so soon. Run 2 fires beside run 1.
        await a.state.storage.setAlarm(Date.now() + 15_000);
        await vi.advanceTimersByTimeAsync(SOON + 20);
        expect(a.alarms).toBe(2);
        // Run 2 asked for +15 s itself: nothing soon.
        await vi.advanceTimersByTimeAsync(5_000);
        expect(a.alarms).toBe(2);
        // Run 1 goes on: its own set comes after the request's, so it is soon (once).
        release();
        await vi.advanceTimersByTimeAsync(SOON + 20);
        expect(a.alarms).toBe(3);
        // Run 3 saw no outside change: its +15 s stands.
        await vi.advanceTimersByTimeAsync(14_000);
        expect(a.alarms).toBe(3);
        await vi.advanceTimersByTimeAsync(1_500);
        expect(a.alarms).toBe(4);
      } finally {
        vi.useRealTimers();
      }
    });

    it('an outside sync() brings a pending soon alarm forward; the handler’s own sync and a direct alarm() call do not', async () => {
      fake();
      try {
        const a = make('sync');
        a.syncInside = true;
        await a.state.storage.setAlarm(Date.now() + 15_000);
        await vi.advanceTimersByTimeAsync(SOON + 20);
        expect(a.alarms).toBe(1); // it synced inside, then set +15 s: no loop
        await vi.advanceTimersByTimeAsync(5_000);
        expect(a.alarms).toBe(1);
        // A request leaves the pending alarm (10 s away) in place and confirms its writes, as the relayer's send does.
        await a.state.storage.sync();
        await vi.advanceTimersByTimeAsync(SOON);
        expect(a.alarms).toBe(2);
        // A lane's control runs the alarm directly: what it sets keeps its time.
        const b = make('direct');
        const direct = b.alarm();
        await vi.advanceTimersByTimeAsync(20);
        await direct;
        expect(b.alarms).toBe(1);
        await vi.advanceTimersByTimeAsync(14_000);
        expect(b.alarms).toBe(1);
        await vi.advanceTimersByTimeAsync(1_500);
        expect(b.alarms).toBe(2);
      } finally {
        vi.useRealTimers();
      }
    });
  });
});

describe('the email issuer: apps/email-issuer’s Worker, its app lookups through the API’s IssuerRpc (D434)', () => {
  it('finds the stack’s apps on the API’s D1: an unknown key is invalid_key, a suspended app app_suspended', async () => {
    const d1 = new D1Shim();
    const api = new MockApi(d1, new Chain(), modules);
    const issuer = await LocalIssuer.start(d1, newIssuerKey(), newAccessKeys());
    const start = async (pk: string) => {
      const res = await issuer.handler()(
        new Request(`${ISSUER_URL}/v1/email/start`, {
          method: 'POST',
          headers: { origin: AUTH_ORIGIN, 'content-type': 'application/json' },
          body: JSON.stringify({ pk, email: 'stack@example.com', purpose: 'session', commitment: {} }),
        }),
        new AbortController().signal,
      );
      return [res.status, ((await res.json()) as { code?: string }).code];
    };
    expect(await start('pk_test_1111111111111111111111111111111z')).toEqual([401, 'invalid_key']);
    const suspended = api.createApp({ origins: [PARTNER_ORIGIN], status: 'suspended', loginMethods: 'google,email' });
    expect(await start(suspended.pk)).toEqual([403, 'app_suspended']);
  });
});

describe('gas sponsorship on the stack (the real routes and relayer, src/server/api.ts)', () => {
  it('the API’s EVM_SPONSOR for one app is a manifest the Worker accepts in a local* env: one endpoint, the stack’s relayer', () => {
    const relayer = e2eRelayer();
    expect(relayer.address).toMatch(/^0x[0-9a-fA-F]{40}$/u);
    // (partner.ts's MockEvm itself is not imported here: it loads build.ts, which sets the port base after stack.ts read it.)
    const api = new MockApi(new D1Shim(), new Chain(), modules, { evm: { setDelegation: () => undefined } as never });
    const { appId } = api.createApp({ origins: [PARTNER_ORIGIN] });
    expect(appId).toMatch(/^app_[A-Za-z0-9]{1,64}$/u);
    const parsed = parseEvmSponsorConfig(e2eEvmSponsorVar(relayer.address, [appId]), { network: 'testnet', envName: ENV_NAME, pinnedDelegates: SPONSOR_DELEGATES });
    expect(parsed.status).toBe('configured');
    const config = (parsed as { config: { relayerAddress: string; chains: Record<string, { rpcFallback: string | null }> } }).config;
    expect(config.relayerAddress).toBe(relayer.address);
    expect(config.chains[String(EVM_CHAIN_ID)]!.rpcFallback).toBeNull();
    // The relayer object and its key are the default Worker's only; the key is in EVM_RELAY_KEYS, nowhere else.
    expect(api.env.EVM_RELAYER).toBeDefined();
    expect(api.env.EVM_RELAY_KEYS).toBe(relayer.keysVar);
    const live = new MockApi(new D1Shim(), new Chain(), modules, { serves: { envName: LIVE_ENV_NAME, vaultOrigin: 'https://v.test', authOrigin: 'https://a.test', apiUrl: 'https://api.test' } });
    expect(live.env.EVM_RELAYER).toBeUndefined();
    expect(live.env.EVM_RELAY_KEYS).toBeUndefined();
  });
});
