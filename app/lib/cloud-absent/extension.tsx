import type { CloudExtension } from '~/lib/cloud-extension';

type Ext = CloudExtension;

/* Stand-in for app/cloud/extension.tsx in the Community tree: it adds nothing. */
export const cloudExtension = {
  publicPages: [] as Ext['publicPages'],
  publicPagePrefixes: [] as Ext['publicPagePrefixes'],
  standalonePaths: [] as Ext['standalonePaths'],
  signedPostPaths: [] as Ext['signedPostPaths'],
  rateBudgets: [] as Ext['rateBudgets'],
  footerLinks: [] as Ext['footerLinks'],
  supportEmail: null as Ext['supportEmail'],
  plansLink: null as Ext['plansLink'],
  settingsSections: [] as Ext['settingsSections'],
  settingsAliases: {} as Ext['settingsAliases'],
  emailCategories: [] as Ext['emailCategories'],
  emailKindPrefixes: [] as Ext['emailKindPrefixes'],

  // No keys: the shared audit actions and system reasons stay exactly the core ones.
  auditLabels: {},
  activityKinds: [] as Ext['activityKinds'],
  systemReasons: {},
  tenantTables: [] as Ext['tenantTables'],
  globalTables: [] as Ext['globalTables'],
} as const satisfies CloudExtension;
