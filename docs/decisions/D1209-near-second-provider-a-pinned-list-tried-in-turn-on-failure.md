### D1209. NEAR second provider: a pinned list tried in turn on failure
- Date 2026-12-21 · Status: **decided by the Tech Lead (2026-12-21, option A); built in this branch** · Branch: `fix/near-second-provider-list`
- **Decision.** The pages' second NEAR provider becomes a short pinned list: the manifest's `rpcFallback`, then a new
  optional `rpcFallbackSpares` (at most 2, so at most 3 second providers). sandbox-dev's list is dRPC
  (`https://near-testnet.drpc.org`), then ZAN (`https://api.zan.top/near-testnet`, Ant Group's node service, not
  FastNear). A read that must come from two providers (a linked identity's path, the passkey check, a partner's
  contract code, a test app's block and key reads) asks `rpc` and the list's first entry, each alone; only when that
  entry's read FAILS (a network error, HTTP 429 or 5xx, an error answer, no answer in time) is the next one asked,
  alone. An answer ends the list whatever it says: a disagreeing answer is still `path_disputed` and a malformed one
  is refused as before, and neither is ever skipped past. `rpc` is never replaced. The whole list shares one read's
  time limit (8 s by default), so the worst case is unchanged. The manifest refuses a spare on `rpc`'s host or (outside
  `local*` envs) its registrable domain, a host twice in the list, http (loopback in `local*` envs excepted), more than
  2 spares, and spares without `rpcFallback`; on a production network each spare needs an operator name
  (`rpcFallbackSpareOperators`) that isn't `rpcOperator`'s. The warm-up still opens `rpcFallback` alone; the plain
  fallback (`rpc`, then `rpcFallback`), the API's own list (`apiRpcFallbacks`) and the operators' scripts are unchanged.
  Needs a pages deploy (and the API's, which serves the vault page's CSP) after the release.
- **Why.** On 2026-12-21 dRPC answered HTTP 429 to our home IP for several minutes, and every sign-in of a linked
  account failed with `path_unconfirmed`: the one retry on the same provider (0.3 to 1.5 s later) can't outlast a
  limit window of minutes. With a list, a verdict still needs `rpc` and one independent provider agreeing, and a second
  provider is only replaced after its read failed, never because of what it said. But an attacker can cause that
  failure (block the path to it, use up the victim IP's rate limit, or have it give any error answer), so the working
  guarantee is `rpc` plus **any one** listed operator, not `rpc` plus `rpcFallback`. The residual risk is a list entry
  that lies and agrees with a lying `rpc`, as `rpcFallback` alone carried before, now for each of up to 3 operators:
  which is why the list is short and every entry is held to `rpcFallback`'s independence rules.
- **Rejected.** B, swapping `rpcFallback` to ZAN alone: it moves the risk to another single provider instead of
  removing it, and ZAN rate-limiting us would break linked sign-ins the same way. C, leaving it as it is: linked
  sign-ins stay down whenever the second provider limits our IP.
- Address impact: **none**.

Amends: D263
