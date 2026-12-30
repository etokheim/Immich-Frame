import type { ThemeModule } from "@frame/theme-api";
import galleriveggen from "@frame/theme-galleriveggen";
import kino from "@frame/theme-kino";
import jul from "@frame/theme-jul";
import nyttar from "@frame/theme-nyttar";
import bursdag from "@frame/theme-bursdag";
import kjokkenbordet from "@frame/theme-kjokkenbordet";
import lysbilete from "@frame/theme-lysbilete";
import stille from "@frame/theme-stille";

/** Built-in, verified themes bundled with the kiosk. */
export const builtinThemes: Record<string, ThemeModule> = {
  [galleriveggen.manifest.id]: galleriveggen,
  [kino.manifest.id]: kino,
  [jul.manifest.id]: jul,
  [nyttar.manifest.id]: nyttar,
  [bursdag.manifest.id]: bursdag,
  [kjokkenbordet.manifest.id]: kjokkenbordet,
  [stille.manifest.id]: stille,
  [lysbilete.manifest.id]: lysbilete,
};
