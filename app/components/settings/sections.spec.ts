import { cloudExtension } from '@devr/cloud/extension';
import { describe, expect, it } from 'vitest';
import { isAdminSection, isSelfHostedSection, resolveSection, SETTINGS_SECTIONS, visibleSections } from './sections';

const cloudIds = new Set<string>(cloudExtension.settingsSections.map(({ id }) => id));

describe('settings sections', () => {
  it('lists Account, Appearance, Models, Connectors, Where your apps go, Usage, Build speed, Data and Help', () => {
    expect(SETTINGS_SECTIONS.map(({ id }) => id).filter((id) => !cloudIds.has(id))).toEqual([
      'account',
      'appearance',
      'models',
      'connectors',
      'hosting',
      'usage',
      'speed',
      'data',
      'help',
    ]);
  });

  it('places each section the Cloud code adds right after the one it names', () => {
    const ids = SETTINGS_SECTIONS.map(({ id }) => id);

    for (const section of cloudExtension.settingsSections) {
      expect(ids.indexOf(section.id)).toBe(ids.indexOf(section.after) + 1);
    }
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

  it('hides Models and Where your apps go in Devr Cloud, where the platform runs them', () => {
    const cloud = visibleSections(true, true, true).map(({ id }) => id);
    const community = visibleSections(true, true, false).map(({ id }) => id);

    expect(cloud).not.toContain('models');
    expect(cloud).not.toContain('hosting');
    expect(cloud).toEqual(expect.arrayContaining(['account', 'connectors', 'usage', 'data', 'help']));
    expect(community).toEqual(expect.arrayContaining(['models', 'hosting']));
    expect(isSelfHostedSection('models')).toBe(true);
    expect(isSelfHostedSection('hosting')).toBe(true);
    expect(isSelfHostedSection('connectors')).toBe(false);
  });

  it('shows Build speed to admins only', () => {
    expect(isAdminSection('speed')).toBe(true);
    expect(visibleSections(false).map(({ id }) => id)).not.toContain('speed');
    expect(visibleSections(true).map(({ id }) => id)).toContain('speed');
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

  it('describes Help in Devr Cloud without bug reports', () => {
    const summary = (id: string, cloud: boolean) =>
      visibleSections(true, true, cloud).find((section) => section.id === id)?.summary;

    expect(summary('help', true)).not.toMatch(/diagnostics/);
    expect(summary('usage', false)).toMatch(/model/);
    expect(summary('help', false)).toMatch(/diagnostics/);
  });
});
