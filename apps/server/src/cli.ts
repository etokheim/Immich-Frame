import { serve } from '@hono/node-server';
import { readConfig } from './config.js';
import { createServer } from './index.js';

const config = readConfig();
const {app,service} = createServer({config});
const server = serve({fetch:app.fetch,hostname:config.host,port:config.port}, ({port}) => {
  // Only for ephemeral loopback sessions without an explicit public origin.
  if (config.port === 0 && config.host === '127.0.0.1' && process.env.APP_URL === undefined) {
    config.appUrl = `http://127.0.0.1:${port}`;
  }
  console.log(`Frame server listening on port ${port}`);
});
let closing = false;
for (const signal of ['SIGINT','SIGTERM'] as const) process.on(signal, () => {
  if (closing) return;
  closing = true;
  server.close();
  void service.close().finally(() => { if ('closeAllConnections' in server) server.closeAllConnections(); });
});
