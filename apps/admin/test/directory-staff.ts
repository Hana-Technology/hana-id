// Staff identities beside STAFF_EMAIL for the tests that read the user directory through the real email issuer (D951
// option a): the issuer's own staff list in vitest.config.ts includes them, so a test can read as one of them and its
// broad searches (5 in any 5 minutes per staff member, counted in the issuer's limiter objects, which outlive a test)
// don't carry into the next test's. No Cloudflare import: vitest.config.ts imports it too.
export const DIRECTORY_TEST_STAFF: readonly string[] = Array.from({ length: 64 }, (_, k) => `dir-staff-${k}@hana.example`);
