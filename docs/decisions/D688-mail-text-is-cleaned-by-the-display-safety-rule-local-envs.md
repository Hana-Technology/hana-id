### D688. Mail text is cleaned by the display-safety rule; local envs' loopback URLs pass
- Date 2026-11-10 · Status: from the security review (Low 2, Low 5), **confirmed by the user 2026-11-10** · Built: `packages/brand/src/email.ts` (`MAIL_INVISIBLE_SOURCE`, `isMailLoopbackHost`), `apps/admin/src/email/render.ts` (`oneLine`, `clean`)
- Decision: the layout and the admin Worker's mail text drop what `isDisplaySafeLine` refuses, by Unicode class (controls but tab and line feed, Cf, Co, Zl, Zp) plus the invisible fillers (U+034F, the Hangul and Khmer fillers, the Mongolian selectors, the braille blank U+2800, variation selectors), instead of a hand-written range list; one test per class. A button's or the logo's URL may be http on any host `@hana-id/env` `isLoopbackHost` accepts (a test keeps the two equal), so a `local*` env's mail isn't refused and its reserved budget isn't lost.
- Address impact: none.

