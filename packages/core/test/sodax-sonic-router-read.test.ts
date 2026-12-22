// The reading of Sodax's wallet router on Sonic mainnet and the wallets it makes (test/fixtures/
// sodax-sonic-router-read.json: two providers at one block, the published source compiled again, calls on a local fork).
// Data only: nothing here signs, and no address of Journear's is derived. The tests hold the recorded reading whole
// (each function accounted for, each simulated call with its outcome), the offline derivation equal to the router's
// answers for the simulated senders, and the reading's one conclusion: only a user's own `route` and the owner Safe
// make a wallet run chosen calls.
import { describe, expect, it } from 'vitest';
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex } from '@noble/hashes/utils';
import { SODAX_SONIC, SODAX_SONIC_ROUTER_READING, sodaxSonicRouterWallet } from '../src/sodax-sonic.ts';
import READ from './fixtures/sodax-sonic-router-read.json' with { type: 'json' };

const ADDRESS = /^0x[0-9a-f]{40}$/u;
const HASH = /^0x[0-9a-f]{64}$/u;
const selector = (signature: string) => `0x${bytesToHex(keccak_256(new TextEncoder().encode(signature))).slice(0, 8)}`;
const runs = READ.simulations.runs;
const run = (id: string) => {
  const r = runs.find((x) => x.id === id);
  if (!r) throw new Error(`no run ${id}`);
  return r;
};

describe('the recorded reading', () => {
  it('was taken on Sonic mainnet at one block from two providers', () => {
    expect(READ.chainId).toBe(146);
    expect(READ.providers.map((p) => p.operator)).toEqual(['Sonic Labs', 'Allnodes (PublicNode)']);
    // The block every value was read at, and what was read there, as literals: an edit of the fixture shows here.
    expect(READ.block).toBe(84_401_945);
    expect(READ.blockHash).toBe('0x16225c0c6e0a9616460778bf5e359cfc7c680d50c83bcf3e9afdc0eb1da7dd97');
    expect(READ.router.proxyBytes).toBe(163);
    expect(READ.router.implementationBytes).toBe(7595);
    expect(READ.wallet.implementationBytes).toBe(1304);
    expect(READ.wallet.implementationCodeHash).toBe('0xadefa2f090b587abfc8d4454a2cb35eb2eef3249cf2bc5a943b29a96249e94b2');
    expect(READ.wallet.proxy).toMatchObject({ bytes: 379, codeHash: '0x71e3535002b4f25a07ffbf3e51b200ffca9de8a104b6cfbf486913671f44584c' });
    expect(READ.ownerSafe).toMatchObject({ threshold: 3, nonce: 449 });
    expect(READ.ownerSafe.owners).toHaveLength(4);
  });

  it('is of the router the wallet derivation was read from', () => {
    expect(READ.router.proxy).toBe(SODAX_SONIC.walletRouter.toLowerCase());
    expect(READ.router).toMatchObject({ proxy: SODAX_SONIC_ROUTER_READING.proxy, implementation: SODAX_SONIC_ROUTER_READING.implementation, implementationCodeHash: SODAX_SONIC_ROUTER_READING.implementationCodeHash });
    expect(READ.wallet.proxy.beacon).toBe(READ.router.proxy);
    expect(READ.wallet.implementation).toBe(READ.router.walletImplementation);
    for (const v of [READ.router.owner, READ.router.pendingOwner, READ.wallet.implementation]) expect(v).toMatch(ADDRESS);
    for (const v of [READ.router.proxyCodeHash, READ.router.implementationCodeHash, READ.wallet.implementationCodeHash, READ.wallet.proxy.codeHash, READ.router.pendingOwnerSlot]) expect(v).toMatch(HASH);
  });

  it('accounts for every function: each selector is its signature’s, none twice', () => {
    for (const list of [READ.router.functions, READ.wallet.functions, READ.wallet.proxy.functions]) {
      for (const f of list) expect(selector(f.signature), f.signature).toBe(f.selector);
      expect(new Set(list.map((f) => f.selector)).size).toBe(list.length);
    }
    // The dispatch tables read from the deployed code: twenty selectors on the router, three in the wallet code, and
    // the one the wallet's proxy answers itself before it delegates (`beacon()`, a view).
    expect(READ.router.functions).toHaveLength(20);
    expect(READ.wallet.functions).toHaveLength(3);
    expect(READ.wallet.proxy.functions).toEqual([expect.objectContaining({ selector: '0x59659e90', signature: 'beacon()', caller: 'anyone' })]);
  });

  it('the wallet’s code has no way to be replaced from inside and keeps no storage', () => {
    expect(READ.wallet.upgradeOpcodes).toEqual([]);
    expect(READ.wallet.storageWrites).toBe(0);
  });
});

describe('who can make a wallet run calls', () => {
  it('on the wallet: only the router; the one function open to anyone is the fixed fee-registry call', () => {
    const open = READ.wallet.functions.filter((f) => f.caller === 'anyone').map((f) => f.signature);
    expect(open).toEqual(['factory()', 'registerMe()']);
    expect(READ.wallet.functions.find((f) => f.signature.startsWith('executeCalls('))?.caller).toBe('the router');
  });

  it('on the router: `route` for the caller’s own wallet, and the owner’s functions; nothing else changes state for a stranger', () => {
    const by = (caller: string) => READ.router.functions.filter((f) => f.caller === caller).map((f) => f.signature.replace(/\(.*$/u, ''));
    expect(by('anyone not blocked')).toEqual(['route']);
    expect(by('owner')).toEqual(['setBlocked', 'updateWalletImplementation', 'sweepTokens', 'repayAndWithdraw', 'upgradeToAndCall', 'transferOwnership', 'renounceOwnership']);
    expect(by('the router itself')).toEqual(['deploy']);
    expect(by('the pending owner')).toEqual(['acceptOwnership']);
    expect(by('no one (done)')).toEqual(['initialize']);
    // What is left for anyone: views, and the router's own fee-registry call.
    expect(by('anyone')).toEqual(['getDeployedAddress', 'implementation', 'blocked', 'getImplementation', 'owner', 'pendingOwner', 'proxiableUUID', 'UPGRADE_INTERFACE_VERSION', 'registerMe']);
  });

  it('simulated: every call by a stranger that would drive a wallet or the router failed', () => {
    expect(new Set(runs.map((r) => r.id)).size).toBe(runs.length);
    const strangers = runs.filter((r) => r.from === 'X' || r.id === 'other-users-wallet' || r.id === 'user-wallet-direct' || r.id === 'safe-wallet-direct');
    const succeeded = strangers.filter((r) => r.ok).map((r) => r.id);
    // A payment in, the fixed fee-registry call, and initialising the bare implementation (its own storage only).
    expect(succeeded).toEqual(['stranger-payment', 'stranger-register', 'stranger-initialize-implementation']);
    for (const id of ['stranger-wallet', 'user-wallet-direct', 'safe-wallet-direct', 'stranger-wallet-code']) expect(run(id).revert, id).toBe('Only the factory contract can execute calls');
    for (const id of ['stranger-set-blocked', 'stranger-sweep', 'stranger-repay-withdraw', 'stranger-transfer-ownership', 'stranger-upgrade', 'stranger-update-wallet-code', 'stranger-accept-ownership']) expect(run(id), id).toMatchObject({ ok: false, revert: 'OwnableUnauthorizedAccount(X)' });
    expect(run('stranger-deploy')).toMatchObject({ ok: false, revert: 'Can only be called by self' });
  });

  it('simulated: `route` ran each sender’s calls from that sender’s own wallet, derived offline', () => {
    const { A, B } = READ.simulations.senders;
    expect(run('route-a')).toMatchObject({ ok: true, helperSaw: sodaxSonicRouterWallet(A).toLowerCase() });
    expect(run('route-b')).toMatchObject({ ok: true, helperSaw: sodaxSonicRouterWallet(B).toLowerCase() });
    expect(run('route-a-again').helperSaw).toBe(run('route-a').helperSaw);
    expect(run('route-a').helperSaw).not.toBe(run('route-b').helperSaw);
  });

  it.each(Object.entries(READ.derivation.answers))('the wallet of %s derived offline equals the router’s answer', (user, answer) => {
    expect(sodaxSonicRouterWallet(user).toLowerCase()).toBe(answer);
  });

  it('simulated: a failed call undid the calls before it', () => {
    // B's route stored B's wallet in the helper, then failed: the helper still held what A's route left.
    expect(run('atomic')).toMatchObject({ ok: false, revert: 'External call failed', helperSaw: run('route-a').helperSaw });
  });

  it('simulated: the owner Safe can bar a user, move a wallet’s tokens, and change every wallet’s code, those already made included', () => {
    for (const id of ['safe-set-blocked', 'safe-sweep', 'safe-repay-withdraw', 'safe-transfer-ownership', 'safe-wallet-code']) expect(run(id), id).toMatchObject({ from: 'safe', ok: true });
    expect(READ.simulations.senders.safe).toBe(READ.router.owner);
  });
});
