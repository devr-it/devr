import { useStore } from '@nanostores/react';
import {
  CheckboxItem,
  Content,
  Item,
  ItemIndicator,
  Label,
  Portal,
  Root,
  Separator,
  Trigger,
} from '@radix-ui/react-dropdown-menu';
import { useRef } from 'react';
import { ClientOnly } from 'remix-utils/client-only';
import { useStudioUser } from '~/components/team/StudioRail';
import { PersonAvatar } from '~/components/ui/PersonAvatar';
import { profileStore } from '~/lib/stores/profile';
import { setTheme, themeStore } from '~/lib/stores/theme';
import { accountMenuItems } from '~/lib/team/account-menu';
import { roleLabel } from '~/lib/team/roles';
import { classNames } from '~/utils/classNames';

/*
 * The account menu at the top right of every signed-in page: which account
 * and team you are in, the places that belong to you (Settings, Team, Hub), light or dark, and Sign out.
 * Radix gives it the menu pattern: arrow keys, Escape, focus back on the button,
 * and closing on a click outside. Without a team account (one person on this
 * computer) it shows the local profile and no Sign out.
 */

/* .tsx so UnoCSS sees these icon names. */
const ITEM_ICONS: Record<string, string> = {
  settings: 'i-ph:gear-six',
  team: 'i-ph:users-three',
  hub: 'i-ph:graph',
};

const itemClass =
  'flex h-9 cursor-pointer select-none items-center gap-2.5 rounded-[10px] px-2.5 text-[13.5px] text-devr-elements-textPrimary outline-none data-[disabled]:opacity-50 data-[highlighted]:bg-devr-elements-background-depth-2';

export function AccountMenu({ className }: { className?: string }) {
  const teamUser = useStudioUser();
  const localProfile = useStore(profileStore);
  const theme = useStore(themeStore);
  const signOutForm = useRef<HTMLFormElement>(null);

  const name = teamUser?.name || localProfile.username || 'You';
  const photo = teamUser ? teamUser.photoUrl : localProfile.avatar || null;
  const items = accountMenuItems(teamUser?.role ?? null);
  const dark = theme === 'dark';

  return (
    <>
      <Root modal={false}>
        <Trigger asChild>
          <button
            type="button"
            aria-label={`Account menu for ${name}`}
            className={classNames(
              'group inline-flex h-9 shrink-0 items-center gap-1 rounded-full py-0.5 pl-0.5 pr-2 text-devr-elements-textSecondary outline-none transition-colors',
              'hover:bg-devr-elements-background-depth-3 hover:text-devr-elements-textPrimary data-[state=open]:bg-devr-elements-background-depth-3',
              'focus-visible:ring-2 focus-visible:ring-accent-500/50',
              className,
            )}
          >
            <PersonAvatar name={name} photoUrl={photo} className="h-8 w-8 text-[12px]" />
            <span
              aria-hidden="true"
              className="i-ph:caret-down text-[13px] transition-transform group-data-[state=open]:rotate-180"
            />
          </button>
        </Trigger>
        <Portal>
          <Content
            align="end"
            sideOffset={8}
            collisionPadding={8}
            className="sy-fade z-[1000] w-[264px] max-w-[calc(100vw-16px)] rounded-[16px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 p-1.5 shadow-[var(--studio-shadow-lg)]"
          >
            <Label className="flex items-center gap-3 px-2.5 pb-3 pt-2">
              <PersonAvatar name={name} photoUrl={photo} className="h-10 w-10 text-[14px]" />
              <span className="min-w-0 flex-1">
                {teamUser ? (
                  <span className="block text-[11.5px] font-normal text-devr-elements-textTertiary">Signed in as</span>
                ) : null}
                <span className="block truncate text-[14px] font-semibold text-devr-elements-textPrimary">{name}</span>
                {teamUser ? (
                  <>
                    <span
                      title={teamUser.email}
                      className="block truncate text-[12.5px] font-normal text-devr-elements-textSecondary"
                    >
                      {teamUser.email}
                    </span>
                    {teamUser.teamName ? (
                      <span
                        title={teamUser.teamName}
                        className="mt-1 flex min-w-0 items-center gap-1.5 text-[12.5px] font-normal text-devr-elements-textSecondary"
                      >
                        <span aria-hidden="true" className="i-ph:users-three shrink-0 text-[14px]" />
                        <span className="sr-only">Team: </span>
                        <span className="truncate">{teamUser.teamName}</span>
                      </span>
                    ) : null}
                    <span className="mt-1 inline-flex h-5 items-center rounded-full bg-devr-elements-background-depth-3 px-2 text-[11px] font-medium text-devr-elements-textSecondary">
                      {roleLabel(teamUser.role)}
                    </span>
                  </>
                ) : (
                  <span className="block truncate text-[12.5px] text-devr-elements-textSecondary">
                    Saved on this computer
                  </span>
                )}
              </span>
            </Label>
            <Separator className="mx-1 mb-1 h-px bg-devr-elements-borderColor" />
            {items.map((item) => (
              <Item key={item.id} asChild className={itemClass}>
                <a href={item.href}>
                  <span
                    aria-hidden="true"
                    className={classNames(ITEM_ICONS[item.id], 'text-[17px] text-devr-elements-textSecondary')}
                  />
                  {item.label}
                </a>
              </Item>
            ))}
            <CheckboxItem
              checked={dark}
              className={itemClass}
              onSelect={(event) => {
                // Stay open so the change can be seen, and switched back.
                event.preventDefault();
                setTheme(dark ? 'light' : 'dark');
              }}
            >
              <span
                aria-hidden="true"
                className={classNames(dark ? 'i-ph:moon' : 'i-ph:sun', 'text-[17px] text-devr-elements-textSecondary')}
              />
              <span className="flex-1">Dark mode</span>
              <span
                aria-hidden="true"
                className={classNames(
                  'relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors',
                  dark ? 'bg-accent-500' : 'bg-devr-elements-background-depth-3 ring-1 ring-inset ring-black/5',
                )}
              >
                <span
                  className={classNames(
                    'absolute h-4 w-4 rounded-full shadow-sm transition-transform',
                    dark ? 'bg-devr-elements-background-depth-1' : 'bg-white',
                    dark ? 'translate-x-[18px]' : 'translate-x-0.5',
                  )}
                />
                <ItemIndicator className="sr-only">On</ItemIndicator>
              </span>
            </CheckboxItem>
            {teamUser ? (
              <>
                <Separator className="mx-1 my-1 h-px bg-devr-elements-borderColor" />
                <Item className={itemClass} onSelect={() => signOutForm.current?.requestSubmit()}>
                  <span aria-hidden="true" className="i-ph:sign-out text-[17px] text-devr-elements-textSecondary" />
                  Sign out
                </Item>
              </>
            ) : null}
          </Content>
        </Portal>
      </Root>
      {teamUser ? <form ref={signOutForm} method="post" action="/logout" hidden aria-hidden="true" /> : null}
    </>
  );
}

/** The account menu once the page runs (the name and photo may come from this browser); a same-sized gap before. */
export function AccountMenuSlot({ className }: { className?: string }) {
  return (
    <ClientOnly
      fallback={<span aria-hidden="true" className={classNames('inline-block h-9 w-[54px] shrink-0', className)} />}
    >
      {() => <AccountMenu className={className} />}
    </ClientOnly>
  );
}

/** On pages without the builder's top bar (Hub, Settings, Team, …) the menu floats at the top right. */
export function FloatingAccountMenu() {
  return (
    <div className="sy-account-float fixed right-3 top-3 z-[998] rounded-full sm:right-5 sm:top-4">
      <AccountMenuSlot className="studio-glass shadow-[var(--studio-shadow-sm)]" />
    </div>
  );
}
