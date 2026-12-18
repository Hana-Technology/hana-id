// The upgrade watch's JSON-RPC call (check-reviewed-programs, lib/reviewed-programs-check.ts) and its error types,
// shared with the Solana reader (lib/solana-program-read.ts) so that both say "a provider didn't answer" the same way:
// a ProviderDownError, which the check counts as "couldn't run" (exit 2), never as a difference. Read-only: one POST
// of one JSON-RPC call; nothing signs, nothing is sent.

export const PROGRAM_CHECK_TIMEOUT_MS = 10_000;
/** The most read of an answer: EVM code is at most 24 KiB (48 KiB of hex) under EIP-170; a ledger entry far less. */
export const PROGRAM_CHECK_BODY_LIMIT = 256 * 1024;

export class ProgramReadError extends Error {}

/** `https://rpc.example/path` → `rpc.example`: what the output names a provider by. */
export const providerLabel = (url: string): string => {
  try {
    return new URL(url).host;
  } catch {
    return '(not a URL)';
  }
};

/**
 * A provider that didn't answer: it timed out, couldn't be reached, answered with an HTTP error, or refused the call
 * (a JSON-RPC error). The check couldn't run on that provider; nothing it said was compared. `askAgain`: the kinds
 * `rpc` asks once more (all but an HTTP status other than 429 and 5xx).
 */
export class ProviderDownError extends ProgramReadError {
  constructor(
    message: string,
    readonly askAgain: boolean,
  ) {
    super(message);
  }
}

/** How long `rpc` waits before asking a provider again. */
export const PROGRAM_RETRY_PAUSE_MS = 2_000;

/** What the reads go through: the network, and the pause before a second ask (tests make it instant). */
export interface ProgramIo {
  fetch: typeof fetch;
  pause: (ms: number) => Promise<void>;
}

export const realPause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** A call's limits: the most read of an answer and how long to wait for it (by default the check's). */
export interface RpcLimits {
  readonly bodyLimit?: number;
  readonly timeoutMs?: number;
}

/**
 * One JSON-RPC call; throws ProgramReadError naming the provider's host and the method. The result is never empty.
 * A call that times out, can't reach the provider, is refused (a JSON-RPC error) or gets HTTP 429 or 5xx is asked
 * once more of the same provider with the same parameters (the same block), after a pause of
 * PROGRAM_RETRY_PAUSE_MS: one real run had PublicNode's Ethereum endpoint refuse one `eth_getCode` once (PR 509's
 * review), and on 2026-12-18 `rpc.soniclabs.com` timed out from one network for a while. The second answer is judged
 * exactly as the first; a second failure fails as before. A malformed, empty or oversized answer is not asked again.
 */
export async function rpc(io: ProgramIo, url: string, method: string, params: unknown, limits: RpcLimits = {}): Promise<unknown> {
  try {
    return await rpcOnce(io, url, method, params, limits);
  } catch (e) {
    if (!(e instanceof ProviderDownError) || !e.askAgain) throw e;
    await io.pause(PROGRAM_RETRY_PAUSE_MS);
    return rpcOnce(io, url, method, params, limits);
  }
}

async function rpcOnce(io: ProgramIo, url: string, method: string, params: unknown, limits: RpcLimits): Promise<unknown> {
  const label = providerLabel(url);
  const bodyLimit = limits.bodyLimit ?? PROGRAM_CHECK_BODY_LIMIT;
  let res: Response;
  try {
    res = await io.fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': 'hana-deploy-scripts' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      redirect: 'error',
      signal: AbortSignal.timeout(limits.timeoutMs ?? PROGRAM_CHECK_TIMEOUT_MS),
    });
  } catch (e) {
    throw new ProviderDownError(`${label} ${method}: ${(e as Error).name === 'TimeoutError' || (e as Error).name === 'AbortError' ? 'timed out' : 'unreachable'}`, true);
  }
  if (res.status !== 200) {
    await res.body?.cancel().catch(() => undefined);
    throw new ProviderDownError(`${label} ${method}: HTTP ${res.status}`, res.status === 429 || (res.status >= 500 && res.status <= 599));
  }
  let text: string;
  try {
    text = await res.text();
  } catch (e) {
    // The body stopped arriving: its time limit fired while it was read (a large answer), or the connection dropped.
    throw new ProviderDownError(`${label} ${method}: ${(e as Error).name === 'TimeoutError' || (e as Error).name === 'AbortError' ? 'timed out' : 'unreachable'} while answering`, true);
  }
  if (text.length > bodyLimit) throw new ProgramReadError(`${label} ${method}: answer too large`);
  if (text.trim() === '') throw new ProgramReadError(`${label} ${method}: an empty answer`);
  let body: { result?: unknown; error?: { code?: unknown } } | null;
  try {
    body = JSON.parse(text) as typeof body;
  } catch {
    throw new ProgramReadError(`${label} ${method}: an answer that is not JSON`);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ProgramReadError(`${label} ${method}: an empty answer`);
  if (body.error !== undefined && body.error !== null) throw new ProviderDownError(`${label} ${method}: refused (error${typeof body.error.code === 'number' ? ` ${body.error.code}` : ''})`, true);
  if (body.result === undefined || body.result === null || body.result === '') throw new ProgramReadError(`${label} ${method}: an empty answer`);
  return body.result;
}
