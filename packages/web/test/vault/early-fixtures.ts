// D982 piece 4a: the fixtures the early check's tests share: a chain world served by two fake providers, and lookup answers.
import { expect } from 'vitest';
import { deriveWalletAddresses, identityKeyHex } from '@hana-id/core';
import { FINGERPRINT_CHAINS, type FingerprintChain, walletFingerprint } from '@hana-id/core/wallet-fingerprint';
import type { ViewRead } from '../../src/path-check.ts';
import type { EarlyLookupAnswer } from '../../src/vault/early-wire.ts';

export const SCOPE = 'scope-early';
export const SIGNER = 'signer.test';
export const ME = { provider: 'google', sub: 'g-1' };
export const ROOT = { provider: 'email', sub: 'e-1' };
export const pathOf = (r: { provider: string; sub: string }) => `${SCOPE}#${r.provider}#${r.sub}#0`;
export const keyOf = (r: { provider: string; sub: string }) => identityKeyHex(SCOPE, r.provider, r.sub);
export const ADDR = deriveWalletAddresses(new Uint8Array(32).fill(7));
export const OTHER = deriveWalletAddresses(new Uint8Array(32).fill(9));
export const saltOf = (chain: FingerprintChain) => new Uint8Array(32).fill(FINGERPRINT_CHAINS.indexOf(chain) + 1);
export const hexOf = (b: Uint8Array) => Buffer.from(b).toString('hex');

/** The chain as the fake providers serve it. */
export class World {
  views = new Map<string, Record<string, unknown>>();
  prints = new Map<string, { generation: number; entries: { chain: string; entry: number[] }[] }>();
  constructor() {
    this.own(ME, true);
  }
  own(r: { provider: string; sub: string }, opened: boolean): void {
    this.views.set(keyOf(r), { key: keyOf(r), status: 'own', opened, root: null, account_epoch: 0 });
  }
  member(r: { provider: string; sub: string }, root: { provider: string; sub: string }, status: 'member' | 'pending' = 'member'): void {
    this.views.set(keyOf(r), { key: keyOf(r), status, opened: false, root, effective_at_ms: 1_000, account_epoch: 1 });
    this.own(root, true);
  }
  record(path: string, addresses: Partial<Record<FingerprintChain, string>> = ADDR, generation = 1): void {
    this.prints.set(path, {
      generation,
      entries: FINGERPRINT_CHAINS.filter((c) => addresses[c]).map((chain) => ({ chain, entry: Array.from(walletFingerprint({ signer: SIGNER, path, generation, derivationVersion: 1, chain, address: addresses[chain]!, salt: saltOf(chain) })) })),
    });
  }
}

/** One fake provider: what it was asked, a way to lie, to fail or to hang. */
export interface FakeProvider {
  calls: string[];
  lie: null | ((method: string, args: Record<string, unknown>) => unknown);
  down: boolean;
  hang: boolean;
  read: ViewRead;
}

/** One provider over `world`. */
export function provider(world: World): FakeProvider {
  const calls: string[] = [];
  const p: FakeProvider = {
    calls,
    lie: null,
    down: false,
    hang: false,
    read: (async (method, args) => {
      const a = args as Record<string, unknown>;
      calls.push(`${method}:${(a.path as string | undefined) ?? `${a.provider as string}|${a.sub as string}`}`);
      if (p.down) throw new Error('unreachable');
      if (p.hang) return new Promise(() => undefined);
      const lied: unknown = p.lie?.(method, a);
      if (lied !== undefined) return lied;
      if (method === 'get_identity') return world.views.get(keyOf(a as { provider: string; sub: string })) ?? { key: keyOf(a as { provider: string; sub: string }), status: 'own', opened: false, account_epoch: 0 };
      if (method === 'get_wallet_fingerprints') {
        expect(a.derivation_version).toBe(1);
        return world.prints.get(a.path as string) ?? { generation: 1, entries: [] };
      }
      throw new Error(`unexpected ${method}`);
    }) as ViewRead,
  };
  return p;
}

export function lookupAnswer(path: string, o: { state?: 'on_chain' | 'confirmed'; addresses?: Partial<Record<FingerprintChain, string>>; generation?: number; memberPinRule?: boolean } = {}): Extract<EarlyLookupAnswer, { known: true }> {
  const a = o.addresses ?? ADDR;
  return {
    known: true,
    path,
    generation: o.generation ?? 1,
    memberPinRule: o.memberPinRule ?? false,
    entries: FINGERPRINT_CHAINS.filter((c) => a[c]).map((chain) => ({ chain, address: a[chain]!, salt: saltOf(chain), state: o.state ?? 'confirmed' })),
  };
}

/** A lookup answer as the API sends it (salts in hex). */
export function wireOf(a: EarlyLookupAnswer): Record<string, unknown> {
  return a.known ? { known: true, path: a.path, generation: a.generation, memberPinRule: a.memberPinRule, entries: a.entries.map((e) => ({ chain: e.chain, address: e.address, salt: hexOf(e.salt), state: e.state })) } : { known: false };
}
