import { createApp } from './app/createApp.jsx';
import { createCloudflareRuntime } from './runtime/cloudflare.js';
import { isFeedRequest } from './services/library.js';
import { dispatch, protect } from './services/siteAccess.js';

export default {
    async fetch(request, env) {
        try {
            const serve = (req, legacy) => createApp(createCloudflareRuntime(env, legacy)).fetch(req, env);
            return protect(await dispatch(request, env, serve, isFeedRequest(request)));
        } catch {
            return protect(new Response('Temporarily unavailable', { status: 503 }));
        }
    }
};
