### D232. The link precheck, the link relays, and the email-login panics as errors
- Date 2026-11-02 · Status: confirmed by the user 2026-11-09, after reading the review's note; built (`apps/api/src/link-precheck.ts`, `links.ts`, `login.ts`, `panics.ts`,
  `gas.ts`, `relayer-config.ts`, `origins.ts`) · Source: spec "API changes", "Link methods"; D133, D135, D155, D200
- Decision:
  - **`/v1/login` with `linkJwt`** (D133): before relaying, the API verifies the link token (an email token of the
    app's scope), requires the session signature over the linked CKD payload, reads `get_config` (links open only when
    `unrecorded_wallets` is explicitly `false`: a pre-v3 contract has no field, so links stay closed there),
    `get_identity` and `get_account` of both identities fresh, and recomputes the `auto_link` nonce with the join the
    contract would make (case A: the session identity joins the link identity's account; else the link identity
    joins), refusing in the contract's order: `409 links_unavailable`, `409 link_pending`, `422 link_refused` with
    `reason` (`same_identity`, `already_linked`, `both_wallets`, `link_mismatch`, `unlinked`, `account_full`,
    `provider_taken`). The export window never carries a link (`400`). Gas: 250 Tgas for a linked login
    (`LINKED_LOGIN_TGAS`, override `GAS_CREATE_SESSION_AND_DERIVE_LINKED_TGAS`), D155's other values in the table.
  - **Panics** after a relay (`/v1/sessions`, `/v1/login`, `/v1/derive`, the link relays), signer receipt only:
    `Links wait until the owner accepts…` → `409 links_unavailable`; `Sign-in method is linked to an account` →
    `409 identity_linked` (the vault signs in again, D136); `Sign-in method link is pending` → `409 link_pending`; the
    link refusals → `422 contract_rejected` with a `reason` slug. The panic text stays in `error`, never in a log.
  - **The link relays** (`/v1/link`, `/v1/link/cancel`, `/v1/link/unlink`): callers the vault and the auth origin's
    pages only, never a partner page (not even a test app in a dev env); session pool; each token verified and in the
    scope; the contract's nonce and state rules prechecked from fresh reads (`link_new` / `link_account` /
    `link_change`, the epoch, has-wallet, already-linked, room, who may cancel or unlink). Cancel and unlink are not
    gated on `links_open` (the contract doesn't gate them: a user can always remove a link). Limits, provisional: per
    IP and app 5 adds and 10 removals a minute; per app 30 adds a minute and 1 000 a day, 60 removals a minute and
    2 000 a day; adds and removals in separate windows, so a flood of adds never blocks a cancel. Every success,
    `/v1/link` included, revokes the account's vault shares in the scope (D233): the spec says "each", and a new
    sign-in method then signs the account's devices out, so they see the link banner at the next login.
- Rejected: links open on a missing `unrecorded_wallets` field; one shared window for adds and removals; partner
  pages on the link relays.

