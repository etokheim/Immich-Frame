/// <reference types="vite/client" />
import { expect, it } from 'vitest';
import { BUILT_IN_THEMES, type AdminTheme } from '@frame/shared';

type Theme = {manifest:AdminTheme};
const entries = import.meta.glob<Theme>('../../../themes/*/src/index.ts',{import:'default',eager:true});

it('advertises exactly the built-in theme manifests', () => {
  const byId = (a: AdminTheme, b: AdminTheme) => a.id.localeCompare(b.id);
  const manifests = Object.entries(entries).map(([path,{manifest:{id,name,role,tone}}]) => {
    expect(path.split('/').at(-3)).toBe(id);
    return {id,name,role,tone};
  }).sort(byId);
  expect(manifests).not.toHaveLength(0);
  expect([...BUILT_IN_THEMES].sort(byId)).toEqual(manifests);
});
