// Entry of {authOrigin}/login (built per env by scripts/build-auth-pages.ts). The page makes no API call (D77).
import { BUILD_ENV } from '../../build-env.ts';
import { startLoginPage } from '../login-page.ts';
import { pageStarted } from '../load-watch.ts';

// D1118: nothing runs unless the load watcher saw every file of this page load (load-watch.ts).
if (pageStarted(window)) {
  startLoginPage({ win: window, env: BUILD_ENV });
}
