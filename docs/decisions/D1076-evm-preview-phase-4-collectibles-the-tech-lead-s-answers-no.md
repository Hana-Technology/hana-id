### D1076. EVM preview phase 4, collectibles: the Tech Lead's answers (no pictures or names from a collection, the count rule, at most 20 items, long item numbers shortened)
- Date 2026-12-15 · Status: **decided by the Tech Lead 2026-12-15; built (PR 419, merged); on in sandbox-dev's manifest via PR 423 (the provider probe passed on both chains 2026-12-15), live from its next page deploy** · Branch: `feat/evm-preview-p4`
- **Decision.** The Tech Lead answered section 6 of the phase 4 design (an internal design note, not in the
  repository) on 2026-12-15, in their words "all as recommended":
  - **D1, yes**: no picture, name or link from a collection is ever fetched or shown; a real name comes only from
    Journear's list.
  - **D2, yes**: the "−1 unit · Unlisted token" row a collection's own count gave is fixed by the count rule: a
    collection's `balanceOf(user)` leaves the rows only when its change is exactly the net of its items read.
  - **D3, after**: the preview is switched on for sandbox-dev after phase 4, not in this branch.
  - **D4, keep**: a collectible call by its selector (`transferFrom`, `safeTransferFrom`, `approve`,
    `setApprovalForAll`) keeps the amber "may not show everything" even when every item was read.
  - **D5, 20**: at most 20 collectibles per test run (`MAX_ITEMS`); more gives "too many" and no rows, only when each
    provider is over.
  - **D6, yes**: an item number longer than 12 digits is its first 6 and last 4 in view, whole once under "More
    details".
  - Wording, the shortest options: **W1** "Collectible" / "Item 42" / "−1 item"; **W2** "15 more items"; **W3**
    "You get · 15 items"; **W4** "The test run involved more items than Journear can list."; **W5** "Estimate: You
    send collectible 42" (and "Estimate: You get 3 of collectible 7", "Estimate: You allow collectible 42"); **W6**
    "Collectible · Item 42" with "Collection" and "Who can take it"; **W7** and **W8** unchanged (no "or
    collectibles" in "none of your coins or tokens moved").
- **What was built** (the engine, `packages/core/src/evm-preview/`; the window, `packages/web/src/auth/preview/`):
  an ERC-721 `Transfer` (4 topics) from or to the user nominates the item's `ownerOf(id)`, an ERC-1155
  `TransferSingle`/`TransferBatch` from or to the user its `balanceOf(user, id)`, an ERC-721 `Approval` (4 topics)
  by the user its `getApproved(id)`; each is read before and after the user's call in the same simulated block as the
  balances (the reader's code unchanged, only new queries; the id a whole word). Logs only choose the read and must
  agree with it for the run to be complete. A failed read is "no owner" only on the side the log's zero address
  explains (before a mint, after a burn). Two providers must agree on every item, id, owner, count and item approval.
  Rows in the exact card's look ("#", "Collectible", "Item 42", "Not on Journear’s list", "−1 item"), the collection's
  address once after its rows; leaving always in view, arriving folded like unlisted tokens. No `tokenURI`, `uri`,
  `name` or `symbol` call anywhere in the engine (a test reads its source); the window's slot holds no image, link,
  frame, `src` or `style` over every fixture and outcome (`/approve`'s `img-src` allows `data:`, so the rule is the
  renderer's). Known gaps written into `security.md`. Screens for the Tech Lead: `p4-*` from the e2e spec.
- **Where it departs from the design, and why**:
  1. **The mint and burn rule applies to a single item's approval too**: after a burn, a `getApproved` that fails is
     "nobody approved" (the item no longer exists; OpenZeppelin reverts); before a mint likewise. Anywhere else a
     failed `getApproved` is left out and the run stays partial, as for owners.
  2. **The up-front gas check reserves room for every cap**: the transaction's gas limit plus twice the reader's gas
     at 60 queries (20 tokens, 20 permissions, 20 items): 13.4 million gas, 4.4 million more than phase 3's, so a
     transaction whose gas limit is within 13.4 million of the base block's gas limit is now "unavailable" (no test
     run) rather than tried.
  3. **One new screen-reader sentence**, on a row whose item number is shortened: "Full number under “More
     details”." (the Tech Lead's choice on 2026-12-15, answer "2", approved in place of the proposed "Its whole number
     is under “More details”.").
  4. **Arriving collectibles come after the coin, listed and unlisted tokens** in "You get", and with any collectible
     among the folded arrivals the summary row and the pill say "items" (W2, W3); a group of permissions with a single
     item's permission among them is counted as "permissions".
  5. **The marketplace buy's network fee is below the first screen** (coin sent with a call Journear can't read puts
     the exact "and maybe more" card and the red box above the test run, as in window B); the e2e spec measures the
     first screen for one item leaving and 20 arriving folded.
- **Why.** The design's recommendations: a collection's picture or name is the attacker's content inside the
  approval window, fetching it would tell a stranger who is approving what and when, and it adds no safety (which
  collection, which item, how many and who gets it do); the count rule removes a misleading "Unlisted token" row
  without hiding a real token; keeping the amber line for collectible calls matches phase 3's rule for permission
  calls; the caps bound the request, the answer and the screen.
- **Rejected.** Fetching metadata or pictures (above); "NFT" (jargon); "15 unlisted tokens and collectibles" (long);
  keeping "tokens" in the "too many" line (no longer true); "or collectibles" in the "nothing found" line (claims more
  than the engine checks: it reads only the items the logs name).
- Address impact: **none**: no path, key or derivation changes.
- 2026-12-15, **after the security review of PR 419** (one medium, two lows; fixed on the same branch, each with
  tests): **M**: a `TransferBatch` of more than 20 ids was "can't attribute", nominated nothing and left the run
  partial, so an honest ERC-1155 drain padded to 21 ids with zero-value entries showed no "You send" and no red line
  while a fake "You get" still showed. Now a batch from or to the user declaring more than 20 ids (counted before
  anything else, zero values too) makes the whole run "too many" (each provider's own, as for every cap), and any other
  ERC-1155 log from or to the user out of its standard shape (data not canonical, or the wrong number of topics naming
  the user) makes it unavailable: a malformed or oversized event never drops a send while other rows show. Anvil
  fixtures: the padded drain at 21 ids (too many) and at 20 (both rows). **L**: "first 6…last 4" hides an item
  number's length (look-alikes can be ground out); the wording stays (D6), the gap and its mitigation (the whole
  number under "More details") are in `security.md`. **L**: an app-chosen gas limit near the block's skips the test
  run (fail-safe), in `security.md` too. Address impact: none.

Amends: D976
