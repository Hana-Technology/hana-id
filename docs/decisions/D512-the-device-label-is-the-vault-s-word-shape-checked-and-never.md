### D512. The device label is the vault's word, shape-checked and never a reason to refuse
- Date 2026-11-09 · Status: confirmed by the user 2026-11-09 · Built on `feat/hana-home-h4` (`vault/endpoints.ts`
  `DEVICE_LABEL_RE`) · Carries out D98 item 10
- Decision: `deviceLabel` is optional on `POST /v1/vault/shares`, unsigned (the create-share signature doesn't cover
  it), at most 40 characters of letters, digits and ` .()/_-`, starting with a letter or digit. Anything else is stored as
  null and the share is still made. Any other extra key is still `400 bad_request`.
- Why: no login should fail over a cosmetic label, and a coarse allow-list of shapes keeps a label from being a
  fingerprint or markup. Older vaults send none. Rejected: a fixed list of browsers and systems (each new one would
  need an API deploy).

