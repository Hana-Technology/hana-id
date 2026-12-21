# Verified on 2026-12-21: `fix/preview-recheck-fault-once`

- `docs/architecture.md`: the approval preview's re-check paragraph checked against `packages/web/src/auth/preview/window-preview.ts`: a re-check fault (a view that couldn't be built, or a throw before the fresh result is kept or shown) holds a press once with the amber line when nothing fresh is on show, a fresh result never shown is never kept, the next press within 10 s goes, no bump when even the amber line can't be shown, a worse view on show stays, a stopped window never goes (not merged, not deployed)
