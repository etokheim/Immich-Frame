import { serve } from '@hono/node-server';
import { createFakeImmich } from './index.js';

serve({ fetch: createFakeImmich({admin: true}).fetch, hostname: '127.0.0.1', port: Number(process.env.FAKE_IMMICH_PORT ?? 3901) }, ({port}) => {
  console.log(`Fake Immich listening on http://127.0.0.1:${port}`);
});
