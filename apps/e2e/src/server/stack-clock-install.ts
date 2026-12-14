// Imported by main.ts right after port-env: the stack's clock (stack-clock.ts) is in place before any other module runs.
import { installStackClock } from './stack-clock.ts';

installStackClock();
