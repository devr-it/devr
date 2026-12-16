import { Content, Item, Portal, Root, Separator, Trigger } from '@radix-ui/react-dropdown-menu';
import { focusRing } from '~/components/settings/ui';
import { classNames } from '~/utils/classNames';

/*
 * The "⋯" menu used on rows and cards (team members, Hub items): a round trigger that opens a
 * keyboard-friendly list of actions. Entries either run something or go to a page.
 */

const listClass =
  'z-[250] min-w-[230px] rounded-[14px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 p-1 shadow-[var(--studio-shadow-lg)]';

const entryClass =
  'flex cursor-pointer items-center gap-2.5 rounded-[10px] px-3 py-2 text-[13px] text-devr-elements-textPrimary no-underline outline-none data-[disabled]:opacity-50 data-[highlighted]:bg-devr-elements-background-depth-2';

export function ActionMenu({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <Root modal={false}>
      <Trigger asChild>
        <button
          type="button"
          aria-label={label}
          title={label}
          className={classNames(
            'flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-transparent text-devr-elements-textSecondary transition-colors hover:bg-devr-elements-background-depth-3 hover:text-devr-elements-textPrimary data-[state=open]:bg-devr-elements-background-depth-3',
            focusRing,
          )}
        >
          <span aria-hidden="true" className="i-ph:dots-three-bold text-[18px]" />
        </button>
      </Trigger>
      <Portal>
        <Content align="end" sideOffset={6} className={listClass}>
          {children}
        </Content>
      </Portal>
    </Root>
  );
}

type EntryProps = { icon: string; label: string; danger?: boolean; disabled?: boolean } & (
  { onSelect: () => void; href?: never } | { href: string; onSelect?: never }
);

export function ActionMenuEntry({ icon, label, danger = false, disabled = false, onSelect, href }: EntryProps) {
  const look = classNames(entryClass, danger && '!text-red-600 dark:!text-red-400');

  const glyph = (
    <span
      aria-hidden="true"
      className={classNames(icon, 'text-[16px]', danger ? 'text-current' : 'text-devr-elements-textSecondary')}
    />
  );

  if (href) {
    return (
      <Item asChild disabled={disabled} className={look}>
        <a href={href}>
          {glyph}
          {label}
        </a>
      </Item>
    );
  }

  return (
    <Item disabled={disabled} onSelect={onSelect} className={look}>
      {glyph}
      {label}
    </Item>
  );
}

export function ActionMenuDivider() {
  return <Separator className="my-1 h-px bg-devr-elements-borderColor" />;
}
