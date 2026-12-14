import type { ThemeModule } from "@frame/theme-api";
import galleriveggen from "@frame/theme-galleriveggen";

/** Built-in, verified themes bundled with the kiosk. */
export const builtinThemes: Record<string, ThemeModule> = {
  [galleriveggen.manifest.id]: galleriveggen,
};
