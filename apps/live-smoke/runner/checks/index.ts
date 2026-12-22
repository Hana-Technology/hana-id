// Every check `pnpm smoke:live` runs, in order. A new check registers here.
import { CheckRegistry } from '../checks.ts';
import { personalSignCheck } from './personal-sign.ts';
import { loginPolicyCheck, previewChecks } from './preview.ts';
import { windowChecks } from './window-checks.ts';

/** personal_sign and the window checks first (no provider call), then /login's policy and the preview checks. */
export const defaultChecks = (): CheckRegistry => [...windowChecks, loginPolicyCheck, ...previewChecks].reduce((r, c) => r.register(c), new CheckRegistry().register(personalSignCheck));
