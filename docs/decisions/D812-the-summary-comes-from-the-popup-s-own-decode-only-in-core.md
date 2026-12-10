### D812. The summary comes from the popup's own decode only, in core; partner text never reaches it
- Date 2026-11-17 · Status: decided while building, **confirmed by the user 2026-11-17** · Built:
  `packages/core/src/decode/summary.ts`.
- Decision: `summarizeApproval(decoded, { address, parentOrigin })` is pure and takes only what the popup decoded and
  the vault-pinned values; the app's name is a placeholder part the page fills with the vault's name, bold and
  bidi-isolated; values a partner chose (addresses, account ids, method names, token ids, a sign-in domain) are code
  parts, all text nodes. A typed-data type name, a domain name or any decoded string is never put in a summary. A
  NEAR method name, NFT token id or account id that isn't display-safe (D118) or a valid NEAR account id is left out
  and the generic wording used. A Stellar network passphrase not on Journear's list is shown cut to 64 characters in
  the summary, as hex when it isn't display-safe (whole in the details, hex there too). Function and method names are
  code parts. Also read: NEP-141 `ft_transfer`/`ft_transfer_call` (receiver and amount, smallest
  units), NEP-171 `nft_transfer`/`nft_transfer_call`, ERC-20 `transfer`/`transferFrom`, ERC-721/1155
  `safeTransferFrom`/`safeBatchTransferFrom`, Stellar path payments, offers and the rest of the classic operations, and
  an EIP-4361 sign-in message ("{App} wants you to sign in to {domain}", with an amber "This app is at {host}, but the
  message signs you in to {domain}" when the domain isn't the page's host; ASCII domains only).
- Address impact: none.

