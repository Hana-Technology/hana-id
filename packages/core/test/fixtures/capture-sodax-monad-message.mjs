// Rebuilds sodax-monad-message.json: the message @sodax/sdk 2.4.0 has an EVM wallet sign to authorise a hub-wallet
// action (withdraw, borrow) paid out on Monad, an MPC-relay chain (`MonadSpokeService.sendMessage`: scheme 0, EIP-191
// over `computeSignedMessageHash`). The five fields are built as the SDK builds them: `to` the hub wallet, `data` the
// calls it runs (the SDK's own `encodeContractCalls`), `nonce` (random in the SDK; fixed here), `chainId` the relay's id
// for Monad (the SDK's `getMpcRelayChainInfo`) and `sender` the user's address, lower case. `to` and the call are
// placeholders (no hub wallet of relay 48 was read): the hash ties to whatever they are, which is the point. Offline:
// every fetch is refused. Reads the sample's installed SDK and changes nothing there.
//
//   node packages/core/test/fixtures/capture-sodax-monad-message.mjs ~/Documents/hana-id-sample-partner > packages/core/test/fixtures/sodax-monad-message.json
const SAMPLE = `${process.argv[2] ?? `${process.env.HOME}/Documents/hana-id-sample-partner`}/node_modules`;
globalThis.fetch = async (u) => {
  throw new Error(`network blocked: ${u}`);
};
const sdk = await import(`${SAMPLE}/@sodax/sdk/dist/index.mjs`);
const { version } = await import(`${SAMPLE}/@sodax/sdk/package.json`, { with: { type: 'json' } }).then((m) => m.default);

const EVM_USER = '0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826';
const HUB_WALLET = '0x1111111111111111111111111111111111111111';
const CALL = { address: '0x2222222222222222222222222222222222222222', value: 0n, data: '0xa9059cbb' };

const message = {
  to: HUB_WALLET,
  data: sdk.encodeContractCalls([CALL]),
  nonce: 123_456_789n,
  chainId: BigInt(sdk.getMpcRelayChainInfo(sdk.ChainKeys.MONAD_MAINNET).chainId),
  sender: EVM_USER.toLowerCase(),
};
const hash = sdk.computeSignedMessageHash(message);
process.stdout.write(
  `${JSON.stringify({ source: `@sodax/sdk ${version} computeSignedMessageHash (MonadSpokeService.sendMessage)`, message: { ...message, nonce: message.nonce.toString(), chainId: message.chainId.toString() }, hash }, null, 1)}\n`,
);
