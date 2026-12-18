### D1175. Mainnet demo refusal lines: another wallet's send, and the swap floor
- Date 2026-12-18 · Status: **decided by the Tech Lead 2026-12-18** (the first in chat in hana-id-build, the second relayed by the hana-id-decisions session) · Branch: `docs/d1175-wording-rust`
- **Decision.**
  1. When the mainnet demo refuses a send whose sender is not the signing wallet, the user sees "This send is from
     another wallet, so the demo won't sign it." The specific reason stays in the developer data.
  2. When the mainnet demo refuses a swap whose minimum return is worth under 80% of its deposit (M3f), the demo
     launcher shows "Refused: this swap could return much less than it takes." with no "(mainnet demo)" suffix.
  3. The Tech Lead checked Circle's USDC contract addresses page on 2026-12-18: Solana mainnet USDC
     `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` and Sui mainnet USDC
     `0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC` both match.
- **Why.** Point 1: the general line ("The demo can't value this") hid a reason the user can act on. Point 2: the
  launcher already shows which demo it is, so the suffix only made the line longer. Point 3: the Solana entry came from
  Sodax's package and the Sui one was read by an agent; a person's check against Circle's own page closes both.
- **Rejected.** Keeping the general line for another wallet's send; the "(mainnet demo)" suffix.
- Address impact: **none**.
