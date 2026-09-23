// The MuxCode design tokens, ported to React Native (docs/DESIGN.md §2).
//
// This is the phone's copy of apps/desktop/src/renderer/src/styles/globals.css, value for value. It is a copy because the two
// runtimes cannot share one: the renderer's tokens are CSS custom properties consumed by Tailwind, and there is no CSS on the
// phone. What is shared is the *document* — DESIGN.md §2 is the source of truth for both, and a change there changes both files.
//
// Three things CSS does that RN does not, handled here rather than at every call site:
//   - `color-mix()`: applied once at module load through src/theme/colour.ts, so the light diff tints and the focus ring are
//     literal colours by the time a style uses them;
//   - relative line heights: RN's `lineHeight` is points, so §3's ratios are multiplied out in typography.ts;
//   - `em` letter-spacing: RN's is points too, so §3's 0.06em is multiplied by its own font size in typography.ts.
//
// Pure TypeScript: no React and no React Native import, so the tokens are unit-testable and a screen cannot smuggle a platform
// dependency in through the theme.

import { alpha, mix } from './colour';

export type ThemeName = 'dark' | 'light';

/** A drop shadow as RN spells it. The design's two-layer shadow (a 1 px contact line plus a soft drop) cannot be expressed in
 *  one RN shadow, so the ambient layer is kept — it is the one that carries the elevation — and the contact line is drawn as a
 *  hairline border by the surfaces that need it. */
export interface ShadowToken {
  color: string;
  opacity: number;
  radius: number;
  offsetY: number;
  /** Android draws shadows from this alone; it ignores colour, radius and offset. */
  androidElevation: number;
}

export interface ColourTokens {
  // surfaces
  bg: string;
  surface: string;
  surface2: string;
  surface3: string;
  surfaceHover: string;
  elevated: string;
  elevatedFooter: string;
  terminal: string;
  inset: string;
  toolCard: string;
  scrim: string;
  chrome: string;
  chromeHover: string;
  chromeSelected: string;
  // borders
  border: string;
  borderSoft: string;
  borderStrong: string;
  inputBorder: string;
  // text
  text: string;
  text2: string;
  text3: string;
  text4: string;
  transcript: string;
  // brand and status
  primary: string;
  primaryHover: string;
  primarySoft: string;
  primaryText: string;
  onPrimary: string;
  onPrimary2: string;
  /**
   * The label of a filled primary button. The phone canvas sets it in white on the clay fill (3.1:1 at 14/600), which is the
   * brand's own button and what every CTA in the design draws; the light theme keeps the near-black `onPrimary` instead,
   * because a white label on the light primary is dimmer still and light is designed in its own right (DESIGN §2).
   */
  onPrimaryLabel: string;
  success: string;
  successSoft: string;
  successText: string;
  warning: string;
  warningSoft: string;
  warningBorder: string;
  warningText: string;
  error: string;
  errorSoft: string;
  errorText: string;
  purple: string;
  purpleText: string;
  blue: string;
  // diffs
  diffAdd: string;
  diffAddText: string;
  diffDel: string;
  diffDelText: string;
  diffContext: string;
  diffGutter: string;
  // The focus ring, already mixed (DESIGN §7). Dark is primary at 78 %; light cannot use primary — at 85 % it measured 2.57:1 on
  // chromeSelected, and even at 100 % it only reaches 3.05:1 there — so light rings in primary-text at 90 %. Both clear WCAG
  // 1.4.11's 3:1 on every surface of their theme.
  focus: string;
}

/**
 * How an account badge is tinted, per theme (DESIGN §2 "Account colours" and "Light theme"), matching the renderer's
 * lib/accountColor.ts: the fill and stroke composite over whatever is behind the badge, and the label is the account colour
 * pulled towards white (dark) or black (light) until it clears 5:1 at 8–12 px bold.
 *
 * The colours themselves are not here: they are ACCOUNT_COLORS in @shared/accounts, shared with the desktop.
 */
export interface AccountBadgeMix {
  /** The account colour's alpha in the fill. */
  fillPercent: number;
  /** The account colour's alpha in the 1 px stroke. */
  strokePercent: number;
  /** What the label colour is pulled towards, and the account colour's share of the result. */
  textMix: string;
  textPercent: number;
}

// The dark ramp was re-tuned (DESIGN §0 R4), and this file follows globals.css value for value. Two moves at once: the floor
// came off near-black — at L ≈ 0.005 the +0.05 term in the WCAG formula swamps the luminance term, which is why nothing could
// sit between the old surfaces and the text and why every border was invisible — and the ceiling came out of the halation zone,
// because near-white on near-black measured 17.39:1 and that is what glares. The brand and status hues, `onPrimary`, and every
// `-text` tone are untouched.
const DARK: ColourTokens = {
  bg: '#16181C',
  surface: '#202226',
  surface2: '#26282D',
  surface3: '#2B2E33',
  surfaceHover: '#2E3036',
  elevated: '#24262B',
  elevatedFooter: '#1D1F23',
  terminal: '#101216',
  inset: '#191B20',
  toolCard: '#1C1E22',
  scrim: 'rgba(8, 9, 11, 0.72)',
  chrome: '#202226',
  chromeHover: '#26282D',
  chromeSelected: '#2B2E33',

  // Only `inputBorder` is a control affordance — the sole outline of a field, an unchecked box, a switch track — so only it is
  // held to 3:1 on every surface (3.14 at worst). The other three are dividers, held to "clearly visible" instead.
  border: '#4F5156',
  borderSoft: '#42444A',
  borderStrong: '#64676D',
  inputBorder: '#787C82',

  text: '#E3E3E2', // 13.84 on bg (was 17.39), 14.60 on terminal
  text2: '#AFB1B6', // ≥ 6.15 on every dark surface
  text3: '#95989E', // ≥ 4.56 (was 2.99–3.78)
  text4: '#7B7E84', // ≥ 3.24 (was 2.15–2.71)
  transcript: '#D2D3D4',

  primary: '#D97757',
  primaryHover: '#E08565',
  primarySoft: '#3D2820',
  primaryText: '#E09878',
  onPrimary: '#1C0E07',
  onPrimary2: '#3C2417', // 4.62 on primary (was 2.36)
  onPrimaryLabel: '#FFFFFF',
  success: '#4E9F72',
  successSoft: '#1A2E22',
  successText: '#7FC79B',
  warning: '#C99A45',
  warningSoft: '#262219',
  warningBorder: '#3D3829',
  warningText: '#D8B26A',
  error: '#D65C5C',
  errorSoft: '#301D1F',
  errorText: '#E38C8C',
  purple: '#8C7AE6',
  purpleText: '#B6ADF0',
  blue: '#5B8DEF',

  diffAdd: '#16301F',
  diffAddText: '#8FD4AC',
  diffDel: '#2C1519',
  diffDelText: '#D99A9A',
  diffContext: '#9A9DA3',
  // The renderer writes this as `var(--mux-text-4)`, the same structure the light theme uses; RN has no var(), so it is the
  // literal text-4 tone and must be changed with it.
  diffGutter: '#7B7E84',

  // 60 % measured 2.66–2.91:1 across the dark surfaces, under WCAG 1.4.11; 78 % is 3.12:1 on surfaceHover, its worst case.
  focus: alpha('#D97757', 78),
};

// The light theme is designed in its own right, not an inversion: a warm-neutral (stone) ramp behind the clay primary, tinted
// chrome around a near-white canvas, status colours darkened to AA, and fills that get *darker* on hover.
const LIGHT_TERMINAL = '#FBFBFA';
const LIGHT_SUCCESS = '#1F7A4A';
const LIGHT_ERROR = '#C23B3B';
const LIGHT_PRIMARY = '#C8643F';
// Named because it is used twice: the text tone in the primary hue, and the focus ring (see `focus` below).
const LIGHT_PRIMARY_TEXT = '#A54C2B';

const LIGHT: ColourTokens = {
  bg: '#FAFAF9',
  surface: '#FFFFFF',
  surface2: '#F2F2EF',
  surface3: '#E8E8E4',
  surfaceHover: '#EEEEEA',
  elevated: '#FFFFFF',
  elevatedFooter: '#F9F9F7',
  terminal: LIGHT_TERMINAL,
  inset: '#EFEFEB',
  toolCard: '#F7F7F5',
  // A dark veil reads as grey haze on white, so light dims the page only a little and lets the shadow do the lifting.
  scrim: 'rgba(20, 20, 18, 0.16)',
  chrome: '#F3F3F0',
  chromeHover: '#E9E9E5',
  chromeSelected: '#E3E3DE',

  border: '#E3E3DE',
  borderSoft: '#EDEDEA',
  borderStrong: '#D3D3CD',
  inputBorder: '#8A8A84', // 3.47 white · 3.32 bg · 3.10 surface2 — the one border token held to 3:1, as in DARK above

  text: '#1B1B19',
  text2: '#56575C',
  text3: '#6C6D72',
  text4: '#848589',
  transcript: '#27272A',

  primary: LIGHT_PRIMARY,
  primaryHover: '#D2714C',
  primarySoft: '#FBEAE3',
  primaryText: LIGHT_PRIMARY_TEXT,
  onPrimary: '#1C0E07',
  onPrimary2: '#241104', // 4.62 on primary (was 2.89, under even the large-text floor)
  onPrimaryLabel: '#1C0E07',
  success: LIGHT_SUCCESS,
  successSoft: '#E4F2E9',
  successText: '#1C6A41',
  warning: '#8F6614',
  warningSoft: '#FBF4E4',
  warningBorder: '#E9D7AE',
  warningText: '#7A5810',
  error: LIGHT_ERROR,
  errorSoft: '#FBE9E8',
  errorText: '#A53131',
  purple: '#6A55D0',
  purpleText: '#5540BD',
  blue: '#2F6BD6',

  // The renderer writes these as color-mix at 12 % over terminal-bg; the phone has to arrive at the same bytes.
  diffAdd: mix(LIGHT_SUCCESS, LIGHT_TERMINAL, 12),
  diffAddText: '#1C6A41',
  diffDel: mix(LIGHT_ERROR, LIGHT_TERMINAL, 12),
  diffDelText: '#A53131',
  diffContext: '#56575C',
  diffGutter: '#848589',

  // `primary` cannot carry the ring in light: at 85 % it measured 2.57–3.15:1 across the light surfaces — under 3:1 at its worst
  // (chromeSelected), and only 3.05:1 there even at 100 %. `primary-text` at 90 % is 3.80:1 there and 4.69:1 on white, same hue.
  focus: alpha(LIGHT_PRIMARY_TEXT, 90),
};

export const colours: Readonly<Record<ThemeName, ColourTokens>> = Object.freeze({ dark: DARK, light: LIGHT });

export const accountBadgeMix: Readonly<Record<ThemeName, AccountBadgeMix>> = Object.freeze({
  dark: { fillPercent: 18, strokePercent: 45, textMix: '#FFFFFF', textPercent: 78 },
  light: { fillPercent: 14, strokePercent: 40, textMix: '#000000', textPercent: 64 },
});

/** The badge colour for an account with none assigned — an unknown or removed account (renderer: NEUTRAL_ACCOUNT_COLOR). */
export const NEUTRAL_ACCOUNT_COLOUR = '#6B6E74';

/** DESIGN §2: 6 badges and chips · 8 buttons and rows · 9 inputs · 10 cards · 12 modals and sheets. `pill` is a full round. */
export const radii = Object.freeze({
  chip: 6,
  control: 8,
  input: 9,
  card: 10,
  modal: 12,
  /** A bottom sheet's two top corners. Larger than `modal`, because a sheet is cut off by the screen edge and reads flatter. */
  sheet: 16,
  pill: 999,
});

/** Borders in this design are always 1 px — on a phone that is one *point*, so a hairline is `StyleSheet.hairlineWidth`. */
export const borderWidth = 1;

/**
 * The spacing steps the design actually uses (§5: conversation padding 20×28, turn gap 22, row paddings 8–10). Named rather
 * than a bare 4-multiple scale so a screen cannot invent a 13.
 */
export const space = Object.freeze({
  xs: 4,
  sm: 6,
  md: 8,
  lg: 10,
  xl: 12,
  '2xl': 16,
  '3xl': 20,
  '4xl': 22,
  '5xl': 28,
  '6xl': 32,
});

/** DESIGN §7: 120–160 ms ease-out, nothing bouncy. */
export const motion = Object.freeze({
  fast: 120,
  base: 140,
  slow: 160,
});

export const shadows: Readonly<Record<ThemeName, { modal: ShadowToken; popover: ShadowToken }>> = Object.freeze({
  dark: {
    modal: { color: '#000000', opacity: 0.69, radius: 35, offsetY: 28, androidElevation: 24 },
    popover: { color: '#000000', opacity: 0.66, radius: 27, offsetY: 20, androidElevation: 16 },
  },
  light: {
    // Warm rather than black: a neutral-black drop over a stone canvas reads as dirt.
    modal: { color: '#141412', opacity: 0.28, radius: 32, offsetY: 24, androidElevation: 24 },
    popover: { color: '#141412', opacity: 0.2, radius: 16, offsetY: 12, androidElevation: 16 },
  },
});

/**
 * The frame's own measurements: the heights and the three horizontal gutters the phone canvas uses, named once so a screen
 * does not re-measure them off a screenshot.
 */
export const layout = Object.freeze({
  tabBarHeight: 52,
  headerHeight: 52,
  rowHeight: 44,
  /** A session row: a dot, two lines and a badge. */
  sessionRowHeight: 64,
  /** The standard screen gutter: titles, paragraphs, a screen's own call to action. */
  gutter: 20,
  /** A full-bleed list of rows sits 4 pt tighter than the gutter, so a row's hairline runs nearer the edges. */
  listGutter: 16,
  /** The transcript and the approvals list, whose cards carry their own padding on top. */
  cardGutter: 14,
  /** A button in a row of buttons, and Apple's minimum target. */
  buttonHeight: 44,
  /** A screen's single call to action, full width at the foot of it. */
  buttonHeightLarge: 50,
  /** DESIGN §7: 2 px ring at a 1 px offset. */
  focusRingWidth: 2,
  focusRingOffset: 1,
});
