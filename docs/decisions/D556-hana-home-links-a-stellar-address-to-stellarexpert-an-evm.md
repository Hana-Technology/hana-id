### D556. Hana Home links a Stellar address to StellarExpert; an EVM address gets no explorer link
- Date 2026-11-10 · Status: built on `feat/hana-home-h7`; **confirmed by the user 2026-11-10** · Built: `home-page.ts` (`STELLAR_ACCOUNT_URL`)
- Decision: beside the copy button, a Stellar address links to its StellarExpert account page for the env's network (a fixed URL of Hana's choosing with the address appended, `rel="noopener noreferrer"`). An EVM address has only the copy button: it is the same address on every EVM chain, so no one explorer is right for it. The spec's F3 says "copy and explorer links" without naming chains.
- Options: an EVM link to one default chain (which one is a product choice); a list of chains (long, and most would be empty).
- Address impact: none.

