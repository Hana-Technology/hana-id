// Entry: the real partner client against the configuration vite.config.ts baked in.
import { createHana } from '@hana-id/web';
import { startLiveSmoke } from './page.ts';

const root = document.getElementById('app');
if (root) startLiveSmoke({ config: __HANA_LIVE_SMOKE__, createClient: createHana, root });
