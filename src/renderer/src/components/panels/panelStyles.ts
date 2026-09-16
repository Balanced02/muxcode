// Values the right-column design (A SrMh4) uses between the named tokens, expressed as mixes of them so the light theme follows.
// DESIGN §2 tokens; the hex in each comment is the dark value from the .pen file.

/** #A6A9AE: file names in unselected change rows, a suggested commit message. */
export const TEXT_MID = 'text-[color-mix(in_srgb,var(--mux-text)_17%,var(--mux-text-2))]';
/** #C9CBCE: "Commit 9 files", the terminal title "zsh". */
export const TEXT_STRONG_MID = 'text-[color-mix(in_srgb,var(--mux-text)_55%,var(--mux-text-2))]';
/** #7E8288: the terminal header icon. */
export const TEXT_ICON_MID = 'text-[color-mix(in_srgb,var(--mux-text-2)_50%,var(--mux-text-3))]';
/** #111215: terminal header fill (between terminal-bg and surface). */
export const BG_TERMINAL_HEADER = 'bg-[color-mix(in_srgb,var(--mux-surface)_70%,var(--mux-terminal))]';
