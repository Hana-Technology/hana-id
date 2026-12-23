// @hana-id/react: `HanaProvider`, `useHana` and `useWallet` over @hana-id/web (docs/batch-b-spec.md, React).
//
//   <HanaProvider config={{ publishableKey: 'pk_test_…', environment: 'sandbox-dev', evm, stellar }}>…</HanaProvider>
//   const { status, addresses, persistence, error, login, logout, exportKey } = useHana();
//   const { unconfirmedAddresses } = useHana();   // opt-in, NOT YET CONFIRMED: show `display`, no copy, never a deposit address
//   const { address, signer } = useWallet('stellar');   // signer = hana.stellar
//   const { address, provider } = useWallet('evm');     // provider = hana.ethereum (EIP-1193)
//   <button onClick={login}>Sign in</button>             // login only from an onClick, with no await before it
//   const { identityToken, refresh, error } = useIdentityToken();   // the partner identity token, kept fresh
//   const { request, state, error } = useEmailSharing();            // D411: <button onClick={request}>Share email</button>
//   const { profile, refresh, error } = useProfile();               // the name the user shared: { givenName, familyName } | null

/** Package version, kept equal to package.json (test/index.test.ts). */
export const VERSION = '0.10.2';

export { HanaContext, HanaProvider, type HanaContextValue, type HanaProviderProps } from './provider.tsx';
export { useHana, useMainnetDemo, useWallet, type EvmWallet, type HanaChain, type StellarWallet, type UseHanaResult, type UseMainnetDemoResult } from './hooks.ts';
export { INITIAL_STATE, type HanaPersistence, type HanaState } from './store.ts';
export { IDENTITY_REFRESH_BEFORE_MS, IDENTITY_RETRY_MS, useIdentityToken, type UseIdentityTokenResult } from './identity.ts';
export { useEmailSharing, type EmailSharingState, type UseEmailSharingResult } from './email-sharing.ts';
export { useProfile, type UseProfileResult } from './profile.ts';
// The profile type, so a React app needn't import @hana-id/web for it.
export type { HanaProfile } from '@hana-id/web';
// `login({ method })` and `useHana().client.account()` (0.8.0: `method: 'passkey'`, `passkeyRemoval`).
export type { HanaAccount, LoginMethod, PasskeyRemoval } from '@hana-id/web';
// `useHana().unconfirmedAddresses`: a sign-in's addresses before its key confirms them (read-only use only).
export type { UnconfirmedAddress, UnconfirmedAddresses } from '@hana-id/web';
