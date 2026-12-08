// Discovery: which tokens the user's call may have moved, from the logs of the simulated call. Logs only NOMINATE a
// token to read; an amount is never taken from a log (a token can log anything: a fee-on-transfer token logs less than
// it takes, a hostile one logs transfers that never happened). The amounts come from reading balances before and after
// the call (reader.ts).
import { isDisplaySafeLine } from '../display-safe.ts';
import { MAX_REASON_CHARS } from './limits.ts';
import type { SimLog } from './parse.ts';

/** keccak256("Transfer(address,address,uint256)"): ERC-20's (3 topics) and ERC-721's (4 topics) Transfer event. */
export const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

/**
 * The address `eth_simulateV1` gives the synthetic Transfer logs it adds for coin moves when asked to
 * (`traceTransfers`; ERC-7528's address for the native coin). Not a token: the coin is always read anyway.
 */
export const NATIVE_LOG_ADDRESS = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';

const word = (address: string): string => `0x${address.slice(2).toLowerCase().padStart(64, '0')}`;

/**
 * The tokens (lowercase addresses, first-seen order, no repeats) whose ERC-20 Transfer logs name `user` as sender or
 * receiver. ERC-721 Transfers (4 topics) are not tokens here, and the coin's synthetic logs are left out.
 */
export function nominateTokens(logs: readonly SimLog[], user: string): string[] {
  const me = word(user);
  const out: string[] = [];
  for (const log of logs) {
    if (log.address === NATIVE_LOG_ADDRESS) continue;
    if (log.topics.length !== 3 || log.topics[0] !== TRANSFER_TOPIC) continue;
    if (log.topics[1] !== me && log.topics[2] !== me) continue;
    if (!out.includes(log.address)) out.push(log.address);
  }
  return out;
}

/** Error(string)'s selector. */
const ERROR_SELECTOR = '08c379a0';

/**
 * A revert's reason when the return data is exactly a Solidity `Error(string)` whose text is valid UTF-8 and safe to
 * show on one line; cut to MAX_REASON_CHARS characters. Anything else: undefined. The contract's own words, never
 * Journear's.
 */
export function revertReason(returnData: string): string | undefined {
  const hex = returnData.slice(2).toLowerCase();
  if (!hex.startsWith(ERROR_SELECTOR) || (hex.length - 8) % 64 !== 0 || hex.length < 8 + 128) return undefined;
  const body = hex.slice(8);
  if (BigInt(`0x${body.slice(0, 64)}`) !== 32n) return undefined;
  const length = BigInt(`0x${body.slice(64, 128)}`);
  if (length > 4096n) return undefined;
  const n = Number(length);
  const padded = Math.ceil(n / 32) * 64;
  if (body.length !== 128 + padded) return undefined;
  const bytes = Uint8Array.from({ length: n }, (_, i) => Number.parseInt(body.slice(128 + 2 * i, 130 + 2 * i), 16));
  if (!/^0*$/u.test(body.slice(128 + 2 * n))) return undefined;
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
  text = text.trim();
  if (text === '' || !isDisplaySafeLine(text)) return undefined;
  const chars = [...text];
  return chars.length > MAX_REASON_CHARS ? `${chars.slice(0, MAX_REASON_CHARS).join('')}…` : text;
}
