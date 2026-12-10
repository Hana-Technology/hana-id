### D691. A check that got no answer is reused for 5 seconds
- Date 2026-11-10 · Status: built from the review's Low 2 (asked for by the user 2026-11-10) · Built: `SHARE_NO_ANSWER_REUSE_MS`, `shareNoAnswer`
- Decision: while reads fail, sign requests in a row within 5 s of a check that got no answer reuse it (the grace decides) instead of each sending a new one.

