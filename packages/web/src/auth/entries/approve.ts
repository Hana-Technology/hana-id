// Entry of {authOrigin}/approve (built per env by scripts/build-auth-pages.ts).
import { BUILD_ENV } from '../../build-env.ts';
import { startApprovePage } from '../approve-page.ts';
import { pageStarted } from '../load-watch.ts';

// D1118: nothing runs unless the load watcher saw every file of this page load (load-watch.ts).
if (pageStarted(window)) {
  startApprovePage({ win: window, env: BUILD_ENV });
}
