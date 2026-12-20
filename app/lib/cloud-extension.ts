/*
 * What the Devr Cloud code (app/cloud/) adds to the shared Studio, as plain
 * data: its public pages, settings sections, email kinds, audit entries and
 * database tables. Shared code reads it from `@devr/cloud/extension`; the
 * Community tree's stand-in (app/lib/cloud-absent/extension.tsx) adds nothing.
 * Browser-safe: plain values only.
 */

export interface ExtraSettingsSection {
  id: string;
  label: string;
  icon: string;
  summary: string;

  /** Listed right after this section. */
  after: string;
  adminOnly?: boolean;
  teamOnly?: boolean;

  /** Shown only on a server running as Devr Cloud (DEVR_EDITION=cloud). */
  cloudOnly?: boolean;
}

export interface ExtraEmailCategory {
  /** The kind of mail, as written in unsubscribe links. */
  id: string;

  /** Its on/off column in email_preferences (lower case, digits and _). */
  column: string;
  label: string;
  description: string;

  /** Offered only on a server running as Devr Cloud. */
  cloudOnly?: boolean;
}

export interface CloudExtension {
  /** Pages anyone can open without an account. */
  publicPages: readonly string[];
  publicPagePrefixes: readonly string[];

  /** Pages without the navigation rail. */
  standalonePaths: readonly string[];

  /**
   * POST paths another service calls, each request carrying its own signature
   * that the route checks: no session and no Origin of ours are needed.
   */
  signedPostPaths: readonly string[];

  /** Rate budgets for API paths, checked before the general one. */
  rateBudgets: readonly (readonly [prefix: string, budget: { readonly max: number; readonly windowMs: number }])[];

  /** Links at the foot of the landing page. */
  footerLinks: readonly { readonly href: string; readonly label: string }[];

  /** Where customers write for help; null when there is no one to write to (Community asks its own admin). */
  supportEmail: string | null;

  /** Where the landing page compares plans; null when there are none to buy. */
  plansLink: { href: string; label: string } | null;

  settingsSections: readonly ExtraSettingsSection[];

  /** Other words that lead to those sections (kept for bookmarks). */
  settingsAliases: Readonly<Record<string, string>>;

  emailCategories: readonly ExtraEmailCategory[];

  /** Prefixes of email kinds, dropped when a kind is shown as a label. */
  emailKindPrefixes: readonly string[];

  auditLabels: Readonly<Record<string, string>>;
  activityKinds: readonly { readonly id: string; readonly label: string; readonly icon: string }[];

  /** System-path reasons (docs/organizations.md) used by the Cloud code. */
  systemReasons: Readonly<Record<string, string>>;
  tenantTables: readonly { readonly name: string; readonly key: 'org_id'; readonly what: string }[];
  globalTables: readonly { readonly name: string; readonly what: string; readonly readable?: true }[];
}
