#!/usr/bin/env node
// The `gate` job of .github/workflows/publish-sdk.yml: whether this run may build and publish, and which version.
// Publishing runs only from an SDK tag `sdk-v<x.y.z>` (docs/operations.md, Releasing the SDK packages); the version is
// the tag's. The job runs in no GitHub environment, so `secrets.NPM_TOKEN` here can only be a repository or
// organisation secret, which every branch's workflow could read: that fails the run (publishing uses npm trusted
// publishing, with no token). The publish job runs in the `npm-publish` environment, whose deployment rule (tags
// `sdk-v*` only) GitHub enforces before the job starts, however the workflow file was edited on a branch; this gate
// only catches a setup that lost that protection. Node's standard library only: the job runs it before any install.
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PUBLISH_ENVIRONMENT = 'npm-publish';
/** The environment's one deployment rule, a tag pattern; the ref must be a tag it matches. */
export const RELEASE_TAG_RULE = 'sdk-v*';
/** `refs/tags/sdk-v<x.y.z>` or `refs/tags/sdk-v<x.y.z>-<pre>`; group 1 is the version. */
export const RELEASE_REF = /^refs\/tags\/sdk-v((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?)$/u;
const SETUP = 'docs/operations.md, Releasing the SDK packages';

/**
 * @param {{ repoToken?: string, ref?: string, environment: unknown, branchPolicies: unknown }} o
 *   `environment`: GET …/environments/npm-publish, null when absent or unreadable; `branchPolicies`: its
 *   deployment-branch-policies (branch and tag rules alike), null when absent or unreadable.
 * @returns {{ ready: boolean, version?: string, error?: string, notice?: string }} `error` fails the run; a `notice`
 *   alone skips publishing. `version` is set whenever the ref is a release tag.
 */
export function publishGate({ repoToken, ref, environment, branchPolicies }) {
  if (repoToken) return { ready: false, error: `NPM_TOKEN is a repository or organisation secret: delete it (publishing needs no token; ${SETUP}).` };
  const version = RELEASE_REF.exec(ref ?? '')?.[1];
  if (!version) return { ready: false, error: `Publish from an SDK tag only (sdk-v<x.y.z>; this run is on ${ref}).` };
  if (!environment) return { ready: false, version, notice: `The ${PUBLISH_ENVIRONMENT} environment is not set up: nothing is published (${SETUP}).` };
  const policy = /** @type {{ deployment_branch_policy?: { custom_branch_policies?: boolean } | null }} */ (environment).deployment_branch_policy;
  const rules = /** @type {{ branch_policies?: { name?: string, type?: string }[] } | null} */ (branchPolicies)?.branch_policies;
  const tagsOnly = policy?.custom_branch_policies === true && rules?.length === 1 && rules[0]?.name === RELEASE_TAG_RULE && rules[0]?.type === 'tag';
  if (!tagsOnly) return { ready: false, version, error: `The ${PUBLISH_ENVIRONMENT} environment must allow deployments from the tag rule ${RELEASE_TAG_RULE} only (${SETUP}).` };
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
  const out = publishGate({ repoToken: e.REPO_NPM_TOKEN, ref: e.GITHUB_REF, environment: parsed(e.ENVIRONMENT_JSON), branchPolicies: parsed(e.BRANCH_POLICIES_JSON) });
  if (e.GITHUB_OUTPUT) appendFileSync(e.GITHUB_OUTPUT, `ready=${out.ready}\nversion=${out.version ?? ''}\n`);
  if (out.notice) console.log(`::notice::${out.notice}`);
  if (out.error) {
    console.log(`::error::${out.error}`);
    process.exitCode = 1;
  }
}
