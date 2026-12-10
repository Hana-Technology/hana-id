### D301. Upload order: cheap checks, the decoder's `info`, then `getApp`, then the paid transform; the replaced logo is the one at the CAS version
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built: `apps/console/src/logo.ts`, `src/cron.ts`
  `purgeLogos`, `src/limits.ts` (`logo`)
- Decision:
  - **Order.** First the bytes (size, magic bytes, container; D302), then `IMAGES.info` (type, size, shape), then
    `ConsoleRpc.getApp`. getApp refuses another org's app or a deleted one (`not_found`) and a stale screen
    (`version_conflict`) before any transform, and it names the logo being replaced. After that come the transform
    and the output checks (D303). Then the `logo_objects` row (upserted, `replaced_at = NULL`), then `LOGOS.put`
    (`image/png`, with R2's own sha256 check), then `ConsoleRpc.setLogo` at the same `expectedVersion`.
  - **Replaced object.** Only after `setLogo` succeeds is the key getApp named at that version marked
    `replaced_at = now`. The CAS makes it exactly the key the pointer left, so two quick uploads can never mark the
    current logo. Re-uploading the current image changes nothing (no version, no `app_changes` row).
  - **Failures after the put** (a `setLogo` refusal) leave one object with an unmarked row: storage only, never a
    broken logo. The outcome is audited (`app.logo_set` / `app.logo_removed`, `failed` with the code). A key isn't
    marked on failure, since a concurrent upload of the same image could make it current.
  - **Purge order** (amends C7's `purgeLogos`). It deletes the due rows first (`DELETE … RETURNING`, only while
    still marked and past 30 days), then those objects. If the object delete fails, it puts the rows back
    (`INSERT OR IGNORE`, so an upload in between wins), and the next hour retries. Whatever the timing, an upload
    that un-marks a key keeps both the key and its object. One narrow window remains: an identical re-upload whose
    `put` lands between the purge's row delete and its object delete. That loses the object, the files Worker
    answers 404, the page shows the name alone, and a new upload repairs it.
  - **Limit.** Uploads are capped at 10 a minute per org, on the console's existing rate-limit binding
    (`console-logo:<org>`). Each upload is a paid transform. The ConsoleRpc budget applies as well (getApp 4 +
    setLogo 4 statements).
  - **Removal** (`removeAppLogo`, `logoRemoveRoute`): getApp, then `setLogo(null)`, then the old key is marked. The
    spec lists no removal route: C10 wires the control.
- Rejected: `setLogo` returning the previous key (one RPC fewer, but a stale or foreign app is refused only after the
  transform and the put); marking every other object of the app on success (a race can mark the current logo);
  objects first in the purge (C7's order: an un-mark between the select and the delete loses the current logo).


Amends: D244
