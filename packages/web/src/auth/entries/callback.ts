// Entry of {authOrigin}/login/callback (built per env by scripts/build-auth-pages.ts).
import { BUILD_ENV } from '../../build-env.ts';
import { authApi } from '../api.ts';
import { runCallbackPage } from '../callback-page.ts';
import { sendGoogleSeen } from '../google-seen.ts';
import { startPage } from '../load-watch.ts';

// D1118: nothing runs unless the load watcher saw every file of this page load (load-watch.ts).
startPage(window, () => {
  const { emailIssuerUrl } = BUILD_ENV;
  void runCallbackPage({
    win: window,
    api: authApi(BUILD_ENV.apiUrl),
    authOrigin: BUILD_ENV.authOrigin,
    vaultOrigin: BUILD_ENV.vaultOrigin,
    ...(emailIssuerUrl ? { googleSeen: (accessToken: string) => sendGoogleSeen(emailIssuerUrl, accessToken) } : {}),
  });
});
