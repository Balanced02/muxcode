// @vitest-environment jsdom
// Adversarial review (renderer-foundation): the placeholder components keep the FINAL props from ARCHITECTURE §6.1 (checked by
// `tsc -p tsconfig.web.json`), and the title bar's drag region never swallows controls.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, describe, expect, expectTypeOf, it } from 'vitest';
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
type Tab = 'chat' | 'files' | 'git' | 'tasks' | 'agents' | 'terminal';

afterEach(cleanup);

describe('placeholder components keep their final props (ARCHITECTURE §6.1)', () => {
  it('matches the ownership table exactly', () => {
    expectTypeOf<Parameters<typeof OnboardingView>>().toEqualTypeOf<[]>();
    expectTypeOf<Parameters<typeof Sidebar>>().toEqualTypeOf<[]>();
    expectTypeOf<Parameters<typeof HomeView>>().toEqualTypeOf<[]>();
    expectTypeOf<Parameters<typeof AccountsView>>().toEqualTypeOf<[]>();
    expectTypeOf<Parameters<typeof SettingsView>>().toEqualTypeOf<[]>();
    expectTypeOf<Parameters<typeof MissionControlView>>().toEqualTypeOf<[]>();

    expectTypeOf<ComponentProps<typeof SignInDialog>>().toEqualTypeOf<{ open: boolean; onOpenChange(open: boolean): void; reloginAccountId?: string; namingAccountId?: string; onSuccess?(accountId: string): void }>();
    expectTypeOf<ComponentProps<typeof WorkspaceView>>().toEqualTypeOf<{ projectId: string }>();
    expectTypeOf<ComponentProps<typeof NewSessionPopover>>().toEqualTypeOf<{ projectId: string; open: boolean; onOpenChange(open: boolean): void }>();
    expectTypeOf<ComponentProps<typeof NewWorkspaceDialog>>().toEqualTypeOf<Open>();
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
    const start = css.indexOf(`${selector} {`);
    return css.slice(start, css.indexOf('\n}', start));
  };
  const read = (b: string, name: string) => new RegExp(`--mux-${name}:\\s*(#[0-9a-f]{6})`, 'i').exec(b)?.[1]?.toUpperCase();
  //            token          dark       light
  const table: [string, string, string][] = [
    ['bg', '#0D0E10', '#FAFAF9'], ['surface', '#141518', '#FFFFFF'], ['surface-2', '#1A1C20', '#F2F2EF'], ['surface-3', '#212328', '#E8E8E4'],
    ['chrome', '#141518', '#F3F3F0'], ['chrome-hover', '#1A1C20', '#E9E9E5'], ['chrome-selected', '#212328', '#E3E3DE'],
    ['terminal', '#0A0B0D', '#FBFBFA'], ['border', '#27292E', '#E3E3DE'], ['border-soft', '#1F2126', '#EDEDEA'], ['text', '#F3F3F2', '#1B1B19'],
    ['text-2', '#96989D', '#56575C'], ['text-3', '#6B6E74', '#6C6D72'], ['text-4', '#55585E', '#848589'], ['primary', '#D97757', '#C8643F'],
    ['primary-soft', '#33201A', '#FBEAE3'], ['primary-text', '#E09878', '#A54C2B'],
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
    expect(css).toMatch(/--mux-focus: color-mix\(in srgb, var\(--mux-primary\) 60%, transparent\)/);   // §7 focus ring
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
