### D133. The user's session signature binds the link, and the auto_link nonce binds the join
- Date 2026-10-30 · Status: built (`feat/email-login-1`), from the independent security review (HIGH-1, MEDIUM-1) ·
  Source: review of contract v3 at ba45b91
- Decision:
  - In `create_session_and_derive` with `link_jwt`, the session key's counter-1 signature is over the **linked CKD
    payload** `"hana-id-ckd-link-v1:" ‖ sha256(link_jwt) ‖ mode u8 ‖ pk1 ‖ ":" ‖ pk2` instead of the plain one. The
    plain payload is unchanged for logins without a link. The vault verifies the link token and recomputes its
    `auto_link` nonce before signing.
  - The `auto_link` nonce also commits to the join the issuer decided: `join` (1 = the session identity joins the link
    identity's account, case A; 2 = the link identity joins the session identity's, cases B/C), `joiner_ik` and
    `target_root_ik`, before the epoch and mode. The contract recomputes the join from chain state and checks it.
- Why: before, nothing the user signed bound the link. Whoever submitted a published login chose whether and which
  link was attached: a stolen email-issuer key could replay a failed Google login with its own case-B token and join
  its email identity to the Google wallet (against D119 and the spec's trust statement), and anyone could strip the
  link from a case-A login so the Google identity derived its own path (two wallets, against D122). A token minted for
  case A could also execute as case B after the chain state changed at the same epoch. Its own domain keeps the linked
  payload from ever reading as a plain CKD payload (a suffix on the plain payload could collide with a crafted `pk2`).
- No path, CKD request, derivation or existing layout changes; the `auto_link` layout was never deployed.
- Rejected: the reviewer's suffix form (`plain payload ‖ ":link:" ‖ …`), for the collision above.

