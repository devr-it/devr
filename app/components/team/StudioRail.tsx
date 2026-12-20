import { useEffect, useState } from 'react';
import { useLocation, useRouteLoaderData } from 'react-router';
import { CommandPalette } from './CommandPalette';
import { ShortcutsSheet, useIsMac } from './ShortcutsSheet';
import { BrandGlyph } from './StudioMark';
import { openCommandPalette, openShortcutsSheet } from './studio-events';
import { PersonAvatar } from '~/components/ui/PersonAvatar';
import { isAdminRole } from '~/lib/team/roles';
import { shortcutText } from '~/lib/team/shortcuts';
import { classNames } from '~/utils/classNames';

/*
 * Replit-style navigation rail, shown on every page when signed in to team
 * mode. Fixed on the left; html[data-studio-rail] shifts the rest of the UI.
 */

export interface StudioUserSummary {
  name: string;
  email: string;
  role: 'owner' | 'admin' | 'member';

  /** The team (organization) this account belongs to. */
  teamName?: string | null;

  /** The member's own photo, or null to show initials. */
  photoUrl?: string | null;
}

export function useStudioUser(): StudioUserSummary | null {
  const data = useRouteLoaderData('root') as { studioUser?: StudioUserSummary | null } | undefined;
  return data?.studioUser ?? null;
}

/** True on a server running as Devr Cloud; false in Community. */
export function useCloudEdition(): boolean {
  const data = useRouteLoaderData('root') as { edition?: string } | undefined;
  return data?.edition === 'cloud';
}

function RailItem({
  href,
  icon,
  label,
  active,
  onClick,
  shortcut,
  className: extraClass,
}: {
  href?: string;
  icon: string;
  label: string;
  active?: boolean;
  onClick?: () => void;
  shortcut?: string;
  className?: string;
}) {
  const className = classNames(
    extraClass,
    'sy-rail-item group relative flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-accent-500/40',
    active
      ? 'bg-accent-500 text-onaccent'
      : 'bg-transparent text-devr-elements-textSecondary hover:bg-devr-elements-background-depth-3 hover:text-devr-elements-textPrimary',
  );

  const content = (
    <>
      <span className={classNames(icon, 'shrink-0 text-[20px]')} />
      <span className="sy-rail-label truncate text-[13.5px] font-medium">{label}</span>
      {shortcut ? <kbd className="sy-rail-label ml-auto text-[11px] font-normal opacity-60">{shortcut}</kbd> : null}
      <span className="sy-rail-tip pointer-events-none absolute left-full z-max ml-3 whitespace-nowrap rounded-[8px] bg-gray-900 px-2 py-1 text-[12px] font-medium text-white opacity-0 shadow-lg transition-opacity group-hover:opacity-100 dark:bg-gray-100 dark:text-gray-900">
        {label}
        {shortcut ? `  ${shortcut}` : ''}
      </span>
    </>
  );

  return href ? (
    <a href={href} aria-label={label} aria-current={active ? 'page' : undefined} className={className}>
      {content}
    </a>
  ) : (
    <button type="button" aria-label={label} onClick={onClick} className={className}>
      {content}
    </button>
  );
}

export function StudioRail() {
  const user = useStudioUser();
  const cloud = useCloudEdition();
  const { pathname } = useLocation();
  const mac = useIsMac();

  if (!user) {
    return null;
  }

  return (
    <>
      <CommandPalette isAdmin={isAdminRole(user.role)} cloud={cloud} />
      <ShortcutsSheet role={user.role} />
      <nav
        aria-label="Devr"
        data-tour="rail"
        className="sy-rail fixed inset-y-0 left-0 z-[999] flex w-[var(--studio-rail-width)] flex-col items-center gap-1 overflow-hidden border-r border-devr-elements-borderColor bg-devr-elements-background-depth-2 py-3 transition-[width] duration-200"
      >
        <a
          href="/"
          aria-label="Devr home"
          className="sy-rail-brand mb-2 flex shrink-0 items-center gap-2.5 rounded-[12px]"
        >
          <BrandGlyph className="h-10 w-10 shrink-0 rounded-[12px] shadow-[var(--studio-shadow-sm)]" />
          <span className="sy-rail-label text-[16px] font-bold tracking-[-0.02em] text-devr-elements-textPrimary">
            Devr
          </span>
        </a>
        <RailItem href="/" icon="i-ph:plus-circle" label="New project" shortcut="N" active={pathname === '/'} />
        <RailItem
          icon="i-ph:magnifying-glass"
          label="Search"
          shortcut={shortcutText('palette', mac)}
          onClick={openCommandPalette}
        />
        <RailItem href="/projects" icon="i-ph:folders" label="Projects" active={pathname.startsWith('/projects')} />
        <RailItem href="/hub" icon="i-ph:graph" label="Hub" active={pathname.startsWith('/hub')} />
        <RailItem href="/apps" icon="i-ph:rocket-launch" label="Apps" active={pathname.startsWith('/apps')} />
        {/* Team and access is for owners and admins; members would only be sent away from it. */}
        {isAdminRole(user.role) ? (
          <RailItem href="/team" icon="i-ph:users-three" label="Team" active={pathname.startsWith('/team')} />
        ) : null}

        <div className="sy-rail-end mt-auto flex flex-col gap-1">
          <RailItem
            icon="i-ph:question"
            label="Shortcuts and help"
            shortcut="?"
            onClick={openShortcutsSheet}
            className="sy-rail-secondary"
          />
          <RailItem
            href="/settings"
            icon="i-ph:gear-six"
            label="Settings"
            active={pathname.startsWith('/settings')}
            className="sy-rail-secondary"
          />
          <RailToggle />
          <AccountLink user={user} active={pathname === '/settings/account'} />
        </div>
      </nav>
    </>
  );
}

/** Expands the rail to show labels, or collapses it to icons; remembered on this device. */
function RailToggle() {
  const [expanded, setExpanded] = useState(false);
  const mac = useIsMac();

  useEffect(() => setExpanded('railExpanded' in document.documentElement.dataset), []);

  const toggle = () => {
    const next = !expanded;

    if (next) {
      document.documentElement.dataset.railExpanded = '';
    } else {
      delete document.documentElement.dataset.railExpanded;
    }

    try {
      localStorage.setItem('devr_rail', next ? 'expanded' : 'collapsed');
    } catch {
      // Private browsing: the choice lasts for this page only.
    }

    setExpanded(next);
    window.dispatchEvent(new Event('resize'));
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key === '\\') {
        event.preventDefault();
        toggle();
      }
    };

    window.addEventListener('keydown', onKey);

    return () => window.removeEventListener('keydown', onKey);
  });

  return (
    <RailItem
      className="sy-rail-secondary"
      icon={expanded ? 'i-ph:sidebar-simple-fill' : 'i-ph:sidebar-simple'}
      label={expanded ? 'Collapse menu' : 'Expand menu'}
      shortcut={shortcutText('toggle-menu', mac)}
      onClick={toggle}
    />
  );
}

/** The member's photo (or initials); opens Settings → Account. */
function AccountLink({ user, active }: { user: StudioUserSummary; active: boolean }) {
  return (
    <a
      href="/settings/account"
      aria-label={`Your account: ${user.name}`}
      aria-current={active ? 'page' : undefined}
      className="sy-rail-item group relative mt-1 flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] outline-none transition-colors hover:bg-devr-elements-background-depth-3 focus-visible:ring-2 focus-visible:ring-accent-500/40"
    >
      <PersonAvatar
        name={user.name}
        photoUrl={user.photoUrl}
        className={classNames('h-8 w-8 text-[12px]', active && 'ring-2 ring-accent-500')}
      />
      <span className="sy-rail-label min-w-0 flex-1 truncate text-[13.5px] font-medium text-devr-elements-textPrimary">
        {user.name}
      </span>
      <span className="sy-rail-tip pointer-events-none absolute left-full z-max ml-3 whitespace-nowrap rounded-[8px] bg-gray-900 px-2 py-1 text-[12px] font-medium text-white opacity-0 shadow-lg transition-opacity group-hover:opacity-100 dark:bg-gray-100 dark:text-gray-900">
        {user.name}
      </span>
    </a>
  );
}
