import type { ThemeModule } from "@frame/theme-api";
import galleriveggen from "@frame/theme-galleriveggen";
import kino from "@frame/theme-kino";
import kjokkenbordet from "@frame/theme-kjokkenbordet";

/** Built-in, verified themes bundled with the kiosk. */
export const builtinThemes: Record<string, ThemeModule> = {
  [galleriveggen.manifest.id]: galleriveggen,
  [kino.manifest.id]: kino,
  [kjokkenbordet.manifest.id]: kjokkenbordet,
};
