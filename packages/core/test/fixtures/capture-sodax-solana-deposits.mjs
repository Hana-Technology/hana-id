// Rebuilds sodax-solana-deposits.json (Solana Sodax deposits, piece M6b): real deposits to Sodax's asset manager on
// Solana mainnet, as the chain has them, each with the details (the hub calls) whose keccak256 the deposit signs, for
// the Solana deposit reader's tests (sodax-solana-deposit.test.ts). Read-only and run by hand: it reads public data,
// signs nothing, sends nothing, and sends no key or identifying header.
//
//   node packages/core/test/fixtures/capture-sodax-solana-deposits.mjs [<signature>[=<label>] ...] \
//     > packages/core/test/fixtures/sodax-solana-deposits.json
//
// Signatures given on the command line are recorded after the built-in set (the Tech Lead's own deposits, made in
// Sodax's app, go here). For each signature:
// - Solana providers are asked in turn (PublicNode, the Solana Foundation, then Tatum when one of the first two has no
//   such transaction: PublicNode keeps only recent history) until two have it, and both must give the same bytes, slot, time,
//   status, fee, balances, token balances and inner instructions; the transaction must be v0 or legacy with no lookup
//   table (the test then checks the Ed25519 signature over the message with the signer's own key, so the bytes can't
//   have been edited or invented by one provider);
// - when the asset manager's `transfer` carries a 32-byte hash, Sodax's relay API names the hub transaction on Sonic
//   (`get_transaction_packets`, relay id 1), two Sonic providers must give that transaction the same input, and the
//   one ABI `bytes` value in it whose keccak256 is the hash is kept as the details. The relay can't invent them: the
//   test checks keccak256(details) against the signed hash again.
// The script refuses (exits non-zero) on any disagreement. It backs off and retries on HTTP 429.
import { VersionedMessage, VersionedTransaction } from '@solana/web3.js';
import { keccak_256 } from '@noble/hashes/sha3';
import { base58 } from '@scure/base';

const SOLANA = ['https://solana-rpc.publicnode.com', 'https://api.mainnet-beta.solana.com', 'https://solana-mainnet.gateway.tatum.io'];
const SONIC = ['https://sonic-rpc.publicnode.com', 'https://sonic.drpc.org'];
const RELAY = 'https://api.sodax.com/v1/relay';
/** Sodax's asset manager on Solana mainnet (sodax-networks.ts). */
const ASSET_MANAGER = 'AnCCJjheynmGqPp6Vgat9DTirGKD4CtQzP8cwTYV8qKH';
const TRANSFER = 'a334c8e78c0345ba';

/** The built-in set: the M6 plan's seven real deposits, and two whose amount's leading byte is 0x80 or more. */
const BUILT_IN = [
  ['fFCGe4g5Zu7pcuqjLP3vQ5TBoHkVVdCdsjQtXo9dD1GUebx6ATS4UvRnaQt2Z731bKWx2UkRBUSSA9JTvXriD4n', 'SOL deposit, the SDK shape (5 SOL, no priority fee)'],
  ['7GemBG7aQnkkfJHksjK9StGTSaG9ZqJMkqBTpcSJWPpuBdDDFjSvp8a6BZGQmNZomFUz8oKCWeTQUoMcdwnHW2d', 'USDC deposit, the SDK shape (100.0085 USDC, no priority fee)'],
  ['2GJgJEHJftHo6wtSMf3wgywCDA9rxX5Pqew6XDtEQBARYJTUdGvtDiarQf9CF2uisgsK82YFYWq2t6usUAeCogHf', 'SOL deposit with a priority fee (50,000 micro-lamports a unit)'],
  ['3hEdZ5CbeMeoqBBEvELRvMTnYsG82VmBCobtkXMjQdDADzZYVzmrX4NkMg539KeMvcqkCVMC6S9JiNXKkXnfCVg6', 'USDC deposit with a priority fee and two instructions a wallet added (Lighthouse)'],
  ['4km3KgyBLZeHHVRt1Qdo6SSzh8dHpzmsRrAFjkP6mFhjqduskNgUoyUZ9hQ74bFcoQJJmyNgY5Mmyz4F6FxBYg4E', 'SOL deposit with no hash, to a hub wallet that is not the signer’s (not the SDK)'],
  ['5ez9kNLYWo1nitawjPR99dGxC4zGTm8tYCCREQcBx87yAps31VSQyM2BszVrNDS94SFAg9L2yK5VXbU5R4DLJAfB', 'USDT deposit (a token the listing does not have)'],
  ['3f848qULrZk1rfA7pG23fCtvWxyqv74DmRZ2kHiTrC8EaQo3WX8yGYJtreCGhKoo1hSUP89ey8tKgAjpAiw6Mbnd', 'a 9-decimal token deposit (a token the listing does not have)'],
  ['5RbgT5MjitpejdZGCCHQcj7P7qZCYjjnLHBKbP2VVh1gbNPJsWcV1rCAQcYTmeUNE4x8bax1XZrUgWzZRGsemd8m', 'SOL deposit whose amount’s leading byte is 0x80 or more (3 SOL, 0xb2d05e00)'],
  ['iAjeSBhb3w9gjCGgGpqaGHqFgKQijsmimyXVr35LwMLtxKidjLvXT6rvnGXGznd16RdTYEgdgwfRByPPZCmwqUP', 'USDC deposit whose amount’s leading byte is 0x80 or more (11.941229 USDC, 0xb6372d)'],
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** POSTs JSON (30 s at most each), retrying a 429, a timeout or a network error up to eight times with a growing wait. */
async function post(url, body) {
  for (let attempt = 0; ; attempt++) {
    let r;
    try {
      r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
    } catch (e) {
      if (attempt >= 7) throw e;
      await sleep(2000 * 2 ** Math.min(attempt, 5));
      continue;
    }
    if (r.status === 429 && attempt < 7) {
      await sleep(2000 * 2 ** Math.min(attempt, 5));
      continue;
    }
    if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
    return r.json();
  }
}
async function rpc(url, method, params) {
  const j = await post(url, { jsonrpc: '2.0', id: 1, method, params });
  if (j.error) throw new Error(`${url} ${method}: ${JSON.stringify(j.error)}`);
  return j.result;
}
const hex = (b) => Buffer.from(b).toString('hex');
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** One provider's answer, reduced to what is recorded (every key named in full). */
async function solanaRead(url, signature) {
  const t = await rpc(url, 'getTransaction', [signature, { encoding: 'base64', maxSupportedTransactionVersion: 0, commitment: 'finalized' }]);
  if (!t) return null;
  const wire = Buffer.from(t.transaction[0], 'base64');
  const tx = VersionedTransaction.deserialize(wire);
  if (tx.message.addressTableLookups?.length) throw new Error(`${signature}: an address lookup table (not recorded)`);
  if (base58.encode(tx.signatures[0]) !== signature) throw new Error(`${signature}: the first signature isn't the one asked for`);
  const keys = tx.message.staticAccountKeys.map((k) => k.toBase58());
  const m = t.meta;
  const inner = (m.innerInstructions ?? []).map((set) => ({
    index: set.index,
    instructions: set.instructions.map((ix) => ({ program: keys[ix.programIdIndex], accounts: ix.accounts.map((a) => keys[a]), data: hex(base58.decode(ix.data)), stackHeight: ix.stackHeight ?? null })),
  }));
  const tokens = (list) => (list ?? []).map((b) => ({ account: keys[b.accountIndex], mint: b.mint, owner: b.owner ?? null, programId: b.programId ?? null, amount: b.uiTokenAmount.amount, decimals: b.uiTokenAmount.decimals }));
  return {
    transaction: wire.toString('base64'),
    slot: t.slot,
    time: t.blockTime === null ? null : new Date(t.blockTime * 1000).toISOString(),
    status: m.err === null ? 'success' : 'failed',
    fee: m.fee,
    balances: keys.map((account, i) => ({ account, pre: m.preBalances[i], post: m.postBalances[i] })),
    tokenBalances: { pre: tokens(m.preTokenBalances), post: tokens(m.postTokenBalances) },
    innerInstructions: inner,
    tx,
    keys,
  };
}

/** The asset manager's `transfer` in the message: its index, amount, `to` and hash (null when the hash isn't 32 bytes). */
function transferOf(tx, keys) {
  const found = tx.message.compiledInstructions.map((ix, index) => ({ ix, index })).filter(({ ix }) => keys[ix.programIdIndex] === ASSET_MANAGER);
  if (found.length !== 1) throw new Error(`not one asset manager instruction (${found.length})`);
  const { ix, index } = found[0];
  const d = Buffer.from(ix.data);
  if (hex(d.subarray(0, 8)) !== TRANSFER) throw new Error('not the asset manager’s transfer');
  const amount = d.readBigUInt64LE(8);
  const toLen = d.readUInt32LE(16);
  const to = d.subarray(20, 20 + toLen);
  const hashAt = 20 + toLen;
  const hashLen = d.readUInt32LE(hashAt);
  const hash = hashLen === 32 && d.length === hashAt + 4 + 32 ? d.subarray(hashAt + 4) : null;
  return { index, amount, to: hex(to), hash: hash === null ? null : hex(hash) };
}

/** The relay's packet for the deposit (exactly one), and the hub transaction's input as both Sonic providers give it. */
async function hubOf(signature, hash) {
  const j = await post(RELAY, { action: 'get_transaction_packets', params: { chain_id: '1', tx_hash: signature } });
  const packets = (j?.data ?? []).filter((p) => p.src_tx_hash === signature && p.src_chain_id === 1);
  if (!j?.success || packets.length !== 1) throw new Error(`${signature}: the relay has ${packets.length} packets`);
  const p = packets[0];
  if (p.dst_chain_id !== 146 || typeof p.dst_tx_hash !== 'string') throw new Error(`${signature}: the packet isn't delivered to the hub`);
  const inputs = [];
  for (const url of SONIC) {
    const t = await rpc(url, 'eth_getTransactionByHash', [p.dst_tx_hash]);
    if (!t || (await rpc(url, 'eth_chainId', [])) !== '0x92') throw new Error(`${url}: no hub transaction ${p.dst_tx_hash} on chain 146`);
    inputs.push({ input: t.input, block: Number.parseInt(t.blockNumber, 16) });
  }
  if (!same(inputs[0], inputs[1])) throw new Error(`${signature}: the Sonic providers' hub transactions differ`);
  const input = Buffer.from(inputs[0].input.slice(2), 'hex');
  // Every ABI `bytes` in the input is a length word, then the bytes. Nested calls (a Multicall3 call, the hub's
  // message) start their own words after their own selectors, so every byte offset is tried.
  const hits = new Set();
  for (let at = 0; at + 32 <= input.length; at++) {
    const len = Number(input.readBigUInt64BE(at + 24));
    if (input.subarray(at, at + 24).some((b) => b !== 0) || len === 0 || at + 32 + len > input.length) continue;
    const value = input.subarray(at + 32, at + 32 + len);
    if (hex(keccak_256(value)) === hash) hits.add(hex(value));
  }
  if (hits.size !== 1) throw new Error(`${signature}: ${hits.size} values in the hub input hash to the signed hash`);
  return { details: [...hits][0], hub: { connSn: p.conn_sn, status: p.status, txHash: p.dst_tx_hash, block: inputs[0].block, message: p.payload } };
}

async function capture(signature, label) {
  process.stderr.write(`${signature.slice(0, 12)}…\n`);
  const answers = [];
  for (const url of SOLANA) {
    if (answers.length === 2) break;
    const r = await solanaRead(url, signature);
    if (r) answers.push({ url, ...r });
  }
  if (answers.length < 2) throw new Error(`${signature}: only ${answers.length} provider(s) have it`);
  const [a] = answers;
  for (const b of answers.slice(1)) {
    for (const k of ['transaction', 'slot', 'time', 'status', 'fee', 'balances', 'tokenBalances', 'innerInstructions']) {
      if (!same(a[k], b[k])) throw new Error(`${signature}: the providers' ${k} differ (${a.url}, ${b.url})`);
    }
  }
  // The wire message as VersionedMessage reads it again: a second parse of the same bytes.
  if (hex(VersionedMessage.deserialize(a.tx.message.serialize()).serialize()) !== hex(a.tx.message.serialize())) throw new Error(`${signature}: the message doesn't round-trip`);
  const t = transferOf(a.tx, a.keys);
  const hub = t.hash === null ? null : await hubOf(signature, t.hash);
  return {
    signature,
    label,
    providers: answers.map((x) => x.url),
    slot: a.slot,
    time: a.time,
    status: a.status,
    fee: a.fee,
    amount: t.amount.toString(),
    transaction: a.transaction,
    balances: a.balances,
    tokenBalances: a.tokenBalances,
    innerInstructions: a.innerInstructions,
    ...(hub ? { details: hub.details, hub: hub.hub } : { details: null }),
  };
}

const extra = process.argv.slice(2).map((arg) => {
  const [signature, ...rest] = arg.split('=');
  if (!/^[1-9A-HJ-NP-Za-km-z]{64,88}$/u.test(signature)) throw new Error(`not a signature: ${arg}`);
  return [signature, rest.length ? rest.join('=') : 'a deposit made in Sodax’s app'];
});
const transactions = [];
for (const [signature, label] of [...BUILT_IN, ...extra]) transactions.push(await capture(signature, label));

process.stdout.write(
  `${JSON.stringify(
    {
      about: 'Real Sodax deposits on Solana mainnet: the wire transaction (base64) and its record as two providers gave it, and the details (the hub calls) read back from the hub transaction Sodax’s relay names, on two Sonic providers. Public chain data. Rebuilt by capture-sodax-solana-deposits.mjs.',
      providers: { solana: SOLANA, sonic: SONIC, relay: RELAY },
      capturedAt: new Date().toISOString(),
      transactions,
    },
    null,
    2,
  )}\n`,
);
