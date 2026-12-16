import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { ChevronsUpDown, LogOut } from 'lucide-react';
import { cn } from '../../lib/cn';
import { Avatar } from './Avatar';
import { DropdownMenu } from './DropdownMenu';

export interface NavItem {
  id: string;
  label: string;
  icon: LucideIcon;

  /** A link instead of a button (another page, an external URL). */
  href?: string;
}

export interface AppShellProps {
  appName: string;

  /** The logo mark; defaults to the app's first letter on the brand colour. */
  logo?: ReactNode;
  nav: NavItem[];
  current: string;
  onNavigate?: (id: string) => void;
  user?: { name: string; email: string };
  onSignOut?: () => void;
  children: ReactNode;
}

function NavLink({ item, active, onNavigate, compact }: { item: NavItem; active: boolean; onNavigate?: (id: string) => void; compact?: boolean }) {
  const Icon = item.icon;
  const className = compact
    ? cn('flex flex-1 flex-col items-center gap-1 py-2 text-[11px] font-medium transition', active ? 'text-primary-ink' : 'text-muted')
    : cn(
        'flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition',
        active ? 'bg-primary/10 text-primary-ink' : 'text-muted hover:bg-surface-muted hover:text-foreground',
      );
  const content = (
    <>
      <Icon className={compact ? 'h-5 w-5' : 'h-[18px] w-[18px]'} aria-hidden="true" />
      {item.label}
    </>
  );

  return item.href ? (
    <a href={item.href} className={className} aria-current={active ? 'page' : undefined}>
      {content}
    </a>
  ) : (
    <button type="button" onClick={() => onNavigate?.(item.id)} className={className} aria-current={active ? 'page' : undefined}>
      {content}
    </button>
  );
}

/*
 * The frame of a signed-in app: a sidebar on desktop; a top bar and a bottom
 * tab bar (first five items) on phones.
 */
export function AppShell({ appName, logo, nav, current, onNavigate, user, onSignOut, children }: AppShellProps) {
  const mark = logo ?? (
    <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary text-sm font-semibold text-primary-foreground shadow-soft">
      {appName.charAt(0)}
    </span>
  );
  const account = user && (
    <DropdownMenu
      label="Account"
      className="h-auto w-full justify-start gap-3 px-2 py-2"
      trigger={
        <>
          <Avatar name={user.name || user.email} size="sm" />
          <span className="min-w-0 flex-1 text-left">
            <span className="block truncate text-sm font-medium text-foreground">{user.name || user.email.split('@')[0]}</span>
            <span className="block truncate text-xs text-muted">{user.email}</span>
          </span>
          <ChevronsUpDown className="text-muted" aria-hidden="true" />
        </>
      }
      items={onSignOut ? [{ label: 'Sign out', icon: LogOut, onSelect: onSignOut }] : []}
    />
  );

  return (
    <div className="min-h-screen bg-background">
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 flex-col border-r border-border bg-surface lg:flex">
        <div className="flex h-16 items-center gap-3 px-5">
          {mark}
          <span className="truncate text-[15px] font-semibold text-foreground">{appName}</span>
        </div>
        <nav aria-label="Main" className="flex-1 space-y-1 overflow-y-auto px-3 py-2">
          {nav.map((item) => (
            <NavLink key={item.id} item={item} active={item.id === current} onNavigate={onNavigate} />
          ))}
        </nav>
        {account && <div className="border-t border-border p-3">{account}</div>}
      </aside>

      <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-3 border-b border-border bg-surface/80 px-4 backdrop-blur-lg lg:hidden">
        <div className="flex min-w-0 items-center gap-2.5">
          {mark}
          <span className="truncate text-[15px] font-semibold text-foreground">{appName}</span>
        </div>
        {user && (
          <DropdownMenu
            label="Account"
            className="h-9 w-9 p-0"
            trigger={<Avatar name={user.name || user.email} size="sm" />}
            items={onSignOut ? [{ label: 'Sign out', icon: LogOut, onSelect: onSignOut }] : []}
          />
        )}
      </header>

      <main className={cn('lg:pl-64', nav.length > 1 && 'pb-24 lg:pb-0')}>
        <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 sm:py-8 lg:px-10 lg:py-10">{children}</div>
      </main>

      {nav.length > 1 && (
        <nav
          aria-label="Main"
          className="fixed inset-x-0 bottom-0 z-30 flex border-t border-border bg-surface/90 pb-[env(safe-area-inset-bottom)] backdrop-blur-lg lg:hidden"
        >
          {nav.slice(0, 5).map((item) => (
            <NavLink key={item.id} item={item} active={item.id === current} onNavigate={onNavigate} compact />
          ))}
        </nav>
      )}
    </div>
  );
}
