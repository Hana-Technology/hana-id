# @hana-id/sodax

Optional Sodax wallet-provider adapters over `@hana-id/web` (Journear Passport's browser SDK): an
`IStellarWalletProvider` and an `IEvmWalletProvider` (one per spoke chain), and in its Solana and Sui entries an
`ISolanaWalletProvider`, an `ISuiWalletProvider` and wallet-list entries, typed against `@sodax/types` 2.4.0.

> **Renamed.** Hana ID is now called **Journear Passport**. Only the names you and your users read changed (error
> messages among them). The package names (`@hana-id/*`), the exported names, error codes and every signed or hashed
> format are unchanged, so no code change is needed.

> **Testnet only** for now. Don't keep real funds in these wallets.

## Install

Use the same version of every `@hana-id` package.

```sh
npm install @hana-id/core @hana-id/web @hana-id/sodax @sodax/types@2.4.0
```

Peer dependency: `@sodax/types` `^2.4.0` (tested with 2.4.0; releases up to 0.8.0 took `^2.2.0`). Install the version
your `@sodax/sdk` depends on (`@sodax/sdk` 2.4.0 pins `@sodax/types` 2.4.0), so there is one copy of Sodax's types. It
is used for types only: nothing of it is imported at runtime. ESM only, with TypeScript declarations. (SDK 0.2.0 was
typed against 2.1.0.)

## Use

```ts
import { createHana } from '@hana-id/web';
import { createSodaxEvmProvider, createSodaxStellarProvider } from '@hana-id/sodax';

const hana = createHana({
  publishableKey: 'pk_test_…',
  environment: 'sandbox-dev',
  evm: { chains: [{ id: 84532, rpcUrl: 'https://sepolia.base.org' }], defaultChainId: 84532 },
  stellar: { networkPassphrase: 'Test SDF Network ; September 2015' },
});

const stellarProvider = createSodaxStellarProvider(hana, {
  networkPassphrase: 'Test SDF Network ; September 2015',
  horizonUrl: 'https://horizon-testnet.stellar.org',
  sorobanRpcUrl: 'https://soroban-testnet.stellar.org',
}); // IStellarWalletProvider
const evmProvider = createSodaxEvmProvider(hana, { chainId: 84532, rpcUrl: 'https://sepolia.base.org' }); // IEvmWalletProvider
```

- The Stellar provider signs through `hana.stellar` (fee-bump allowed) and sends to Soroban RPC.
  `signAndSendTransaction(rawTx)` signs as `rawTx.from`: a transaction built for another account is refused (`4100`)
  before any popup. `waitForTransactionReceipt` polls Horizon every 2 s for 60 s.
- The EVM provider is bound to one chain, which must be in `createHana`'s `evm.chains`. It refuses a `from` other
  than the user's address and an `expectedChainId` (`@sodax/sdk`'s second argument since 2.2.0) other than its chain
  (`4902`, `expected_chain_mismatch`, before any popup), fills, gets the user's approval and broadcasts through the `evm.chains` RPC. `rpcUrl` is for
  receipts and must be the same chain (checked once with `eth_chainId` before the first signature; `4902`
  `receipt_rpc_wrong_chain` otherwise). `waitForTransactionReceipt` polls every 2 s for 180 s.
- Call `sendTransaction` / `signTransaction` from the user's click: the approval popup opens in that click (the EVM
  provider calls `hana.prepareApproval()` before its own awaits). A swap can need several signatures
  (`restoreFootprint`, a re-sign, a trustline); the Journear Passport approval popup stays open 15 s after each answer, so they show
  in the same window and need an Approve each. Sodax swaps can't be
  auto-approved yet.
- The adapters' errors are `ProviderRpcError`s (numeric `code`, Journear Passport's string code in `data.code`): show
  `error.userMessage` to your user (0.5.0). Sodax transactions never use gas sponsorship: the user pays the network fee.

## Solana and Sui

Two more entry points, `@hana-id/sodax/solana` and `@hana-id/sodax/sui` (releases after 0.8.0), hold Journear
Passport's Solana and Sui wallet for Sodax apps: an entry in the wallet lists of Sodax's wallet kit, and a provider
for apps that call `@sodax/sdk` themselves. Solana devnet and Sui testnet, plain and token sends only; Sodax's own
actions on these chains stay refused. From 0.10.0 each also takes `network: 'mainnet'` (listed on
`solana:mainnet` or `sui:mainnet`; it shows the account only in Journear's own demo, and outside it connecting is
refused with the line below, without a sign-in window), for Journear's own mainnet demo
only: for your app a mainnet request is refused (`4100`, `data.reason: 'mainnet_not_allowed'`, "Journear doesn’t sign
on Solana mainnet yet." or the Sui line) before any approval is shown. Each exports its wallet-list chain id (`SODAX_SOLANA_CHAINS`,
`SODAX_SUI_CHAINS`). `@hana-id/sodax` itself loads neither. The Sui entry uses your app's own `@mysten/sui`, an
optional peer (`^2.23.2`, tested with 2.23.2): add it to your dependencies, as an optional peer isn't installed for
you. The Sui entry imports without it, and builds in Vite and webpack apps without it; signing through it rejects with
`-32603` (also for a 1.x or 3.x copy).

### Solana wallet list

```ts
import { registerSodaxSolanaWallet } from '@hana-id/sodax/solana';

const { wallet, unregister } = registerSodaxSolanaWallet(hana, { network: 'devnet' });
```

Call it once after `createHana`, only where Journear has told you Solana is on. Journear Passport then appears in
every Solana wallet list on the page that reads the Wallet Standard (Sodax's wallet kit, `@solana/wallet-adapter-react`).
No Solana library is needed. `unregister()` takes it out of every list; after it the wallet refuses everything (`4900`), even a request whose
window was already open.

- Connect signs the user in (call it from a click), then gives their Solana address. Silent connect (auto-connect)
  never opens a window. Where Solana is off: `4100`.
- Disconnect forgets the account in that list only; the user stays signed in (`hana.logout()` signs out).
- `solana:signTransaction` (legacy and v0) and `solana:signMessage`, one per call, on the entry's one chain (`solana:devnet`; `solana:mainnet` for a mainnet entry). Not
  offered: `signAndSendTransaction` (the wallet adapter sends through your app's own connection) and `signIn`.
- The wallet adapter's `sendTransaction` takes the chain from your connection's RPC URL: it must contain `devnet` (as
  `https://api.devnet.solana.com` does), or the adapter asks for mainnet and refuses before the wallet sees it. In
  Sodax's wallet kit that URL is `SOLANA: { chains: { [ChainKeys.SOLANA_MAINNET]: { rpcUrl } } }`, its one Solana key.
- Only a plain SOL send or a token send (`hana.solana.tokenSend` builds one) is signed, each in Journear's approval
  window. Anything else, every Sodax swap, deposit or message among them, is refused before a window opens (`4100`,
  `data.reason` says why: Sodax's calls are `solana_not_one_instruction`; a deposit's words name the provider's
  `signAndSendSodaxDeposit`, the one path that carries its details). The vault checks everything again.
- Sodax runs on Solana mainnet, which Journear doesn't sign for yet: in a mainnet app the wallet is listed and its
  sends are refused.

### Sui wallet list

```ts
import { registerSodaxSuiWallet } from '@hana-id/sodax/sui';

const { wallet, unregister } = registerSodaxSuiWallet(hana, {
  network: 'testnet',
  grpcUrl: 'https://fullnode.testnet.sui.io:443', // your app's Sui testnet node
});
```

Call it once after `createHana`, only where Journear has told you Sui is on. Journear Passport then appears in every
Sui wallet list on the page that reads the Wallet Standard (Sodax's wallet kit, `@mysten/dapp-kit`). Connect,
disconnect and `unregister()` behave as for Solana (above).

- The account has the user's Sui address and public key (`hana.sui.publicKey`), on the entry's one chain
  (`sui:testnet`; `sui:mainnet` for a mainnet entry).
- `sui:signTransaction` and `sui:signPersonalMessage`, one per call. Not offered: `signAndExecuteTransaction`.
  dapp-kit's `signAndExecuteTransaction` needs it and has no fallback, so sign with dapp-kit's `signTransaction` and
  execute the result through your own client (`client.core.executeTransaction({ transaction, signatures })`). In
  Sodax's wallet kit the network is `SUI: { network: 'testnet' }`.
- The wallet builds your app's transaction with your `@mysten/sui` on `grpcUrl`, which must be a node of the entry's network.
  Only a plain SUI send or a token send (`hana.sui.tokenSend` builds one) is signed. Anything else, every Sodax swap,
  deposit or message among them, is refused before the vault (`4100`; Sodax's calls are `sui_move_call`). The vault
  checks everything again.
- Sodax runs on Sui mainnet: in a mainnet app a testnet entry isn't listed (its chain is `sui:testnet`).

### Solana provider (apps that call `@sodax/sdk` themselves)

```ts
import { createSodaxSolanaProvider } from '@hana-id/sodax/solana';

const solana = createSodaxSolanaProvider(hana, { network: 'devnet', rpcUrl: 'https://api.devnet.solana.com' }); // ISolanaWalletProvider
```

- `rpcUrl` must be a node of the provider's network (devnet; mainnet for a mainnet provider): checked once (`getGenesisHash`) before the first signature, broadcast or
  read. Each RPC call has a 20 s limit.
- `buildV0Txn(instructions)` signs (Sodax's interface): Journear's rule runs first, so anything but a plain SOL send
  or a token send is refused before any network call or window (`4100`; Sodax's calls are
  `solana_not_one_instruction`, a deposit in words that name `signAndSendSodaxDeposit`, or on devnet say Sodax
  deposits are mainnet's only). Then the approval window, a
  fresh blockhash, and the signature.
- `signAndSendSodaxDeposit(built.value)` (mainnet only): a Sodax deposit built with Sodax's SDK in raw mode
  (`sodax.swaps.createIntent({ params, raw: true })` or `sodax.bridge.createBridgeIntent`), passed as it is
  (`{ tx, relayData }`). `tx.from` must be the user's (`4100`), `relayData.address` their Sodax hub wallet (`-32602`); `relayData.payload` must be `0x` hex of at most 8 KiB
  (`-32602`) and goes to Journear with the transaction, which signs only after reading the deposit against it. Returns
  `{ signature, relayData }`: hand both to Sodax's relay yourself. Journear Passport doesn't sign Solana deposits yet:
  for now it ends in a refusal (`4100`).
- `signAndSendTransaction({ from, data })`: `from` must be the user's (`4100`), then signed as above and broadcast.
  `sendTransaction(bytes)` only broadcasts; a failure carries the transaction's `data.signature`.
- `waitForConfirmation` polls every 2 s for 60 s (`receipt_timeout` after). `getAssociatedTokenAddress` needs no
  network; `getBalance` and `getTokenAccountBalance` read `rpcUrl`.
- `dispose()` ends it: every call then rejects with `4900`. A signature is never returned or sent after it, a sign-out or
  another user's sign-in.

### Sui provider (apps that call `@sodax/sdk` themselves)

```ts
import { createSodaxSuiProvider } from '@hana-id/sodax/sui';

const sui = createSodaxSuiProvider(hana, { network: 'testnet', grpcUrl: 'https://fullnode.testnet.sui.io:443' }); // ISuiWalletProvider
```

- `signAndExecuteTxn(txn)` signs as the Sui wallet list does (the window opens in the call; your `@mysten/sui`
  builds the transaction on `grpcUrl`, a Sui testnet node; only a plain SUI send or a token send is signed, Sodax's
  calls are refused with `sui_move_call`), then executes it on `grpcUrl` and returns the digest. A failure on chain
  rejects with `-32603` and `data.digest`.
- `viewContract` only simulates (nothing signed, no window); `getCoins` lists 10 coins.
- `dispose()` as for Solana.

## What you can test with a test key

**Sodax has no testnet**: its hub is Sonic mainnet and every Sodax chain is a mainnet. During the pilot your app has a
test key (`pk_test_…`), whose keys come from the NEAR testnet MPC, and its vault refuses anything a mainnet would
accept (`4100`, `data.reason: 'mainnet_not_allowed'`), so no Sodax transaction can be signed yet. With a test key:

- Sodax quotes and intent building (`createIntent({ raw: true })`) work: read-only calls against mainnet.
- The adapters' signing, sending and receipts work with ordinary testnet transactions (Stellar testnet, Base Sepolia,
  Sonic testnet, …).
- A test app may list mainnet chains in `evm.chains` (reads work there); signing for them is refused. Through the EVM
  adapter the approval popup opens in the click and closes again when the refusal comes.

Build the transaction before the click (`createIntent({ raw: true })` when the user enters the amount), then call
`evmProvider.sendTransaction(tx)` in the click: `sodax.swaps.swap()` awaits allowance and simulation first, which costs
the click its popup. Real Sodax swaps through Journear Passport wait for its mainnet launch (live keys). Journear's own
sandbox mainnet demo runs under a Journear-internal exception that isn't available to partner apps. In that demo,
with SDK 0.10.0 or later and where Journear has Sonic on (`hana.mainnetDemo.evmChains` has 146), it also signs swaps
that start on Sonic (`createIntent` straight on Sodax's Intents contract) and the USDC and USDT bridges to and from
Sonic (`bridge.approve` to the user's own Sodax wallet on Sonic for the exact amount, then `bridge.createBridgeIntent`;
one move per request).

Page requirements and error codes: the `@hana-id/web` README. The Journear Passport partner guide (ask Journear for the
current copy) has the rest.

## Licence

This package is Apache-2.0 (see `LICENSE`). It depends on `@hana-id/core`, which is under the Business Source License 1.1:
free to build and test with on test networks; for real-money use, talk to Hana Tech Pty Ltd. Core's LICENSE file has the
exact terms.
