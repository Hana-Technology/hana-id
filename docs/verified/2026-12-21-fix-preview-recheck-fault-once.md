# Verified on 2026-12-21: `fix/preview-recheck-fault-once`

- `docs/architecture.md`: the approval preview's re-check paragraph checked against `packages/web/src/auth/preview/window-preview.ts`: a re-check fault (a view that couldn't be built, or a throw before the fresh result is kept) holds a press at most once, the next press within 10 s goes, a stopped window never goes (not merged, not deployed)
