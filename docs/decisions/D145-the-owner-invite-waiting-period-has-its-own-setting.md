### D145. The owner-invite waiting period has its own setting
- Date 2026-10-30 · Status: confirmed by the user, built in batch C1 · Source: batch C1 open question 5 (D89)
- Decision: manifest `ownerGrantDelayMs` (a new owner is a viewer until it passes; owners can cancel) is separate
  from `appChangeDelayMs`, with the same bounds (at least 24 h on mainnet).
- Why: the two waits can be tuned independently; changing one never silently changes the other.

