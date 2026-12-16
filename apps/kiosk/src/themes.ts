import type { ThemeModule } from "@frame/theme-api";
import galleriveggen from "@frame/theme-galleriveggen";
import kino from "@frame/theme-kino";
import lysbilete from "@frame/theme-lysbilete";
import stille from "@frame/theme-stille";

/** Built-in, verified themes bundled with the kiosk. */
export const builtinThemes: Record<string, ThemeModule> = {
  [galleriveggen.manifest.id]: galleriveggen,
  [kino.manifest.id]: kino,
  [stille.manifest.id]: stille,
  [lysbilete.manifest.id]: lysbilete,
};
