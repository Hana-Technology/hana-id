// @vitest-environment happy-dom
// The partner client's early check for a message that is a blind hash (32 bytes, or text that is only a 32-byte hash
// in hex): a test app's (pk_test_) personal_sign or Stellar signMessage is refused before any window opens and before
// the vault is asked, with the vault's own 4100, its approved words and reason. A live app's goes to the vault, whose
// answer is the one that counts (it depends on the app's raw-signing setting). Messages that aren't hashes are
// untouched; the user-facing sentence is raw signing's. Solana's signMessage and Sui's signPersonalMessage the same
// (their text: a Solana off-chain message's body, else the whole message), and a Stellar message that is a 32-byte
// hash in canonical base64 (D1147).
import { HASH_MESSAGE_OFF_RULE, TEST_APP_HASH_RULE, base64Encode, encodeSolanaOffchainMessageV1, toHex, utf8 } from '@hana-id/core';
import { base58 } from '@scure/base';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HanaError, ProviderRpcError } from '../../src/client/errors.ts';
import { userMessageFor } from '../../src/client/user-messages.ts';
import { EVM, LOGGED_IN, STELLAR, type Setup, flush, setup } from './harness.ts';

const LIVE_PK = 'pk_live_4bd7ZqGiPcDdRx8Fk2mN9w';
const EVM_CONFIG = { chains: [{ id: 11155111, rpcUrl: 'https://sepolia.rpc.test' }], defaultChainId: 11155111 };
const SIG = `0x${'11'.repeat(64)}1b`;
const SIG64 = btoa(String.fromCharCode(...new Uint8Array(64).fill(1)));
const HASH_HEX = toHex(Uint8Array.from({ length: 32 }, (_, i) => (i * 29 + 3) & 0xff));
const READABLE_32 = 'Sign in to Partner App, please.!';
const hex0x = (s: string) => `0x${toHex(utf8(s))}`;
const HASH_B64 = base64Encode(Uint8Array.from({ length: 32 }, (_, i) => (i * 29 + 3) & 0xff));
const SOLANA_KEY = new Uint8Array(32).fill(7);
const SOLANA = base58.encode(SOLANA_KEY);
const SUI = `0x${'05'.repeat(32)}`;

let s: Setup;
afterEach(() => {
  s?.client.destroy();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

async function loggedIn(publishableKey?: string): Promise<void> {
  s = setup({ config: { evm: EVM_CONFIG, stellar: { networkPassphrase: 'Test SDF Network ; September 2015' }, ...(publishableKey ? { publishableKey } : {}) } });
  await s.vault.connect(LOGGED_IN);
  s.vault.handle('personal_sign', () => ({ result: SIG }));
  s.vault.handle('stellar_signMessage', () => ({ result: { signedMessage: SIG64, signerAddress: STELLAR } }));
}

async function errorOf(p: Promise<unknown>): Promise<unknown> {
  return p.then(
    () => null,
    (e: unknown) => e,
  );
}

/** personal_sign's message forms that are blind hashes: the 32 bytes as 0x hex, and the hash's hex as text. */
const EVM_HASHES: [string, string][] = [
  ['the 32 bytes as 0x hex', `0x${HASH_HEX}`],
  ['the 32 bytes in upper-case hex', `0x${HASH_HEX.toUpperCase()}`],
  ['32 readable characters as their hex', hex0x(READABLE_32)],
  ['32 readable characters as text (sent as its UTF-8)', READABLE_32],
  ['the hash’s hex as text without 0x (sent as its UTF-8)', HASH_HEX],
  ['the hash’s hex as text with an upper-case 0X (sent as its UTF-8)', `0X${HASH_HEX}`],
  ['the hash’s hex as text with spaces (sent as its UTF-8)', ` 0x${HASH_HEX} `],
  ['the hash’s 0x hex text, hex-encoded', hex0x(`0x${HASH_HEX}`)],
];

describe('hana.ethereum personal_sign, a test app', () => {
  it.each(EVM_HASHES)('%s: 4100 hash_message_not_allowed_for_test_apps; nothing opens, the vault is never asked', async (_, message) => {
    await loggedIn();
    const e = await errorOf(s.client.ethereum.request({ method: 'personal_sign', params: [message, EVM] }));
    expect(e).toBeInstanceOf(ProviderRpcError);
    expect((e as ProviderRpcError).code).toBe(4100);
    expect((e as ProviderRpcError).message).toBe(TEST_APP_HASH_RULE);
    expect((e as ProviderRpcError).data).toEqual({ reason: 'hash_message_not_allowed_for_test_apps' });
    await flush();
    expect(s.open).not.toHaveBeenCalled();
    expect(s.vault.seen('personal_sign')).toHaveLength(0);
  });

  it('31 and 33 bytes, and a sentence holding a hash, go to the vault as before', async () => {
    await loggedIn();
    for (const text of [READABLE_32.slice(0, 31), `${READABLE_32}!`, `Sign this: 0x${HASH_HEX}`]) {
      await expect(s.client.ethereum.request({ method: 'personal_sign', params: [text, EVM] })).resolves.toBe(SIG);
      expect(s.vault.last('personal_sign').params).toEqual([hex0x(text), EVM]);
    }
    await expect(s.client.ethereum.request({ method: 'personal_sign', params: [`0x${HASH_HEX}ab`, EVM] })).resolves.toBe(SIG);
  });

  it('the vault’s refusal reaches the app the same way when the early check doesn’t run (a live key’s request)', async () => {
    await loggedIn(LIVE_PK);
    s.vault.handle('personal_sign', () => ({ error: { code: 4100, message: HASH_MESSAGE_OFF_RULE, data: { reason: 'hash_message_off' } } }));
    const e = await errorOf(s.client.ethereum.request({ method: 'personal_sign', params: [`0x${HASH_HEX}`, EVM] }));
    expect(e).toBeInstanceOf(ProviderRpcError);
    expect((e as ProviderRpcError).code).toBe(4100);
    expect((e as ProviderRpcError).data).toMatchObject({ reason: 'hash_message_off' });
    expect(s.vault.seen('personal_sign')).toHaveLength(1);
  });
});

describe('hana.ethereum personal_sign, a live app', () => {
  it('sends a blind hash to the vault (its raw-signing setting decides)', async () => {
    await loggedIn(LIVE_PK);
    for (const [, message] of EVM_HASHES) await expect(s.client.ethereum.request({ method: 'personal_sign', params: [message, EVM] })).resolves.toBe(SIG);
    expect(s.vault.seen('personal_sign')).toHaveLength(EVM_HASHES.length);
    expect(s.vault.last('personal_sign').params).toEqual([hex0x(`0x${HASH_HEX}`), EVM]);
  });
});

describe('hana.stellar.signMessage', () => {
  const STELLAR_HASHES: [string, string | Uint8Array][] = [
    ['32 bytes', Uint8Array.from({ length: 32 }, (_, i) => i)],
    ['a 32-character string', READABLE_32],
    ['the hash’s hex as a string', `0x${HASH_HEX}`],
    ['the hash’s hex as bytes', utf8(HASH_HEX)],
    ['the hash in canonical base64 as a string', HASH_B64],
    ['the hash in canonical base64 as bytes', utf8(HASH_B64)],
  ];

  it.each(STELLAR_HASHES)('a test app, %s: 4100 hash_message_not_allowed_for_test_apps before the vault is asked', async (_, message) => {
    await loggedIn();
    const e = await errorOf(s.client.stellar.signMessage(message));
    expect(e).toBeInstanceOf(HanaError);
    expect(e).toMatchObject({ code: 4100, message: TEST_APP_HASH_RULE, data: { reason: 'hash_message_not_allowed_for_test_apps' } });
    await flush();
    expect(s.open).not.toHaveBeenCalled();
    expect(s.vault.seen('stellar_signMessage')).toHaveLength(0);
  });

  it('a test app’s message that isn’t a hash, and every live app’s, go to the vault', async () => {
    await loggedIn();
    await expect(s.client.stellar.signMessage(`${READABLE_32}!`)).resolves.toEqual({ signedMessage: SIG64, signerAddress: STELLAR });
    // Base64 near misses are not hashes: 43 characters, a newline after, 31 bytes' base64.
    for (const near of [HASH_B64.slice(0, 43), `${HASH_B64}\n`, base64Encode(new Uint8Array(31).fill(9))]) await s.client.stellar.signMessage(near);
    expect(s.vault.seen('stellar_signMessage')).toHaveLength(4);
    s.client.destroy();
    await loggedIn(LIVE_PK);
    for (const [, message] of STELLAR_HASHES) await s.client.stellar.signMessage(message);
    expect(s.vault.seen('stellar_signMessage')).toHaveLength(STELLAR_HASHES.length);
  });
});

describe('hana.solana.signMessage and hana.sui.signPersonalMessage', () => {
  async function chainIn(chain: 'solana' | 'sui', publishableKey?: string): Promise<void> {
    s = setup({ config: { ...(publishableKey ? { publishableKey } : {}) } });
    await s.vault.connect({ ...LOGGED_IN, addresses: { stellar: STELLAR, evm: EVM, near: 'ab'.repeat(32), ...(chain === 'solana' ? { solana: SOLANA } : { sui: SUI }) } });
    s.vault.handle('solana_signMessage', () => ({ result: { address: SOLANA, signature: base58.encode(new Uint8Array(64).fill(1)) } }));
    s.vault.handle('sui_signPersonalMessage', () => ({ result: { address: SUI, signature: btoa(String.fromCharCode(...new Uint8Array(97))) } }));
  }
  const sign = (chain: 'solana' | 'sui', message: string | Uint8Array) => (chain === 'solana' ? s.client.solana.signMessage({ message }) : s.client.sui.signPersonalMessage({ message }));
  const method = (chain: 'solana' | 'sui') => (chain === 'solana' ? 'solana_signMessage' : 'sui_signPersonalMessage');
  const HASHES = (chain: 'solana' | 'sui'): [string, string | Uint8Array][] => [
    ['a 32-character string', READABLE_32],
    ['32 readable characters as bytes', utf8(READABLE_32)],
    ['the hash’s hex as a string', `0x${HASH_HEX}`],
    ['the hash’s hex with a newline, as bytes', utf8(`${HASH_HEX}\n`)],
    ['a hash in base58', base58.encode(Uint8Array.from({ length: 32 }, (_, i) => (i * 29 + 3) & 0xff))],
    ['a bare Solana address', SOLANA],
    ...(chain === 'solana' ? ([['an off-chain message whose body is the hash’s hex', encodeSolanaOffchainMessageV1([SOLANA_KEY], HASH_HEX)]] as [string, Uint8Array][]) : []),
  ];

  for (const chain of ['solana', 'sui'] as const) {
    it(`${chain}, a test app: every blind hash is 4100 hash_message_not_allowed_for_test_apps; nothing opens, the vault is never asked`, async () => {
      await chainIn(chain);
      for (const [name, message] of HASHES(chain)) {
        const e = await errorOf(sign(chain, message));
        expect(e, name).toBeInstanceOf(HanaError);
        expect(e, name).toMatchObject({ code: 4100, message: TEST_APP_HASH_RULE, data: { reason: 'hash_message_not_allowed_for_test_apps' } });
      }
      await flush();
      expect(s.open).not.toHaveBeenCalled();
      expect(s.vault.seen(method(chain))).toHaveLength(0);
    });

    it(`${chain}: a test app’s message that isn’t a hash, and every live app’s, go to the vault`, async () => {
      await chainIn(chain);
      const b58 = base58.encode(Uint8Array.from({ length: 32 }, (_, i) => (i * 29 + 3) & 0xff));
      for (const text of [READABLE_32.slice(0, 31), `${READABLE_32}!`, `Sign this: 0x${HASH_HEX}`, ` ${b58}`, base58.encode(new Uint8Array(33).fill(9))]) await sign(chain, text);
      expect(s.vault.seen(method(chain))).toHaveLength(5);
      s.client.destroy();
      await chainIn(chain, LIVE_PK);
      for (const [, message] of HASHES(chain)) await sign(chain, message);
      expect(s.vault.seen(method(chain))).toHaveLength(HASHES(chain).length);
    });
  }
});

describe('the sentence the partner shows the user', () => {
  it('is raw signing’s, for each reason (no new user-facing wording)', () => {
    expect(userMessageFor(4100, { reason: 'hash_message_not_allowed_for_test_apps' })).toBe(userMessageFor(4100, { reason: 'raw_not_allowed_for_test_apps' }));
    expect(userMessageFor(4100, { reason: 'hash_message_off' })).toBe(userMessageFor(4100, { reason: 'raw_sign_off' }));
    expect(userMessageFor(4100, { reason: 'hash_message_off' })).toBe('This app can’t ask for this kind of signature. Nothing was signed.');
    expect(userMessageFor(4100, { reason: 'hash_message_not_allowed_for_test_apps' })).toBe('This app is a test version, so Journear Passport lets it use only test networks. Nothing was signed.');
  });
});
