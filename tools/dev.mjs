import concurrently from 'concurrently';
import { existsSync } from 'node:fs';

const workspaces = ['server', 'fake-immich'];
for (const app of ['kiosk', 'admin']) if (existsSync(new URL(`../apps/${app}/package.json`, import.meta.url))) workspaces.push(app);
const { result } = concurrently(workspaces.map(name => ({ name, command: `npm run dev -w @frame/${name}` })), { killOthersOn: ['failure', 'success'] });
await result.catch(() => { process.exitCode = 1; });
