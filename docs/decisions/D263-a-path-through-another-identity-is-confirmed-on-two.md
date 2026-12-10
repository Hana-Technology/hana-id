### D263. A path through another identity is confirmed on two independent RPC providers; the vault pins each identity's root
- Date 2026-11-03 · Status: confirmed by the user 2026-11-09, after reading the review's note; built (`packages/web/src/path-check.ts` `confirmPath`; `vault/login.ts`
  `ownPath`, `movedPath`, `judgeLink`, `checkPin`; `auth/export-page.ts` `pathFor`; `vault/near.ts` and
  `auth/near-rpc.ts` `independent()`; `vault/record.ts` root pins; `packages/env` schema) · Source: the batch 8b
  review (W-H1); D96, D100, D119
- Finding: batch 7 took `status: 'member'` and `root` from one `get_identity` answer of the vault's RPC and checked only
  the view's `key`. The pairing check doesn't save that: it proves a CKD answer is the MPC's key for the path the vault
  asked about, not that the path is right. Whoever knows S' for a path (its owner) can forge `{big_y = y·G1, big_c =
  S' + y·A}` for the vault's public `A`, and the CKD outcome comes from the same RPC (the API's `NEAR_RPC` is the same
  provider). A lying RPC could so make a user's login open the liar's own wallet, and the user deposit into it. The
  `own` direction is safe: only the MPC can answer for the user's own path.
- Decision:
  - Whenever the path the vault (or the export window) will derive is not the signed-in identity's own (an active
    member's account root, a link judgement's target root, a path a pairing failure moved to), the view that named it
    is read again on the manifest's `rpc` and `rpcFallback` separately (`nearCallAt`, never one through the other),
    side by side. Both must agree with it on status, root and key, and the root's own `get_identity` must be `own`
    with its computed key on both. A provider that doesn't answer, or no `rpcFallback`, refuses with `api_unavailable`
    `data.reason: 'path_unconfirmed'` ("try again"); any disagreement with `'path_disputed'`. Fail closed: a member
    view that can't be confirmed never falls back to the own path. One list of independent providers stays out of the
    manifest for now: two, `rpc` and `rpcFallback`, which the schema now requires to be on different registrable
    domains outside `local*` envs, and requires at all in an env with `emailIssuer` (linking makes members).
  - **Root pins**: after each derivation that passed the pairing check the vault stores, per signed-in identity (its
    identity key), the root whose path it derived: in this frame's memory, and in the app's IndexedDB store when the
    app keeps the wallet (`pin|signer|appId|scope|ik`, no `sub` in the key; it outlives logouts). At the next login a
    root that changed other than by a link activating (pin = the identity itself, now a member: own → member, which
    the two-provider check above covers) is confirmed on both providers again before the chain step: an unlink
    (member → own) and a move to another account are refused unless both providers show it. A new device has no
    pin.
  - `pathIdentity` returns `unsupported` for a member whose root's provider has no path here (W-L2): refused
    (`login_method_unavailable`, `root_unsupported`), never a path built from it.
- Why: two providers are what the CKD key pin already relies on (D100: three at pin time). A user can't tell a
  forged wallet from their own, so the rare refusal while a provider is down is the right cost.
- Cost: a linked identity can't sign in while either provider is down (the playbook `near-rpc-outage` says so); four
  more view reads per member login.
- Operations: watch the rate of `path_unconfirmed` refusals (it rises when `rpcFallback` is down or rate-limits the
  vault). Testnet: sandbox-dev's second provider is `rpc.testnet.near.org` (slow, rate-limited), now needed by every
  linked login; accepted for the testnet demo. Before mainnet: keyed, operator-independent providers, and maybe 2 of
  3 (`docs/mainnet-readiness.md` row 4.19); 2-of-3 is not built. (Re-review, 2026-11-03.)
- A pin read that fails or doesn't answer within 1 s (`PIN_READ_TIMEOUT_MS`, re-review L3) fails closed: unless the
  path is the identity's own (the pairing check covers that), it is confirmed on both providers again, as a pin
  mismatch is, or refused. A store that answers "no pin" (a new device) still needs nothing more. The pins outlive
  logout on a shared device (an identity-key hash per scope: `docs/security.md`).
- Rejected: trusting the pairing check alone (the finding); one provider at `final` finality (still one provider);
  falling back to the own path when unconfirmed (a second wallet, and the user's funds split); refusing every root
  change outright (an unlinked user would be locked out on that device for good).
- 2026-12-08 (D977): the second provider this rule reads is now dRPC (`near-testnet.drpc.org`, about 0.25 s a read)
  instead of `rpc.testnet.near.org` (3.2 to 3.7 s), once deployed. A member's sign-in ran `confirmPath` against the slow
  one on every sign-in: if the Tech Lead's Google account is a member, that explains about 4.7 s of the 14.3 s
  sign-ins measured that day (D977, Part 1).
  The rule itself is unchanged.


Superseded by: `packages/web/src/vault/login.ts` step 10; `packages/web/src/path-check.ts`: Such a path is refused (`api_unavailable`, `identity_unchecked`), so a member's notice isn't skipped; a moved path back to the identity's own is still taken; `confirmPath` also compares a member's `effective_at_ms` (D962) (was: D263: after a pairing failure, a moved path to a root's wallet that both providers confirm is decrypted and opened; `confirmPath` compares key, status and root)
