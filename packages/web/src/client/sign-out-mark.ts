// The page-side sign-out mark (D1020). `hana.logout()` (and so wagmi's disconnect, `wallet_revokePermissions`, and the
// Stellar module's disconnect) writes it in the page's own localStorage, synchronously, before anything is sent to the
// vault: a page that reloads before the vault ran the sign-out (wagmi waits 100 ms for it; a vault still starting has
// not even been told) leaves the mark, and the next client of the same app on this origin sends the sign-out to the
// vault before anything else and shows no restored sign-in meanwhile.
//
// The key names the vault origin and the app's publishable key (both public); the value is a random token, so a client
// only ever removes its own mark, never one a later sign-out wrote. No user data. A browser that refuses localStorage
// (private modes, a sandboxed page) simply has no mark: sign-out works as before D1020.
//
// Only this origin's scripts can write it, and a script on the partner's own page that plants one only signs the user
// out, which it can do anyway with `hana.logout()`.
import { randomHex } from './random.ts';

export const SIGN_OUT_MARK_PREFIX = 'hana.signed-out.';

/** A token is 32 hex characters; anything else stored under the key still counts as a mark (it is replaced or removed). */
const TOKEN_BYTES = 16;

export class SignOutMark {
  readonly key: string;
  readonly #win: Window;

  constructor(win: Window, vaultOrigin: string, publishableKey: string) {
    this.#win = win;
    this.key = `${SIGN_OUT_MARK_PREFIX}${vaultOrigin}|${publishableKey}`;
  }

  #storage(): Storage | null {
    try {
      return this.#win.localStorage ?? null;
    } catch {
      return null;
    }
  }

  /** The mark standing now (its token), or null: none, or a browser that refuses localStorage. */
  read(): string | null {
    try {
      return this.#storage()?.getItem(this.key) ?? null;
    } catch {
      return null;
    }
  }

  /** Writes a new mark, synchronously; returns its token, or null when the browser refused. */
  set(): string | null {
    try {
      const storage = this.#storage();
      if (!storage) return null;
      const token = randomHex(TOKEN_BYTES);
      storage.setItem(this.key, token);
      return token;
    } catch {
      return null;
    }
  }

  /** Removes the mark if it is still `token`'s (a later sign-out's mark is left for that sign-out). */
  clearIf(token: string | null): void {
    if (token === null) return;
    try {
      const storage = this.#storage();
      if (storage && storage.getItem(this.key) === token) storage.removeItem(this.key);
    } catch {
      // Left: the next client sends one more sign-out.
    }
  }

  /** Removes the mark, whoever wrote it: a sign-in the user just finished is newer than any sign-out. */
  clear(): void {
    try {
      this.#storage()?.removeItem(this.key);
    } catch {
      // As above.
    }
  }
}
