#!/usr/bin/env node
// The `gate` job of .github/workflows/publish-sdk.yml: whether this run may build and publish, and which version.
// Publishing runs only from an SDK tag `sdk-v<x.y.z>` (docs/operations.md, Releasing the SDK packages); the version is
// the tag's. The job runs in no GitHub environment, so `secrets.NPM_TOKEN` here can only be a repository or
// organisation secret, which every branch's workflow could read: that fails the run (publishing uses npm trusted
// publishing, with no token).
//
// The controls are GitHub settings, not this file: a tag ruleset that lets only admins create, move or delete
// `sdk-v*` tags; the `npm-publish` environment, which starts the publish job only on an `sdk-v*` tag and only after a
// required reviewer approves it, for administrators too. This gate runs from the tag's own checkout, so a tag pushed by
// someone who bypassed those settings could carry a gate that says yes: it only catches a setup that lost one of them,
// and it fails closed (anything unreadable is a failure once the environment exists). Node's standard library only: the
// job runs it before any install.
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PUBLISH_ENVIRONMENT = 'npm-publish';
/** The environment's one deployment rule, a tag pattern; the ref must be a tag it matches. */
export const RELEASE_TAG_RULE = 'sdk-v*';
/** `refs/tags/sdk-v<x.y.z>` or `refs/tags/sdk-v<x.y.z>-<pre>`; group 1 is the version. */
export const RELEASE_REF = /^refs\/tags\/sdk-v((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?)$/u;
const SETUP = 'docs/operations.md, Releasing the SDK packages';

/** Rules a tag ruleset must hold for the release tags: no one but its bypass list creates, moves or deletes one. */
export const REQUIRED_TAG_RULES = ['creation', 'update', 'deletion'];
const RELEASE_TAG_REF = `refs/tags/${RELEASE_TAG_RULE}`;

/** Whether a ruleset's ref condition covers the release tags (an exact `refs/tags/sdk-v*` or `~ALL` include, no exclude). */
function coversReleaseTags(ruleset) {
  const cond = ruleset?.conditions?.ref_name;
  const include = Array.isArray(cond?.include) ? cond.include : [];
  const exclude = Array.isArray(cond?.exclude) ? cond.exclude : [];
  return exclude.length === 0 && (include.includes(RELEASE_TAG_REF) || include.includes('~ALL'));
}

/**
 * Problems with the tag rulesets: together the active tag rulesets covering `sdk-v*` must hold creation, update and
 * deletion. A ruleset's bypass list is returned only to someone who can edit it, which this job's token can't be: when
 * present, every entry must be the repository admin role (5) or an organisation admin; when absent it can't be checked
 * here (the npm set-up checks it by hand). The job's own token must not be able to bypass.
 * @param {unknown} rulesets each GET …/rulesets/{id} for the repository's tag rulesets; null when unreadable.
 * @returns {string[]}
 */
export function tagRulesetProblems(rulesets) {
  if (!Array.isArray(rulesets)) return ['the repository tag rulesets could not be read'];
  const covering = rulesets.filter((r) => r?.target === 'tag' && r?.enforcement === 'active' && coversReleaseTags(r));
  if (covering.length === 0) return [`no active tag ruleset covers ${RELEASE_TAG_REF}`];
  const problems = [];
  const held = new Set(covering.flatMap((r) => (Array.isArray(r.rules) ? r.rules.map((rule) => rule?.type) : [])));
  const missing = REQUIRED_TAG_RULES.filter((t) => !held.has(t));
  if (missing.length) problems.push(`the tag ruleset for ${RELEASE_TAG_REF} lacks the rule(s) ${missing.join(', ')}`);
  for (const r of covering) {
    const adminOnly = (a) => (a?.actor_type === 'RepositoryRole' && a?.actor_id === 5) || a?.actor_type === 'OrganizationAdmin';
    if (Array.isArray(r.bypass_actors) && !r.bypass_actors.every(adminOnly)) problems.push(`the tag ruleset "${r.name}" lets someone other than admins bypass it`);
    if (r.current_user_can_bypass !== undefined && r.current_user_can_bypass !== 'never') problems.push(`the tag ruleset "${r.name}" lets this workflow's token bypass it`);
  }
  return problems;
}

/**
 * @param {{ repoToken?: string, ref?: string, environment: unknown, branchPolicies: unknown, rulesets?: unknown }} o
 *   `environment`: GET …/environments/npm-publish, null when absent or unreadable; `branchPolicies`: its
 *   deployment-branch-policies (branch and tag rules alike), null when absent or unreadable; `rulesets`: the
 *   repository's tag rulesets in full (tagRulesetProblems), null when unreadable.
 * @returns {{ ready: boolean, version?: string, error?: string, notice?: string }} `error` fails the run; a `notice`
 *   alone skips publishing. `version` is set whenever the ref is a release tag.
 */
export function publishGate({ repoToken, ref, environment, branchPolicies, rulesets = null }) {
  if (repoToken) return { ready: false, error: `NPM_TOKEN is a repository or organisation secret: delete it (publishing needs no token; ${SETUP}).` };
  const version = RELEASE_REF.exec(ref ?? '')?.[1];
  if (!version) return { ready: false, error: `Publish from an SDK tag only (sdk-v<x.y.z>; this run is on ${ref}).` };
  if (!environment) return { ready: false, version, notice: `The ${PUBLISH_ENVIRONMENT} environment is not set up: nothing is published (${SETUP}).` };
  const policy = /** @type {{ deployment_branch_policy?: { custom_branch_policies?: boolean } | null }} */ (environment).deployment_branch_policy;
  const rules = /** @type {{ branch_policies?: { name?: string, type?: string }[] } | null} */ (branchPolicies)?.branch_policies;
  const tagsOnly = policy?.custom_branch_policies === true && rules?.length === 1 && rules[0]?.name === RELEASE_TAG_RULE && rules[0]?.type === 'tag';
  if (!tagsOnly) return { ready: false, version, error: `The ${PUBLISH_ENVIRONMENT} environment must allow deployments from the tag rule ${RELEASE_TAG_RULE} only (${SETUP}).` };
  const protection = /** @type {{ protection_rules?: { type?: string, reviewers?: unknown[] }[] }} */ (environment).protection_rules;
  const reviewed = Array.isArray(protection) && protection.some((r) => r?.type === 'required_reviewers' && Array.isArray(r.reviewers) && r.reviewers.length > 0);
  if (!reviewed) return { ready: false, version, error: `The ${PUBLISH_ENVIRONMENT} environment must have a required reviewer (${SETUP}).` };
  // GitHub returns this to any reader of a public repository, so a missing value is not a pass.
  if (/** @type {{ can_admins_bypass?: boolean }} */ (environment).can_admins_bypass !== false) return { ready: false, version, error: `The ${PUBLISH_ENVIRONMENT} environment must not let administrators bypass its protection rules (${SETUP}).` };
  const rulesetProblems = tagRulesetProblems(rulesets);
  if (rulesetProblems.length) return { ready: false, version, error: `Release tags must be protected by a tag ruleset (admins only): ${rulesetProblems.join('; ')} (${SETUP}).` };
  return { ready: true, version };
}

const parsed = (raw) => {
  try {
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const e = process.env;
  const out = publishGate({ repoToken: e.REPO_NPM_TOKEN, ref: e.GITHUB_REF, environment: parsed(e.ENVIRONMENT_JSON), branchPolicies: parsed(e.BRANCH_POLICIES_JSON), rulesets: parsed(e.RULESETS_JSON) });
  if (e.GITHUB_OUTPUT) appendFileSync(e.GITHUB_OUTPUT, `ready=${out.ready}\nversion=${out.version ?? ''}\n`);
  if (out.notice) console.log(`::notice::${out.notice}`);
  if (out.error) {
    console.log(`::error::${out.error}`);
    process.exitCode = 1;
  }
}
