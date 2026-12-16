import { describe, expect, it } from 'vitest';
import { isAdminSection, resolveSection, SETTINGS_SECTIONS, visibleSections } from './sections';

describe('settings sections', () => {
  it('lists Account, Appearance, Models, Connectors, Where your apps go, Usage, Billing, Build speed, Data and Help', () => {
    expect(SETTINGS_SECTIONS.map(({ id }) => id)).toEqual([
      'account',
      'appearance',
      'models',
      'connectors',
      'hosting',
      'usage',
      'billing',
      'speed',
      'data',
      'help',
    ]);
  });

  it('shows Help to everyone', () => {
    expect(isAdminSection('help')).toBe(false);
    expect(visibleSections(false).map(({ id }) => id)).toContain('help');
    expect(resolveSection('diagnostics')).toBe('help');
  });

  it('shows Where your apps go to admins only', () => {
    expect(isAdminSection('hosting')).toBe(true);
    expect(isAdminSection('account')).toBe(false);
    expect(visibleSections(false).map(({ id }) => id)).not.toContain('hosting');
    expect(visibleSections(true).map(({ id }) => id)).toContain('hosting');
    expect(resolveSection('where-your-apps-go')).toBe('hosting');
  });

  it('shows Usage to admins only', () => {
    expect(isAdminSection('usage')).toBe(false);
    expect(visibleSections(false).map(({ id }) => id)).not.toContain('usage');
    expect(visibleSections(false, true).map(({ id }) => id)).toContain('usage');
    expect(resolveSection('budgets')).toBe('usage');
  });

  it('shows Build speed to admins only', () => {
    expect(isAdminSection('speed')).toBe(true);
    expect(visibleSections(false).map(({ id }) => id)).not.toContain('speed');
    expect(visibleSections(true).map(({ id }) => id)).toContain('speed');
  });

  it('shows Billing only in Devr Cloud, to everyone in the organization', () => {
    expect(visibleSections(true, true).map(({ id }) => id)).not.toContain('billing');
    expect(visibleSections(true, true, true).map(({ id }) => id)).toContain('billing');
    expect(visibleSections(false, true, true).map(({ id }) => id)).toContain('billing');
    expect(visibleSections(false, false, true).map(({ id }) => id)).not.toContain('billing');
    expect(resolveSection('credits')).toBe('billing');
  });

  it('resolves section names and old tab names', () => {
    expect(resolveSection('connectors')).toBe('connectors');
    expect(resolveSection('Appearance')).toBe('appearance');
    expect(resolveSection('profile')).toBe('account');
    expect(resolveSection('mcp')).toBe('connectors');
    expect(resolveSection('cloud-providers')).toBe('models');
  });

  it('rejects unknown sections, including removed ones', () => {
    expect(resolveSection('plugins')).toBeNull();
    expect(resolveSection('event-logs')).toBeNull();
    expect(resolveSection(undefined)).toBeNull();
  });
});
