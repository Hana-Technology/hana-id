// Every check `pnpm smoke:live` runs, in order. A new check registers here.
import { CheckRegistry } from '../checks.ts';
import { personalSignCheck } from './personal-sign.ts';
import { windowChecks } from './window-checks.ts';

export const defaultChecks = (): CheckRegistry => windowChecks.reduce((r, c) => r.register(c), new CheckRegistry().register(personalSignCheck));
