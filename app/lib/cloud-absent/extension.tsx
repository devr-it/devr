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
  copy: {} as Ext['copy'],
} as const satisfies CloudExtension;
