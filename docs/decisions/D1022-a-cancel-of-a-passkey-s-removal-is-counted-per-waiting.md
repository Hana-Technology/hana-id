### D1022. A cancel of a passkey's removal is counted per waiting removal and epoch, not per wallet
- Date 2026-12-10 · Status: **built, not merged, not deployed, unreachable in every env** (a follow-up of the
  re-review of PR 332; changes D1021's point 7) · Branch: `fix/passkey-cancel-window` (stacked on
  `feat/passkey-removal-api`, PR 332)
- **Decision.** A cancel of a removal (`POST /v1/link/retire/cancel`, `POST /v1/home/link/retire/cancel`) is counted
  5 a day per waiting removal and epoch (the limiter subject names the wallet, the removal's `requested_at_ms` on
  chain and the account's epoch). D1021's per-wallet window (20 a minute, 200 a day) is gone. A cancel whose relay
  certainly did not execute is taken back from the count.
- **Why.** The re-review's low finding: whoever holds a backup can send removals straight to the contract, where no
  API limit applies, and burst 20 good cancels through the API each time. Ten rounds used the wallet's 200 a day up;
  one more removal then left the owner's cancel refused for up to a day. That is harmless against a 7-day wait and
  covers sandbox-dev's 10-minute one. Counted per removal, the count is reached only by good cancels of that very
  removal at that very epoch, and the first of those executed ends it; a new removal, or the same one after the
  epoch moved, starts at zero. So nobody can use the count up while there is still something to cancel. The relayer
  stays bounded: at most 5 relayed cancels for each removal and epoch, and each new removal or epoch costs whoever
  causes it a transaction of their own.
- **Checked, as the re-review asked: a refused hit is not counted.** `rate-limiter.ts` `hit` counts only when every
  window has room, and `hitAll` takes back the windows that did accept when a later one refuses. So neither the old
  window nor the new count can be held shut by requests that are being refused; the finding stays low. A test holds
  it.
- **Rejected.** Counting a cancel once per epoch with no cap (every good cancel after the first free): the relayer
  would pay for an unbounded burst sent in the moment before the first cancel is final. A larger per-wallet window:
  any wallet-wide number can be used up by someone who pays for removals on chain. Keying by the removal alone: a
  cancel made for an epoch that then moved fails on chain while the removal still waits, and five of those would
  hold the owner's cancel off; with the epoch in the key the owner's cancel for the new epoch is counted afresh.
- Address impact: **none**.
