// Type-checked (not run) in the throwaway project `pnpm run pack:check` installs the four tarballs into, the way a
// partner's TypeScript app would use them. Any declaration that doesn't resolve or doesn't fit fails the check
// (skipLibCheck is off). scripts/pack-check.ts.
import { VERSION as CORE_VERSION, TEST_EVM_CHAINS, toHex } from '@hana-id/core';
import { decodeEvmTransaction } from '@hana-id/core/decode';
import { DERIVATION_V1 } from '@hana-id/core/derivation';
import { type AutoApprovePolicyV1, validateAutoApprovePolicy } from '@hana-id/core/policy';
import { parseStellarEnvelope } from '@hana-id/core/signers/stellar';
import { type HanaProfile as ReactHanaProfile, HanaProvider, type UseHanaResult, type UseProfileResult, useHana, useProfile, useWallet } from '@hana-id/react';
import { createSodaxEvmProvider, createSodaxStellarProvider } from '@hana-id/sodax';
import { SODAX_SOLANA_CHAINS, type SodaxSolanaNetwork, type SodaxSolanaStandardWallet, createSodaxSolanaProvider, registerSodaxSolanaWallet } from '@hana-id/sodax/solana';
import { SODAX_SUI_CHAINS, type SodaxSuiNetwork, type SodaxSuiStandardWallet, createSodaxSuiProvider, registerSodaxSuiWallet } from '@hana-id/sodax/sui';
import type { ISolanaWalletProvider, ISuiWalletProvider } from '@sodax/types';
import {
  HANA_ENVIRONMENTS,
  type HanaAddresses,
  type Eip6963ProviderDetail,
  type HanaClient,
  type HanaConfig,
  type HanaEip6963Provider,
  HanaError,
  type HanaEthereumProvider,
  type HanaProfile,
  type HanaStatus,
  ProviderRpcError,
  type UnconfirmedAddress,
  type UnconfirmedAddresses,
  createHana,
} from '@hana-id/web';
import { HanaIdModule } from '@hana-id/web/stellar-wallets-kit';
import type { IEvmWalletProvider, IStellarWalletProvider } from '@sodax/types';

const config: HanaConfig = {
  publishableKey: 'pk_test_example',
  environment: 'sandbox-dev',
  evm: { chains: [{ id: 84532, rpcUrl: 'https://sepolia.base.org' }], defaultChainId: 84532 },
  stellar: { networkPassphrase: 'Test SDF Network ; September 2015' },
};

export function wire(): {
  hana: HanaClient;
  evm: IEvmWalletProvider;
  stellar: IStellarWalletProvider;
  module: HanaIdModule;
  provider: HanaEthereumProvider;
} {
  const hana = createHana(config);
  const status: HanaStatus = hana.status;
  const addresses: HanaAddresses | null = hana.addresses;
  void status;
  void addresses;
  hana.on('accountsChanged', (a) => void a?.evm.toLowerCase());
  hana.on('profileChanged', (p: HanaProfile | null) => void p?.givenName?.toLowerCase());
  void hana.getProfile({ maxAgeMs: 60_000 }).then((p: ReactHanaProfile | null) => p?.familyName ?? hana.profile?.familyName ?? null);
  // Turning the wallet off and on: the EIP-6963 announcement wallet lists hold, and the destroyed signal.
  const announced: Eip6963ProviderDetail | null = hana.eip6963;
  const listed: HanaEip6963Provider | undefined = announced?.provider;
  void listed?.request({ method: 'eth_chainId' });
  void announced?.info.uuid.toLowerCase();
  hana.on('destroyed', () => void hana.destroyed);
  // Addresses before the key confirms them: objects, not strings; the full one only through readOnlyAddress.
  const early = createHana({ ...config, unconfirmedAddresses: 'read-only' });
  early.on('unconfirmedAddresses', ({ attempt, addresses }) => {
    const evm: UnconfirmedAddress | undefined = addresses.evm;
    const shown: string | undefined = evm?.display;
    const forBalance: string | undefined = evm?.readOnlyAddress;
    // @ts-expect-error an unconfirmed address is not an address string
    const asString: string | undefined = evm;
    void [attempt, shown, forBalance, asString];
  });
  early.on('unconfirmedAddressesEnd', ({ outcome }) => void (outcome === 'confirmed' || outcome === 'discard'));
  const latest: UnconfirmedAddresses | null = early.unconfirmedAddresses;
  void latest;
  return {
    hana,
    evm: createSodaxEvmProvider(hana, { chainId: 84532, rpcUrl: 'https://sepolia.base.org' }),
    stellar: createSodaxStellarProvider(hana, {
      networkPassphrase: 'Test SDF Network ; September 2015',
      horizonUrl: 'https://horizon-testnet.stellar.org',
      sorobanRpcUrl: 'https://soroban-testnet.stellar.org',
    }),
    module: new HanaIdModule(hana),
    provider: hana.ethereum,
  };
}

export function useName(): string | null {
  const { profile }: UseProfileResult = useProfile();
  return profile === null ? null : [profile.givenName, profile.familyName].filter((p) => p !== null).join(' ');
}

export function useSignIn(): { login: UseHanaResult['login']; evm: string | null; stellar: string | null } {
  const { login, unconfirmedAddresses } = useHana();
  void unconfirmedAddresses?.evm?.display;
  return { login, evm: useWallet('evm').address, stellar: useWallet('stellar').address };
}

export const provider: typeof HanaProvider = HanaProvider;
export const envs: readonly string[] = HANA_ENVIRONMENTS;
export const errors = [HanaError, ProviderRpcError] as const;
export const core = { CORE_VERSION, TEST_EVM_CHAINS, toHex, decodeEvmTransaction, DERIVATION_V1, validateAutoApprovePolicy, parseStellarEnvelope };
export type Policy = AutoApprovePolicyV1;
// The Sodax Solana and Sui entries: their declarations resolve without @mysten/sui (an optional peer, not installed here).
const solanaNetwork: SodaxSolanaNetwork = 'devnet';
const suiNetwork: SodaxSuiNetwork = 'testnet';
export const sodaxChains: readonly [string, string] = [SODAX_SOLANA_CHAINS[solanaNetwork], SODAX_SUI_CHAINS[suiNetwork]];
// The Solana wallet-list entry takes the client createHana returns.
export const registerSolana = (hana: ReturnType<typeof createHana>): SodaxSolanaStandardWallet => registerSodaxSolanaWallet(hana, { network: 'devnet' }).wallet;
// The Sui wallet-list entry takes it too, and its types name no @mysten/sui (skipLibCheck is off here).
export const registerSui = (hana: ReturnType<typeof createHana>): SodaxSuiStandardWallet => registerSodaxSuiWallet(hana, { network: 'testnet', grpcUrl: 'https://fullnode.testnet.sui.io:443' }).wallet;
export const suiPublicKey = (hana: ReturnType<typeof createHana>): Uint8Array | null => hana.sui.publicKey;
// The direct providers take it too and fit Sodax's wallet-provider slots; the Sui one names no @mysten/sui either.
export const solanaProvider = (hana: ReturnType<typeof createHana>): ISolanaWalletProvider => createSodaxSolanaProvider(hana, { network: 'devnet', rpcUrl: 'https://api.devnet.solana.com' });
export const suiProvider = (hana: ReturnType<typeof createHana>): ISuiWalletProvider => createSodaxSuiProvider(hana, { network: 'testnet', grpcUrl: 'https://fullnode.testnet.sui.io:443' });
