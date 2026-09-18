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

/**
 * The six faces the design needs: sans 400/500/600 and mono 400/500/600.
 *
 * DESIGN §3 lists no mono 600 — the desktop never sets one. The phone does: the pairing screen's six digits are 26 px of
 * Geist Mono at 600 (the one place in the app where a number is read off one screen and typed on another), and at that size a
 * 500 is visibly the wrong stroke. It is one more static ttf out of the same package, not a new dependency.
 */
export const fontFamilies = Object.freeze({
  sans: Object.freeze({
    regular: 'Geist_400Regular',
    medium: 'Geist_500Medium',
    semibold: 'Geist_600SemiBold',
  }),
  mono: Object.freeze({
    regular: 'GeistMono_400Regular',
    medium: 'GeistMono_500Medium',
    semibold: 'GeistMono_600SemiBold',
  }),
});

/** Every family name that must be loaded before the first frame (src/theme/fonts.ts). */
export const REQUIRED_FONT_FAMILIES: readonly string[] = Object.freeze([
  fontFamilies.sans.regular,
  fontFamilies.sans.medium,
  fontFamilies.sans.semibold,
  fontFamilies.mono.regular,
  fontFamilies.mono.medium,
  fontFamilies.mono.semibold,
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
  | 'screenTitle'
  | 'sheetTitle'
  | 'sessionTitle'
  | 'transcript'
  | 'body'
  | 'paragraph'
  | 'ui'
  | 'secondary'
  | 'section'
  | 'meta'
  | 'button'
  | 'buttonSmall'
  | 'badge'
  | 'tag'
  | 'tabLabel'
  | 'tabBadge'
  | 'mono'
  | 'monoInput'
  | 'digit'
  | 'monoStrong'
  | 'kbd';

/** Two decimal places: enough for a 13.5 px body at 1.55, and it keeps a style dump readable. */
const round = (value: number): number => Math.round(value * 100) / 100;

/** A CSS line-height ratio as RN points. */
const lh = (fontSize: number, ratio: number): number => round(fontSize * ratio);

/** CSS `em` tracking as RN points. */
const tracking = (fontSize: number, em: number): number => round(fontSize * em);

export const typeScale: Readonly<Record<TypeRole, TypeStyle>> = Object.freeze({
  // Onboarding and handoff titles. The desktop draws 28–30/600; the phone canvas draws 26/31 with -0.26 px of tracking, and on a
  // 393 pt frame that is the size that fits "Control MuxCode from your phone" on two lines.
  display: {
    fontFamily: fontFamilies.sans.semibold,
    fontSize: 26,
    lineHeight: lh(26, 1.2),
    letterSpacing: tracking(26, -0.01),
    colour: 'text',
  },
  pageTitle: {
    fontFamily: fontFamilies.sans.semibold,
    fontSize: 22,
    lineHeight: lh(22, 1.25),
    letterSpacing: tracking(22, -0.005),
    colour: 'text',
  },
  // A pushed screen's own header title, beside its back chevron ("Enter address", "Continue with claude").
  screenTitle: {
    fontFamily: fontFamilies.sans.semibold,
    fontSize: 17,
    lineHeight: lh(17, 1.3),
    colour: 'text',
  },
  // The first line of a bottom sheet, under its grabber ("Run this session with").
  sheetTitle: {
    fontFamily: fontFamilies.sans.semibold,
    fontSize: 16,
    lineHeight: lh(16, 1.3),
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
  // The paragraph under a hero title: 14/400 at 1.55, the widest measure the phone ever sets.
  body: {
    fontFamily: fontFamilies.sans.regular,
    fontSize: 14,
    lineHeight: lh(14, 1.55),
    colour: 'text2',
  },
  // The explanatory paragraph of a pairing, unlock or handoff screen — one step down from `body`, same 1.55 leading.
  paragraph: {
    fontFamily: fontFamilies.sans.regular,
    fontSize: 13,
    lineHeight: lh(13, 1.55),
    colour: 'text2',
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
    // 1.5, not the desktop's 1.4: every 12 px secondary line on the phone canvas is set at 1.5 (option descriptions, helper
    // text under a field, the sheet's closing sentence), and a 0.6 pt difference is the one that keeps two lines apart.
    lineHeight: lh(12, 1.5),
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
  // The label of a full-width call to action (Button's `large` size). White on clay is what the canvas draws — see
  // `onPrimaryLabel` in tokens.ts for why that token exists.
  button: {
    fontFamily: fontFamilies.sans.semibold,
    fontSize: 14,
    lineHeight: lh(14, 1.2),
    colour: 'onPrimaryLabel',
  },
  // The label of a 44 pt button in a row of them (Allow / Deny), and of a bare text button.
  buttonSmall: {
    fontFamily: fontFamilies.sans.semibold,
    fontSize: 13,
    lineHeight: lh(13, 1.2),
    colour: 'text',
  },
  // A count in a pill: the Approvals tab badge, the count beside the Approvals title.
  badge: {
    fontFamily: fontFamilies.sans.semibold,
    fontSize: 11,
    lineHeight: lh(11, 1.2),
    colour: 'text',
  },
  // A word in a pill: "Recommended" beside a chosen option. Uppercase, tighter tracking than `section`.
  tag: {
    fontFamily: fontFamilies.sans.semibold,
    fontSize: 9.5,
    lineHeight: lh(9.5, 1.2),
    letterSpacing: 0.3,
    textTransform: 'uppercase',
    colour: 'primaryText',
  },
  // The tab bar's three words. Medium, never semibold: the active tab is said with colour, not weight.
  tabLabel: {
    fontFamily: fontFamilies.sans.medium,
    fontSize: 10.5,
    lineHeight: lh(10.5, 1.2),
    colour: 'text3',
  },
  // The count in the Approvals tab's pill. 9 px is the smallest type in the app, and it is a single digit on a solid fill.
  tabBadge: {
    fontFamily: fontFamilies.sans.semibold,
    fontSize: 9,
    lineHeight: lh(9, 1.2),
    colour: 'onPrimaryLabel',
  },
  // Paths, aliases, branches, code and diffs.
  mono: {
    fontFamily: fontFamilies.mono.regular,
    fontSize: 11.5,
    lineHeight: lh(11.5, 1.45),
    colour: 'text2',
  },
  // What is typed into a field: an address, a port. 15 px, because a digit read off a Mac's screen is re-read on the phone.
  monoInput: {
    fontFamily: fontFamilies.mono.regular,
    fontSize: 15,
    lineHeight: lh(15, 1.4),
    colour: 'text',
  },
  // One pairing digit in its own cell. The tracking is negative because six 26 px figures in a 38 pt cell are already wide.
  digit: {
    fontFamily: fontFamilies.mono.semibold,
    fontSize: 26,
    lineHeight: lh(26, 1.2),
    letterSpacing: -0.5,
    colour: 'text',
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
