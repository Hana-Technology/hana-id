// @vitest-environment happy-dom
// The Sui wallet through the real package Sodax's wallet kit uses: `@mysten/dapp-kit-core` (what
// `@mysten/dapp-kit-react` and Sodax's SuiProvider wrap) lists Journear Passport on testnet only, connects to the
// user's Sui account, signs a personal message and a plain SUI send (its own `signTransaction` action, as Sodax's
// SuiHydrator calls it), and refuses a Sodax deposit with the vault's reason, nothing signed. The node stand-in keeps it
// offline; registerSodaxSuiWallet itself is used where nothing is built.
import { SUI_TRANSACTION_REFUSALS } from '@hana-id/core';
import { HANA_ID_NAME } from '@hana-id/web';
import { createDAppKit } from '@mysten/dapp-kit-core';
import { SuiGrpcClient } from '@mysten/sui/grpc';
import { Transaction } from '@mysten/sui/transactions';
import { verifyPersonalMessageSignature, verifyTransactionSignature } from '@mysten/sui/verify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerSodaxSuiWallet } from '../src/sui.ts';
import { createSodaxSuiWallet } from '../src/sui-wallet.ts';
import type { StandardWalletWindow } from '../src/wallet-standard.ts';
import { FakeHana, FakeNode, GRPC, LIB, SUI, plainSend, sodaxDepositNative } from './sui-helpers.ts';

let unregister: (() => void) | undefined;
afterEach(() => {
  unregister?.();
  unregister = undefined;
  FakeNode.reset();
});

function kit(network: 'testnet' | 'mainnet' = 'testnet') {
  const dAppKit = createDAppKit({
    networks: [network],
    // The app's own client: dapp-kit hands it to Transaction#toJSON, which needs nothing from it for these.
    createClient: (n) => new SuiGrpcClient({ network: n, baseUrl: 'https://app-grpc.invalid' }),
    slushWalletConfig: null,
    storage: null,
    autoConnect: false,
  });
  const stop = dAppKit.stores.$wallets.listen(() => {});
  return { dAppKit, stop };
}

const ours = (dAppKit: ReturnType<typeof kit>['dAppKit']) => dAppKit.stores.$wallets.get().filter((w) => w.name === HANA_ID_NAME);

function registered(hana = new FakeHana()) {
  const reg = createSodaxSuiWallet(hana.client, { network: 'testnet', grpcUrl: GRPC }, { loadSui: async () => LIB, window: window as unknown as StandardWalletWindow });
  unregister = reg.unregister;
  return { reg, hana };
}

describe('through @mysten/dapp-kit-core (Sodax’s kit)', () => {
  it('registerSodaxSuiWallet: listed on testnet, connects to the user’s Sui account and signs a personal message', async () => {
    const hana = new FakeHana();
    const reg = registerSodaxSuiWallet(hana.client, { network: 'testnet', grpcUrl: GRPC });
    unregister = reg.unregister;
    const { dAppKit, stop } = kit();
    const [wallet] = ours(dAppKit);
    expect(wallet).toBeDefined();
    const { accounts } = await dAppKit.connectWallet({ wallet: wallet! });
    expect(accounts.map((a) => a.address)).toEqual([SUI]);
    expect(dAppKit.stores.$connection.get().account?.address).toBe(SUI);
    const message = new TextEncoder().encode('hello from the kit');
    const r = await dAppKit.signPersonalMessage({ message });
    expect((await verifyPersonalMessageSignature(message, r.signature)).toSuiAddress()).toBe(SUI);
    stop();
  });

  it('isn’t listed in a mainnet app (its chains are testnet only)', () => {
    registered();
    const { dAppKit, stop } = kit('mainnet');
    expect(ours(dAppKit)).toEqual([]);
    stop();
  });

  it('signs a plain SUI send through the kit’s signTransaction: the vault gets the built bytes, the kit a valid signature', async () => {
    const { hana } = registered();
    const { dAppKit, stop } = kit();
    await dAppKit.connectWallet({ wallet: ours(dAppKit)[0]! });
    const tx = plainSend();
    const expected = await plainSend().build();
    const r = await dAppKit.signTransaction({ transaction: Transaction.from(await tx.toJSON()) });
    expect(Buffer.from(r.bytes, 'base64').equals(Buffer.from(expected))).toBe(true);
    expect((await verifyTransactionSignature(expected, r.signature)).toSuiAddress()).toBe(SUI);
    expect(hana.vault.seen('sui_signTransaction')).toHaveLength(1);
    expect(hana.prepareApproval).toHaveBeenCalledTimes(1);
    stop();
  });

  it('refuses a Sodax deposit with the vault’s reason and words: nothing asked of the vault, the window let go', async () => {
    const { hana } = registered();
    const { dAppKit, stop } = kit();
    await dAppKit.connectWallet({ wallet: ours(dAppKit)[0]! });
    const e = await dAppKit.signTransaction({ transaction: sodaxDepositNative() }).catch((x: unknown) => x);
    expect(e).toMatchObject({ code: 4100, message: SUI_TRANSACTION_REFUSALS.sui_move_call, data: { reason: 'sui_move_call', chain: 'sui' } });
    expect(hana.vault.calls).toEqual([]);
    expect(hana.tickets[0]!.cancel).toHaveBeenCalled();
    stop();
  });

  it('disconnect in the kit forgets the account in the list; the user stays signed in', async () => {
    const { hana } = registered();
    const { dAppKit, stop } = kit();
    await dAppKit.connectWallet({ wallet: ours(dAppKit)[0]! });
    await dAppKit.disconnectWallet();
    expect(dAppKit.stores.$connection.get().isConnected).toBe(false);
    expect(ours(dAppKit)[0]!.accounts).toEqual([]);
    expect(hana.sui.address).toBe(SUI);
    stop();
  });

  it('unregister takes it out of the kit’s list and drops the connection', async () => {
    const { reg } = registered();
    const { dAppKit, stop } = kit();
    await dAppKit.connectWallet({ wallet: ours(dAppKit)[0]! });
    reg.unregister();
    await vi.waitFor(() => expect(ours(dAppKit)).toEqual([]));
    expect(dAppKit.stores.$connection.get().isConnected).toBe(false);
    stop();
  });
});
