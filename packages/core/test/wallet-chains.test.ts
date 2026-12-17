// GET /v1/app's `walletChains` (api-types.ts): which chains the API takes in the export window's `exportChain` and in
// the wallet record. Read only through apiTakesNear, apiTakesSolana and apiTakesSui, which take nothing but a list naming
// the chain.
import { describe, expect, it } from 'vitest';
import { apiTakesNear, apiTakesSolana, apiTakesSui } from '../src/api-types.ts';

describe('walletChains', () => {
  it('names Solana only in a list that has it; an older API (no field) or anything else is no Solana', () => {
    expect(apiTakesSolana({ walletChains: ['stellar', 'evm', 'near', 'solana'] })).toBe(true);
    expect(apiTakesNear({ walletChains: ['stellar', 'evm', 'near', 'solana'] })).toBe(true);
    for (const walletChains of [undefined, null, ['stellar', 'evm', 'near'], 'solana', { solana: true }, ['Solana'], ['sol']]) {
      expect(apiTakesSolana({ walletChains })).toBe(false);
    }
    expect(apiTakesSolana(null)).toBe(false);
    expect(apiTakesSolana(undefined)).toBe(false);
  });

  it('names Sui only in a list that has it', () => {
    expect(apiTakesSui({ walletChains: ['stellar', 'evm', 'near', 'sui'] })).toBe(true);
    expect(apiTakesSui({ walletChains: ['stellar', 'evm', 'near', 'solana', 'sui'] })).toBe(true);
    expect(apiTakesSolana({ walletChains: ['stellar', 'evm', 'near', 'sui'] })).toBe(false);
    for (const walletChains of [undefined, null, ['stellar', 'evm', 'near', 'solana'], 'sui', { sui: true }, ['Sui'], ['SUI']]) {
      expect(apiTakesSui({ walletChains })).toBe(false);
    }
    expect(apiTakesSui(null)).toBe(false);
  });
});
