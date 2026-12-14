import concurrently from 'concurrently';
import { existsSync } from 'node:fs';

const workspaces = ['server', 'fake-immich'];
if (existsSync(new URL('../apps/kiosk/package.json', import.meta.url))) workspaces.push('kiosk');
const { result } = concurrently(workspaces.map(name => ({ name, command: `npm run dev -w @frame/${name}` })), { killOthersOn: ['failure', 'success'] });
await result.catch(() => { process.exitCode = 1; });
