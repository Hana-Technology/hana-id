### D1126. Sodax is the first customer: Sodax work comes first
- Date 2026-12-17 · Status: **decided by the Tech Lead 2026-12-17** (relayed by the hana-id-decisions session) · Branch: `docs/sodax-first-customer`
- **Decision.** Sodax is Hana ID's first customer. Sodax's SDK will integrate ours, so that Sodax's own partners can
  turn on social login powered by Hana ID. Work for Sodax comes before other work: the open Sodax pieces and anything
  the Sodax SDK integration needs are built first, and the build queue is reordered to match. Two earlier limits stay
  in force unless the Tech Lead lifts them: auto-approved Sodax swaps wait for the commercial contract (D708), and
  NEAR is not added to the Sodax swap. Sodax piece F (more EVM networks, D1078 decision 7) is being re-asked with this
  priority in mind.
- **Why.** A first customer with its own partners is the shortest path to real users; what it needs decides what is
  worth building next.
- **Rejected.** Keeping the previous order (chains and approvals work first): it would delay the one integration a
  customer is waiting on.
- Address impact: **none**.
