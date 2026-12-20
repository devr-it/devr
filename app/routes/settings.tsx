import { cloudExtension } from '@devr/cloud/extension';
import { lazy, Suspense, type ComponentType } from 'react';
import { Link, redirect, useLoaderData } from 'react-router';
import type { LoaderFunctionArgs, MetaFunction } from 'react-router';
import { ClientOnly } from 'remix-utils/client-only';
import {
  DEFAULT_SECTION,
  isAdminSection,
  isCloudSection,
  isSelfHostedSection,
  isTeamSection,
  resolveSection,
  SETTINGS_SECTIONS,
  visibleSections,
} from '~/components/settings/sections';
import { focusRing } from '~/components/settings/ui';
import { listSignInMethods } from '~/lib/.server/team/oauth-signin';
import { getTeamEnv, isTeamModeConfigured, withSql } from '~/lib/.server/team/sql';
import { pageTitle } from '~/lib/brand';
import { editionName } from '~/lib/edition';
import { photoUrlFor } from '~/lib/team/account';
import { appAddressSummary, type AppAddressSummary } from '~/lib/team/app-address';
import type { SignInMethods } from '~/lib/team/oauth';
import { isAdminRole } from '~/lib/team/roles';
import { classNames } from '~/utils/classNames';

export interface SettingsAccount {
  name: string;
  email: string;
  role: 'owner' | 'admin' | 'member';
  photoUrl: string | null;

  /** Password and linked Google / GitHub sign-ins; null when they could not be read. */
  signIn: SignInMethods | null;
}

export const meta: MetaFunction<typeof loader> = ({ loaderData }) => {
  const section = SETTINGS_SECTIONS.find((item) => item.id === loaderData?.section);

  return [{ title: pageTitle(section ? `${section.label} · Settings` : 'Settings') }];
};

export async function loader({ params, context }: LoaderFunctionArgs) {
  const env = getTeamEnv(context);
  const teamMode = isTeamModeConfigured(env);
  const cloud = editionName(env) === 'cloud';
  const user = context.teamUser;
  const raw = params.section;

  if (teamMode && !user) {
    throw redirect(`/login?next=${encodeURIComponent(raw ? `/settings/${raw}` : '/settings')}`);
  }

  const section = resolveSection(raw);

  if (raw && !section) {
    throw redirect('/settings');
  }

  if (raw && section && section !== raw) {
    throw redirect(`/settings/${section}`);
  }

  // Where your apps go is for admins in team mode; members and single-person mode never see it.
  if (
    section &&
    ((isAdminSection(section) && (!teamMode || !isAdminRole(user?.role))) ||
      (isTeamSection(section) && !teamMode) ||
      (isCloudSection(section) && !cloud) ||
      (isSelfHostedSection(section) && cloud))
  ) {
    throw redirect('/settings');
  }

  const signIn =
    user && teamMode && (section ?? DEFAULT_SECTION) === 'account'
      ? await withSql(env, (sql) => listSignInMethods(sql, env, user.id)).catch(() => null)
      : null;

  const account: SettingsAccount | null = user
    ? { name: user.name, email: user.email, role: user.role, photoUrl: photoUrlFor(user.photoVersion), signIn }
    : null;

  // Admins see whether apps have their own addresses (Where your apps go).
  const appAddresses = teamMode && isAdminRole(user?.role) ? appAddressSummary(env) : null;

  return { section, account, teamMode, appAddresses, cloud };
}

type SectionComponent = ComponentType<{ account: SettingsAccount | null; appAddresses?: AppAddressSummary | null }>;

/** A Cloud section whose screen is missing from the Cloud code shows nothing. */
function NoPanel() {
  return null;
}

/** Sections the Devr Cloud code adds (none in the Community tree), each loaded on first view. */
const CLOUD_COMPONENTS: Record<string, SectionComponent> = Object.fromEntries(
  cloudExtension.settingsSections.map((section) => [
    section.id,
    lazy(() => import('@devr/cloud/ui').then((module) => ({ default: module.SettingsPanels[section.id] ?? NoPanel }))),
  ]),
);

const SECTION_COMPONENTS: Record<string, SectionComponent> = {
  ...CLOUD_COMPONENTS,
  account: lazy(() => import('~/components/settings/AccountSection')),
  appearance: lazy(() => import('~/components/settings/AppearanceSection')),
  models: lazy(() => import('~/components/settings/ModelsSection')),
  connectors: lazy(() => import('~/components/settings/ConnectorsSection')),
  data: lazy(() => import('~/components/settings/DataSection')),
  hosting: lazy(() => import('~/components/settings/HostingSection')),
  usage: lazy(() => import('~/components/settings/UsageSection')),
  speed: lazy(() => import('~/components/settings/BuildSpeedSection')),
  help: lazy(() => import('~/components/settings/HelpSection')),
};

/* Fixed link styles, worked out once rather than on every render. */
const HOME_LINK = classNames(
  'mb-4 inline-flex items-center gap-1.5 rounded-full text-[13px] font-medium text-devr-elements-textSecondary hover:text-devr-elements-textPrimary',
  focusRing,
);
const PHONE_ROW = classNames(
  'flex items-center gap-3 px-4 py-3.5 text-devr-elements-textPrimary hover:bg-devr-elements-background-depth-2',
  focusRing,
);
const PHONE_BACK = classNames(
  'mb-4 inline-flex items-center gap-1 rounded-full text-[14px] font-medium text-devr-elements-textSecondary hover:text-devr-elements-textPrimary md:hidden',
  focusRing,
);

/** Placeholder in the shape of a settings section while its code loads. */
function Loading() {
  return (
    <div role="status" aria-label="Loading" className="sy-fade">
      <div className="sy-skeleton h-7 w-40" />
      <div className="sy-skeleton mt-3 h-3.5 w-72 max-w-full" />
      <div className="sy-skeleton mt-8 h-3 w-24" />
      <div className="mt-3 overflow-hidden rounded-[16px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1">
        {[0, 1, 2].map((row) => (
          <div
            key={row}
            className="flex items-center gap-4 border-b border-devr-elements-borderColor px-4 py-4 last:border-b-0"
          >
            <div className="min-w-0 flex-1">
              <div className="sy-skeleton h-3.5" style={{ width: `${44 - row * 8}%` }} />
              <div className="sy-skeleton mt-2 h-3" style={{ width: `${68 - row * 10}%` }} />
            </div>
            <div className="sy-skeleton h-6 w-11 rounded-full" />
          </div>
        ))}
      </div>
    </div>
  );
}

export default function SettingsRoute() {
  const { section, account, teamMode, appAddresses, cloud } = useLoaderData<typeof loader>();
  const active = section ?? DEFAULT_SECTION;
  const sections = visibleSections(teamMode && isAdminRole(account?.role), teamMode, cloud);
  const Section = SECTION_COMPONENTS[active] ?? NoPanel;

  return (
    <main className="min-h-full w-full overflow-y-auto bg-devr-elements-background-depth-2">
      <div className="mx-auto flex w-full max-w-[1080px] flex-col gap-6 px-4 py-6 md:flex-row md:gap-10 md:px-8 md:py-10">
        <nav
          aria-label="Settings"
          className={classNames(
            'w-full shrink-0 md:sticky md:top-10 md:block md:w-[220px] md:self-start',
            section ? 'hidden' : 'block',
          )}
        >
          {account ? null : (
            <a href="/" className={HOME_LINK}>
              <span aria-hidden="true" className="i-ph:arrow-left" /> Back to Devr
            </a>
          )}
          <h1 className="mb-4 px-2 text-[28px] font-semibold tracking-[-0.03em] text-devr-elements-textPrimary md:mb-3 md:text-[20px]">
            Settings
          </h1>

          {/* Small screens: a list that opens each section. */}
          <ul className="overflow-hidden rounded-[16px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 md:hidden">
            {sections.map((item) => (
              <li key={item.id} className="border-b border-devr-elements-borderColor last:border-b-0">
                <Link to={`/settings/${item.id}`} className={PHONE_ROW}>
                  <span
                    aria-hidden="true"
                    className={classNames(item.icon, 'shrink-0 text-[20px] text-devr-elements-textSecondary')}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[15px] font-medium">{item.label}</span>
                    <span className="block truncate text-[13px] text-devr-elements-textSecondary">{item.summary}</span>
                  </span>
                  <span aria-hidden="true" className="i-ph:caret-right shrink-0 text-devr-elements-textTertiary" />
                </Link>
              </li>
            ))}
          </ul>

          {/* Wider screens: a column of sections beside the content. */}
          <ul className="hidden space-y-0.5 md:block">
            {sections.map((item) => {
              const selected = item.id === active;

              return (
                <li key={item.id}>
                  <Link
                    to={`/settings/${item.id}`}
                    aria-current={selected ? 'page' : undefined}
                    className={classNames(
                      'flex h-9 items-center gap-2.5 rounded-[10px] px-2.5 text-[14px] transition-colors',
                      focusRing,
                      selected
                        ? 'bg-devr-elements-background-depth-1 font-medium text-devr-elements-textPrimary shadow-[var(--studio-shadow-sm)]'
                        : 'text-devr-elements-textSecondary hover:bg-devr-elements-background-depth-3 hover:text-devr-elements-textPrimary',
                    )}
                  >
                    <span aria-hidden="true" className={classNames(item.icon, 'shrink-0 text-[18px]')} />
                    {item.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>

        <div className={classNames('min-w-0 flex-1 md:block', section ? 'block' : 'hidden')}>
          <Link to="/settings" className={PHONE_BACK}>
            <span aria-hidden="true" className="i-ph:caret-left" /> Settings
          </Link>
          <div key={active} className="sy-page max-w-[720px]">
            <ClientOnly fallback={<Loading />}>
              {() => (
                <Suspense fallback={<Loading />}>
                  <Section key={active} account={account} appAddresses={appAddresses} />
                </Suspense>
              )}
            </ClientOnly>
          </div>
        </div>
      </div>
    </main>
  );
}
