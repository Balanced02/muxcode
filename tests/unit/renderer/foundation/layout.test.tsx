// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppShell } from '../../../../src/renderer/src/components/layout/AppShell';
import { TitleBarCenter } from '../../../../src/renderer/src/components/layout/TitleBarSlot';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
const initial = useUiStore.getState();
beforeEach(() => useUiStore.setState({ ...initial, windowWidth: 1440, sidebarOpen: true, rightPanelOpen: true, rightPanelForced: false, paletteOpen: false }, true));
afterEach(cleanup);

describe('AppShell (DESIGN §5)', () => {
  it('renders title bar, sidebar, main and right panel slots', () => {
    render(
      <AppShell sidebar={<div>sidebar body</div>} rightPanel={<div>changes body</div>} titleCenter={<span>centre</span>}>
        <div>main body</div>
      </AppShell>,
    );
    expect(screen.getByTestId('shell-sidebar').textContent).toBe('sidebar body');
    expect(screen.getByTestId('shell-main').textContent).toBe('main body');
    expect(screen.getByTestId('shell-right').textContent).toBe('changes body');
    expect(screen.getByText('centre')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Open command palette' })).toBeTruthy();
  });

  it('collapses the sidebar with the title-bar toggle and opens the palette from the ⌘K pill', () => {
    render(<AppShell sidebar={<div>sidebar body</div>} titleCenter={null}><div /></AppShell>);
    fireEvent.click(screen.getByRole('button', { name: 'Hide sidebar' }));
    expect(screen.queryByTestId('shell-sidebar')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show sidebar' }));
    expect(screen.getByTestId('shell-sidebar')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open command palette' }));
    expect(useUiStore.getState().paletteOpen).toBe(true);
  });

  it('hides the right panel below 1180 px and omits the sidebar toggle without a sidebar', () => {
    render(<AppShell rightPanel={<div>changes body</div>} titleCenter={null}><div /></AppShell>);
    expect(screen.queryByRole('button', { name: /sidebar/ })).toBeNull();
    expect(screen.getByTestId('shell-right')).toBeTruthy();
    act(() => useUiStore.getState().setWindowWidth(1100));
    expect(screen.queryByTestId('shell-right')).toBeNull();
  });

  it('lets a view replace the title-bar centre with <TitleBarCenter>', () => {
    const { rerender } = render(
      <AppShell titleCenter={<span>default centre</span>}>
        <TitleBarCenter>
          <span>Mission control</span>
        </TitleBarCenter>
      </AppShell>,
    );
    expect(screen.queryByText('default centre')).toBeNull();
    expect(screen.getByRole('banner').textContent).toContain('Mission control');
    rerender(<AppShell titleCenter={<span>default centre</span>}><div /></AppShell>);
    expect(screen.getByText('default centre')).toBeTruthy();
    expect(screen.queryByText('Mission control')).toBeNull();
  });
});
