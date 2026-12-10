### D673. No hosted logo in mail; the wordmark is text (superseded by D685)
- Date 2026-11-10 · Status: decided while building, **confirmed by the user 2026-11-10**, then **superseded the same day by D685** (the user chose a hosted logo with the wordmark as its fallback)
- Decision: no image in any mail: "Hana ID" as styled text.
- Why: a remote image is a request at open time, the shape of a tracking pixel (it tells the host when and roughly where a mail was opened); many clients block remote images by default (the logo would show as a broken box or alt text), and Gmail proxies them. An inline (`cid:`) or `data:` image adds size and is unevenly supported. SVG isn't supported in most clients.
- Option (if the user wants the mark): a 2x PNG of the mark hosted on a Hana origin with no cookies and no logging of requests (e.g. the files Worker), with `alt="Hana"`, width and height set, and a test that it's the only remote resource. Trade-off: brand recognition and a little phishing resistance against an open-time request per mail and a broken image where blocked.


Superseded by: `packages/brand/src/email.ts` `header`: The designed mails show the hosted logo, "Hana ID" its styled fallback (D685) (was: D673: no image in any mail; the wordmark is text)
