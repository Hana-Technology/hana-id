// The app pack:check bundles with Vite and with webpack, in a project without @mysten/sui (the Sui entry's optional
// peer): it imports @hana-id/sodax/sui as a partner app would and hands its exports to run.mjs.
import { SODAX_SUI_CHAINS, createSodaxSuiProvider, registerSodaxSuiWallet } from '@hana-id/sodax/sui';

globalThis.__hanaSodaxSui = { SODAX_SUI_CHAINS, createSodaxSuiProvider, registerSodaxSuiWallet };
