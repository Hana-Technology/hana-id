### D703. The console names its environment in the client snippet; the install line keeps `<version>`; audit details in words (proposed)
- Date 2026-11-11 · Status: **confirmed by the user 2026-11-11** · Built: `apps/console/src/bff.ts` (`envNameOf`, `GET /api/me` `envName`),
  `packages/console-core/src/partner.ts`, `apps/console/web/src/pages/app/Overview.tsx` (`clientSnippet`),
  `pages/Audit.tsx` (`detailValue`, `detailFields`, `keyLabel`)
- Decision: `GET /api/me` answers `envName`, the Worker's `ENV_NAME` (the manifest's `name`, which is what
  `createHana({ environment })` takes, `docs/integration.md` section 3), only when it has a manifest name's shape; the
  Getting started snippet (and its Copy) shows `environment: '<envName>',`, else the old placeholder and its comment.
  The install line keeps `<version>`: the console is built and deployed apart from SDK releases (a release is bumped on
  `develop` and packed from its tag), so a version read at build time can name a release the partner wasn't sent; the
  line now says to use the version in the file names. The Audit page's details: times under `…At`, `…From`, `…Until`
  keys as dates, null fields left out, true and false as yes and no, lists and objects as plain text, keys in words; the
  action code stays under each title and no key is hidden.
- Amended 2026-11-11 by D704 (**confirmed by the user 2026-11-11**): a null field reads "none" instead of being left
  out, because a field cleared to null is often the change itself (`settings.changed` writes `changed.googleWebClientId =
  null` when an app's Google client is cleared, so the row said "Settings changed" and nothing else; likewise `policyId`,
  `logoKey`); a string holding a separator (" · ", ", ", "; ", ": ") is quoted so a member-chosen value can't pose as
  another field; `…Start` keys and `asOf` are times too; values deeper than 8 levels read "…". The page and the feed
  digests share these words (`@hana-id/console-core` audit-words.ts), and the titles (D704).


Superseded by: `packages/console-core/src/audit-words.ts` `detailValue`: A null field reads "none"; a string holding a separator is quoted; `…Start` and `asOf` are times; 8 levels at most; shared with the feed digests (D704; confirmed by the user 2026-11-11) (was: D703: the Audit page's details leave null fields out)
