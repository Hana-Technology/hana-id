// sandbox-dev's manifest for the tests of the commands that share deploy:env's pre-flight (deploy:all, deploy:prepare,
// deploy:migrate, contract:*). Its `evm.mainnet.preview` (Base and Sonic, Sonic's one switch) is refused by that
// pre-flight while either chain's Permit2 pin awaits the Tech Lead's check (deploy-env.test.ts tests that refusal), so
// until both rows are off the list these tests run on the manifest without that block; after, on the real one.
import { PERMIT2_PINS_AWAITING_TECH_LEAD } from '@hana-id/core/evm-preview/permit2-pins';

/** The staff mainnet demo's chains sandbox-dev's block names. */
export const SWITCH_CHAINS: readonly number[] = Object.freeze([8453, 146]);

/** `text` as is once no chain of the block awaits, else without `evm.mainnet` (same formatting otherwise). */
export function manifestForSharedPreflight(text: string, awaiting: readonly number[] = PERMIT2_PINS_AWAITING_TECH_LEAD): string {
  if (!SWITCH_CHAINS.some((id) => awaiting.includes(id))) return text;
  const m = JSON.parse(text) as { evm?: Record<string, unknown> };
  if (!m.evm || !Object.hasOwn(m.evm, 'mainnet')) return text;
  const { mainnet: _held, ...evm } = m.evm;
  return `${JSON.stringify({ ...m, evm }, null, 2)}\n`;
}
