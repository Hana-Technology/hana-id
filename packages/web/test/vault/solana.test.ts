// Solana in the vault (phase 1): the address in the addresses (only with the build's `solana` switch and an SDK of
// SOLANA_SDK_MIN or later), derived again at unlock (never stored), solana_signTransaction behind the approval popup
// for a plain SOL send only, the devnet blockhash check on every provider (fail closed), solana_signMessage (phase 2a:
// readable text or an off-chain message for the user alone, refused before any popup otherwise), and the export's
// context.
import { ed25519 } from '@noble/curves/ed25519';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  ErrorCode,
  SOLANA_MESSAGE_REFUSALS,
  SOLANA_REFUSALS,
  SOLANA_SDK_MIN,
  base64Decode,
  base64Encode,
  decodeSolanaTransaction,
  encodeSolanaOffchainMessageV1,
  isSolanaAddress,
  parseSolanaAddress,
  sha256,
  utf8,
  verifyWalletRecord,
  verifyWalletRecordSession,
} from '@hana-id/core';
import { base58 } from '@scure/base';
import { openRecordStore, recordKey } from '../../src/vault/record.ts';
import { signWalletRecords } from '../../src/vault/wallet-record.ts';
import { chainAddress } from '@hana-id/core/derivation';
import type { HanaEnv } from '../../src/hana-env.ts';
import { APP_ID, Browser, ENV, type Google, SCOPE, SOLANA_MAINNET_RPC, SOLANA_MAINNET_RPC_FALLBACK, SOLANA_RPC, SOLANA_RPC_FALLBACK, type Tab, REJECT_ENDS, answer, endUnapproved, google, login, makeConfig, openApproval, readyTab, waitLauncher } from './harness.ts';
import { SolanaView } from '../../src/vault/solana.ts';
import { checkSolanaNetwork } from '../../src/vault/chain-network.ts';
import { VaultError } from '../../src/vault/errors.ts';
import { tokenSendMessage } from './solana-token-message.ts';

let g: Google;
const tabs: Tab[] = [];
beforeAll(async () => {
  g = await google();
});
afterEach(() => {
  for (const t of tabs.splice(0)) {
    t.close();
    t.browser.timers.dispose();
  }
});

const SDK = SOLANA_SDK_MIN;
const SOLANA_ENV: HanaEnv = Object.freeze({ ...ENV, solana: { network: 'devnet' as const, rpc: SOLANA_RPC, rpcFallback: SOLANA_RPC_FALLBACK } });
const ONE_PROVIDER: HanaEnv = Object.freeze({ ...ENV, solana: { network: 'devnet' as const, rpc: SOLANA_RPC } });
const LIVE = 'pk_live_1111111111111111111111';
const BLOCKHASH = sha256(utf8('a devnet blockhash'));
const RECIPIENT = sha256(utf8('a recipient'));
const MEMO_PROGRAM = base58.decode('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');

interface SolanaSession {
  t: Tab;
  addresses: { stellar: string; evm: string; near: string; solana: string };
}

async function session(o: Parameters<typeof readyTab>[1] = {}, browser = new Browser()): Promise<SolanaSession> {
  const t = await readyTab(browser, { googleJwk: g.jwk, sdk: SDK, env: SOLANA_ENV, ...o });
  tabs.push(t);
  const { reply } = await login(t, g);
  const addresses = (reply.result as { addresses: SolanaSession['addresses'] }).addresses;
  for (const p of [SOLANA_RPC, SOLANA_RPC_FALLBACK]) t.browser.backend.solanaBlockhashes.set(p, new Set([base58.encode(BLOCKHASH)]));
  return { t, addresses };
}

const u32 = (n: number) => {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n, true);
  return b;
};
const u64 = (n: bigint) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return b;
};

/** A legacy message: one System Program transfer from `from` to `to` (the shape @solana/web3.js makes), or `over`'s variant. */
function message(from: Uint8Array, over: { to?: Uint8Array; lamports?: bigint; program?: Uint8Array; payer?: Uint8Array; blockhash?: Uint8Array; twice?: boolean } = {}): Uint8Array {
  const payer = over.payer ?? from;
  const to = over.to ?? RECIPIENT;
  const data = [...u32(2), ...u64(over.lamports ?? 250_000_000n)];
  const ix = [2, 2, 0, 1, data.length, ...data];
  if (over.payer) {
    // Another fee payer: [payer, from] both sign.
    return Uint8Array.from([2, 0, 1, 4, ...payer, ...from, ...to, ...new Uint8Array(32), ...(over.blockhash ?? BLOCKHASH), 1, 3, 2, 1, 2, data.length, ...data]);
  }
  return Uint8Array.from([1, 0, 1, 3, ...from, ...to, ...(over.program ?? new Uint8Array(32)), ...(over.blockhash ?? BLOCKHASH), over.twice ? 2 : 1, ...ix, ...(over.twice ? ix : [])]);
}
const wire = (msg: Uint8Array, signatures = msg[0] as number): Uint8Array => Uint8Array.from([signatures, ...new Uint8Array(64 * signatures), ...msg]);
const tx = (s: SolanaSession, over: Parameters<typeof message>[1] = {}) => base64Encode(wire(message(parseSolanaAddress(s.addresses.solana), over)));

/** Sends a sign request and answers the approval popup; returns the request the popup was shown. */
async function approved(s: SolanaSession, params: unknown, approve = true) {
  const reply = s.t.request('solana_signTransaction', params);
  await waitLauncher(s.t, 'Review in Journear Passport');
  const popup = openApproval(s.t);
  const m = await popup.next('hana:approve-request');
  answer(s.t, popup, m, approve);
  return { m, reply: await reply };
}

describe('addresses', () => {
  it(`an SDK of ${SDK} in a build with the switch on gets solana: a canonical address, its own key (not Stellar's or NEAR's)`, async () => {
    const s = await session();
    expect(isSolanaAddress(s.addresses.solana)).toBe(true);
    expect(base58.encode(parseSolanaAddress(s.addresses.solana))).toBe(s.addresses.solana);
    // A separate key: not NEAR's implicit account (its public key in hex) and not Stellar's.
    expect(Buffer.from(parseSolanaAddress(s.addresses.solana)).toString('hex')).not.toBe(s.addresses.near);
    const status = (await s.t.request('hana_status')).result as { addresses: Record<string, string> };
    expect(status.addresses).toEqual(s.addresses);
    const changed = s.t.events.filter((e) => e.event === 'accountsChanged').at(-1)!.data as { addresses: Record<string, string> };
    expect(changed.addresses).toEqual(s.addresses);
  });

  it.each(['0.8.0', '0.4.0'])('an SDK of %s gets no solana (it would refuse a key it doesn’t know)', async (sdk) => {
    const t = await readyTab(new Browser(), { googleJwk: g.jwk, sdk, env: SOLANA_ENV });
    tabs.push(t);
    const { reply } = await login(t, g);
    expect(Object.keys((reply.result as { addresses: object }).addresses).sort()).toEqual(['evm', 'near', 'stellar']);
    expect((await t.request('hana_export', { chain: 'solana' })).error).toMatchObject({ code: 4200 });
    // Nor does it sign for one: the session's Solana address isn't this SDK's to name.
    const anyTx = base64Encode(wire(message(new Uint8Array(32).fill(5))));
    expect((await t.request('solana_signTransaction', { network: 'devnet', transaction: anyTx })).error).toMatchObject({ code: 4200, message: 'This session has no Solana address' });
    expect(t.browser.backend.solanaCalls).toHaveLength(0);
    expect(t.launcher.label).toBeNull();
  });

  it('a build with the switch off reports no solana to any SDK, refuses Solana signing and export, and asks no provider', async () => {
    const t = await readyTab(new Browser(), { googleJwk: g.jwk, sdk: SDK, env: ENV });
    tabs.push(t);
    const { reply } = await login(t, g);
    const addresses = (reply.result as { addresses: { solana?: string } }).addresses;
    expect(addresses.solana).toBeUndefined();
    const anyTx = base64Encode(wire(message(new Uint8Array(32).fill(5))));
    expect((await t.request('solana_signTransaction', { network: 'devnet', transaction: anyTx })).error).toMatchObject({ code: 4200, message: 'This session has no Solana address' });
    expect((await t.request('hana_export', { chain: 'solana' })).error).toMatchObject({ code: 4200 });
    expect(t.browser.backend.solanaCalls).toHaveLength(0);
    expect(t.launcher.label).toBeNull();
  });

  it('the record keeps exactly {stellar, evm}; a reload derives the same Solana address again at unlock', async () => {
    const browser = new Browser();
    const s = await session({}, browser);
    const record = (await (await openRecordStore(browser.idb)).get(recordKey(ENV.signer, APP_ID, SCOPE, 0))) as { addresses: object };
    expect(record.addresses).toEqual({ stellar: s.addresses.stellar, evm: s.addresses.evm });
    const again = await readyTab(browser, { googleJwk: g.jwk, sdk: SDK, env: SOLANA_ENV });
    tabs.push(again);
    expect((await again.ready()).addresses).toEqual(s.addresses);
  });
});

describe('solana_signTransaction', () => {
  it('shows a solana_tx request from the Solana address on devnet and signs exactly its message', async () => {
    const s = await session();
    const params = { network: 'devnet', transaction: tx(s) };
    const msg = message(parseSolanaAddress(s.addresses.solana));
    const { m, reply } = await approved(s, params);
    expect(m).toMatchObject({ kind: 'solana_tx', chain: 'solana', address: s.addresses.solana, context: { solanaNetwork: 'devnet' } });
    expect(Buffer.from(m.bytes as Uint8Array).equals(Buffer.from(msg))).toBe(true);
    const r = reply.result as { signature: string; signedTransaction: string };
    const sig = base58.decode(r.signature);
    expect(sig).toHaveLength(64);
    expect(ed25519.verify(sig, msg, parseSolanaAddress(s.addresses.solana))).toBe(true);
    const signed = decodeSolanaTransaction(base64Decode(r.signedTransaction));
    expect(Buffer.from(signed.signatures[0]!).equals(Buffer.from(sig))).toBe(true);
    expect(Buffer.from(signed.messageBytes).equals(Buffer.from(msg))).toBe(true);
  });

  it('asks every provider, every time: its genesis hash and the blockhash at processed; no credentials, no referrer', async () => {
    const s = await session();
    await approved(s, { network: 'devnet', transaction: tx(s) });
    // A second request (refused: the blockhash is unknown) asks both again.
    expect((await s.t.request('solana_signTransaction', { network: 'devnet', transaction: tx(s, { blockhash: sha256(utf8('x')) }) })).error).toMatchObject({ data: { reason: 'solana_blockhash_unknown' } });
    const calls = s.t.browser.backend.solanaCalls;
    for (const p of [SOLANA_RPC, SOLANA_RPC_FALLBACK]) {
      const mine = calls.filter((c) => c.endpoint === p);
      expect(mine.map((c) => c.method).sort()).toEqual(['getGenesisHash', 'getGenesisHash', 'isBlockhashValid', 'isBlockhashValid']);
      expect(mine.find((c) => c.method === 'isBlockhashValid')!.params).toEqual([base58.encode(BLOCKHASH), { commitment: 'processed' }]);
      for (const c of mine) expect(c.init).toMatchObject({ method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error' });
    }
  });

  it('a rejection signs nothing (4001)', async () => {
    const s = await session();
    expect((await approved(s, { network: 'devnet', transaction: tx(s) }, false)).reply.error?.code).toBe(4001);
  });

  it('D1156: every unapproved end says why in data.reason, for solana_signTransaction and solana_signMessage (an SDK of 0.9.0)', async () => {
    const s = await session();
    for (const [method, params] of [
      ['solana_signTransaction', () => ({ network: 'devnet', transaction: tx(s) })],
      ['solana_signMessage', () => ({ message: base64Encode(utf8('Hello')) })],
    ] as const) {
      for (const [end, reason] of REJECT_ENDS) {
        const reply = s.t.request(method, params());
        await waitLauncher(s.t, 'Review in Journear Passport');
        const popup = openApproval(s.t);
        const m = await popup.next('hana:approve-request');
        endUnapproved(s.t, popup, m, end);
        expect((await reply).error, `${method} ${end}`).toEqual({ code: 4001, message: 'The user rejected the request', data: { reason } });
        popup.closed = true;
      }
    }
  });

  it('the same for a live app: devnet only, the same checks', async () => {
    const s = await session({ config: makeConfig({ publishableKey: LIVE }) });
    const { m, reply } = await approved(s, { network: 'devnet', transaction: tx(s) });
    expect(m.context).toEqual({ solanaNetwork: 'devnet' });
    expect(reply.error).toBeUndefined();
  });

  it.each([
    ['another program', { program: MEMO_PROGRAM }, 'solana_other_program'],
    ['two transfers', { twice: true }, 'solana_not_one_instruction'],
    ['a zero amount', { lamports: 0n }, 'solana_zero_amount'],
  ] as const)('refuses %s before any popup or provider read, in the rule’s words (4100)', async (_, over, reason) => {
    const s = await session();
    const reply = await s.t.request('solana_signTransaction', { network: 'devnet', transaction: tx(s, over) });
    expect(reply.error).toEqual({ code: 4100, message: SOLANA_REFUSALS[reason], data: { reason, chain: 'solana' } });
    expect(s.t.launcher.label).toBeNull();
    expect(s.t.browser.backend.solanaCalls).toHaveLength(0);
  });

  it('refuses a transaction whose fee payer is another account, one sent from another address, and bytes that don’t decode', async () => {
    const s = await session();
    const me = parseSolanaAddress(s.addresses.solana);
    const otherPayer = base64Encode(wire(message(me, { payer: new Uint8Array(32).fill(9) })));
    expect((await s.t.request('solana_signTransaction', { network: 'devnet', transaction: otherPayer })).error).toMatchObject({ code: 4100, data: { reason: 'solana_other_fee_payer' } });
    const fromOther = base64Encode(wire(message(new Uint8Array(32).fill(9))));
    expect((await s.t.request('solana_signTransaction', { network: 'devnet', transaction: fromOther })).error).toMatchObject({ code: 4100, data: { reason: 'solana_other_fee_payer' } });
    expect((await s.t.request('solana_signTransaction', { network: 'devnet', transaction: base64Encode(Uint8Array.of(1, 2, 3)) })).error).toMatchObject({ code: 4100, data: { reason: 'invalid_request' } });
    // A v0 message (0x80, then the legacy body) with one address lookup table: its key, one writable index, none read-only.
    const v0 = Uint8Array.from([0x80, ...message(me), 1, ...new Uint8Array(32).fill(3), 1, 0, 0]);
    expect((await s.t.request('solana_signTransaction', { network: 'devnet', transaction: base64Encode(wire(v0, 1)) })).error).toMatchObject({ code: 4100, data: { reason: 'solana_lookup_tables' } });
    expect(s.t.launcher.label).toBeNull();
  });

  it('refuses a blockhash a provider doesn’t vouch for (a mainnet or stale one), before any popup', async () => {
    const s = await session();
    expect((await s.t.request('solana_signTransaction', { network: 'devnet', transaction: tx(s, { blockhash: sha256(utf8('a mainnet blockhash')) }) })).error).toMatchObject({
      code: 4100,
      data: { reason: 'solana_blockhash_unknown', chain: 'solana' },
    });
    // One provider alone can't vouch: the fallback doesn't know it.
    s.t.browser.backend.solanaBlockhashes.set(SOLANA_RPC_FALLBACK, new Set());
    expect((await s.t.request('solana_signTransaction', { network: 'devnet', transaction: tx(s) })).error).toMatchObject({ code: 4100, data: { reason: 'solana_blockhash_unknown' } });
    expect(s.t.launcher.label).toBeNull();
  });

  it('fails closed when any provider is down or is not devnet (its genesis hash)', async () => {
    const s = await session();
    s.t.browser.backend.solanaDown.add(SOLANA_RPC_FALLBACK);
    expect((await s.t.request('solana_signTransaction', { network: 'devnet', transaction: tx(s) })).error).toMatchObject({ code: 'api_unavailable', data: { reason: 'solana_rpc_unavailable' } });
    s.t.browser.backend.solanaDown.clear();
    s.t.browser.backend.solanaGenesis.set(SOLANA_RPC, '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d');
    expect((await s.t.request('solana_signTransaction', { network: 'devnet', transaction: tx(s) })).error).toMatchObject({ code: 'api_unavailable', data: { reason: 'solana_rpc_unavailable' } });
    expect(s.t.launcher.label).toBeNull();
  });

  it('an env with one provider: that provider’s answer is the check', async () => {
    const s = await session({ env: ONE_PROVIDER });
    const { reply } = await approved(s, { network: 'devnet', transaction: tx(s) });
    expect(reply.error).toBeUndefined();
    expect(new Set(s.t.browser.backend.solanaCalls.map((c) => c.endpoint))).toEqual(new Set([SOLANA_RPC]));
  });

  it('is never auto-approved: no policy is read for it', async () => {
    const s = await session();
    const before = s.t.browser.backend.calls.filter((c) => c.path.startsWith('/v1/policy')).length;
    await approved(s, { network: 'devnet', transaction: tx(s) });
    expect(s.t.browser.backend.calls.filter((c) => c.path.startsWith('/v1/policy')).length).toBe(before);
  });
});

describe('solana_signMessage', () => {
  const m64 = (bytes: Uint8Array) => ({ message: base64Encode(bytes) });
  async function approvedMessage(s: SolanaSession, params: unknown, approve = true) {
    const reply = s.t.request('solana_signMessage', params);
    await waitLauncher(s.t, 'Review in Journear Passport');
    const popup = openApproval(s.t);
    const m = await popup.next('hana:approve-request');
    answer(s.t, popup, m, approve);
    return { m, reply: await reply };
  }

  it('shows a solana_message request with no network and signs exactly the bytes, as they are', async () => {
    const s = await session();
    // 34 bytes: a 32-byte message would be a blind hash (refused for a test app, D1147).
    const bytes = utf8('Sign in to Partner App\nNonce: 4242');
    const { m, reply } = await approvedMessage(s, m64(bytes));
    expect(m).toMatchObject({ kind: 'solana_message', chain: 'solana', address: s.addresses.solana, context: {} });
    expect(Buffer.from(m.bytes as Uint8Array).equals(Buffer.from(bytes))).toBe(true);
    const r = reply.result as { address: string; signature: string };
    expect(r.address).toBe(s.addresses.solana);
    expect(ed25519.verify(base58.decode(r.signature), bytes, parseSolanaAddress(s.addresses.solana))).toBe(true);
    // A message names no network: no provider is asked.
    expect(s.t.browser.backend.solanaCalls).toHaveLength(0);
  });

  it.each([
    ['a sign-in for the user’s own address (CRLF)', (me: string) => `app.example wants you to sign in with your Solana account:\r\n${me}\r\n\r\nNonce: 1`],
    ['Hindi', () => 'नमस्ते दुनिया'],
    ['Hindi with three marks on one letter (D1119)', () => 'ज़िंदगी पढ़ें'],
    ['Thai', () => 'สวัสดีครับ ที่นี่'],
    ['Arabic with vowel marks', () => 'مَرْحَبًا بِكُمْ'],
  ])('signs %s', async (_, make) => {
    const s = await session();
    const bytes = utf8(make(s.addresses.solana));
    const { reply } = await approvedMessage(s, m64(bytes));
    const r = reply.result as { address: string; signature: string };
    expect(ed25519.verify(base58.decode(r.signature), bytes, parseSolanaAddress(s.addresses.solana))).toBe(true);
  });

  it('signs an off-chain message whose only signer is the user', async () => {
    const s = await session();
    const bytes = encodeSolanaOffchainMessageV1([parseSolanaAddress(s.addresses.solana)], 'Approve login');
    const { reply } = await approvedMessage(s, m64(bytes));
    const r = reply.result as { address: string; signature: string };
    expect(ed25519.verify(base58.decode(r.signature), bytes, parseSolanaAddress(s.addresses.solana))).toBe(true);
  });

  it('a rejection signs nothing (4001)', async () => {
    const s = await session();
    expect((await approvedMessage(s, m64(utf8('Hello')), false)).reply.error?.code).toBe(4001);
  });

  it('is never auto-approved: no policy is read for it', async () => {
    const s = await session();
    const before = s.t.browser.backend.calls.filter((c) => c.path.startsWith('/v1/policy')).length;
    await approvedMessage(s, m64(utf8('Hello')));
    expect(s.t.browser.backend.calls.filter((c) => c.path.startsWith('/v1/policy')).length).toBe(before);
  });

  it('refuses every message the rule refuses before any popup, in the rule’s words (4100)', async () => {
    const s = await session();
    const me = parseSolanaAddress(s.addresses.solana);
    const cases: [Uint8Array, keyof typeof SOLANA_MESSAGE_REFUSALS][] = [
      [new Uint8Array(0), 'solana_message_empty'],
      [new Uint8Array(65_536).fill(0x61), 'solana_message_too_long'],
      [Uint8Array.of(0xc3, 0x28), 'solana_message_not_text'],
      [utf8('\tHello'), 'solana_message_not_text'],
      [utf8('Pay \u202eevil'), 'solana_message_not_text'],
      [Uint8Array.from([...utf8('key '), ...me]), 'solana_message_could_be_transaction'],
      [message(me), 'solana_message_could_be_transaction'],
      [utf8('hana-id/wallet-record/v1'), 'solana_message_reserved'],
      [Uint8Array.from([0xff, ...utf8('solana offchain'), 2, 1, ...me, 0x68, 0x69]), 'solana_offchain_unsupported'],
      [encodeSolanaOffchainMessageV1([me, RECIPIENT], 'Hi'), 'solana_offchain_other_signers'],
      [encodeSolanaOffchainMessageV1([RECIPIENT], 'Hi'), 'solana_offchain_other_signers'],
      [utf8('Ok \u0301\u0301\u0301\u0301'), 'solana_message_not_text'],
      [utf8('Ok\u20dd'), 'solana_message_not_text'],
      [utf8('P\u0336ay'), 'solana_message_not_text'],
      [utf8('Pay 1\rPay 100'), 'solana_message_not_text'],
      [utf8(`app.example wants you to sign in with your Solana account: \n${base58.encode(RECIPIENT)}`), 'solana_sign_in_other_address'],
      [utf8(`Hello\napp.example wants you to sign in with your Solana account:\n${s.addresses.solana}`), 'solana_sign_in_other_address'],
      [utf8(`app.example wants you to sign-in with\nyour Solana account:\n${base58.encode(RECIPIENT)}`), 'solana_sign_in_other_address'],
      [utf8(`app.example wants you to sign in with your Solana account:\n${base58.encode(RECIPIENT)}\n\nNonce: 1`), 'solana_sign_in_other_address'],
      [utf8(`app.example wants you to sign in with your Solana account:\r\n${base58.encode(RECIPIENT)}\r\n`), 'solana_sign_in_other_address'],
      [utf8('app.example wants you to sign in with your Solana account:'), 'solana_sign_in_other_address'],
      [encodeSolanaOffchainMessageV1([me], `app.example wants you to sign in with your Solana account:\n${base58.encode(RECIPIENT)}`), 'solana_sign_in_other_address'],
    ];
    for (const [bytes, reason] of cases) {
      const reply = await s.t.request('solana_signMessage', m64(bytes));
      expect(reply.error, reason).toEqual({ code: 4100, message: SOLANA_MESSAGE_REFUSALS[reason], data: { reason, chain: 'solana' } });
    }
    expect(s.t.launcher.label).toBeNull();
    expect(s.t.browser.backend.solanaCalls).toHaveLength(0);
  });

  it('an SDK before 0.9.0, or a build with the switch off: no Solana address, so no message is signed (4200)', async () => {
    for (const o of [{ sdk: '0.8.0' }, { env: ENV }]) {
      const t = await readyTab(new Browser(), { googleJwk: g.jwk, sdk: SDK, env: SOLANA_ENV, ...o });
      tabs.push(t);
      await login(t, g);
      expect((await t.request('solana_signMessage', m64(utf8('Hello')))).error, JSON.stringify(o)).toMatchObject({ code: 4200, message: 'This session has no Solana address' });
      expect(t.launcher.label).toBeNull();
    }
  });
});

describe('Solana key export (vault side)', () => {
  it('hana_export {chain: solana} hands the export window the Solana address', async () => {
    const s = await session();
    const reply = s.t.request('hana_export', { chain: 'solana' });
    await waitLauncher(s.t, 'Export key in Journear Passport');
    s.t.launcher.click();
    const w = s.t.opened.at(-1)!;
    s.t.dispatch({ data: { v: 1, t: 'hana:export-hello' }, origin: ENV.authOrigin, source: w });
    expect(await w.next('hana:export-context')).toMatchObject({ chain: 'solana', address: s.addresses.solana });
    expect((await reply).result).toBeNull();
  });
});

// ---- the Solana wallet record (D1099): the fourth chain, beside NEAR, the v3 proofs hash ----

describe('the Solana wallet record', () => {
  type RecordBody = { sessionPublicKey: number[]; issuedAtMs: number; path: string; wallets: Record<string, { address: string; signature: number[] }>; sessionSignature: number[] };
  const recordsOf = (t: Tab) => t.browser.backend.calls.filter((x) => x.path === '/v1/wallets/record').map((c) => c.body as RecordBody);
  const api = (browser: Browser, walletChains: unknown) => {
    browser.backend.app = { ...browser.backend.app, walletChains };
    browser.backend.walletRecord = (b) => ({ recorded: true, near: true, ...('solana' in (b.wallets as object) ? { solana: true } : {}) });
  };
  const waitRecords = async (t: Tab, n: number) => {
    for (let i = 0; i < 400 && recordsOf(t).length < n; i++) await new Promise((r) => setTimeout(r, 5));
    expect(recordsOf(t)).toHaveLength(n);
  };

  it('with the switch on, an SDK of 0.9.0 and an API that takes solana: four chains, Solana by its own key, the session over all four (v3)', async () => {
    const browser = new Browser();
    api(browser, ['stellar', 'evm', 'near', 'solana']);
    const s = await session({}, browser);
    await waitRecords(s.t, 1);
    const [body] = recordsOf(s.t);
    expect(Object.keys(body!.wallets).sort()).toEqual(['evm', 'near', 'solana', 'stellar']);
    expect(body!.wallets.solana!.address).toBe(s.addresses.solana);
    const ctx = { env: SOLANA_ENV.name, signer: SOLANA_ENV.signer, appId: APP_ID, scopeId: SCOPE, path: body!.path, sessionPublicKey: Uint8Array.from(body!.sessionPublicKey), issuedAtMs: body!.issuedAtMs };
    const proof = (c: string) => ({ address: body!.wallets[c]!.address, signature: Uint8Array.from(body!.wallets[c]!.signature) });
    expect(verifyWalletRecord(ctx, 'solana', proof('solana'))).toBe(s.addresses.solana);
    // By the Solana key: never NEAR's or Stellar's (the same curve).
    expect(verifyWalletRecord(ctx, 'near', { address: s.addresses.near, signature: proof('solana').signature })).toBeNull();
    const sig = Uint8Array.from(body!.sessionSignature);
    expect(verifyWalletRecordSession(ctx, { stellar: proof('stellar'), evm: proof('evm'), near: proof('near'), solana: proof('solana') }, sig)).toBe(true);
    expect(verifyWalletRecordSession(ctx, { stellar: proof('stellar'), evm: proof('evm'), near: proof('near') }, sig)).toBe(false);
  });

  it('an API that doesn’t list solana (older ones), or anything else in the field, gets the three chains of before', async () => {
    for (const walletChains of [['stellar', 'evm', 'near'], ['stellar', 'evm', 'near', 'sol'], ['stellar', 'evm', 'near', 'Solana']]) {
      const browser = new Browser();
      api(browser, walletChains);
      const s = await session({}, browser);
      await waitRecords(s.t, 1);
      expect(Object.keys(recordsOf(s.t)[0]!.wallets).sort(), JSON.stringify(walletChains)).toEqual(['evm', 'near', 'stellar']);
    }
  });

  it('an SDK before 0.9.0, or a build with the switch off, never sends Solana', async () => {
    for (const o of [{ sdk: '0.8.0' }, { env: ENV }]) {
      const browser = new Browser();
      api(browser, ['stellar', 'evm', 'near', 'solana']);
      const t = await readyTab(browser, { googleJwk: g.jwk, sdk: SDK, env: SOLANA_ENV, ...o });
      tabs.push(t);
      await login(t, g);
      await waitRecords(t, 1);
      expect(Object.keys(recordsOf(t)[0]!.wallets).sort(), JSON.stringify(o)).toEqual(['evm', 'near', 'stellar']);
    }
  });
});

describe('signWalletRecords', () => {
  it('refuses a Solana record without the NEAR one (no such body), before any key is used', async () => {
    const kp = (await crypto.subtle.generateKey({ name: 'Ed25519' }, false, ['sign', 'verify'])) as CryptoKeyPair;
    const prk = new Uint8Array(32).fill(3);
    const ctx = { env: ENV.name, signer: ENV.signer, appId: APP_ID, scopeId: SCOPE, path: `${SCOPE}#google#1#0`, sessionPublicKey: new Uint8Array(32).fill(1), issuedAtMs: 1 };
    const a = { stellar: chainAddress(prk, 'stellar'), evm: chainAddress(prk, 'evm'), solana: chainAddress(prk, 'solana') };
    await expect(signWalletRecords(prk, kp.privateKey, ctx, a)).rejects.toThrow(/NEAR/u);
    const four = await signWalletRecords(prk, kp.privateKey, ctx, { ...a, near: chainAddress(prk, 'near') });
    expect(Object.keys(four.body.wallets)).toEqual(['stellar', 'evm', 'near', 'solana']);
  });
});

// M2d (D1166): Solana mainnet's provider pair. Its view is built only in a demo build (a test app in a dev testnet env)
// whose env has `solanaMainnet`; no request reaches it in M2 (the port takes only devnet), so no mainnet provider is
// ever asked. Hostile cases are marked H.
describe('Solana mainnet providers (M2d): built only in a demo build, asked by no mainnet request', () => {
  const MAINNET_PAIR = { rpc: SOLANA_MAINNET_RPC, rpcFallback: SOLANA_MAINNET_RPC_FALLBACK };
  const WITH_MAINNET: HanaEnv = Object.freeze({ ...SOLANA_ENV, solanaMainnet: MAINNET_PAIR });
  const mainnetView = (t: Tab) => (t.vault as unknown as { solanaMainnet: unknown }).solanaMainnet;
  const mainnetCalls = (t: Tab) => t.browser.backend.solanaCalls.filter((c) => c.endpoint === SOLANA_MAINNET_RPC || c.endpoint === SOLANA_MAINNET_RPC_FALLBACK);

  it('a test app in a dev testnet build with the field: the view is built; a devnet request is also asked of it (M2g) and passes', async () => {
    const s = await session({ env: WITH_MAINNET });
    expect(mainnetView(s.t)).toBeInstanceOf(SolanaView);
    const { reply } = await approved(s, { network: 'devnet', transaction: tx(s) });
    expect(reply.error).toBeUndefined();
    // Asked before the popup and again just before signing (M1), each "no" proved fresh.
    const round = ['getGenesisHash', 'isBlockhashValid', 'getSlot', 'getBlockTime'];
    for (const p of [SOLANA_MAINNET_RPC, SOLANA_MAINNET_RPC_FALLBACK]) expect(mainnetCalls(s.t).filter((c) => c.endpoint === p).map((c) => c.method)).toEqual([...round, ...round]);
  });

  it('without the field: no mainnet view', async () => {
    const s = await session();
    expect(mainnetView(s.t)).toBeNull();
  });

  it('H a live app, even in a dev build with the field: no mainnet view, and its devnet request asks no mainnet provider', async () => {
    const s = await session({ env: WITH_MAINNET, config: makeConfig({ publishableKey: LIVE }) });
    expect(mainnetView(s.t)).toBeNull();
    const { reply } = await approved(s, { network: 'devnet', transaction: tx(s) });
    expect(reply.error).toBeUndefined();
    expect(mainnetCalls(s.t)).toEqual([]);
  });

  it.each<[string, HanaEnv]>([
    ['a production build (not a dev env)', Object.freeze({ ...WITH_MAINNET, devEnv: false })],
    // HanaEnv's type takes only testnet; the vault's demoBuild checks the network anyway.
    ['a mainnet env', Object.freeze({ ...WITH_MAINNET, network: 'mainnet' }) as unknown as HanaEnv],
  ])('H a test app in %s with the field: no mainnet view, no mainnet provider asked', async (_, env) => {
    const t = await readyTab(new Browser(), { googleJwk: g.jwk, sdk: SDK, env });
    tabs.push(t);
    await login(t, g).catch(() => undefined);
    expect(mainnetView(t)).toBeNull();
    expect(mainnetCalls(t)).toEqual([]);
  });

  it('H a pair the view refuses (one host twice): the vault still starts, mainnet stays off (null), a warning; devnet requests fail closed (no popup)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const s = await session({ env: Object.freeze({ ...SOLANA_ENV, solanaMainnet: { rpc: SOLANA_MAINNET_RPC, rpcFallback: `${SOLANA_MAINNET_RPC}:8443` } }) });
      expect(mainnetView(s.t)).toBeNull();
      expect(warn.mock.calls.some((c) => String(c[0]).includes('Solana mainnet is off: its providers were refused (Solana mainnet: the two providers must be on two hosts)'))).toBe(true);
      // The manifest asked for the test-send check and it can't run: refused, never let through unchecked.
      const reply = await s.t.request('solana_signTransaction', { network: 'devnet', transaction: tx(s) });
      expect(reply.result).toBeUndefined();
      expect(reply.error).toEqual({ code: 'api_unavailable', message: 'The request could not be signed', data: { reason: 'solana_mainnet_check_unavailable', chain: 'solana' } });
      expect(s.t.launcher.label).toBeNull();
      expect(mainnetCalls(s.t)).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });

  it('H a field without the solana block: no mainnet view (the sub-block lives inside it)', async () => {
    const t = await readyTab(new Browser(), { googleJwk: g.jwk, sdk: SDK, env: Object.freeze({ ...ENV, solanaMainnet: MAINNET_PAIR }) });
    tabs.push(t);
    await login(t, g);
    expect(mainnetView(t)).toBeNull();
  });

  // M3d: `mainnet` itself is a port name now; without the demo's rule it is refused before any fetch
  // (solana-mainnet-demo.test.ts has every gate). Here a build with the view but no `demoSends` flag:
  it('H a port request naming mainnet without the env’s demoSends flag: refused (mainnet_not_allowed), no fetch, no popup', async () => {
    const s = await session({ env: WITH_MAINNET });
    const reply = await s.t.request('solana_signTransaction', { network: 'mainnet', transaction: tx(s) });
    expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'mainnet_not_allowed', chain: 'solana', network: 'mainnet' } });
    expect(s.t.browser.backend.solanaCalls).toEqual([]);
    expect(s.t.opened.filter((w) => w.url.endsWith('/approve'))).toEqual([]);
  });

  it.each(['mainnet-beta', 'Mainnet', 'testnet'])('H a port request naming %s: dropped as a bad request; no reply, no fetch, no popup, nothing signed', async (network) => {
    const s = await session({ env: WITH_MAINNET });
    expect(mainnetView(s.t)).toBeInstanceOf(SolanaView);
    s.t.port.postMessage({ v: 1, id: 'bad-network', method: 'solana_signTransaction', params: { network, transaction: tx(s) } });
    // A request after it is answered, so the bad one was read (and dropped) first; then a moment more for any late work.
    expect((await s.t.request('hana_status')).error).toBeUndefined();
    await new Promise((r) => setTimeout(r, 50));
    expect(s.t.replies.filter((r) => r.id === 'bad-network')).toEqual([]);
    expect(s.t.browser.backend.solanaCalls).toEqual([]);
    expect(s.t.launcher.label).toBeNull();
    // The same transaction for devnet is checked (devnet's providers, and mainnet's for the test-send check, M2g) and
    // goes on to the popup.
    const { reply } = await approved(s, { network: 'devnet', transaction: tx(s) });
    expect(reply.error).toBeUndefined();
    // Exactly: each mainnet provider, before the popup and again just before signing (M1), each "no" proved fresh.
    const round = ['getGenesisHash', 'isBlockhashValid', 'getSlot', 'getBlockTime'];
    for (const p of [SOLANA_MAINNET_RPC, SOLANA_MAINNET_RPC_FALLBACK]) expect(mainnetCalls(s.t).filter((c) => c.endpoint === p).map((c) => c.method)).toEqual([...round, ...round]);
  });
});

// D1173: the staff mainnet demo's one Solana mainnet provider (PublicNode). The vault's view takes it only in a demo
// build (a test app in a dev testnet env), the same gate that builds the view; every live-app path still needs two, so
// a one-provider env gives a live app, a production build or a mainnet env no mainnet view, and a mainnet request
// there gets 4200 (the port takes only devnet until M3: the check is called directly). Hostile cases are marked H.
describe('Solana mainnet on one provider (D1173): a demo build only', () => {
  const ONE_MAINNET: HanaEnv = Object.freeze({ ...SOLANA_ENV, solanaMainnet: { rpc: SOLANA_MAINNET_RPC } });
  const mainnetView = (t: Tab) => (t.vault as unknown as { solanaMainnet: SolanaView | null }).solanaMainnet;
  const devnetView = (t: Tab) => (t.vault as unknown as { solana: SolanaView | null }).solana;
  const mainnetCalls = (t: Tab) => t.browser.backend.solanaCalls.filter((c) => c.endpoint === SOLANA_MAINNET_RPC || c.endpoint === SOLANA_MAINNET_RPC_FALLBACK);
  const MAINNET_HASH = sha256(utf8('a mainnet blockhash'));
  const msg = (from: Uint8Array) => message(from, { blockhash: MAINNET_HASH });
  const refusal = async (p: Promise<unknown>): Promise<VaultError> => {
    try {
      await p;
    } catch (e) {
      if (e instanceof VaultError) return e;
      throw e;
    }
    throw new Error('expected a refusal');
  };

  it('a test app in a dev testnet build: the view is built on the one provider; it alone says valid, with no re-ask', async () => {
    const s = await session({ env: ONE_MAINNET });
    const view = mainnetView(s.t);
    expect(view).toBeInstanceOf(SolanaView);
    s.t.browser.backend.solanaBlockhashes.set(SOLANA_MAINNET_RPC, new Set([base58.encode(MAINNET_HASH)]));
    const from = parseSolanaAddress(s.addresses.solana);
    await checkSolanaNetwork({ devnet: devnetView(s.t), mainnet: view }, msg(from), 'mainnet');
    expect(mainnetCalls(s.t).map((c) => [c.endpoint, c.method])).toEqual([
      [SOLANA_MAINNET_RPC, 'getGenesisHash'],
      [SOLANA_MAINNET_RPC, 'isBlockhashValid'],
    ]);
  });

  it('H the one provider says no: refused (4100, solana_blockhash_unknown), asked once, no re-ask', async () => {
    const s = await session({ env: ONE_MAINNET });
    s.t.browser.backend.solanaBlockhashes.set(SOLANA_MAINNET_RPC, new Set());
    const e = await refusal(checkSolanaNetwork({ devnet: devnetView(s.t), mainnet: mainnetView(s.t) }, msg(parseSolanaAddress(s.addresses.solana)), 'mainnet'));
    expect(e.code).toBe(ErrorCode.unauthorized);
    expect(e.data).toMatchObject({ reason: 'solana_blockhash_unknown', network: 'mainnet' });
    expect(mainnetCalls(s.t).filter((c) => c.method === 'isBlockhashValid')).toHaveLength(1);
  });

  it('H the one provider names another cluster (devnet’s genesis hash): unavailable, the blockhash never asked', async () => {
    const s = await session({ env: ONE_MAINNET });
    s.t.browser.backend.solanaGenesis.set(SOLANA_MAINNET_RPC, 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG');
    s.t.browser.backend.solanaBlockhashes.set(SOLANA_MAINNET_RPC, new Set([base58.encode(MAINNET_HASH)]));
    const e = await refusal(checkSolanaNetwork({ devnet: devnetView(s.t), mainnet: mainnetView(s.t) }, msg(parseSolanaAddress(s.addresses.solana)), 'mainnet'));
    expect(e.data).toMatchObject({ reason: 'solana_rpc_unavailable', network: 'mainnet' });
    expect(mainnetCalls(s.t).map((c) => c.method)).toEqual(['getGenesisHash']);
  });

  it('H the one provider down: unavailable (fail closed)', async () => {
    const s = await session({ env: ONE_MAINNET });
    s.t.browser.backend.solanaDown.add(SOLANA_MAINNET_RPC);
    const e = await refusal(checkSolanaNetwork({ devnet: devnetView(s.t), mainnet: mainnetView(s.t) }, msg(parseSolanaAddress(s.addresses.solana)), 'mainnet'));
    expect(e.data).toMatchObject({ reason: 'solana_rpc_unavailable' });
  });

  it('a devnet request in the same build is also asked of the one provider (M2g), before the popup and before signing; passes', async () => {
    const s = await session({ env: ONE_MAINNET });
    const { reply } = await approved(s, { network: 'devnet', transaction: tx(s) });
    expect(reply.error).toBeUndefined();
    const round = ['getGenesisHash', 'isBlockhashValid', 'getSlot', 'getBlockTime'];
    expect(mainnetCalls(s.t).map((c) => [c.endpoint, c.method])).toEqual([...round, ...round].map((m) => [SOLANA_MAINNET_RPC, m]));
  });

  const noView = async (t: Tab, from: Uint8Array) => {
    expect(mainnetView(t)).toBeNull();
    const e = await refusal(checkSolanaNetwork({ devnet: devnetView(t), mainnet: mainnetView(t) }, msg(from), 'mainnet'));
    expect(e.code).toBe(ErrorCode.unsupportedMethod);
    expect(e.code).toBe(4200);
    expect(e.message).toBe('Solana mainnet is off in this Journear Passport environment');
    expect(mainnetCalls(t)).toEqual([]);
  };

  it('H a live app with one provider, even in a dev build: no mainnet view; its mainnet request gets 4200, no provider asked', async () => {
    const s = await session({ env: ONE_MAINNET, config: makeConfig({ publishableKey: LIVE }) });
    await noView(s.t, parseSolanaAddress(s.addresses.solana));
  });

  it.each<[string, HanaEnv]>([
    ['a production build (not a dev env)', Object.freeze({ ...ONE_MAINNET, devEnv: false })],
    // HanaEnv's type takes only testnet; the vault's demoBuild checks the network anyway.
    ['a mainnet env', Object.freeze({ ...ONE_MAINNET, network: 'mainnet' }) as unknown as HanaEnv],
  ])('H a test app in %s with one provider: no mainnet view; a mainnet request gets 4200, no provider asked', async (_, env) => {
    const t = await readyTab(new Browser(), { googleJwk: g.jwk, sdk: SDK, env });
    tabs.push(t);
    await login(t, g).catch(() => undefined);
    await noView(t, new Uint8Array(32).fill(7));
  });

  it('H a one-provider view the vault refuses (an IP host, localhost, plain http) leaves mainnet off, with a warning', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      for (const [rpc, why] of [['https://8.8.8.8', 'is an IP address'], ['https://localhost:8899', 'is localhost'], ['http://solana-mainnet-a.test', 'is not https']] as const) {
        const s = await session({ env: Object.freeze({ ...SOLANA_ENV, solanaMainnet: { rpc } }) });
        await noView(s.t, parseSolanaAddress(s.addresses.solana));
        expect(warn.mock.calls.some((c) => String(c[0]).includes(`Solana mainnet is off: its providers were refused (Solana mainnet: a provider host ${why})`) || String(c[0]).includes(`Solana mainnet: a provider ${why}`)), rpc).toBe(true);
      }
    } finally {
      warn.mockRestore();
    }
  });

  it('two providers in a demo build: unchanged (both asked; one says no, one re-ask, then not valid)', async () => {
    const s = await session({ env: Object.freeze({ ...SOLANA_ENV, solanaMainnet: { rpc: SOLANA_MAINNET_RPC, rpcFallback: SOLANA_MAINNET_RPC_FALLBACK } }) });
    s.t.browser.backend.solanaBlockhashes.set(SOLANA_MAINNET_RPC, new Set([base58.encode(MAINNET_HASH)]));
    s.t.browser.backend.solanaBlockhashes.set(SOLANA_MAINNET_RPC_FALLBACK, new Set());
    const e = await refusal(checkSolanaNetwork({ devnet: devnetView(s.t), mainnet: mainnetView(s.t) }, msg(parseSolanaAddress(s.addresses.solana)), 'mainnet'));
    expect(e.data).toMatchObject({ reason: 'solana_blockhash_unknown' });
    expect(mainnetCalls(s.t).filter((c) => c.method === 'isBlockhashValid').map((c) => c.endpoint).sort()).toEqual([SOLANA_MAINNET_RPC, SOLANA_MAINNET_RPC, SOLANA_MAINNET_RPC_FALLBACK, SOLANA_MAINNET_RPC_FALLBACK].sort());
  });
});

// M2g, Solana's half, end to end: in a demo build with a mainnet view, every devnet request is also asked of mainnet's
// providers, before any popup. Refused (no popup, nothing signed) if any calls the blockhash current, or if the view
// can't answer. Hostile cases are marked H.
describe('the test-send check (M2g): a devnet request is also asked of mainnet', () => {
  const PAIR: HanaEnv = Object.freeze({ ...SOLANA_ENV, solanaMainnet: { rpc: SOLANA_MAINNET_RPC, rpcFallback: SOLANA_MAINNET_RPC_FALLBACK } });
  const ONE: HanaEnv = Object.freeze({ ...SOLANA_ENV, solanaMainnet: { rpc: SOLANA_MAINNET_RPC } });
  const MAINNET = [SOLANA_MAINNET_RPC, SOLANA_MAINNET_RPC_FALLBACK];
  const mainnetCalls = (t: Tab) => t.browser.backend.solanaCalls.filter((c) => MAINNET.includes(c.endpoint));
  /** A refused request: its error, after checking that no popup opened and nothing was signed. */
  const refused = async (s: SolanaSession, transaction: string) => {
    const reply = await s.t.request('solana_signTransaction', { network: 'devnet', transaction });
    expect(reply.result).toBeUndefined();
    expect(s.t.launcher.label).toBeNull();
    return reply.error;
  };

  it.each<[string, HanaEnv, string[]]>([
    ['the pair', PAIR, MAINNET],
    ['one provider (the staff demo)', ONE, [SOLANA_MAINNET_RPC]],
  ])('H a real mainnet blockhash submitted as devnet, the devnet providers lying (%s): refused, solana_is_mainnet, no popup', async (_, env, current) => {
    const s = await session({ env });
    // The devnet providers vouch for it (lying); mainnet's (or just one of the pair) call it current.
    s.t.browser.backend.solanaBlockhashes.set(current[0]!, new Set([base58.encode(BLOCKHASH)]));
    const error = await refused(s, tx(s));
    expect(error).toMatchObject({ code: 4100, message: 'The request could not be signed', data: { reason: 'solana_is_mainnet', chain: 'solana' } });
  });

  it.each<[string, HanaEnv, string[]]>([
    ['the pair, both down', PAIR, MAINNET],
    ['the pair, one down (the other’s no can’t stand alone)', PAIR, [SOLANA_MAINNET_RPC_FALLBACK]],
    ['one provider (the staff demo), down', ONE, [SOLANA_MAINNET_RPC]],
  ])('H the mainnet view down (%s): refused, solana_mainnet_check_unavailable, no popup', async (_, env, down) => {
    const s = await session({ env });
    for (const p of down) s.t.browser.backend.solanaDown.add(p);
    const error = await refused(s, tx(s));
    expect(error).toMatchObject({ code: 'api_unavailable', message: 'The request could not be signed', data: { reason: 'solana_mainnet_check_unavailable', chain: 'solana' } });
  });

  it('H a mainnet provider that is really devnet: refused, unavailable', async () => {
    const s = await session({ env: ONE });
    s.t.browser.backend.solanaGenesis.set(SOLANA_MAINNET_RPC, 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG');
    expect((await refused(s, tx(s)))?.data).toEqual({ reason: 'solana_mainnet_check_unavailable', chain: 'solana' });
  });

  it('H one provider lagging, the pair: A hasn’t seen a fresh mainnet blockhash, B has: refused', async () => {
    const s = await session({ env: PAIR });
    s.t.browser.backend.solanaBlockhashes.set(SOLANA_MAINNET_RPC_FALLBACK, new Set([base58.encode(BLOCKHASH)]));
    expect((await refused(s, tx(s)))?.data).toEqual({ reason: 'solana_is_mainnet', chain: 'solana' });
  });

  it('a devnet blockhash not on mainnet: passes, signed; each mainnet provider asked twice (before the popup, before signing), its genesis hash first', async () => {
    const s = await session({ env: PAIR });
    const { reply } = await approved(s, { network: 'devnet', transaction: tx(s) });
    expect(reply.error).toBeUndefined();
    expect(typeof (reply.result as { signature: string }).signature).toBe('string');
    for (const p of MAINNET) {
      const mine = mainnetCalls(s.t).filter((c) => c.endpoint === p);
      const round = ['getGenesisHash', 'isBlockhashValid', 'getSlot', 'getBlockTime'];
      expect(mine.map((c) => c.method)).toEqual([...round, ...round]);
      expect(mine[1]!.params).toEqual([base58.encode(BLOCKHASH), { commitment: 'processed' }]);
      expect(mine[2]!.params).toEqual([{ commitment: 'finalized' }]);
      for (const c of mine) expect(c.init).toMatchObject({ method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error' });
    }
  });

  it('H devnet’s refusal wins unchanged: the same words and data as without a mainnet view', async () => {
    const without = await session();
    const withView = await session({ env: PAIR });
    // Mainnet's providers call the blockhash current: still, devnet's own refusal is the answer.
    for (const p of MAINNET) withView.t.browser.backend.solanaBlockhashes.set(p, new Set([base58.encode(sha256(utf8('x')))]));
    const a = (await without.t.request('solana_signTransaction', { network: 'devnet', transaction: tx(without, { blockhash: sha256(utf8('x')) }) })).error;
    const b = (await withView.t.request('solana_signTransaction', { network: 'devnet', transaction: tx(withView, { blockhash: sha256(utf8('x')) }) })).error;
    expect(b).toEqual(a);
    expect(b).toMatchObject({ code: 4100, data: { reason: 'solana_blockhash_unknown', chain: 'solana' } });
  });

  it('no mainnet view: unchanged, no mainnet provider asked', async () => {
    const s = await session();
    const { reply } = await approved(s, { network: 'devnet', transaction: tx(s) });
    expect(reply.error).toBeUndefined();
    expect(mainnetCalls(s.t)).toEqual([]);
  });

  it.each<[string, HanaEnv]>([
    ['the pair', PAIR],
    ['one provider (the staff demo)', ONE],
  ])('H the first check passes, then the blockhash is current on mainnet before signing (%s): refused after Approve, nothing signed', async (_, env) => {
    const s = await session({ env });
    const pending = s.t.request('solana_signTransaction', { network: 'devnet', transaction: tx(s) });
    await waitLauncher(s.t, 'Review in Journear Passport');
    const popup = openApproval(s.t);
    const m = await popup.next('hana:approve-request');
    // While the popup is up, the blockhash reaches mainnet's view (the first ask was a slot too early).
    s.t.browser.backend.solanaBlockhashes.set(SOLANA_MAINNET_RPC, new Set([base58.encode(BLOCKHASH)]));
    const sign = vi.spyOn(await import('../../src/vault/signing.ts'), 'signRequest');
    try {
      answer(s.t, popup, m, true);
      const reply = await pending;
      expect(reply.result).toBeUndefined();
      expect(reply.error).toEqual({ code: 4100, message: 'The request could not be signed', data: { reason: 'solana_is_mainnet', chain: 'solana' } });
      expect(sign).not.toHaveBeenCalled();
    } finally {
      sign.mockRestore();
    }
    // Both asks reached mainnet: before the popup and after Approve.
    expect(mainnetCalls(s.t).filter((c) => c.endpoint === SOLANA_MAINNET_RPC && c.method === 'getGenesisHash')).toHaveLength(2);
  });

  it('H the mainnet view down after Approve: refused, unavailable, nothing signed', async () => {
    const s = await session({ env: ONE });
    const pending = s.t.request('solana_signTransaction', { network: 'devnet', transaction: tx(s) });
    await waitLauncher(s.t, 'Review in Journear Passport');
    const popup = openApproval(s.t);
    const m = await popup.next('hana:approve-request');
    s.t.browser.backend.solanaDown.add(SOLANA_MAINNET_RPC);
    answer(s.t, popup, m, true);
    const reply = await pending;
    expect(reply.result).toBeUndefined();
    expect(reply.error).toEqual({ code: 'api_unavailable', message: 'The request could not be signed', data: { reason: 'solana_mainnet_check_unavailable', chain: 'solana' } });
  });

  it('H a stale single provider (its finalized block 2 minutes old): its "no" doesn’t count, refused before any popup', async () => {
    const s = await session({ env: ONE });
    s.t.browser.backend.solanaBlockTime.set(SOLANA_MAINNET_RPC, Math.floor(s.t.browser.backend.serverNow() / 1000) - 120);
    expect((await refused(s, tx(s)))?.data).toEqual({ reason: 'solana_mainnet_check_unavailable', chain: 'solana' });
  });

  it('H tryAutoSign refuses a Solana request outright (never auto-signed, so never past the ask before signing): nothing signed', async () => {
    const s = await session({ env: PAIR });
    const vault = s.t.vault as unknown as { tryAutoSign: (...a: unknown[]) => Promise<unknown> };
    const request = { method: 'solana_signTransaction', params: { network: 'devnet', transaction: tx(s) } };
    for (const subject of [{ chain: 'solana', kind: 'solana_tx' }, { chain: 'solana', kind: 'solana_message' }]) {
      const e = await vault.tryAutoSign({}, request, subject, {}).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(VaultError);
      expect((e as VaultError).data).toEqual({ reason: 'solana_never_auto_signed', chain: 'solana' });
    }
    // Keyed by the method too, whatever the subject says.
    const e = await vault.tryAutoSign({}, request, { chain: 'evm', kind: 'tx' }, {}).catch((x: unknown) => x);
    expect((e as VaultError).data?.reason).toBe('solana_never_auto_signed');
    expect(s.t.browser.backend.solanaCalls).toEqual([]);
  });

  it('H a durable nonce in the token-send shape (AdvanceNonceAccount first) is refused by the signing rule: no provider asked', async () => {
    const s = await session({ env: Object.freeze({ ...PAIR, solanaPreview: { rpc: 'https://solana-a.example', rpcFallback: 'https://solana-b.example.net' } }) });
    const msg = tokenSendMessage(s.addresses.solana, base58.encode(RECIPIENT), sha256(utf8('the stored nonce')), { nonce: base58.encode(sha256(utf8('a nonce account'))) });
    const error = await refused(s, base64Encode(wire(msg)));
    expect(error).toMatchObject({ code: 4100, data: { reason: 'solana_not_a_token_send', chain: 'solana' } });
    expect(s.t.browser.backend.solanaCalls).toEqual([]);
    // The same send without the nonce step is the token shape (the window's check then runs): only the nonce refuses it.
    const plain = tokenSendMessage(s.addresses.solana, base58.encode(RECIPIENT), BLOCKHASH);
    const r = s.t.request('solana_signTransaction', { network: 'devnet', transaction: base64Encode(wire(plain)) });
    await waitLauncher(s.t, 'Review in Journear Passport');
    const popup = openApproval(s.t);
    answer(s.t, popup, await popup.next('hana:approve-request'), false);
    expect((await r).error?.code).toBe(4001);
  });

  it('H a durable nonce (AdvanceNonceAccount first, its "blockhash" the nonce) is refused by the signing rule: no provider asked', async () => {
    const s = await session({ env: PAIR });
    const from = parseSolanaAddress(s.addresses.solana);
    const nonce = sha256(utf8('a nonce account'));
    const sysvarRecentBlockhashes = base58.decode('SysvarRecentB1ockHashes11111111111111111111');
    const transfer = [...u32(2), ...u64(1_000n)];
    const advance = [...u32(4)];
    // Keys: [user (signer), recipient, nonce account, RecentBlockhashes sysvar, System Program]; header 1/0/2.
    const msg = Uint8Array.from([
      1, 0, 2, 5, ...from, ...RECIPIENT, ...nonce, ...sysvarRecentBlockhashes, ...new Uint8Array(32),
      ...sha256(utf8('the stored nonce')),
      2, 4, 3, 2, 3, 0, advance.length, ...advance, 4, 2, 0, 1, transfer.length, ...transfer,
    ]);
    const error = await refused(s, base64Encode(wire(msg)));
    expect(error).toMatchObject({ code: 4100, data: { reason: 'solana_not_one_instruction' } });
    expect(s.t.browser.backend.solanaCalls).toEqual([]);
  });
});
