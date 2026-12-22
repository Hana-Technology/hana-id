// The full Sodax reading, as a caller that binds the receiver to the user's own wallets has it (the reviewed program
// calls, the vault's own-address check), in the shape of a mainnet demo assessment. The demo itself trusts the Sodax
// SDK and holds a call only to the amount it takes (mainnet-demo-simple.test.ts); these suites keep holding the readers
// to every check they make, on the demo's own requests.
import { type DemoAssessment, type DemoBridge, type DemoDecoded, MAINNET_DEMO, type MainnetDemoConfig, assessMainnetDemo, assessMainnetDemoDecoded, fixedMainnetDemoPrices } from '../src/mainnet-demo.ts';
import { decodeApprovalRequest } from '../src/decode/index.ts';
import { type SodaxReceivers, type SodaxSwap, type SodaxUnread, readSodaxEvmDeposit, readSodaxStellarDeposit } from '../src/sodax-deposit.ts';
import { readSodaxSonicBridge } from '../src/sodax-sonic-bridge.ts';
import { readSodaxSonicIntent } from '../src/sodax-sonic-intent.ts';

const REASON = { unknown_call: 'mainnet_demo_unknown_call', wrong_destination: 'mainnet_demo_wrong_destination', unlisted_asset: 'mainnet_demo_unpriced', malformed: 'mainnet_demo_unknown_call' } as const;
const words = (r: SodaxUnread): string =>
  r.reason === 'unknown_call'
    ? `Journear can’t tell how much this moves (${r.why}), so the mainnet demo won’t sign it`
    : r.reason === 'wrong_destination'
      ? `This sends funds somewhere other than your own wallet (${r.why}), so the mainnet demo won’t sign it`
      : r.reason === 'unlisted_asset'
        ? `Journear has no price for ${r.why}, so the mainnet demo won’t sign it`
        : 'Journear can’t tell how much this moves, so the mainnet demo won’t sign it';

type Read = { kind: string; swap?: SodaxSwap; bridge?: DemoBridge } | SodaxUnread;

function read(decoded: DemoDecoded, signer: string, nowMs: number, receivers: SodaxReceivers | undefined, listing: MainnetDemoConfig): Read {
  if (decoded.kind === 'evm_tx') {
    const o = { listing, receivers, nowMs };
    const readings: Read[] = [readSodaxSonicIntent(decoded.tx, signer, o), readSodaxSonicBridge(decoded.tx, signer, receivers ? { listing, receivers } : { listing }), readSodaxEvmDeposit(decoded.tx, decoded.chainId, signer, o)];
    return readings.find((r) => r.kind !== 'not_sodax') as Read;
  }
  if (decoded.kind !== 'stellar_tx') throw new Error('not a Sodax call');
  const tx = decoded.envelope.tx;
  return readSodaxStellarDeposit(tx, decoded.networkPassphrase, tx.operations.findIndex((op) => op.type === 'invokeHostFunction'), signer, { listing, receivers, nowMs });
}

function withReading(a: DemoAssessment, reading: () => Read): DemoAssessment {
  if (!a.ok || !a.sodax) return a;
  const { sodax: _s, bridge: _b, swap: _w, ...rest } = a;
  const r = reading();
  if (r.kind === 'unread') return { ok: false, network: a.network, reason: REASON[(r as SodaxUnread).reason], message: words(r as SodaxUnread) };
  const { swap, bridge } = r as Exclude<Read, SodaxUnread>;
  if (swap) return { ...rest, swap: { toChain: swap.toChain, recipient: swap.recipient, minimumOutput: swap.minimumOutput, outputSymbol: swap.outputSymbol } };
  return bridge ? { ...rest, bridge } : rest;
}

/** assessMainnetDemo, then the full reading of its Sodax call with `recipients`: what can't be read is a refusal. */
export function assessFullReading(...args: Parameters<typeof assessMainnetDemo>): DemoAssessment {
  const [subject, nowMs, prices = fixedMainnetDemoPrices(), recipients, whole, data, demo = MAINNET_DEMO] = args;
  return withReading(assessMainnetDemo(subject, nowMs, prices, recipients, whole, data, demo), () => read(decodeApprovalRequest(subject), subject.address, nowMs, recipients, demo));
}

/** The same on a request already decoded. */
export function assessFullReadingDecoded(...args: Parameters<typeof assessMainnetDemoDecoded>): DemoAssessment {
  const [decoded, signer, nowMs, prices = fixedMainnetDemoPrices(), recipients, whole, demo = MAINNET_DEMO] = args;
  return withReading(assessMainnetDemoDecoded(decoded, signer, nowMs, prices, recipients, whole, demo), () => read(decoded, signer, nowMs, recipients, demo));
}
