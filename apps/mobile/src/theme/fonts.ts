// Geist Sans and Geist Mono for React Native (docs/DESIGN.md §3).
//
// **Why not the repo's own font packages.** apps/desktop already depends on `@fontsource-variable/geist` and
// `@fontsource-variable/geist-mono`, and they cannot be reused here: they ship **woff2 only**, and neither iOS's CoreText nor
// Android's font loader reads woff2 — expo-font takes .ttf and .otf. Converting the variable woff2 to a variable ttf would need
// fonttools plus a Brotli decoder in the build, and a *variable* ttf is not reliably instanced on iOS anyway (weight axes on
// variable fonts have been unreliable across RN releases), which would cost the 500 and 600 weights the design leans on.
//
// So the phone uses `@expo-google-fonts/geist` and `@expo-google-fonts/geist-mono`: the same families from Google Fonts,
// shipped as one **static ttf per weight**, which is what typography.ts is built around (a weight is a family, never a
// `fontWeight`). Same typefaces, same design, different container.

// Per-weight subpaths, never the package barrel: `@expo-google-fonts/geist`'s index requires all eighteen faces, and Metro's
// asset graph then ships every one of them. Measured with `expo export --platform ios`: the barrel adds ~3.3 MB of unused ttf
// to the bundle, the six subpaths below add ~550 KB.
import { Geist_400Regular } from '@expo-google-fonts/geist/400Regular';
import { Geist_500Medium } from '@expo-google-fonts/geist/500Medium';
import { Geist_600SemiBold } from '@expo-google-fonts/geist/600SemiBold';
import { GeistMono_400Regular } from '@expo-google-fonts/geist-mono/400Regular';
import { GeistMono_500Medium } from '@expo-google-fonts/geist-mono/500Medium';
import { GeistMono_600SemiBold } from '@expo-google-fonts/geist-mono/600SemiBold';
import { useFonts } from 'expo-font';

import { fontFamilies } from './typography';

/**
 * The six faces, keyed by the exact family names typeScale asks for. Keys and modules are paired here and nowhere else, so a
 * role that names a face nobody loaded is a type error rather than a silent fallback to San Francisco.
 */
export const FONT_MAP = {
  [fontFamilies.sans.regular]: Geist_400Regular,
  [fontFamilies.sans.medium]: Geist_500Medium,
  [fontFamilies.sans.semibold]: Geist_600SemiBold,
  [fontFamilies.mono.regular]: GeistMono_400Regular,
  [fontFamilies.mono.medium]: GeistMono_500Medium,
  [fontFamilies.mono.semibold]: GeistMono_600SemiBold,
} as const;

/**
 * Loads the faces and reports when the first frame may be drawn.
 *
 * Fonts are loaded at runtime rather than embedded through the `expo-font` config plugin, because that is the path that works
 * in a dev client without a native rebuild every time a weight is added. Embedding them is the phase-8 optimisation: it removes
 * this await from cold start entirely, at the cost of a prebuild.
 *
 * `ready` is true once the faces are in, **or** once loading has failed: a phone that cannot load Geist should still show the
 * app in the system face, not a splash screen for ever. The error is returned so a caller can log it.
 */
export function useMuxFonts(): { ready: boolean; error: Error | null } {
  const [loaded, error] = useFonts(FONT_MAP);
  return { ready: loaded || error != null, error };
}
