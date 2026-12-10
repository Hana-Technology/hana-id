### D837. The EVM relayer object, first design (self-repairing): superseded by D851
- Date 2026-11-17 · Status: the object as first built confirmed by the user 2026-11-17, amended after two independent
  reviews; **superseded by D851 (decided by the user 2026-11-18)**. Never merged: PR 70 (branch `feat/evm-relayer-do`)
  is closed unmerged and kept as reference only; nothing of it is on `next`.
- What it was: the same object as D851 (`EvmRelayer`, one per chain and key, the Execute checked and built inside it,
  idempotent by digest, persisted before the broadcast, fee bumps and a deadline self-transfer), but built to repair
  itself: it read every configured endpoint and acted only when they agreed at a common block, decided that a nonce
  was "taken" by something else from the user's account (its delegate nonce and `Executed` log), moved a record that
  could no longer land to a new nonce, filled a nonce gap by itself after 5 minutes, and spread its checks over runs
  with per-run budgets.
- Why it was replaced: each review round's fixes opened new edge cases (which endpoint's word counts, evidence read
  from an account the user controls, a record moved while an older copy could still land, gap fills racing late
  transactions, budgets leaving records unchecked). The Tech Lead chose a design that does only what is safe on its own
  evidence and stops for a person otherwise (D851).
- Kept in D851: the serialised critical section, persist (and `storage.sync()`) before every broadcast, the
  in-object check of the Execute and the authorization, the fee headroom rule, the fake chain and a trimmed RPC client.


Superseded by: `apps/api/src/evm-relayer.ts`: The relayer does only what is safe on its own evidence and stops for staff on anything odd only our side can cause; staff tools resolve it, and a nonce is never given up (D851) (was: D837: the EVM relayer repairs itself (endpoints' agreement, verdicts from the user's account, moved records, timed gap fills); never merged (PR 70))
