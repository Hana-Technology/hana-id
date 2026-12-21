// Every check `pnpm smoke:live` runs, in order. A new check registers here.
import { CheckRegistry } from '../checks.ts';
import { personalSignCheck } from './personal-sign.ts';
import { previewChecks } from './preview.ts';
import { windowChecks } from './window-checks.ts';

/** personal_sign and the window checks first (no provider call), then the preview checks. */
export const defaultChecks = (): CheckRegistry => [...windowChecks, ...previewChecks].reduce((r, c) => r.register(c), new CheckRegistry().register(personalSignCheck));
