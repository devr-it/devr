import { useStore as useNano } from '@nanostores/react';
import {
  Content as PopContent,
  Portal as PopPortal,
  Root as PopRoot,
  Trigger as PopTrigger,
} from '@radix-ui/react-popover';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react';
import { DesignPreview, DesignSwatch } from './DesignPreview';
import { chatId as openChatId } from '~/lib/persistence/history/useChatHistory';
import {
  dismissSummon,
  effectiveDesign,
  libraryItems,
  loadLibrary,
  projectSelection,
  projectSelectionDirty,
  resetProjectSelection,
  saveProjectSelection,
  summon,
  summons,
} from '~/lib/stores/library';
import { MAX_PROJECT_SKILLS, type LibraryItem } from '~/lib/team/library';
import { classNames as cx } from '~/utils/classNames';

/*
 * Composer controls for the Hub's skills and design systems:
 *   - Design pill: an optional design system for the project (none by default).
 *   - Skills pill: skills attached to the project.
 *   - Summon chips: one-off picks for the next message ("@" in the text box).
 */

function useHubSync() {
  const currentChat = useNano(openChatId);
  const previous = useRef<string | undefined>(undefined);

  useEffect(() => {
    const before = previous.current;
    previous.current = currentChat;

    if (!before && currentChat && projectSelectionDirty.get()) {
      // A new chat just got saved: store the picks made before the first message.
      void saveProjectSelection(currentChat, projectSelection.get());
      void loadLibrary(currentChat);

      return;
    }

    if (before !== currentChat) {
      resetProjectSelection();
    }

    // "Start a project with this" from the Hub: /?design=<id> or /?skill=<id>.
    if (!currentChat && typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const design = params.get('design');
      const skill = params.get('skill');

      if (design || skill) {
        void saveProjectSelection(undefined, { designId: design, skillIds: skill ? [skill] : [] });
        params.delete('design');
        params.delete('skill');
        window.history.replaceState(null, '', `${window.location.pathname}${params.size ? `?${params}` : ''}`);
      }
    }

    void loadLibrary(currentChat ?? null, { force: before !== currentChat });
  }, [currentChat]);

  // A project saved while the selection was dirty (e.g. first save raced): retry.
  useEffect(() => {
    if (!currentChat) {
      return undefined;
    }

    const retrySave = () => {
      if (projectSelectionDirty.get()) {
        void saveProjectSelection(currentChat, projectSelection.get());
      }
    };

    const retryEvery = window.setInterval(retrySave, 4000);

    return () => window.clearInterval(retryEvery);
  }, [currentChat]);
}

const pillClass =
  'inline-flex shrink-0 items-center gap-1.5 h-7 whitespace-nowrap rounded-full border border-devr-elements-borderColor bg-transparent px-2.5 text-xs text-devr-elements-textSecondary hover:bg-devr-elements-background-depth-2 hover:text-devr-elements-textPrimary transition-colors';

const panelClass =
  'z-max w-[340px] rounded-[16px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 p-2 shadow-[var(--studio-shadow-lg)]';

function DesignMenu({ items }: { items: LibraryItem[] }) {
  const selection = useNano(projectSelection);
  const currentChat = useNano(openChatId);
  const designs = items.filter((item) => item.kind === 'design');
  const current = effectiveDesign(items, selection.designId);
  const [hovered, setHovered] = useState<LibraryItem | null>(null);
  const shown = hovered ?? current;

  return (
    <PopRoot onOpenChange={() => setHovered(null)}>
      <PopTrigger asChild>
        <button type="button" className={pillClass} title="Design system for this project">
          <DesignSwatch tokens={current?.tokens ?? null} size={11} />
          {current ? null : <span className="i-ph:paint-brush text-[12px]" />}
          <span className="max-w-[84px] truncate">{current?.name ?? 'Design'}</span>
          <span className="i-ph:caret-down text-[10px]" />
        </button>
      </PopTrigger>
      <PopPortal>
        <PopContent side="top" align="start" sideOffset={8} className={panelClass}>
          {shown?.tokens ? (
            <div className="mb-2 h-[132px] overflow-hidden rounded-[12px] border border-devr-elements-borderColor">
              <DesignPreview tokens={shown.tokens} name={shown.name} compact />
            </div>
          ) : null}
          <p className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wide text-devr-elements-textTertiary">
            Design system for this project
          </p>
          <ul className="max-h-64 overflow-y-auto" onMouseLeave={() => setHovered(null)}>
            <li>
              <button
                type="button"
                onMouseEnter={() => setHovered(null)}
                onClick={() => void saveProjectSelection(currentChat, { ...selection, designId: null })}
                className={cx(
                  'flex w-full items-center gap-2.5 rounded-[10px] bg-transparent px-2 py-1.5 text-left',
                  !current ? 'bg-accent-500/10' : 'hover:bg-devr-elements-background-depth-2',
                )}
              >
                <span className="flex h-[22px] w-[22px] items-center justify-center rounded-full border border-dashed border-devr-elements-borderColor">
                  <span className="i-ph:paint-brush text-[11px] text-devr-elements-textSecondary" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium text-devr-elements-textPrimary">
                    None: I'll describe the look
                  </span>
                  <span className="block truncate text-[11.5px] text-devr-elements-textTertiary">
                    Say the style you want in the chat, e.g. “dark and playful, rounded cards”
                  </span>
                </span>
                {!current ? <span className="i-ph:check text-accent-500" /> : null}
              </button>
            </li>
            {designs.map((item) => {
              const active = current?.id === item.id;

              return (
                <li key={item.id}>
                  <button
                    type="button"
                    onMouseEnter={() => setHovered(item)}
                    onFocus={() => setHovered(item)}
                    onClick={() =>
                      void saveProjectSelection(currentChat, {
                        ...selection,
                        designId: item.id,
                      })
                    }
                    className={cx(
                      'flex w-full items-center gap-2.5 rounded-[10px] bg-transparent px-2 py-1.5 text-left',
                      active ? 'bg-accent-500/10' : 'hover:bg-devr-elements-background-depth-2',
                    )}
                  >
                    <DesignSwatch tokens={item.tokens} size={12} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium text-devr-elements-textPrimary">
                        {item.name}
                        {item.isDefault ? (
                          <span className="ml-1.5 text-[10.5px] font-normal text-devr-elements-textTertiary">
                            Recommended
                          </span>
                        ) : null}
                      </span>
                      <span className="block truncate text-[11.5px] text-devr-elements-textTertiary">
                        {item.description}
                      </span>
                    </span>
                    {active ? <span className="i-ph:check text-accent-500" /> : null}
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="mt-1 flex items-center justify-between border-t border-devr-elements-borderColor px-2 pt-2">
            <span className="text-[11px] text-devr-elements-textTertiary">
              Tip: type @ to use one for a single message
            </span>
            <a href="/hub?tab=designs" className="text-[12px] font-medium text-accent-600 dark:text-accent-400">
              Add from Hub
            </a>
          </div>
        </PopContent>
      </PopPortal>
    </PopRoot>
  );
}

function SkillsMenu({ items }: { items: LibraryItem[] }) {
  const selection = useNano(projectSelection);
  const currentChat = useNano(openChatId);
  const [filterText, setFilterText] = useState('');
  const skills = items.filter((item) => item.kind === 'skill');
  const count = selection.skillIds.filter((id) => skills.some((skill) => skill.id === id)).length;

  // Attached first, then matches; long libraries show the first 100 matches.
  const needle = filterText.trim().toLowerCase();

  const matching = skills
    .filter(
      (item) =>
        !needle ||
        item.name.toLowerCase().includes(needle) ||
        item.description.toLowerCase().includes(needle) ||
        item.tags.some((tag) => tag.includes(needle)),
    )
    .sort((a, b) => Number(selection.skillIds.includes(b.id)) - Number(selection.skillIds.includes(a.id)));

  const listed = matching.slice(0, 100);

  const toggle = (id: string) => {
    const skillIds = selection.skillIds.includes(id)
      ? selection.skillIds.filter((skillId) => skillId !== id)
      : [...selection.skillIds, id].slice(0, MAX_PROJECT_SKILLS);
    void saveProjectSelection(currentChat, { ...selection, skillIds });
  };

  return (
    <PopRoot>
      <PopTrigger asChild>
        <button
          type="button"
          className={cx(pillClass, count > 0 && 'border-accent-500/40 text-accent-700 dark:text-accent-300')}
          title="Skills used in this project"
        >
          <span className="i-ph:lightning text-sm" />
          Skills{count > 0 ? ` · ${count}` : ''}
        </button>
      </PopTrigger>
      <PopPortal>
        <PopContent side="top" align="start" sideOffset={8} className={panelClass}>
          <p className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wide text-devr-elements-textTertiary">
            Skills for this project
          </p>
          {skills.length > 8 ? (
            <input
              value={filterText}
              onChange={({ target }) => setFilterText(target.value)}
              placeholder={`Search ${skills.length} skills`}
              aria-label="Search skills"
              className="mx-1 mb-1.5 w-[calc(100%-0.5rem)] rounded-[10px] border border-devr-elements-borderColor bg-devr-elements-background-depth-2 px-2.5 py-1.5 text-[13px] text-devr-elements-textPrimary outline-none"
            />
          ) : null}
          <ul className="max-h-72 overflow-y-auto">
            {listed.length === 0 ? (
              <li className="px-2 py-3 text-[12.5px] text-devr-elements-textTertiary">No skills match.</li>
            ) : null}
            {listed.map((item) => {
              const on = selection.skillIds.includes(item.id);

              return (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => toggle(item.id)}
                    className="flex w-full items-center gap-2.5 rounded-[10px] bg-transparent px-2 py-1.5 text-left hover:bg-devr-elements-background-depth-2"
                  >
                    <span
                      className={cx(
                        'flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px]',
                        on
                          ? 'bg-accent-500 text-onaccent'
                          : 'bg-devr-elements-background-depth-2 text-devr-elements-textSecondary',
                      )}
                    >
                      <span className={cx(item.icon || 'i-ph:lightning', 'text-[15px]')} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium text-devr-elements-textPrimary">
                        {item.name}
                      </span>
                      <span className="block truncate text-[11.5px] text-devr-elements-textTertiary">
                        {item.description}
                      </span>
                    </span>
                    <span
                      className={cx(
                        'flex h-4.5 w-4.5 items-center justify-center rounded-[5px] border',
                        on ? 'border-accent-500 bg-accent-500 text-onaccent' : 'border-devr-elements-borderColor',
                      )}
                    >
                      {on ? <span className="i-ph:check-bold text-[10px]" /> : null}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="mt-1 flex items-center gap-3 border-t border-devr-elements-borderColor px-2 pt-2 text-[12px]">
            <span className="flex-1 text-devr-elements-textTertiary">
              {matching.length > listed.length ? `${matching.length - listed.length} more: search to narrow` : ''}
            </span>
            <a href="/hub?tab=skills" className="font-medium text-accent-600 dark:text-accent-400">
              Add from Hub
            </a>
          </div>
        </PopContent>
      </PopPortal>
    </PopRoot>
  );
}

export function HubPicker() {
  useHubSync();

  const items = useNano(libraryItems);

  if (!items) {
    return null;
  }

  return (
    <>
      <DesignMenu items={items} />
      <SkillsMenu items={items} />
    </>
  );
}

export function SummonChips() {
  const items = useNano(libraryItems);
  const once = useNano(summons);

  const picked = useMemo(
    () =>
      [once.designId, ...once.skillIds]
        .map((id) => items?.find((item) => item.id === id))
        .filter((item): item is LibraryItem => Boolean(item)),
    [items, once],
  );

  if (picked.length === 0) {
    return null;
  }

  return (
    <div className="mx-3 mt-2 flex flex-wrap items-center gap-1.5">
      <span className="text-[11px] text-devr-elements-textTertiary">This message only:</span>
      {picked.map((item) => (
        <span
          key={item.id}
          className="inline-flex items-center gap-1.5 rounded-full bg-accent-500/10 py-0.5 pl-2 pr-1 text-[12px] text-accent-700 dark:text-accent-300"
        >
          {item.kind === 'design' ? (
            <DesignSwatch tokens={item.tokens} size={10} />
          ) : (
            <span className={cx(item.icon || 'i-ph:lightning', 'text-[12px]')} />
          )}
          {item.name}
          <button
            type="button"
            aria-label={`Remove ${item.name}`}
            onClick={() => dismissSummon(item.id)}
            className="flex h-4 w-4 items-center justify-center rounded-full bg-transparent hover:bg-accent-500/20"
          >
            <span className="i-ph:x text-[10px]" />
          </button>
        </span>
      ))}
    </div>
  );
}

/* ---------- "@" mentions in the text box ---------- */

export function useHubMentions(options: {
  input: string;
  setInput: (value: string) => void;
  textareaRef: RefObject<HTMLTextAreaElement | null> | undefined;
}) {
  const items = useNano(libraryItems);
  const [mention, setMention] = useState<{ start: number; text: string } | null>(null);
  const [active, setActive] = useState(0);

  const matches = useMemo(() => {
    if (!mention || !items) {
      return [];
    }

    const needle = mention.text.toLowerCase();

    const score = (item: LibraryItem) => {
      const name = item.name.toLowerCase();

      if (name.startsWith(needle) || name.split(/\s+/).some((word) => word.startsWith(needle))) {
        return 0;
      }

      if (name.includes(needle)) {
        return 1;
      }

      return item.tags.some((tag) => tag.toLowerCase().startsWith(needle)) ? 2 : 3;
    };

    return items
      .map((item) => ({ item, rank: score(item) }))
      .filter((entry) => entry.rank < 3)
      .sort((a, b) => a.rank - b.rank)
      .map((entry) => entry.item)
      .slice(0, 8);
  }, [items, mention]);

  // Find "@word" right before the caret.
  useEffect(() => {
    const textarea = options.textareaRef?.current;

    if (!textarea || !items) {
      setMention(null);
      return;
    }

    const caret = textarea.selectionStart ?? options.input.length;
    const before = options.input.slice(0, caret);
    const match = /(^|\s)@([\p{L}\p{N} &-]{0,30})$/u.exec(before);

    if (match && !match[2].includes('  ')) {
      setMention({ start: caret - match[2].length - 1, text: match[2] });
      setActive(0);
    } else {
      setMention(null);
    }
  }, [options.input, items]);

  const choose = (item: LibraryItem) => {
    if (!mention) {
      return;
    }

    const caret = mention.start + 1 + mention.text.length;
    const next = `${options.input.slice(0, mention.start)}${options.input.slice(caret)}`.replace(/ {2,}/g, ' ');
    summon(item);
    options.setInput(next);
    setMention(null);

    // Put the caret back where the @mention started, after React has re-rendered the text.
    const caretAt = mention.start;
    window.requestAnimationFrame(() => {
      const box = options.textareaRef?.current;

      if (box) {
        box.focus();
        box.setSelectionRange(caretAt, caretAt);
      }
    });
  };

  /* Handles the key when the mention menu is open; true means the prompt box should ignore it. */
  const onKeyDown = (pressed: ReactKeyboardEvent): boolean => {
    if (!mention || matches.length === 0) {
      return false;
    }

    const total = matches.length;

    switch (pressed.key) {
      case 'ArrowDown':
        setActive((at) => (at + 1) % total);
        break;
      case 'ArrowUp':
        setActive((at) => (at + total - 1) % total);
        break;
      case 'Enter':
      case 'Tab':
        choose(matches[active]);
        break;
      case 'Escape':
        setMention(null);
        break;
      default:
        return false;
    }

    pressed.preventDefault();

    return true;
  };

  const menu =
    mention && matches.length > 0 ? (
      <div className="absolute bottom-full left-2 z-50 mb-2 w-[320px] rounded-[14px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 p-1.5 shadow-[var(--studio-shadow-lg)]">
        <p className="px-2 pb-1 pt-0.5 text-[11px] font-semibold uppercase tracking-wide text-devr-elements-textTertiary">
          Use for this message
        </p>
        {matches.map((item, index) => (
          <button
            key={item.id}
            type="button"
            onMouseDown={(pressed) => {
              // Keep focus in the prompt box while picking.
              pressed.preventDefault();
              choose(item);
            }}
            onMouseEnter={() => setActive(index)}
            className={cx(
              'flex w-full items-center gap-2.5 rounded-[10px] bg-transparent px-2 py-1.5 text-left',
              index === active ? 'bg-devr-elements-background-depth-2' : '',
            )}
          >
            {item.kind === 'design' ? (
              <DesignSwatch tokens={item.tokens} size={12} />
            ) : (
              <span className={cx(item.icon || 'i-ph:lightning', 'text-base text-devr-elements-textSecondary')} />
            )}
            <span className="min-w-0 flex-1 truncate text-[13px] text-devr-elements-textPrimary">{item.name}</span>
            <span className="text-[10.5px] uppercase tracking-wide text-devr-elements-textTertiary">
              {item.kind === 'design' ? 'Design' : 'Skill'}
            </span>
          </button>
        ))}
      </div>
    ) : null;

  return { menu, onKeyDown };
}
