// Rebuilds sodax-sui-deposits.json (Sui mainnet piece M5b): real Sodax deposits on Sui mainnet, as the chain has them,
// for the Sui deposit reader's tests (sodax-sui-deposit.test.ts). Read-only and run by hand: it reads public data from
// two providers (Suiet's JSON-RPC and Mysten's GraphQL), signs nothing, sends nothing, and sends no key or identifying
// header. For each digest both providers must give the same `TransactionData` bytes, checkpoint and status, and the
// bytes must hash to the digest (the test checks the digest again): a fixture can't be edited, and one provider can't
// have invented it. Only `TransactionData` is kept: no signature.
//
// The set: the four deposits to Sodax's asset manager version 11 the M5 plan read (three SUI, one bnUSD with a merge),
// and the latest deposit to an earlier package version (found from the package's own version list: version 9, since
// version 10 took none), which the reader must not read as Sodax's.
//
//   node packages/core/test/fixtures/capture-sodax-sui-deposits.mjs > packages/core/test/fixtures/sodax-sui-deposits.json
import { bcs } from '@mysten/sui/bcs';
import { TransactionDataBuilder } from '@mysten/sui/transactions';

const JSON_RPC = 'https://mainnet.suiet.app';
const GRAPHQL = 'https://graphql.mainnet.sui.io/graphql';
/** Sodax's asset manager, version 11 (the reviewed package). */
const PACKAGE_V11 = '0xc43afa921150b1bf1ac1d1b545b0a7ffaacc5b293398becbb4c821e430c11a72';
const REAL = [
  ['4VpdPg1vgJo7Z4WrndGmy5mQeQS4GfqVBQZw4hRiwr6d', 'v11 SUI deposit (split of the gas coin)'],
  ['CmvuCBEoNhReHk4nRUFgXviczv9NqFBg2Lu1xfzXyxfp', 'v11 SUI deposit (split of the gas coin)'],
  ['5AUmRHrQRdFg4XdwdmvX2z8B6rekjQWJ7yvxHrnRmoAc', 'v11 SUI deposit (split of the gas coin)'],
  ['9xcJzNzbZ847gtZJze27VrRhZEXeCUWbCDyuaDiwyDVh', 'v11 bnUSD deposit (merge, then split)'],
];

const post = async (url, body) => {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.json();
};
const rpc = async (method, params) => {
  const j = await post(JSON_RPC, { jsonrpc: '2.0', id: 1, method, params });
  if (j.error) throw new Error(`${method}: ${JSON.stringify(j.error)}`);
  return j.result;
};
const gql = async (query) => {
  const j = await post(GRAPHQL, { query });
  if (j.errors) throw new Error(`GraphQL: ${JSON.stringify(j.errors)}`);
  return j.data;
};
const b64 = (bytes) => Buffer.from(bytes).toString('base64');

/** The transaction's `TransactionData` and facts from each provider; they must agree, and the bytes hash to the digest. */
async function capture(digest, label) {
  const j = await rpc('sui_getTransactionBlock', [digest, { showRawInput: true, showEffects: true }]);
  // JSON-RPC gives SenderSignedData: keep its TransactionData only (no signature).
  const signed = bcs.SenderSignedData.parse(Buffer.from(j.rawTransaction, 'base64'));
  if (signed.length !== 1) throw new Error(`${digest}: not one signed transaction`);
  const fromRpc = b64(bcs.TransactionData.serialize(signed[0].intentMessage.value).toBytes());
  const g = (await gql(`{ transaction(digest: "${digest}") { transactionBcs effects { status timestamp checkpoint { sequenceNumber } } } }`)).transaction;
  if (fromRpc !== g.transactionBcs) throw new Error(`${digest}: the providers' TransactionData differ`);
  if (String(g.effects.checkpoint.sequenceNumber) !== j.checkpoint) throw new Error(`${digest}: the providers' checkpoints differ`);
  const status = j.effects.status.status;
  if ((status === 'success') !== (g.effects.status === 'SUCCESS')) throw new Error(`${digest}: the providers' statuses differ`);
  if (new Date(g.effects.timestamp).getTime() !== Number(j.timestampMs)) throw new Error(`${digest}: the providers' times differ`);
  if (TransactionDataBuilder.getDigestFromBytes(Buffer.from(fromRpc, 'base64')) !== digest) throw new Error(`${digest}: the bytes don't hash to the digest`);
  return { digest, label, checkpoint: j.checkpoint, time: new Date(Number(j.timestampMs)).toISOString(), status, transactionData: fromRpc };
}

/**
 * The latest deposit (`asset_manager::transfer`) to a package version before the reviewed one: the versions from the
 * package's own list, newest first (version 10 had none: the app kept calling version 9 until version 11, since
 * `Config.version` stayed 7), each checked on JSON-RPC too.
 */
async function previousDeposit() {
  const nodes = (await gql(`{ packageVersions(address: "${PACKAGE_V11}", last: 4) { nodes { address version } } }`)).packageVersions.nodes;
  if (nodes.at(-1)?.address !== PACKAGE_V11 || nodes.at(-1).version !== 11) throw new Error(`unexpected package versions ${JSON.stringify(nodes)}`);
  for (const p of nodes.slice(0, -1).reverse()) {
    const o = await rpc('sui_getObject', [p.address, { showContent: false }]);
    if (o.data?.version !== String(p.version)) throw new Error(`${p.address}: JSON-RPC says version ${o.data?.version}`);
    const found = (await gql(`{ transactions(filter: { function: "${p.address}::asset_manager::transfer" }, last: 1) { nodes { digest } } }`)).transactions.nodes;
    if (found[0]) return { ...p, digest: found[0].digest };
  }
  throw new Error('no deposit to an earlier package version');
}

const previous = await previousDeposit();

const transactions = [];
for (const [digest, label] of REAL) transactions.push(await capture(digest, label));
transactions.push(await capture(previous.digest, `v${previous.version} deposit (an earlier package, ${previous.address}): not the reviewed package`));

process.stdout.write(
  `${JSON.stringify(
    {
      about: 'Real Sodax deposits on Sui mainnet: TransactionData (BCS, base64) as both providers gave it, no signature. Public chain data. Rebuilt by capture-sodax-sui-deposits.mjs.',
      providers: [JSON_RPC, GRAPHQL],
      capturedAt: new Date().toISOString(),
      packages: { v11: PACKAGE_V11, [`v${previous.version}`]: previous.address },
      transactions,
    },
    null,
    2,
  )}\n`,
);
