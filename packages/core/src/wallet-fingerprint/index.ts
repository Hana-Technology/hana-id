// Wallet fingerprints, core side (docs/instant-signin-spec.md "The fingerprint" and "What authorises a write"; D982
// piece 1). INTERNAL: a workspace subpath (`@hana-id/core/wallet-fingerprint`), not re-exported from the root entry,
// not in the published build, and used by nothing yet. The contract, the API and the vault take it up in their own
// pieces.
export * from './fingerprint.ts';
