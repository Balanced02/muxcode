// @vitest-environment jsdom
// Permission-mode safety badge (PERMISSION_SPEC §D3): a subtle badge for the surfaces that flag a session — Bypass and Plan only;
// every other mode renders nothing.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { PermissionMode } from '@shared/models';
import { PermissionModeBadge, permissionModeBadge } from '../../../../src/renderer/src/components/session/PermissionModeBadge';

afterEach(cleanup);

describe('permissionModeBadge()', () => {
  it('returns a badge only for plan and bypassPermissions', () => {
    expect(permissionModeBadge('plan')).toMatchObject({ tone: 'plan', label: 'Plan' });
    expect(permissionModeBadge('bypassPermissions')).toMatchObject({ tone: 'bypass', label: 'Bypass' });
    for (const m of ['default', 'acceptEdits', 'auto', 'dontAsk', undefined] as (PermissionMode | undefined)[]) {
      expect(permissionModeBadge(m)).toBeNull();
    }
  });
});

describe('<PermissionModeBadge>', () => {
  it('renders the Plan/Bypass badge (with data-mode) and nothing for the resting modes', () => {
    const { rerender } = render(<PermissionModeBadge mode="bypassPermissions" />);
    const badge = screen.getByTestId('permission-mode-badge');
    expect(badge.getAttribute('data-mode')).toBe('bypassPermissions');
    expect(badge.textContent).toContain('Bypass');

    rerender(<PermissionModeBadge mode="plan" iconOnly />);
    const iconOnly = screen.getByTestId('permission-mode-badge');
    expect(iconOnly.getAttribute('data-mode')).toBe('plan');
    expect(iconOnly.getAttribute('aria-label')).toBe('Plan mode');

    rerender(<PermissionModeBadge mode="acceptEdits" />);
    expect(screen.queryByTestId('permission-mode-badge')).toBeNull();
  });
});
