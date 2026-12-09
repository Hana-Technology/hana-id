// The stack's `/__e2e/instant-signin` control is counted (D982 piece 7): the env's switch is one, and the suite's
// instant sign-in tests run in parallel, each turning it on and then off in its `finally`. It stays on while more `on`
// than `off` came. `{reset: true}` (global-setup, at the start of every Playwright run) makes the count 0: an `on`
// whose `off` never came (a worker killed before its `finally`, a Ctrl-C) doesn't outlive the run on a reused stack.

/** The next count for `body` (`{on: boolean}` or `{reset: true}`), or null for any other body. */
export function switchHolders(count: number, body: unknown): number | null {
  if (typeof body !== 'object' || body === null) return null;
  const b = body as { on?: unknown; reset?: unknown };
  if (b.reset === true && b.on === undefined) return 0;
  if (typeof b.on !== 'boolean' || b.reset !== undefined) return null;
  return b.on ? count + 1 : Math.max(0, count - 1);
}
