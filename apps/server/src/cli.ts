import { serve } from '@hono/node-server';
import { readConfig } from './config.js';
import { createServer } from './index.js';

const config = readConfig();
const {app,service} = createServer({config});
const server = serve({fetch:app.fetch,hostname:config.host,port:config.port}, ({port}) => console.log(`Frame server listening on port ${port}`));
let closing = false;
for (const signal of ['SIGINT','SIGTERM'] as const) process.on(signal, () => {
  if (closing) return;
  closing = true;
  server.close();
  void service.close().finally(() => { if ('closeAllConnections' in server) server.closeAllConnections(); });
});
