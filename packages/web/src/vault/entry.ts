// The vault bundle's entry (served as `/assets/vault-<hash>.js` on vaultOrigin; the vault page's tag names it with an
// integrity value, apps/api/src/pages/host.ts). It is built per env by
// scripts/build-vault.ts with that env inlined (build-env.ts), so SIGNER, RELAYER, the CKD key and the origins are
// constants of the bundle, never read at runtime.
import { BUILD_ENV } from '../build-env.ts';
import { bootVault } from './boot.ts';

// When the bundle started running, on this document's clock (pk_test_ unlock timings: `vaultScript`).
bootVault(window, BUILD_ENV, window.performance?.now());
