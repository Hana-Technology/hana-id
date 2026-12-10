### D731. Activation is its own route: a zero Transfer creates the implicit account (proposed)
- Date 2026-11-11 · Status: as D730 · Built: `POST /v1/near/activate`; `test-sandbox/meta-tx.test.ts`
- Facts (near-sandbox 2.13.4, protocol 86): a delegate from an account that doesn't exist fails `AccountDoesNotExist`; a
  0-yocto Transfer creates the implicit account (balance 0, 182 bytes, its key the full-access key, a zero-balance
  account under NEP-448's 770-byte allowance) and costs the relayer ≈ 0.0071 NEAR (70 Tgas burnt on the new account);
  `[Transfer, Delegate]` in one transaction still fails `AccountDoesNotExist`, and the new key's nonce (block height ×
  10^6) can't be known when the user signs. So the client activates, reads the nonce (the answer carries
  `accessKeyNonce` and `blockHeight`), then signs. Testnet (nearcore 2.14.0-rc.5, protocol 88 on 2026-11-11) is not
  measured: the amount is a manifest setting (`near.relay.activationYocto`, default "0", at most 0.01 NEAR) in case a
  network needs one.
- Rejected: folding activation into relay (fails on chain, above); funding with a minimum balance (not needed: zero
  balance works).
- Address impact: none.

