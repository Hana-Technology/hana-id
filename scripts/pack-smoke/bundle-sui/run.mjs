// Runs each bundle of entry.mjs in Node with a stand-in page and client: the Sui wallet registers, connects, and its
// first transaction fails with the developer's message for the missing @mysten/sui (nothing is signed); the direct
// provider's first transaction fails the same way.
//
//   node run.mjs dist-vite/entry.js dist-webpack/entry.js
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

const SUI = `0x${'07'.repeat(32)}`;
for (const file of process.argv.slice(2)) {
  delete globalThis.__hanaSodaxSui;
  globalThis.window = new EventTarget();
  await import(`${pathToFileURL(file).href}?run=${Date.now()}`);
  const { SODAX_SUI_CHAINS, createSodaxSuiProvider, registerSodaxSuiWallet } = globalThis.__hanaSodaxSui;
  assert.deepEqual({ ...SODAX_SUI_CHAINS }, { testnet: 'sui:testnet', mainnet: 'sui:mainnet' });
  let signed = 0;
  const hana = {
    sui: { address: SUI, publicKey: new Uint8Array(32), signTransaction: async () => (signed += 1) },
    login: async () => ({}),
    on() {},
    removeListener() {},
    prepareApproval: () => ({ cancel() {} }),
  };
  const { wallet, unregister } = registerSodaxSuiWallet(hana, { network: 'testnet', grpcUrl: 'https://fullnode.testnet.sui.io:443' });
  const { accounts } = await wallet.features['standard:connect'].connect();
  assert.equal(accounts[0].address, SUI);
  await assert.rejects(
    wallet.features['sui:signTransaction'].signTransaction({ transaction: { toJSON: async () => '{}' }, account: accounts[0], chain: 'sui:testnet' }),
    { message: '@hana-id/sodax/sui needs @mysten/sui installed' },
  );
  assert.equal(signed, 0);
  unregister();
  const provider = createSodaxSuiProvider(hana, { network: 'testnet', grpcUrl: 'https://fullnode.testnet.sui.io:443' });
  await assert.rejects(provider.signAndExecuteTxn({ toJSON: async () => '{}' }), { message: '@hana-id/sodax/sui needs @mysten/sui installed' });
  assert.equal(signed, 0);
  provider.dispose();
  console.log(`${file}: registers, connects, and names the missing @mysten/sui (the wallet and the provider)`);
}
