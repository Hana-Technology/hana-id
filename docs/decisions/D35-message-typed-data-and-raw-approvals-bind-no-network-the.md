### D35. Message, typed-data and raw approvals bind no network; the popup says so
- Date 2026-10-28 · Status: in force (`packages/core/src/approval.ts`, `packages/web/src/auth/render-approval.ts`) ·
  Source: conversation (decided by the user); `docs/security.md` (k)
- Decision: the approval digest's `contextString` is the passphrase for Stellar transactions and auth entries, the
  chain ID for EVM transactions, and empty for `stellar_signMessage`, `personal_sign`, `eth_signTypedData_v4` and
  `hana_signRaw`. The approve popup shows "This signature isn't tied to one network." on message and raw requests;
  typed data shows its domain's chain (or warns that it names none).
- Why: these requests name no network of their own, and the vault never learns the dapp's selected EVM chain (the
  SDK answers `eth_chainId`), so there is nothing true to bind; showing a chain the signature isn't limited to would
  mislead.
- Rejected: binding the SDK's current chain (the vault can't verify it, and the signature is valid on every chain
  anyway).
- Amended 2026-11-19 by D886: the line reads "Your signature counts on every network, real-money ones included. Sign
  only if you agree with what the message says." after the message (raw signing: the first sentence only); a test
  app's says it with the test-app advice in one box; typed data's amber line reads "This signature names no network,
  so it may work on any of them, real-money ones included."


Superseded by: `packages/web/src/auth/render-approval.ts` `message`, `NO_NETWORK_NOTE`, `testAppNoteKind`; `approve-page.ts` `testAppNote`: Headline, "The message" and the message, then "Your signature counts on every network, real-money ones included. Sign only if you agree with what the message says.", a test app's in one box with its advice; typed data's amber line reworded (D886) (was: D35/D813: a message's window: headline, the blue "This signature isn't tied to one network.", then the message; a test app's plain note after it)
