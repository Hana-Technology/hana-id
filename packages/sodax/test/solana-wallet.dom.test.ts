// @vitest-environment happy-dom
// registerSodaxSolanaWallet through the real packages Sodax's wallet kit uses: `@wallet-standard/app` lists the
// wallet, `@solana/wallet-adapter-base`'s filter accepts it, and `@solana/wallet-standard-wallet-adapter-base`'s
// StandardWalletAdapter (what `@solana/wallet-adapter-react` wraps every Wallet Standard wallet in) connects, signs
// messages and plain sends, sends through the app's connection on devnet only, and refuses a Sodax deposit before
// any request.
import { SOLANA_TRANSACTION_REFUSALS } from '@hana-id/core';
import { HANA_ID_NAME } from '@hana-id/web';
import { WalletReadyState, type WalletSignTransactionError, isWalletAdapterCompatibleStandardWallet } from '@solana/wallet-adapter-base';
import { StandardWalletAdapter } from '@solana/wallet-standard-wallet-adapter-base';
import { type Connection, Transaction, VersionedTransaction } from '@solana/web3.js';
import { getWallets } from '@wallet-standard/app';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SODAX_DEPOSIT_NOT_ON_DEVNET, registerSodaxSolanaWallet } from '../src/solana.ts';
import { FakeHana, SOLANA, legacy, sodaxDepositIxs, transfer, v0 } from './solana-helpers.ts';

// The adapter package carries its own copy of @solana/wallet-adapter-base, so its errors are matched by name.
const named = (name: string) => expect.objectContaining({ name });

let unregister: (() => void) | undefined;
afterEach(() => {
  unregister?.();
  unregister = undefined;
});

function adapterFor(hana = new FakeHana()) {
  const reg = registerSodaxSolanaWallet(hana.client, { network: 'devnet' });
  unregister = reg.unregister;
  const listed = getWallets()
    .get()
    .filter((w) => w.name === HANA_ID_NAME);
  expect(listed).toEqual([reg.wallet]);
  const [wallet] = listed;
  if (!wallet || !isWalletAdapterCompatibleStandardWallet(wallet)) throw new Error('not listed as a Solana wallet');
  return { adapter: new StandardWalletAdapter({ wallet }), hana, vault: hana.vault };
}

/** The app's connection: only what the adapter reads, and a broadcast that records the bytes. */
function connection(rpcEndpoint: string) {
  const sent: Uint8Array[] = [];
  const c = {
    rpcEndpoint,
    commitment: 'confirmed',
    sendRawTransaction: vi.fn(async (raw: Uint8Array) => {
      sent.push(raw);
      return 'sig';
    }),
  };
  return { c: c as unknown as Connection, sent };
}

describe('through StandardWalletAdapter (Sodax’s kit)', () => {
  it('is listed, installed, connects to the user’s Solana address and signs a message', async () => {
    const { adapter } = adapterFor();
    expect(adapter.name).toBe(HANA_ID_NAME);
    expect(adapter.readyState).toBe(WalletReadyState.Installed);
    expect(adapter.supportedTransactionVersions).toEqual(new Set(['legacy', 0]));
    await adapter.connect();
    expect(adapter.publicKey?.toBase58()).toBe(SOLANA);
    const sig = await adapter.signMessage?.(new TextEncoder().encode('hello from the kit'));
    expect(sig).toHaveLength(64);
  });

  it('signs a plain send, legacy and v0, and sends through the app’s devnet connection', async () => {
    const { adapter, vault } = adapterFor();
    await adapter.connect();
    const tx = await adapter.signTransaction!(legacy([transfer()]));
    expect(tx).toBeInstanceOf(Transaction);
    expect(tx.verifySignatures()).toBe(true);
    const vtx = await adapter.signTransaction!(v0([transfer()]));
    expect(vtx).toBeInstanceOf(VersionedTransaction);
    expect(vtx.signatures[0]?.some((b) => b !== 0)).toBe(true);
    const { c, sent } = connection('https://api.devnet.solana.com');
    await expect(adapter.sendTransaction(v0([transfer()]), c)).resolves.toBe('sig');
    expect(sent).toHaveLength(1);
    expect(vault.seen('solana_signTransaction')).toHaveLength(3);
  });

  it('won’t send through a mainnet connection (the account is devnet only), before any request', async () => {
    const { adapter, vault } = adapterFor();
    await adapter.connect();
    adapter.on('error', () => {});
    const { c, sent } = connection('https://api.mainnet-beta.solana.com');
    await expect(adapter.sendTransaction(v0([transfer()]), c)).rejects.toEqual(named('WalletSendTransactionError'));
    expect(sent).toEqual([]);
    expect(vault.calls).toEqual([]);
  });

  it('refuses a Sodax deposit before any request, carrying the rule’s reason in words that say deposits are mainnet’s only (a devnet entry)', async () => {
    const { adapter, vault } = adapterFor();
    await adapter.connect();
    adapter.on('error', () => {});
    const e = await adapter.signTransaction!(v0(sodaxDepositIxs())).then(
      () => null,
      (err: unknown) => err as WalletSignTransactionError,
    );
    expect(e).toEqual(named('WalletSignTransactionError'));
    expect(e?.message).toBe(SODAX_DEPOSIT_NOT_ON_DEVNET);
    expect((e?.error as { code: number; data: unknown }).code).toBe(4100);
    expect((e?.error as { data: unknown }).data).toEqual({ reason: 'solana_not_one_instruction', chain: 'solana' });
    expect(vault.calls).toEqual([]);
  });

  it('signAllTransactions with two is refused: one transaction per request', async () => {
    const { adapter, vault } = adapterFor();
    await adapter.connect();
    adapter.on('error', () => {});
    await expect(adapter.signAllTransactions!([legacy([transfer()]), legacy([transfer(2)])])).rejects.toThrow('Journear signs one transaction per request');
    expect(vault.calls).toEqual([]);
  });

  it('a message the rule refuses fails as the adapter’s WalletSignMessageError, before any request', async () => {
    const { adapter, vault } = adapterFor();
    await adapter.connect();
    adapter.on('error', () => {});
    await expect(adapter.signMessage!(Uint8Array.of(0, 0xff))).rejects.toEqual(named('WalletSignMessageError'));
    expect(vault.calls).toEqual([]);
  });

  it('autoConnect (silent) when signed in; disconnect keeps the user signed in; sign-out disconnects the adapter', async () => {
    const { adapter, hana } = adapterFor();
    await adapter.autoConnect();
    expect(adapter.connected).toBe(true);
    expect(hana.login).not.toHaveBeenCalled();
    await adapter.disconnect();
    expect(adapter.connected).toBe(false);
    expect(hana.addresses?.solana).toBe(SOLANA);
    await adapter.connect();
    const errors = vi.fn();
    adapter.on('error', errors);
    hana.set(null);
    expect(adapter.connected).toBe(false);
    expect(errors).toHaveBeenCalledTimes(1); // the adapter's WalletDisconnectedError
  });

  it('after unregister the adapter’s calls are refused and it disconnects', async () => {
    const { adapter, vault } = adapterFor();
    await adapter.connect();
    adapter.on('error', () => {});
    unregister?.();
    expect(adapter.connected).toBe(false);
    expect(getWallets().get().filter((w) => w.name === HANA_ID_NAME)).toEqual([]);
    await expect(adapter.connect()).rejects.toThrow('This Journear Passport wallet was unregistered');
    expect(vault.calls).toEqual([]);
  });
});
