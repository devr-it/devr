import { cloudExtension } from '@devr/cloud/extension';
import { usageUnits } from '@devr/cloud/usage-units';

/* .tsx so UnoCSS scans the icon class names below. */

const CORE_SECTIONS = [
  { id: 'account', label: 'Account', icon: 'i-ph:user-circle', summary: 'Your name, photo, password and devices' },
  { id: 'appearance', label: 'Appearance', icon: 'i-ph:circle-half', summary: 'Light or dark' },
  {
    id: 'models',
    label: 'Models',
    icon: 'i-ph:sparkle',
    summary: 'Which AI services Devr can use',
    selfHostedOnly: true,
  },
  {
    id: 'connectors',
    label: 'Connectors',
    icon: 'i-ph:plugs-connected',
    summary: 'Now in the Hub, with skills and design systems',
  },
  {
    id: 'hosting',
    label: 'Where your apps go',
    icon: 'i-ph:rocket-launch',
    summary: 'Where apps run, and where their code and data go',
    adminOnly: true,
    selfHostedOnly: true,
  },
  {
    id: 'usage',
    label: 'Usage',
    icon: 'i-ph:chart-bar',
    summary: 'What the AI costs, by person, service and model, and spending limits',
    cloudSummary: usageUnits?.words.settingsSummary,
    teamOnly: true,
  },
  {
    id: 'speed',
    label: 'Build speed',
    icon: 'i-ph:gauge',
    summary: 'How long builds take for the team',
    adminOnly: true,
  },
  { id: 'data', label: 'Data', icon: 'i-ph:database', summary: 'Back up, restore or clear what is saved here' },
  {
    id: 'help',
    label: 'Help',
    icon: 'i-ph:lifebuoy',
    summary: 'Is everything working, and copy diagnostics for a bug report',
    cloudSummary: 'Is everything working, and how to reach us',
  },
] as const;

type CoreSection = (typeof CORE_SECTIONS)[number];
type CloudSection = (typeof cloudExtension.settingsSections)[number];

/** A section of Settings; with the Cloud code present, its sections too (each after the one it names). */
export type SettingsSection = (CoreSection | CloudSection) & {
  adminOnly?: boolean;
  teamOnly?: boolean;
  cloudOnly?: boolean;

  /** The summary on a server running as Devr Cloud, where it differs. */
  cloudSummary?: string;

  /** Hidden on a server running as Devr Cloud, where the platform runs this for everyone (AI, hosting). */
  selfHostedOnly?: boolean;
};

export const SETTINGS_SECTIONS: readonly SettingsSection[] = (CORE_SECTIONS as readonly SettingsSection[]).flatMap(
  (section) => [section, ...cloudExtension.settingsSections.filter((extra) => extra.after === section.id)],
);

export type SettingsSectionId = SettingsSection['id'];

/** Sections only admins see (and only in team mode). */
export function isAdminSection(id: SettingsSectionId): boolean {
  return SETTINGS_SECTIONS.some((section) => section.id === id && Boolean(section.adminOnly));
}

/** Sections everyone in a team sees (admins see more in them), and nobody sees outside team mode. */
export function isTeamSection(id: SettingsSectionId): boolean {
  return SETTINGS_SECTIONS.some((section) => section.id === id && Boolean(section.teamOnly));
}

/** Sections only a server running as Devr Cloud shows. */
export function isCloudSection(id: SettingsSectionId): boolean {
  return SETTINGS_SECTIONS.some((section) => section.id === id && Boolean(section.cloudOnly));
}

/** Sections a Devr Cloud server hides: the platform runs them, so there is nothing to set up. */
export function isSelfHostedSection(id: SettingsSectionId): boolean {
  return SETTINGS_SECTIONS.some((section) => section.id === id && Boolean(section.selfHostedOnly));
}

/** The sections a person sees. */
export function visibleSections(isAdmin: boolean, teamMode = isAdmin, cloud = false) {
  return SETTINGS_SECTIONS.filter(
    (section) =>
      (isAdmin || !isAdminSection(section.id)) &&
      (teamMode || !isTeamSection(section.id)) &&
      (cloud || !isCloudSection(section.id)) &&
      !(cloud && isSelfHostedSection(section.id)),
  ).map((section) => (cloud && section.cloudSummary ? { ...section, summary: section.cloudSummary } : section));
}

export const DEFAULT_SECTION: SettingsSectionId = 'account';

export function isSettingsSection(value: unknown): value is SettingsSectionId {
  return SETTINGS_SECTIONS.some((section) => section.id === value);
}

/** Older links and names for the same places, so bookmarks keep working. */
const SECTION_ALIASES: Record<string, SettingsSectionId> = {
  ...(cloudExtension.settingsAliases as Record<string, SettingsSectionId>),
  profile: 'account',
  theme: 'appearance',
  providers: 'models',
  'cloud-providers': 'models',
  'local-providers': 'models',
  mcp: 'connectors',
  github: 'connectors',
  gitlab: 'connectors',
  netlify: 'connectors',
  vercel: 'connectors',
  supabase: 'connectors',
  'where-your-apps-go': 'hosting',
  deploy: 'hosting',
  spend: 'usage',
  budgets: 'usage',
  diagnostics: 'help',
  support: 'help',
  about: 'help',
};

/** The section to show for a URL segment: itself, its new name, or null when unknown. */
export function resolveSection(value: string | undefined): SettingsSectionId | null {
  if (!value) {
    return null;
  }

  const normalized = value.toLowerCase();

  if (isSettingsSection(normalized)) {
    return normalized;
  }

  return SECTION_ALIASES[normalized] ?? null;
}
