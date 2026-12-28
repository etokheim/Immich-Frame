/// <reference types="vite/client" />
/** Bundled music (decision 0023): `music/<theme id>-<n>.mp3`. A theme without files is silent. */
const files = import.meta.glob<string>("./music/*.mp3", { eager: true, query: "?url", import: "default" });

export const builtinMusic: Record<string, string[]> = {};
for (const path of Object.keys(files).sort()) {
  const theme = /\/([\w-]+)-\d+\.mp3$/.exec(path)?.[1];
  if (theme) (builtinMusic[theme] ??= []).push(files[path]!);
}
