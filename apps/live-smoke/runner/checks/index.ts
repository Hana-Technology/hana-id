// Every check `pnpm smoke:live` runs, in order. A new check registers here.
import { CheckRegistry } from '../checks.ts';
import { personalSignCheck } from './personal-sign.ts';

export const defaultChecks = (): CheckRegistry => new CheckRegistry().register(personalSignCheck);
