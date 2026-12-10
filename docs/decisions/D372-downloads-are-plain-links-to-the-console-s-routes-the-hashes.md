### D372. Downloads are plain links to the console's routes; the hashes beside them; the ledger at the statement's as_of
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built: `web/src/pages/Statements.tsx` · Source: spec
  "Monthly statements" ("partners download the same files read-only … with the sha256 beside them"), "Ledger CSV", D92,
  D326
- Decision:
  - The statement CSV and PDF and the ledger CSV are `<a href download>` links to `/api/orgs/:org/statements/:month.csv`,
    `.pdf` and `/ledger/:month.csv`: the browser follows them with the `SameSite=Strict` session cookie (a same-origin
    GET, no CSRF header needed) and saves what the Worker sends. The SPA never fetches a file, builds a blob or computes
    a hash, so what is saved is exactly what the Worker checked against Neon's sha256.
  - The CSV's sha256 (the statement hash) and the PDF's are printed beside the links with the `shasum -a 256` check.
    The PDF link appears only when the statement has a PDF.
  - The ledger CSV of a month with a statement is linked at that statement's `asOf` (`?asOf=`), so its final gas sums
    to the statement's Tgas and NEAR (spec "Ledger CSV"); any other month's is as of now. The page says what an
    `# incomplete` last line means.
  - A refused download (a session that ended, a missing or tampered file) shows as a failed download in the browser,
    or in some browsers saves the error's JSON under the file's name; the page can't show the error without fetching
    the file itself. Accepted: the routes refuse only on faults, and reloading the page shows the session state.
- Rejected: fetching the file and saving a blob (the browser would build the file; it also needs the whole ledger in
  memory); a check request before each download (one more read of the rate-limited RPC per click).

