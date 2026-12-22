// The sign-in window's head start for a first Google sign-in: as soon as the window holds Google's access token, it goes to
// the email issuer (`POST {issuer}/v1/email/google-seen`), about a second before the wallet page signs in. The issuer asks
// Google for the address, so it is known by the time a new wallet needs it (Google and email with the same address open
// the same wallet). The answer never says anything, and nobody waits for it: a lost one only means the wallet page asks
// again itself.
//
// SECURITY: the body is the access token (email scope only, ends within the hour); nothing here logs it or puts it in an
// error. `keepalive`: the window goes on to its next page at once, and that must not cancel the request.

/** Sends the head start; never throws, never rejects, returns at once. */
export function sendGoogleSeen(issuerUrl: string, accessToken: string, fetchFn: typeof fetch = (...args) => fetch(...args)): void {
  try {
    void fetchFn(`${new URL(issuerUrl).origin}/v1/email/google-seen`, {
      method: 'POST',
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      keepalive: true,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ accessToken }),
    }).then(
      (res) => void res.body?.cancel().catch(() => undefined),
      () => undefined,
    );
  } catch {
    // The wallet page's own request still brings the address.
  }
}
