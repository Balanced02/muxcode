// naming vectors (ARCHITECTURE §2b / §5.6, TF 1.11, DESIGN §2 alias style).
import { describe, expect, it } from 'vitest';
import type { AccountIdentity } from '@shared/models';
import { ACCOUNT_COLORS, ALIAS_RE } from '@shared/accounts';
import {
  ACCOUNT_PALETTE, accountKind, colorForIndex, copilotSlugForDir, emailDomainLabel, isPublicMailDomain, kebab, orgSlug, planLabel, proposeAlias,
  proposeCopilotAlias, registrableLabel, slugForDir,
} from '../../../../src/main/accounts/naming';

const MAX20: AccountIdentity = { email: 'alex@example.com', organizationName: "alex@example.com's Organization", organizationType: 'claude_max',
  organizationRateLimitTier: 'default_claude_max_20x' };
const TEAM: AccountIdentity = { email: 'work@acme.example', organizationName: 'Acme Ltd', organizationType: 'claude_team',
  organizationRateLimitTier: 'default_team', userRateLimitTier: 'default_claude_max_5x', seatTier: 'team_tier_1' };

describe('proposeAlias', () => {
  it('default profile -> claude', () => {
    expect(proposeAlias({ configDir: null, identity: MAX20 }, [])).toBe('claude');
  });

  it('a shell alias keeps its name as is', () => {
    expect(proposeAlias({ aliasName: 'claude-work', configDir: '/Users/alex/.claude-work', identity: TEAM }, ['claude'])).toBe('claude-work');
    expect(proposeAlias({ aliasName: 'cw', configDir: '/Users/alex/.claude-work', identity: {} }, [])).toBe('cw');
  });

  it('an alias name outside ALIAS_RE is kebab-cased', () => {
    expect(proposeAlias({ aliasName: 'Claude_Work', configDir: '/Users/alex/.claude-work', identity: {} }, [])).toBe('claude-work');
  });

  it("new Team account 'Acme Ltd' -> claude-acme", () => {
    expect(proposeAlias({ configDir: '/Users/alex/.claude-x', identity: TEAM }, ['claude'])).toBe('claude-acme');
  });

  it('enterprise org names lose legal suffixes', () => {
    const id = (organizationName: string): AccountIdentity => ({ organizationName, organizationType: 'claude_enterprise', email: 'ops@nimbus.example' });
    expect(proposeAlias({ configDir: '/x/.c', identity: id('Nimbus API, Inc.') }, [])).toBe('claude-nimbus-api');
    expect(proposeAlias({ configDir: '/x/.c', identity: id('Lumen Studio Pty Ltd') }, [])).toBe('claude-lumen-studio');
    expect(proposeAlias({ configDir: '/x/.c', identity: id('Tempo GmbH') }, [])).toBe('claude-tempo');
  });

  it('gmail personal -> claude-personal', () => {
    expect(proposeAlias({ configDir: '/Users/alex/.claude-x', identity: { email: 'alex.dev@gmail.example', organizationType: 'claude_pro' } }, ['claude']))
      .toBe('claude-personal');
    expect(proposeAlias({ configDir: '/Users/alex/.claude-x', identity: { email: 'alex@icloud.example', organizationType: 'claude_max' } }, []))
      .toBe('claude-personal');
  });

  it('non-public email domains give their registrable label', () => {
    expect(proposeAlias({ configDir: '/x/.c', identity: { email: 'alex@example.com', organizationType: 'claude_max' } }, [])).toBe('claude-example');
    expect(proposeAlias({ configDir: '/x/.c', identity: { email: 'alex@mail.harbor.example', organizationType: 'claude_pro' } }, [])).toBe('claude-harbor');
    expect(registrableLabel('mail.harbor.co.uk')).toBe('harbor');
    expect(registrableLabel('harbor.com.au')).toBe('harbor');
    expect(registrableLabel('localhost')).toBeUndefined();
  });

  it('a Team org named like a personal org falls back to the email domain', () => {
    expect(proposeAlias({ configDir: '/x/.c', identity: { ...TEAM, organizationName: "work@acme.example's Organization" } }, [])).toBe('claude-acme');
  });

  it('without identity the dir suffix is used, else personal', () => {
    expect(proposeAlias({ configDir: '/Users/alex/.claude-client', identity: {} }, [])).toBe('claude-client');
    expect(proposeAlias({ configDir: '/Users/alex/.config/claude', identity: {} }, [])).toBe('claude-personal');
  });

  it('collisions -> claude-2, claude-3', () => {
    expect(proposeAlias({ configDir: null, identity: MAX20 }, ['claude'])).toBe('claude-2');
    expect(proposeAlias({ configDir: '/x/.c', identity: TEAM }, ['claude-acme', 'claude-2'])).toBe('claude-3');
    expect(proposeAlias({ aliasName: 'claude-work', configDir: '/x/.c', identity: {} }, ['claude-work'])).toBe('claude-2');
  });

  it('always matches ALIAS_RE, even for long or odd org names', () => {
    const names = ['A very long organisation name that keeps going and going Limited', 'ÅÄÖ Ümlaut Studios', '!!!', '日本語'];
    for (const organizationName of names) {
      const alias = proposeAlias({ configDir: '/x/.c', identity: { organizationName, organizationType: 'claude_team' } }, []);
      expect(alias).toMatch(ALIAS_RE);
    }
    expect(proposeAlias({ aliasName: '---', configDir: '/x/.c', identity: {} }, [])).toMatch(ALIAS_RE);
  });
});

describe('proposeCopilotAlias', () => {
  it('default home -> copilot; another home -> copilot-<slug>', () => {
    expect(proposeCopilotAlias({ configDir: null, identity: {} }, [])).toBe('copilot');
    expect(proposeCopilotAlias({ configDir: '/Users/alex/.copilot-acme', identity: { organizationName: 'Acme Ltd', organizationType: 'claude_team' } }, []))
      .toBe('copilot-acme');
    expect(proposeCopilotAlias({ configDir: '/Users/alex/.copilot-client', identity: {} }, [])).toBe('copilot-client');
    expect(proposeCopilotAlias({ configDir: '/Users/alex/copilot-client', identity: {} }, [])).toBe('copilot-client');
  });

  it('collisions -> copilot-2, copilot-3', () => {
    expect(proposeCopilotAlias({ configDir: null, identity: {} }, ['copilot'])).toBe('copilot-2');
    expect(proposeCopilotAlias({ configDir: '/x/.copilot-acme', identity: { organizationName: 'Acme Ltd', organizationType: 'claude_team' } }, ['copilot-acme', 'copilot-2']))
      .toBe('copilot-3');
  });
});

describe('copilotSlugForDir', () => {
  it('copilot -> account; strips copilot-; unique against .copilot-*', () => {
    expect(copilotSlugForDir('copilot', [])).toBe('account');
    expect(copilotSlugForDir('copilot-work', [])).toBe('work');
    expect(copilotSlugForDir('copilot_work', [])).toBe('work');
    expect(copilotSlugForDir('copilot-work', ['.copilot-work'])).toBe('work-2');
    expect(copilotSlugForDir('work', ['/Users/alex/.copilot-work', 'work-2'])).toBe('work-3');
  });
});

describe('planLabel / accountKind', () => {
  it('TF 1.11 plan badges', () => {
    expect(planLabel(MAX20)).toBe('Max 20x');
    expect(planLabel({ organizationType: 'claude_max', organizationRateLimitTier: 'default_claude_max_5x' })).toBe('Max 5x');
    expect(planLabel({ organizationType: 'claude_max' })).toBe('Max');
    expect(planLabel({ organizationType: 'claude_pro' })).toBe('Pro');
    expect(planLabel(TEAM)).toBe('Team · 5x seat');
    expect(planLabel({ organizationType: 'claude_team' })).toBe('Team');
    expect(planLabel({ organizationType: 'claude_enterprise' })).toBe('Enterprise');
    expect(planLabel({ subscriptionType: 'max' })).toBe('Max');
    expect(planLabel({ subscriptionType: 'Claude Pro' })).toBe('Pro');
    expect(planLabel({})).toBeUndefined();
  });

  it('kind', () => {
    expect(accountKind(MAX20)).toBe('personal');
    expect(accountKind({ organizationType: 'claude_pro' })).toBe('personal');
    expect(accountKind(TEAM)).toBe('organization');
    expect(accountKind({ organizationType: 'claude_enterprise' })).toBe('organization');
    expect(accountKind({ subscriptionType: 'team' })).toBe('organization');
    expect(accountKind({})).toBe('unknown');
  });
});

describe('helpers', () => {
  it('colours come from ACCOUNT_COLORS in order', () => {
    expect(ACCOUNT_PALETTE).toEqual([...ACCOUNT_COLORS]);
    expect([0, 1, 2, 3, 4, 5, 6].map(colorForIndex)).toEqual([...ACCOUNT_COLORS, ACCOUNT_COLORS[0]]);
  });

  it('slugForDir strips the claude- prefix and avoids existing dirs in any spelling', () => {
    expect(slugForDir('claude-work', [])).toBe('work');
    expect(slugForDir('work', ['.claude-work'])).toBe('work-2');
    expect(slugForDir('claude-work', ['/Users/alex/.claude-work', 'work-2'])).toBe('work-3');
    expect(slugForDir('claude', [])).toBe('account');
    expect(slugForDir('claude-client', ['.claude-client.lock'])).toBe('client');
  });

  it('email and org helpers', () => {
    expect(emailDomainLabel('a@b')).toBeUndefined();
    expect(emailDomainLabel('alex@acme.example')).toBe('acme');
    expect(isPublicMailDomain('x@outlook.example')).toBe(true);
    expect(isPublicMailDomain('x@example.com')).toBe(false);
    expect(orgSlug("alex@example.com's Organization")).toBeUndefined();
    expect(orgSlug('Acme Ltd')).toBe('acme');
    expect(orgSlug('Work Example Limited')).toBe('work-example');
    expect(kebab('Café  Déjà-vu!')).toBe('cafe-deja-vu');
  });
});
