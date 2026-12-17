// Solana phase 3a through the whole vault: no build runs the token-send check yet (phase 3b), so a token send is
// refused before any popup and before any provider is asked, by refuseEarly and again by sign() on its own, in the approved words (D1113 point 5: no check, no token
// send). A plain SOL send in the same session still goes through.
import { SOLANA_SDK_MIN, SOLANA_TOKEN_REFUSALS, base64Encode, parseSolanaAddress, sha256, utf8 } from '@hana-id/core';
import { base58 } from '@scure/base';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { HanaEnv } from '../../src/hana-env.ts';
import { Vault } from '../../src/vault/vault.ts';
import { Browser, ENV, type Google, SOLANA_RPC, SOLANA_RPC_FALLBACK, type Tab, answer, google, login, openApproval, readyTab, waitLauncher } from './harness.ts';
import { tokenSendMessage } from './solana-token-message.ts';

let g: Google;
const tabs: Tab[] = [];
beforeAll(async () => {
  g = await google();
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const t of tabs.splice(0)) {
    t.close();
    t.browser.timers.dispose();
  }
});

const SOLANA_ENV: HanaEnv = Object.freeze({ ...ENV, solana: { network: 'devnet' as const, rpc: SOLANA_RPC, rpcFallback: SOLANA_RPC_FALLBACK } });
const BLOCKHASH = sha256(utf8('a devnet blockhash'));
const TO = base58.encode(sha256(utf8('a recipient')));
const wire = (msg: Uint8Array) => base64Encode(Uint8Array.from([1, ...new Uint8Array(64), ...msg]));

/** Phase 3b: a build whose approval window runs the token-send check (the `solana.preview` providers). */
const CHECKED_ENV: HanaEnv = Object.freeze({ ...SOLANA_ENV, solanaPreview: { rpc: 'https://solana-a.example', rpcFallback: 'https://solana-b.example.net' } });

async function session(env: HanaEnv = SOLANA_ENV): Promise<{ t: Tab; solana: string }> {
  const t = await readyTab(new Browser(), { googleJwk: g.jwk, sdk: SOLANA_SDK_MIN, env });
  tabs.push(t);
  const { reply } = await login(t, g);
  for (const p of [SOLANA_RPC, SOLANA_RPC_FALLBACK]) t.browser.backend.solanaBlockhashes.set(p, new Set([base58.encode(BLOCKHASH)]));
  return { t, solana: (reply.result as { addresses: { solana: string } }).addresses.solana };
}

describe('solana_signTransaction: a token send', () => {
  it('is refused before any popup or provider read: no build has the token-send check yet (solana_token_check_off)', async () => {
    const s = await session();
    const reply = await s.t.request('solana_signTransaction', { network: 'devnet', transaction: wire(tokenSendMessage(s.solana, TO, BLOCKHASH)) });
    expect(reply.error).toEqual({ code: 4100, message: SOLANA_TOKEN_REFUSALS.solana_token_check_off, data: { reason: 'solana_token_check_off', chain: 'solana' } });
    expect(s.t.launcher.label).toBeNull();
    expect(s.t.browser.backend.solanaCalls).toHaveLength(0);
  });

  it('sign() refuses it on its own, before any popup or provider read, when the early check is skipped', async () => {
    const s = await session();
    // Skip refuseEarly (the first gate) so the request reaches sign(), whose own approvalSubject must refuse it too.
    const early = vi.spyOn(Vault.prototype as unknown as { refuseEarly: (r: unknown) => void }, 'refuseEarly').mockImplementation(() => undefined);
    const subjectOf = vi.spyOn(Vault.prototype as unknown as { subjectOf: (...a: unknown[]) => unknown }, 'subjectOf');
    const reply = await s.t.request('solana_signTransaction', { network: 'devnet', transaction: wire(tokenSendMessage(s.solana, TO, BLOCKHASH)) });
    expect(early).toHaveBeenCalled();
    expect(subjectOf).toHaveBeenCalledTimes(1);
    expect(subjectOf.mock.results[0]?.type).toBe('throw');
    expect(reply.error).toEqual({ code: 4100, message: SOLANA_TOKEN_REFUSALS.solana_token_check_off, data: { reason: 'solana_token_check_off', chain: 'solana' } });
    expect(s.t.launcher.label).toBeNull();
    expect(s.t.browser.backend.solanaCalls).toHaveLength(0);
  });

  it('a malformed token send gets the rule’s own reason, also before any popup', async () => {
    const s = await session();
    const reply = await s.t.request('solana_signTransaction', { network: 'devnet', transaction: wire(tokenSendMessage(s.solana, TO, BLOCKHASH, { token2022: true })) });
    expect(reply.error).toEqual({ code: 4100, message: SOLANA_TOKEN_REFUSALS.solana_token_2022, data: { reason: 'solana_token_2022', chain: 'solana' } });
    expect(s.t.launcher.label).toBeNull();
  });

  it('phase 3b: in a build with the check (`solana.preview`) a token send reaches the popup, whose window holds Approve; the answer then signs it', async () => {
    const s = await session(CHECKED_ENV);
    const message = tokenSendMessage(s.solana, TO, BLOCKHASH);
    const pending = s.t.request('solana_signTransaction', { network: 'devnet', transaction: wire(message) });
    await waitLauncher(s.t, 'Review in Journear Passport');
    const popup = openApproval(s.t);
    const m = await popup.next('hana:approve-request');
    expect(Uint8Array.from(m.bytes as Uint8Array)).toEqual(message);
    answer(s.t, popup, m, true);
    const reply = await pending;
    expect(reply.error).toBeUndefined();
    expect((reply.result as { signature: string }).signature).toMatch(/^[1-9A-HJ-NP-Za-km-z]{80,90}$/u);
  });

  it('phase 3b: with the check, a malformed token send is still refused before any popup', async () => {
    const s = await session(CHECKED_ENV);
    const reply = await s.t.request('solana_signTransaction', { network: 'devnet', transaction: wire(tokenSendMessage(s.solana, TO, BLOCKHASH, { decimals: 9 })) });
    expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'solana_token_wrong_decimals', chain: 'solana' } });
    expect(s.t.launcher.label).toBeNull();
  });

  it('a plain SOL send in the same session still reaches the popup and is signed', async () => {
    const s = await session();
    const me = parseSolanaAddress(s.solana);
    const plain = Uint8Array.from([1, 0, 1, 3, ...me, ...base58.decode(TO), ...new Uint8Array(32), ...BLOCKHASH, 1, 2, 2, 0, 1, 12, 2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0]);
    const pending = s.t.request('solana_signTransaction', { network: 'devnet', transaction: wire(plain) });
    await waitLauncher(s.t, 'Review in Journear Passport');
    const popup = openApproval(s.t);
    const m = await popup.next('hana:approve-request');
    answer(s.t, popup, m, true);
    expect((await pending).error).toBeUndefined();
  });
});
