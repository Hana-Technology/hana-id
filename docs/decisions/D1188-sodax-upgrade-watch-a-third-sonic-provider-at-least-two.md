### D1188. Sodax upgrade watch: a third Sonic provider, at least two answering and all agreeing
- Date 2026-12-18 · Status: **decided by the Tech Lead (2026-12-18); built on `feat/watch-three-providers` (the rule) and `chore/watch-sonic-drpc` (the record entry)** · Branch: `feat/watch-three-providers`
- **Decision.** 
  1. Sonic gets a third provider, `sonic.drpc.org` (dRPC), beside `rpc.soniclabs.com` and PublicNode.
  2. On a network with three providers, at least two must answer, and every provider that answers must agree with the
     others and with the record. One not answering (a timeout, unreachable, an HTTP error or a refusal, after its
     retry) is left out and printed as a NOTE: the other two agreeing is a full pass. Fewer than two answering is
     "the check couldn't run" (exit 2). Any disagreement or difference, and any provider answering wrongly (another
     chain, stuck, behind, another block, an empty or malformed answer), is exit 1.
  3. Networks with two providers keep the rule they had: both must answer and agree. Three are allowed on EVM networks
     only.
  4. The record entry goes in its own PR, after a few read-only calls to the new provider.
  5. Every read is at the lowest head that answered. When the provider that named it is then left out at that height,
     the check couldn't run (exit 2): simpler than reading again at another height, and never a pass on a height
     only a left-out provider named (review of PR 599).
- **Why.** Sonic's own RPC is in Hetzner Helsinki, and the route from Malaysia loses 70–90% of packets. On 2026-12-18 it
  timed out and every Sonic program went unchecked. A third provider keeps the check running through that, while a
  real change still needs two providers to agree.
- **Residual (the Tech Lead, 2026-12-18: keep it as decided).** When Sonic Labs' own RPC doesn't answer, a Sonic pass
  rests on dRPC and PublicNode, and dRPC may route to PublicNode, so PublicNode alone could make that pass. Polygon and
  Ethereum already have the same pairing (dRPC and PublicNode). Later, the watch also runs from a second network where
  Sonic's own RPC answers, which covers Polygon and Ethereum too. How and where it runs comes back as its own decision
  when it's time: CI is off and the personal accounts stay on free tiers.
- **Rejected.** Replacing `rpc.soniclabs.com` with dRPC: less independent, since dRPC aggregates and may route to
  PublicNode. No change: Sonic stays unchecked whenever Sonic's own RPC can't be reached from here.
- Address impact: **none**.
