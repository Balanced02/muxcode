// @vitest-environment jsdom
// Adversarial review (renderer-foundation): the placeholder components keep the FINAL props from ARCHITECTURE §6.1 (checked by
// `tsc -p tsconfig.web.json`), and the title bar's drag region never swallows controls.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, describe, expect, expectTypeOf, it } from 'vitest';
import type { Project } from '@shared/models';
import type { AccountsView } from '../../../../src/renderer/src/components/accounts/AccountsView';
import type { HandoffView } from '../../../../src/renderer/src/components/handoff/HandoffView';
import type { HomeView } from '../../../../src/renderer/src/components/home/HomeView';
import type { NewSessionPopover } from '../../../../src/renderer/src/components/home/NewSessionPopover';
import type { NewWorkspaceDialog } from '../../../../src/renderer/src/components/home/NewWorkspaceDialog';
import type { WorkspaceView } from '../../../../src/renderer/src/components/home/WorkspaceView';
import { TitleBar } from '../../../../src/renderer/src/components/layout/TitleBar';
import type { MissionControlView } from '../../../../src/renderer/src/components/mission/MissionControlView';
import type { OnboardingView } from '../../../../src/renderer/src/components/onboarding/OnboardingView';
import type { SignInDialog } from '../../../../src/renderer/src/components/onboarding/SignInDialog';
import type { CommandPalette } from '../../../../src/renderer/src/components/palette/CommandPalette';
import type { RightPanel } from '../../../../src/renderer/src/components/panels/RightPanel';
import type { SessionView } from '../../../../src/renderer/src/components/session/SessionView';
import type { SettingsView } from '../../../../src/renderer/src/components/settings/SettingsView';
import type { Sidebar } from '../../../../src/renderer/src/components/sidebar/Sidebar';
import type { AccountSwitcher } from '../../../../src/renderer/src/components/switcher/AccountSwitcher';
import type { TerminalView } from '../../../../src/renderer/src/components/terminal/TerminalView';

type Open = { open: boolean; onOpenChange(open: boolean): void };
type Tab = 'chat' | 'files' | 'git' | 'tasks' | 'agents' | 'terminal' | 'browser';

afterEach(cleanup);

describe('placeholder components keep their final props (ARCHITECTURE §6.1)', () => {
  it('matches the ownership table exactly', () => {
    expectTypeOf<Parameters<typeof OnboardingView>>().toEqualTypeOf<[]>();
    // A project window scopes it to its project (DESIGN §6.21); the main window passes nothing.
    expectTypeOf<Parameters<typeof Sidebar>>().toEqualTypeOf<[({ scopeProjectId?: string } | undefined)?]>();
    expectTypeOf<Parameters<typeof HomeView>>().toEqualTypeOf<[]>();
    expectTypeOf<Parameters<typeof AccountsView>>().toEqualTypeOf<[]>();
    expectTypeOf<Parameters<typeof SettingsView>>().toEqualTypeOf<[]>();
    expectTypeOf<Parameters<typeof MissionControlView>>().toEqualTypeOf<[]>();

    expectTypeOf<ComponentProps<typeof SignInDialog>>().toEqualTypeOf<{ open: boolean; onOpenChange(open: boolean): void; reloginAccountId?: string; namingAccountId?: string; onSuccess?(accountId: string): void;
      provider?: 'grok' | 'copilot' | 'codex' }>();   // Grok, Copilot and Codex variants (DESIGN §6.5)
    expectTypeOf<ComponentProps<typeof WorkspaceView>>().toEqualTypeOf<{ projectId: string }>();
    expectTypeOf<ComponentProps<typeof NewSessionPopover>>().toEqualTypeOf<{ projectId: string; open: boolean; onOpenChange(open: boolean): void }>();
    expectTypeOf<ComponentProps<typeof NewWorkspaceDialog>>().toEqualTypeOf<{ open: boolean; onOpenChange(open: boolean): void;
      initialMode?: 'folder' | 'clone'; onCreated?(project: Project): void; lockMode?: boolean; onCloseAutoFocus?(e: Event): void }>();
    expectTypeOf<ComponentProps<typeof SessionView>>().toEqualTypeOf<{ conversationId: string; tab: Tab }>();
    expectTypeOf<ComponentProps<typeof RightPanel>>().toEqualTypeOf<{ conversationId: string }>();
    expectTypeOf<ComponentProps<typeof TerminalView>>().toEqualTypeOf<{ conversationId: string; kind: 'shell' | 'claude'; variant: 'dock' | 'tab' }>();
    expectTypeOf<ComponentProps<typeof AccountSwitcher>>().toEqualTypeOf<{ open: boolean; onOpenChange(open: boolean): void; conversationId?: string }>();
    expectTypeOf<ComponentProps<typeof HandoffView>>().toEqualTypeOf<{ conversationId: string; toAccountId: string }>();
    expectTypeOf<ComponentProps<typeof CommandPalette>>().toEqualTypeOf<Open>();
    expect(true).toBe(true);
  });
});

describe('tokens (DESIGN §2)', () => {
  const css = readFileSync(resolve(__dirname, '../../../../src/renderer/src/styles/globals.css'), 'utf8');
  const block = (selector: string) => {
    // The dark block is shared with `.mux-stage` (the Agents Office view's stage keeps the dark tokens in either theme).
    const start = selector === ':root' ? css.search(/^:root,\s*\.mux-stage \{/m) : css.indexOf(`${selector} {`);
    return css.slice(start, css.indexOf('\n}', start));
  };
  const read = (b: string, name: string) => new RegExp(`--mux-${name}:\\s*(#[0-9a-f]{6})`, 'i').exec(b)?.[1]?.toUpperCase();
  //            token          dark       light
  const table: [string, string, string][] = [
    ['bg', '#16181C', '#FAFAF9'], ['surface', '#202226', '#FFFFFF'], ['surface-2', '#26282D', '#F2F2EF'], ['surface-3', '#2B2E33', '#E8E8E4'],
    ['chrome', '#202226', '#F3F3F0'], ['chrome-hover', '#26282D', '#E9E9E5'], ['chrome-selected', '#2B2E33', '#E3E3DE'],
    ['terminal', '#101216', '#FBFBFA'], ['border', '#4F5156', '#E3E3DE'], ['border-soft', '#42444A', '#EDEDEA'], ['text', '#E3E3E2', '#1B1B19'],
    ['text-2', '#AFB1B6', '#56575C'], ['text-3', '#95989E', '#6C6D72'], ['text-4', '#7B7E84', '#848589'], ['primary', '#D97757', '#C8643F'],
    ['primary-soft', '#3D2820', '#FBEAE3'], ['primary-text', '#E09878', '#A54C2B'],
    ['success', '#4E9F72', '#1F7A4A'], ['warning', '#C99A45', '#8F6614'], ['error', '#D65C5C', '#C23B3B'], ['purple', '#8C7AE6', '#6A55D0'],
    ['blue', '#5B8DEF', '#2F6BD6'],
  ];

  it('dark is the default (:root) and light is derived under [data-theme=light], exactly as the DESIGN table', () => {
    const dark = block(':root');
    const light = block(":root[data-theme='light']");
    expect(table.map(([n]) => [n, read(dark, n)])).toEqual(table.map(([n, d]) => [n, d]));
    expect(table.map(([n]) => [n, read(light, n)])).toEqual(table.map(([n, , l]) => [n, l]));
    expect(css).toMatch(/--font-sans: 'Geist Variable'/);
    expect(css).toMatch(/--font-mono: 'Geist Mono Variable'/);
    expect(css.replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/Inter|JetBrains/);   // comments may mention what Geist replaces
    // §7 focus ring. Dark carries it on `primary`; light cannot (even 100 % primary is under 3:1 on chrome-selected), so it uses
    // `primary-text`. Both are asserted, because either dropping below its ratio is a regression.
    expect(css).toMatch(/--mux-focus: color-mix\(in srgb, var\(--mux-primary\) 78%, transparent\)/);
    expect(css).toMatch(/--mux-focus: color-mix\(in srgb, var\(--mux-primary-text\) 90%, transparent\)/);
  });

  // DESIGN §2 "Dark theme" / "Light theme" contrast bullets, as arithmetic rather than prose. Without this the dark ramp drifts
  // back: it was shipped with text-3 at 3.34:1 and borders at 1.17:1 on surface-2, which is what the owner reported as poor
  // contrast, and nothing in the suite objected.
  it('both themes meet the DESIGN §2 contrast budget on every surface a token can land on', () => {
    const lin = (c: number) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4);
    const lum = (hex: string) => {
      const v = parseInt(hex.slice(1), 16);
      return 0.2126 * lin((v >> 16) & 255) + 0.7152 * lin((v >> 8) & 255) + 0.0722 * lin(v & 255);
    };
    const ratio = (a: string, b: string) => {
      const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number];
      return (hi + 0.05) / (lo + 0.05);
    };
    // The two themes are held to the same ratios on a different number of surfaces, and that asymmetry is deliberate.
    // Dark (§0 R4) meets the bar on every surface a token can land on, including a hovered or selected row.
    // Light meets it on the four surfaces DESIGN §2's light bullets name; on surface-3 / chrome-hover / chrome-selected its
    // text-3 measures 4.20 / 4.24 / 4.01 and its text-4 3.00 / 3.03 / 2.86, which is why the bullets stop at four.
    const SURFACES: Record<string, string[]> = {
      ':root': ['bg', 'surface', 'surface-2', 'surface-3', 'chrome', 'chrome-hover', 'chrome-selected'],
      ":root[data-theme='light']": ['bg', 'surface', 'surface-2', 'chrome'],
    };

    for (const selector of [':root', ":root[data-theme='light']"]) {
      const b = block(selector);
      const tone = (name: string) => {
        const hex = read(b, name);
        expect(hex, `${selector} --mux-${name}`).toBeDefined();
        return hex!;
      };
      for (const surface of SURFACES[selector]!) {
        const on = tone(surface);
        const at = (name: string) => ratio(tone(name), on);
        expect(at('text-2'), `${selector} text-2 on ${surface}`).toBeGreaterThanOrEqual(5.6);
        expect(at('text-3'), `${selector} text-3 on ${surface}`).toBeGreaterThanOrEqual(4.5);
        expect(at('text-4'), `${selector} text-4 on ${surface}`).toBeGreaterThanOrEqual(3.2);
        // A text field, a select, an unchecked checkbox, a switch track and a radio have no fill of their own: the stroke IS the
        // control, so WCAG 1.4.11 applies to it. Both themes now meet it, on every surface a control is actually drawn on.
        expect(at('input-border'), `${selector} input-border on ${surface}`).toBeGreaterThanOrEqual(3);
      }
      // The anti-glare ceiling. Nothing else pins it, and it is half of what "biting in the eyes" meant.
      if (selector === ':root') {
        expect(ratio(tone('text'), tone('bg'))).toBeLessThanOrEqual(15);
        expect(ratio(tone('text'), tone('terminal'))).toBeLessThanOrEqual(15);
      }
      // The ladder still reads as a ladder: every rung is a visible step off the one below it.
      const ladder = ['bg', 'surface', 'surface-2', 'surface-3'];
      for (let i = 0; i < ladder.length - 1; i++) {
        expect(ratio(tone(ladder[i]!), tone(ladder[i + 1]!)), `${selector} ${ladder[i]} -> ${ladder[i + 1]}`).toBeGreaterThan(1.02);
      }
    }
  });
});

describe('title bar drag region (DESIGN §4: the whole bar drags, controls do not)', () => {
  const css = readFileSync(resolve(__dirname, '../../../../src/renderer/src/styles/globals.css'), 'utf8');

  it('opts every interactive descendant of .titlebar-drag out of the drag region', () => {
    const rule = /@utility titlebar-drag \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? '';
    expect(rule).toContain('-webkit-app-region: drag');
    for (const sel of ['button', 'a[href]', 'input', "[role='button']", "[tabindex]:not([tabindex='-1'])"]) expect(rule).toContain(sel);
    expect(rule).toMatch(/\{\s*-webkit-app-region: no-drag;\s*\}/);
  });

  it('marks the bar and its built-in controls; custom right-side content lands inside the bar', () => {
    render(<TitleBar center={<span>centre</span>} right={<button type="button">Custom</button>} />);
    const bar = screen.getByRole('banner');
    expect(bar.className).toContain('titlebar-drag');
    expect(bar.contains(screen.getByRole('button', { name: 'Custom' }))).toBe(true);
    for (const name of ['Hide sidebar', 'Open command palette']) expect(screen.getByRole('button', { name }).className).toContain('no-drag');
  });
});
