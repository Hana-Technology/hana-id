// The machine's own network changing under a test (2026-12-16): a Wi-Fi drop, a new DHCP address, a VPN coming up.
// Chromium then fails every request still waiting for a connection with net::ERR_NETWORK_CHANGED, the stack's loopback
// ones too, though nothing on 127.0.0.1 changed. On 2026-12-16 the Mac's Wi-Fi lost its address mid-run (configd:
// "network changed: v4(en0-:…)" at 17:01:11.629): 7 of the sign-in popup's 13 script and style requests, those still
// waiting for a connection, failed 10 ms later, the callback page never ran, and approval.spec's D471
// test waited 20 s for a close that could not come. No Hana code or test step could have done otherwise.
//
// A test can't stop the machine's network changing, and must not hide it with a retry or a longer wait (D985). What it
// can do is say so: tests/fixtures.ts `hostNetwork` collects such failures, and a failed test that had any carries this
// error beside its own, so its log names the cause instead of sending someone after a flake that isn't one.

/** Chromium's error text for a request dropped because the machine's network changed (net/base/net_error_list.h). */
export const NETWORK_CHANGED = 'net::ERR_NETWORK_CHANGED';

/** How many of the failed requests the message lists. */
const LISTED = 5;

/** Whether a `requestfailed` event's error text is the machine's network changing. */
export function isHostNetworkChange(errorText: string | null | undefined): boolean {
  return errorText === NETWORK_CHANGED;
}

/**
 * The note a failed test carries when requests of its context failed because the machine's network changed (`urls`,
 * in the order they failed); null when none did. Each URL without its query or fragment: a sign-in callback's
 * fragment holds the token.
 */
export function hostNetworkNote(urls: readonly string[]): string | null {
  if (urls.length === 0) return null;
  const shown = urls.slice(0, LISTED).map((u) => u.split(/[?#]/u)[0]);
  const more = urls.length > LISTED ? ` and ${urls.length - LISTED} more` : '';
  return (
    `The machine's network changed during this test (a Wi-Fi drop, a new address, a VPN): Chromium failed ` +
    `${urls.length} request${urls.length === 1 ? '' : 's'} with ${NETWORK_CHANGED}, loopback ones too ` +
    `(${shown.join(', ')}${more}). A failure after that is the machine's, not Hana's: rerun once the network is steady ` +
    `(apps/e2e/src/host-network.ts).`
  );
}
