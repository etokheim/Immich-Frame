import { randomBytes } from 'node:crypto';
import { FRAME_KEY } from '@frame/fake-immich';
import { requests } from './http.js';

const base = process.env.APP_URL ?? 'http://localhost:3000';
const username = process.env.DEV_ADMIN_USERNAME ?? 'admin';
const provided = process.env.DEV_ADMIN_PASSWORD;
const password = provided ?? randomBytes(18).toString('base64url');
const fake = process.env.DEV_IMMICH_URL ?? `http://127.0.0.1:${process.env.FAKE_IMMICH_PORT ?? 3901}`;
const req = requests(base);

async function main() {
  const {required} = await (await req('/api/auth/onboarding',200)).json() as {required:boolean};
  if (required) {
    await req('/api/auth/onboarding',201,'POST',{username,password});
    console.log(`Development admin: ${username}${provided ? '' : ` (generated password: ${password})`}`);
  } else {
    if (!provided) throw new Error('An admin already exists; set DEV_ADMIN_PASSWORD to seed another frame');
    await req('/api/auth/login',200,'POST',{username,password});
  }
  const frame = await (await req('/api/frames',201,'POST',{name:'Bileteramma (utvikling)'})).json() as {id:string;displayUrl:string};
  await req(`/api/frames/${frame.id}/immich`,200,'PUT',{url:fake,apiKey:FRAME_KEY});
  await req(`/api/frames/${frame.id}/sync`,200,'POST');
  console.log(frame.displayUrl);
}
main().catch(e => { console.error(e instanceof Error ? e.message : 'Seed failed'); process.exitCode = 1; });
