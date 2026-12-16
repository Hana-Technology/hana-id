// Entry of {authOrigin}/share-email (built per env by scripts/build-auth-pages.ts; D411).
import { BUILD_ENV } from '../../build-env.ts';
import { authApi } from '../api.ts';
import { startSharePage } from '../share-page.ts';
import { pageStarted } from '../load-watch.ts';

// D1118: nothing runs unless the load watcher saw every file of this page load (load-watch.ts).
if (pageStarted(window)) {
  startSharePage({ win: window, env: BUILD_ENV, api: authApi(BUILD_ENV.apiUrl) });
}
