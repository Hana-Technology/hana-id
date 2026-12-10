### D544. A Home derive is refused when there is nothing to rescue
- Date 2026-11-10 · Status: confirmed by the user 2026-11-10 · Built on `feat/hana-home-h3` (`home/login.ts`, `session-standing.ts` `opened`) · From H3's re-review
- Decision: `POST /v1/home/login` answers `404 home_no_wallet` ("no wallet for this sign-in in that app") when `get_identity` shows `status own` and `opened` false and links are open (`links_open`), before any limit is spent and before anything is relayed. A confirmed member isn't refused, and nothing is refused while links aren't open (the view isn't read then). It uses the view the standing already reads: no extra chain read.
- Why: every derive marks the identity `opened` on chain, permanently (`note_opened`, `links.rs`, from `derive_with`), and an opened identity can't be linked. A user whose wallet is under email who opened that app in Home with an unlinked Google account would lose that Google account's link for good.
- Downside (accepted): on sandbox-dev, wallets from before contract v3 have no `opened` record, so those are refused until they log in normally once. Mainnet starts on v3.

