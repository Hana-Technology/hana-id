// Sui phase 1, the address balance: a plain send whose fee (and send) comes from the user's SUI address balance, as
// @mysten/sui's own resolver builds it (`tx.build({ client })` puts a coin reservation first in the gas payment when the
// address has a balance). Checked against @mysten/sui 3.1.2 (a dev dependency only): the reservation id our code derives
// is the library's, its own builder's bytes are accepted, signed and verified, and every other reservation is refused.
import { bcs } from '@mysten/sui/bcs';
import { Transaction } from '@mysten/sui/transactions';
import { deriveDynamicFieldID } from '@mysten/sui/utils';
import { verifyTransactionSignature } from '@mysten/sui/verify';
import { describe, expect, it } from 'vitest';
import { DecodeError } from '../src/decode/errors.ts';
import { SUI_REFUSALS, SUI_TESTNET_CHAIN_IDENTIFIER, decodeSuiTransactionData, signSuiTransfer, suiCoinReservation, suiCoinReservationId, suiPlainSend } from '../src/sui/index.ts';
import { BUDGET, GAS_COIN, GAS_COIN_2, OTHER_ADDRESS, PLAIN, RECIPIENT, USER_ADDRESS, USER_SEED, plainData, sendShape, serialize } from './sui-fixtures.ts';

// @mysten/sui doesn't export its reservation helper; the test reads it from the installed package's own file.
const { createCoinReservationRef } = (await import(new URL('../node_modules/@mysten/sui/dist/utils/coin-reservation.mjs', import.meta.url).href)) as {
  createCoinReservationRef: (reserved: bigint, owner: string, chainIdentifier: string, epoch: string | number) => { objectId: string; version: string; digest: string };
};

const MAINNET = '4btiuiMPvEENsttpZC7CZ53DruC3MAgfznDbASZ7DR6S';
const rule = (bytes: Uint8Array, me = USER_ADDRESS) => suiPlainSend(decodeSuiTransactionData(bytes), me, 'testnet');
const reason = (bytes: Uint8Array): string => {
  const r = rule(bytes);
  return r.ok ? 'ok' : r.reason;
};

/** A Sui client as far as @mysten/sui's resolver asks one (no network): a balance, coins, the chain and the epoch. */
function client(o: { addressBalance: bigint; coins: { objectId: string; version: string; digest: string }[]; chain?: string }) {
  return {
    core: {
      resolveTransactionPlugin: () => null,
      getCurrentSystemState: async () => ({ systemState: { referenceGasPrice: '1000', epoch: '742' } }),
      getBalance: async () => ({ balance: { coinType: '0x2::sui::SUI', balance: String(o.addressBalance), coinBalance: '0', addressBalance: String(o.addressBalance) } }),
      listCoins: async () => ({ objects: o.coins.map((c) => ({ ...c, balance: '1000000000', type: '0x2::coin::Coin<0x2::sui::SUI>' })), hasNextPage: false, cursor: null }),
      getChainIdentifier: async () => ({ chainIdentifier: o.chain ?? SUI_TESTNET_CHAIN_IDENTIFIER }),
      getObjects: async () => ({ objects: [] }),
    },
  };
}

/** A plain send built by @mysten/sui's resolver: gas price, payment (and the reservation) all from the client. */
async function resolved(o: Parameters<typeof client>[0]): Promise<Uint8Array> {
  const tx = new Transaction();
  tx.setSender(USER_ADDRESS);
  tx.setGasBudget(BUDGET);
  sendShape()(tx);
  return tx.build({ client: client(o) as never });
}

describe('the coin reservation id', () => {
  it('is @mysten/sui’s for any owner, on testnet and on mainnet', () => {
    for (const owner of [USER_ADDRESS, OTHER_ADDRESS, RECIPIENT, `0x${'00'.repeat(31)}01`]) {
      for (const chain of [SUI_TESTNET_CHAIN_IDENTIFIER, MAINNET]) {
        expect(suiCoinReservationId(owner, chain), `${owner} ${chain}`).toBe(createCoinReservationRef(1n, owner, chain, 1).objectId);
      }
    }
    // The unmasked field id is the SUI balance accumulator's dynamic field (the type tag our code writes by hand).
    const field = deriveDynamicFieldID('0xacc', '0x2::accumulator::Key<0x2::balance::Balance<0x2::sui::SUI>>', bcs.Address.serialize(USER_ADDRESS).toBytes());
    const chain = bs58(SUI_TESTNET_CHAIN_IDENTIFIER);
    const unmasked = suiCoinReservationId(USER_ADDRESS, SUI_TESTNET_CHAIN_IDENTIFIER).slice(2).match(/../gu)!.map((h, i) => (parseInt(h, 16) ^ chain[i]!).toString(16).padStart(2, '0')).join('');
    expect(`0x${unmasked}`).toBe(field);
    expect(() => suiCoinReservationId('0x12', SUI_TESTNET_CHAIN_IDENTIFIER)).toThrow(/Malformed/u);
  });

  it('a reservation’s amount and epoch read back as @mysten/sui wrote them; a coin is none', () => {
    const ref = createCoinReservationRef(123_456_789_000n, USER_ADDRESS, SUI_TESTNET_CHAIN_IDENTIFIER, 4_000_000_000);
    expect(suiCoinReservation({ ...ref, version: 0n })).toEqual({ amount: 123_456_789_000n, epoch: 4_000_000_000 });
    expect(suiCoinReservation({ ...GAS_COIN, version: 5n })).toBeNull();
  });
});

describe('a plain send paid from the address balance', () => {
  it('as tx.build makes it with a balance and coins: the reservation first, then the coins; accepted, signed and verified', async () => {
    const bytes = await resolved({ addressBalance: 2_000_000_000n, coins: [GAS_COIN, GAS_COIN_2] });
    const tx = decodeSuiTransactionData(bytes);
    expect(tx.gas.payment).toHaveLength(3);
    expect(tx.gas.payment[0]!.objectId).toBe(suiCoinReservationId(USER_ADDRESS, SUI_TESTNET_CHAIN_IDENTIFIER));
    const r = rule(bytes);
    expect(r).toMatchObject({ ok: true, send: { mist: 1_500_000_000n, to: RECIPIENT, gasBudget: BigInt(BUDGET), reservation: { amount: 2_000_000_000n, epoch: 742 } } });
    // Only the coins are left to look up on testnet.
    expect(r.ok && r.send.gasCoins.map((c) => c.objectId)).toEqual([GAS_COIN.objectId, GAS_COIN_2.objectId]);
    const signed = signSuiTransfer(USER_SEED, bytes, 'testnet');
    const pk = await verifyTransactionSignature(bytes, signed.signature, { offline: true, address: USER_ADDRESS });
    expect(pk.toSuiAddress()).toBe(USER_ADDRESS);
  });

  it('with the balance alone (no coin): the reservation is the whole payment; accepted, nothing to look up', async () => {
    const bytes = await resolved({ addressBalance: 3_000_000_000n, coins: [] });
    const r = rule(bytes);
    expect(r).toMatchObject({ ok: true, send: { gasCoins: [], reservation: { amount: 3_000_000_000n } } });
    expect(signSuiTransfer(USER_SEED, bytes, 'testnet').digest).toMatch(/^[1-9A-HJ-NP-Za-km-z]{43,44}$/u);
  });

  it('without a balance, tx.build pays from coins only, as before', async () => {
    expect(rule(await resolved({ addressBalance: 0n, coins: [GAS_COIN] }))).toMatchObject({ ok: true, send: { reservation: null, gasCoins: [{ objectId: GAS_COIN.objectId }] } });
  });

  it('refuses a mainnet reservation, another address’s, an empty one, two, and no payment at all', async () => {
    // Built against a mainnet client: the reservation is masked by mainnet's chain identifier.
    expect(reason(await resolved({ addressBalance: 1_000_000_000n, coins: [GAS_COIN], chain: MAINNET }))).toBe('sui_other_network');
    // Another address's balance (sender and gas owner still the user).
    expect(reason(await PLAIN({ payment: [createCoinReservationRef(5n, OTHER_ADDRESS, SUI_TESTNET_CHAIN_IDENTIFIER, 1), GAS_COIN] }))).toBe('sui_other_inputs');
    // The user's own balance of another coin (USDC's accumulator field, masked for testnet as Sui does): not SUI.
    const usdcField = deriveDynamicFieldID('0xacc', `0x2::accumulator::Key<0x2::balance::Balance<0x${'a1'.repeat(32)}::usdc::USDC>>`, bcs.Address.serialize(USER_ADDRESS).toBytes());
    const tn = bs58(SUI_TESTNET_CHAIN_IDENTIFIER);
    const usdcId = `0x${usdcField.slice(2).match(/../gu)!.map((h, i) => (parseInt(h, 16) ^ tn[i]!).toString(16).padStart(2, '0')).join('')}`;
    const usdc = { ...createCoinReservationRef(5n, USER_ADDRESS, SUI_TESTNET_CHAIN_IDENTIFIER, 1), objectId: usdcId };
    expect(usdcId).not.toBe(suiCoinReservationId(USER_ADDRESS, SUI_TESTNET_CHAIN_IDENTIFIER));
    expect(reason(await PLAIN({ payment: [usdc, GAS_COIN] }))).toBe('sui_other_inputs');
    // The user's id with a digest that reserves nothing.
    expect(reason(await PLAIN({ payment: [createCoinReservationRef(0n, USER_ADDRESS, SUI_TESTNET_CHAIN_IDENTIFIER, 1)] }))).toBe('sui_no_gas_payment');
    // Two reservations of the user's balance carry the same id: the decoder refuses an entry listed twice.
    const d = plainData();
    const twice = serialize({ V1: { ...d.V1, gasData: { ...d.V1.gasData, payment: [createCoinReservationRef(5n, USER_ADDRESS, SUI_TESTNET_CHAIN_IDENTIFIER, 1), createCoinReservationRef(6n, USER_ADDRESS, SUI_TESTNET_CHAIN_IDENTIFIER, 1)] } } });
    expect(() => decodeSuiTransactionData(twice)).toThrow(DecodeError);
    expect(SUI_REFUSALS.sui_no_gas_payment).toBe('This Sui transaction names nothing to pay its fee from');
    // The signer refuses what the rule refuses.
    const other = await PLAIN({ payment: [createCoinReservationRef(5n, OTHER_ADDRESS, SUI_TESTNET_CHAIN_IDENTIFIER, 1)] });
    expect(() => signSuiTransfer(USER_SEED, other, 'testnet')).toThrow(SUI_REFUSALS.sui_other_inputs);
  });
});

function bs58(s: string): number[] {
  const A = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  let n = 0n;
  for (const c of s) n = n * 58n + BigInt(A.indexOf(c));
  const out: number[] = [];
  while (n > 0n) {
    out.unshift(Number(n & 0xffn));
    n >>= 8n;
  }
  return out;
}
