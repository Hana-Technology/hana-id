// Every check `pnpm smoke:live` runs, in order. A new check registers here.
import { CheckRegistry } from '../checks.ts';
import { personalSignCheck } from './personal-sign.ts';
import { previewChecks } from './preview.ts';

export const defaultChecks = (): CheckRegistry => {
  const r = new CheckRegistry().register(personalSignCheck);
  for (const c of previewChecks) r.register(c);
  return r;
};
