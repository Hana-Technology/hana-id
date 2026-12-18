### D1172. Solana and Sui sends valued in the mainnet demo; the rules and signers take a required network
- Date 2026-12-17 · Status: **engineering choice while building M3c; its wording approved by the Tech Lead 2026-12-17** (the M3 plan's section 1.5; the cap's rules are its section 2; switch-on stays the Tech Lead's, after the plan's section 4 gates) · Branch: `feat/solsui-mainnet-m3c-valuation`
- **Decision.**
  1. **A required network everywhere a Solana or Sui rule or signer reads one.** `solanaTransaction`, `solanaTokenSend`,
     `buildSolanaTokenSend`, `signSolanaTransfer`, `suiGasRule`, `suiPlainSend`, `suiTokenSend`, `suiTransaction` and
     `signSuiTransfer` take it with no default, and throw a TypeError for a missing or unknown one. Every caller names
     today's test network (devnet, testnet), except where the network is already in hand: the decoder (the approval
     context), the two preview sources (the network they prove, their `network` option required too, the window's
     factories passing devnet and testnet), and the vault's signer, which takes it from the
     **approved subject's context** and refuses if the request names another at signing time (PR 542's review). The Sui
     token-send builder names testnet: its expiration is testnet's.
  2. **The offline network refusal**, both ways: a Solana token send whose mint only the other cluster lists is
     `solana_other_network`; a Sui token send whose coin type only the other network lists is `sui_other_network`. A
     mint or type both list passes on each (Circle's EURC has one address on both Solana clusters). Defence in depth
     only: nothing about SOL, SUI or an unlisted token. The words were **approved by the Tech Lead on 2026-12-17**
     (relayed by the hana-id-decisions session): `solana_other_network` "This token is on another Solana network";
     `sui_other_network` on a mainnet request "This is for another Sui network" (testnet's sentence unchanged); the
     demo's can't-value refusals of a Solana or Sui send (a request for another network, a token send stating other
     decimals, a send from another address) "The demo can't value this, so it won't sign it"; a Solana or Sui token with
     no price "No price for this token, so the demo won't sign it". Each refusal keeps its reason code, and its case in
     `detail` (with the mint or coin type in `token` for a missing price), in the assessment and in the vault's error data.
  3. **The mainnet token list** gains Solana USDC `EPjF…Dt1v` and Sui USDC `0xdba3…00e7::usdc::USDC`, 6 decimals, equal to
     `MAINNET_DEMO`'s (pinned). The one named exception to "only an issuer's page": the source says @sodax/types 2.4.0
     and the hub, not yet checked against Circle's page by a person (switch-on step 6).
  4. **The valuation.** `assessSolana` and `assessSui` value the four sends with the largest fee each can pay: SOL's
     5,000 lamports; for a Solana token send also the setup fee at `SOLANA_TOKEN_SETUP_MAX_LAMPORTS` (2,039,280), always,
     as a new `setup` movement; Sui's gas budget. A token not in `MAINNET_DEMO` is unpriced; a send whose `from` isn't the signer is `mainnet_demo_unknown_call`, in
     each assessor and in `assessMainnetDemoDecoded`, so a direct caller can't value someone else's. `DemoNetwork` names Solana and
     Sui mainnet; `demoNetworkOf` returns them only for a transaction that claims mainnet. `assessMainnetDemoDecoded` is
     `assessMainnetDemo` after its decode, so the tests (and M3d's vault) value a mainnet request the port can't send yet.
  5. **Gate 6's pins change on purpose** (`solsui-mainnet-pins.test.ts`): the behaviour test now pins that the network
     is required and that the Solana signer is still no gate (the same bytes sign under either name); the tripwire pins
     no default network in the rules and that the vault's two signer calls pass the approved subject's. Gates 2 and 5
     are unchanged (M3d's).
  6. **Nothing switches on.** No subject can name Solana or Sui mainnet, so `assessMainnetDemo` never reaches the new
     code. `MAINNET_DEMO_RULE` still lists Base, Arbitrum and Stellar (true until switch-on; its rewording is section 7's).
     The 80% floor is M3f's, the vault paths M3d's and M3e's, the window M3g's.
- **Why.** The plan's narrowest change that lets M3d sign a mainnet send with one network value from the approved
  context to the signer, and that makes "no network given" impossible rather than quietly devnet.
- **Rejected.** Keeping the defaults (a path that leaves the argument out would fall back to devnet's list); taking the
  signer's network from the request (a hostile page could race it); widening the decoder's `network` types now (that
  is M3d's port change, behind gate 2); leaving the mainnet list empty until the Circle check (the offline refusal and
  the decimals check need it, and nothing signs on mainnet before the check).
- Address impact: **none**. No derivation path, key, domain string or `chainAddress` call changes; the derivation vector
  tests pass untouched.

Amends: D1163, D1167
