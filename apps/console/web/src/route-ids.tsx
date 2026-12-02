// The ids the console's addresses carry (D952): `/orgs/:org/apps/:app`, `/actions/:id`, `/cancel/:changeId`, … Every
// one is checked here, in one place, against the shape the server issues (console-core's id-patterns, the patterns
// the server's own checks are built from) before any page reads it. React Router decodes a param (`%2F` becomes `/`),
// so without this an address like `/orgs/org_a/apps/..%2F..%2Fx` would put `../../x` into an API path, and the
// browser would resolve it to another endpoint. A malformed id shows "There's no page here" and nothing is fetched.
// API paths are then built by api.ts `apiPath`, which encodes every segment as well.
import { ACTION_ID_RE, APP_ID_RE, CHANGE_ID_RE, LABEL_ID_RE, ORG_ID_RE, OWNER_GRANT_ID_RE, PLATFORM_KEY_ID_RE, SCOPE_ID_RE, STATEMENT_MONTH_RE } from '@hana-id/console-core/id-patterns';
import { type ReactNode, useLayoutEffect } from 'react';
import { Link, Outlet, useParams } from 'react-router';
import { AuthCard } from './pages/SignIn.tsx';
import { Callout } from './ui.tsx';

/** Each route param's name (App.tsx) and the shape its value must have. A param named in no entry is refused. */
export const PARAM_SHAPES = {
  org: (v: string) => ORG_ID_RE.test(v),
  app: (v: string) => APP_ID_RE.test(v),
  /** `/cancel/:changeId` takes a guarded change or a label version; the other pages narrow it to `gc_` themselves. */
  changeId: (v: string) => CHANGE_ID_RE.test(v),
  grantId: (v: string) => OWNER_GRANT_ID_RE.test(v),
  keyId: (v: string) => PLATFORM_KEY_ID_RE.test(v),
  /** A fresh sign-in's action (`/actions/:id`). */
  id: (v: string) => ACTION_ID_RE.test(v),
  scope: (v: string) => SCOPE_ID_RE.test(v),
  month: (v: string) => STATEMENT_MONTH_RE.test(v),
  /** A request labels entry, or `new` (the form for a new one). */
  labelId: (v: string) => v === 'new' || LABEL_ID_RE.test(v),
} as const satisfies Record<string, (v: string) => boolean>;

export type ParamName = keyof typeof PARAM_SHAPES;

/** Whether every param of the address has its shape (the `*` of an unknown page is no id: nothing reads it). */
export function paramsWellFormed(params: Readonly<Record<string, string | undefined>>): boolean {
  return Object.entries(params).every(([name, value]) => name === '*' || value === undefined || (Object.hasOwn(PARAM_SHAPES, name) && PARAM_SHAPES[name as ParamName](value)));
}

/**
 * The page's ids from the address, by name: `const { org, app } = useIds('org', 'app')`. CheckIds has already shown
 * "There's no page here" for a malformed one, so a page never sees one; a name its route doesn't have is a bug and
 * throws.
 */
export function useIds<K extends ParamName>(...names: K[]): Record<K, string> {
  const params = useParams();
  const out = {} as Record<K, string>;
  for (const name of names) {
    const value = params[name];
    if (value === undefined || !PARAM_SHAPES[name](value)) throw new Error(`useIds: no well-formed :${name} here`);
    out[name] = value;
  }
  return out;
}

const NO_PAGE = 'There’s no page here';

/** The words of "There's no page here" (NotFound.tsx inside an organisation, CheckIds before one). */
export function NoPageWords({ org }: { org: string | undefined }) {
  return (
    <p>
      The link may be mistyped or out of date. {org !== undefined ? <Link to={`/orgs/${org}`}>Go to your apps</Link> : <Link to="/">Go to the console</Link>}
    </p>
  );
}

/** An emailed link that can't be used as it is (no token, or an id cut short or with something after it). */
export function IncompleteLink({ title, children }: { title: string; children: ReactNode }) {
  return (
    <AuthCard title={title}>
      <Callout tone="danger" role="alert">
        {children}
      </Callout>
    </AuthCard>
  );
}

/**
 * The layout route around every route (App.tsx): the page when every id in the address is well formed. Else no
 * request at all (not even the session's: the frame isn't drawn), the fragment dropped from the address bar and
 * history (an emailed link's `#t=` token is never kept, whatever its id), and either "There's no page here" on its
 * own card or, for an emailed link's route, `incomplete`: that page's own title and "This link is incomplete" words.
 *
 * It sees the ids of the routes inside it because React Router gives a layout route the params of the whole match
 * (each match's `params` is the one object filled from the outermost route to the innermost). If a router version
 * ever stopped doing that, a nested id (`:app`, `:labelId`, `:changeId` under an app) would reach its page unchecked:
 * `web/test/route-ids.test.tsx` "a malformed or encoded id in the address" would then see requests for those
 * addresses and fail.
 */
export function CheckIds({ incomplete }: { incomplete?: ReactNode }) {
  const params = useParams();
  const ok = paramsWellFormed(params);
  useLayoutEffect(() => {
    if (!ok && window.location.hash) window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
  }, [ok]);
  if (ok) return <Outlet />;
  if (incomplete !== undefined) return incomplete;
  const org = params.org !== undefined && PARAM_SHAPES.org(params.org) ? params.org : undefined;
  return (
    <AuthCard title={NO_PAGE}>
      <NoPageWords org={org} />
    </AuthCard>
  );
}
