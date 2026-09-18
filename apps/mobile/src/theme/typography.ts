// The type scale (docs/DESIGN.md §3), in the units React Native actually uses.
//
// Two differences from the renderer, and both change the numbers rather than the design:
//
//   - **Weights are families.** The Geist faces available to React Native are static TTFs, one per weight, so a 600-weight row is
//     `fontFamily: 'Geist_600SemiBold'` and not `fontWeight: '600'`. Setting `fontWeight` on a static face makes iOS synthesise a
//     fake bold that does not match the design and Android silently ignore it, so roles carry a family and never a weight.
//   - **lineHeight and letterSpacing are points.** CSS gives §3 a 1.55 ratio and a 0.06em tracking; RN wants absolute values, so
//     both are multiplied out here, once, against the role's own size.
//
// Pure TypeScript: no React Native import, so the scale is unit-testable.

import type { ColourTokens } from './tokens';

/** The five faces the design needs: sans 400/500/600 and mono 400/500 (DESIGN §3 lists no other weight). */
export const fontFamilies = Object.freeze({
  sans: Object.freeze({
    regular: 'Geist_400Regular',
    medium: 'Geist_500Medium',
    semibold: 'Geist_600SemiBold',
  }),
  mono: Object.freeze({
    regular: 'GeistMono_400Regular',
    medium: 'GeistMono_500Medium',
  }),
});

/** Every family name that must be loaded before the first frame (src/theme/fonts.ts). */
export const REQUIRED_FONT_FAMILIES: readonly string[] = Object.freeze([
  fontFamilies.sans.regular,
  fontFamilies.sans.medium,
  fontFamilies.sans.semibold,
  fontFamilies.mono.regular,
  fontFamilies.mono.medium,
]);

export interface TypeStyle {
  fontFamily: string;
  fontSize: number;
  lineHeight: number;
  letterSpacing?: number;
  textTransform?: 'uppercase';
  /** The colour token this role wears unless a screen says otherwise. Resolved against the active theme, never hard-coded. */
  colour: keyof ColourTokens;
}

export type TypeRole =
  | 'display'
  | 'pageTitle'
  | 'sessionTitle'
  | 'transcript'
  | 'ui'
  | 'secondary'
  | 'section'
  | 'meta'
  | 'mono'
  | 'monoStrong'
  | 'kbd';

/** Two decimal places: enough for a 13.5 px body at 1.55, and it keeps a style dump readable. */
const round = (value: number): number => Math.round(value * 100) / 100;

/** A CSS line-height ratio as RN points. */
const lh = (fontSize: number, ratio: number): number => round(fontSize * ratio);

/** CSS `em` tracking as RN points. */
const tracking = (fontSize: number, em: number): number => round(fontSize * em);

export const typeScale: Readonly<Record<TypeRole, TypeStyle>> = Object.freeze({
  // Onboarding and handoff titles. 28–30/600; the phone takes the lower end, because 30 px crowds a 390 pt screen.
  display: {
    fontFamily: fontFamilies.sans.semibold,
    fontSize: 28,
    lineHeight: lh(28, 1.2),
    letterSpacing: tracking(28, -0.01),
    colour: 'text',
  },
  pageTitle: {
    fontFamily: fontFamilies.sans.semibold,
    fontSize: 22,
    lineHeight: lh(22, 1.25),
    letterSpacing: tracking(22, -0.005),
    colour: 'text',
  },
  sessionTitle: {
    fontFamily: fontFamilies.sans.semibold,
    fontSize: 13.5,
    lineHeight: lh(13.5, 1.3),
    colour: 'text',
  },
  // The transcript body, and the one place glass must never sit behind (docs/REMOTE.md phase 4: legibility wins).
  transcript: {
    fontFamily: fontFamilies.sans.regular,
    fontSize: 13.5,
    lineHeight: lh(13.5, 1.55),
    colour: 'transcript',
  },
  ui: {
    fontFamily: fontFamilies.sans.medium,
    fontSize: 13,
    lineHeight: lh(13, 1.4),
    colour: 'text',
  },
  secondary: {
    fontFamily: fontFamilies.sans.regular,
    fontSize: 12,
    lineHeight: lh(12, 1.4),
    colour: 'text2',
  },
  section: {
    fontFamily: fontFamilies.sans.semibold,
    fontSize: 10.5,
    lineHeight: lh(10.5, 1.3),
    letterSpacing: tracking(10.5, 0.06),
    textTransform: 'uppercase',
    colour: 'text3',
  },
  meta: {
    fontFamily: fontFamilies.sans.regular,
    fontSize: 11,
    lineHeight: lh(11, 1.35),
    colour: 'text3',
  },
  // Paths, aliases, branches, code and diffs.
  mono: {
    fontFamily: fontFamilies.mono.regular,
    fontSize: 11.5,
    lineHeight: lh(11.5, 1.45),
    colour: 'text2',
  },
  monoStrong: {
    fontFamily: fontFamilies.mono.medium,
    fontSize: 11.5,
    lineHeight: lh(11.5, 1.45),
    colour: 'text',
  },
  // Shortcut glyphs. They exist on the phone for what the Mac would do, not for anything the phone can be told to do.
  kbd: {
    fontFamily: fontFamilies.mono.regular,
    fontSize: 10.5,
    lineHeight: lh(10.5, 1),
    colour: 'text3',
  },
});
