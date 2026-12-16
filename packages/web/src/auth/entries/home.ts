// Entry of {authOrigin}/home (built per env by scripts/build-auth-pages.ts): Hana Home.
import { BUILD_ENV } from '../../build-env.ts';
import { authApi } from '../api.ts';
import { homeApi } from '../home-api.ts';
import { homeEmailApi } from '../home-email.ts';
import { startHomePage } from '../home-page.ts';
import { nearReader } from '../near-rpc.ts';
import { pageStarted } from '../load-watch.ts';

// D1118: nothing runs unless the load watcher saw every file of this page load (load-watch.ts).
if (pageStarted(window)) {
  startHomePage({
    win: window,
    env: BUILD_ENV,
    api: homeApi(BUILD_ENV.apiUrl),
    relay: authApi(BUILD_ENV.apiUrl),
    near: nearReader(BUILD_ENV),
    // Email sign-in only in an env with an email issuer (and while the API says it is open).
    email: BUILD_ENV.emailIssuerUrl ? homeEmailApi(BUILD_ENV.emailIssuerUrl) : null,
  });
}
