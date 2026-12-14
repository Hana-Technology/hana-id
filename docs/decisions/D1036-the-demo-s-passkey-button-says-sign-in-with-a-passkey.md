### D1036. The demo's passkey button says Sign in with a passkey
- Date 2026-12-11 · Status: **chosen by the Tech Lead, 2026-12-11; built, not merged, not deployed (the button is hidden on every deployed demo: no manifest has the `passkey` block)** · Branch: `feat/passkey-6-3-sdk` (`apps/demo/index.html`) · Docs: `apps/demo/README.md`, `passkey-spec.md` (6.11, 6-3 as built) · Relates to D1027 (W1, W2)
- **Decision.** The hosted demo's passkey button says **Sign in with a passkey**, the same form as its "Sign in with email" and "Sign in with Google" beside it. The sign-in window's chooser (and Home's) keeps W1, "Continue with a passkey", beside "Continue with Google" and "Continue with email". The demo's progress line stays W2, "Use your passkey."; its "Last login" cell shows the time alone for a passkey sign-in (no note).
- **Why.** Each surface's buttons read alike: the demo's page says "Sign in with …", the window says "Continue with …".
- **Rejected.** W1 "Continue with a passkey" on the demo too (the first build reused it): the only button on the demo's page in another form.
- Address impact: **none**.
