import { lazy, Suspense, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router';
import { Keycaps, useIsMac } from './ShortcutsSheet';
import { OPEN_HELP_EVENT, OPEN_PALETTE_EVENT, openShortcutsSheet } from './studio-events';
import { visibleSections } from '~/components/settings/sections';
import { openFolderFromComputer, saveProjectToComputer } from '~/lib/desktop/actions';
import { useDevrDesktop } from '~/lib/desktop/useDevrDesktop';
import { toggleTheme } from '~/lib/stores/theme';
import { START_TOUR_EVENT } from '~/lib/team/onboarding';
import { SHORTCUTS, type ShortcutId } from '~/lib/team/shortcuts';
import { classNames as cx } from '~/utils/classNames';

const HelpPanel = lazy(async () => {
  const docs = await import('~/components/ui/DocumentationPanel');
  return { default: docs.DocumentationPanel };
});

/*
 * ⌘K / Ctrl+K: jump to any project, app, Hub item, page or settings
 * section, or run a common action. Data loads on first open and refreshes
 * on every open.
 */

interface PaletteData {
  projects: { ref: string; name: string; updatedAt: string; live: boolean; slug: string | null }[];
  library: { id: string; kind: 'design' | 'skill'; name: string; icon: string }[];
}

interface Command {
  id: string;
  group: 'Actions' | 'Projects' | 'Apps' | 'Hub' | 'Go to' | 'Settings' | 'Help';
  label: string;
  hint?: string;

  /** Shown as keycaps on the right instead of a hint. */
  shortcut?: ShortcutId;
  icon: string;
  keywords?: string;
  run: () => void;
}

export { OPEN_PALETTE_EVENT, openCommandPalette } from './studio-events';

function relative(iso: string) {
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);

  if (minutes < 60) {
    return minutes <= 1 ? 'just now' : `${minutes} min ago`;
  }

  const hours = Math.round(minutes / 60);

  return hours < 24 ? `${hours} h ago` : `${Math.round(hours / 24)} d ago`;
}

/** Every term word must appear in the label or keywords; earlier matches rank higher. */
function score(command: Command, term: string) {
  if (!term) {
    return 1;
  }

  const haystack = `${command.label} ${command.keywords ?? ''} ${command.group}`.toLowerCase();
  const words = term.toLowerCase().split(/\s+/).filter(Boolean);

  if (!words.every((word) => haystack.includes(word))) {
    return 0;
  }

  const at = command.label.toLowerCase().indexOf(words[0]);

  return at === 0 ? 3 : at > 0 ? 2 : 1;
}

export function CommandPalette({ isAdmin = false, cloud = false }: { isAdmin?: boolean; cloud?: boolean }) {
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const mac = useIsMac();
  const [term, setTerm] = useState('');
  const [active, setActive] = useState(0);
  const [data, setData] = useState<PaletteData | null>(null);
  const searchBox = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const routeTo = useNavigate();
  const desktop = useDevrDesktop();
  const isOpen = paletteOpen;

  useEffect(() => {
    // ⌘K on a Mac, Ctrl+K elsewhere; either opens or closes it.
    const onKey = (pressed: KeyboardEvent) => {
      const withModifier = pressed.metaKey || pressed.ctrlKey;

      if (withModifier && pressed.key.toLowerCase() === 'k') {
        pressed.preventDefault();
        setPaletteOpen((was) => !was);
      }
    };

    const onOpen = () => setPaletteOpen(true);
    const onHelp = () => setHelpOpen(true);

    window.addEventListener('keydown', onKey);
    window.addEventListener(OPEN_PALETTE_EVENT, onOpen);
    window.addEventListener(OPEN_HELP_EVENT, onHelp);

    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener(OPEN_PALETTE_EVENT, onOpen);
      window.removeEventListener(OPEN_HELP_EVENT, onHelp);
    };
  }, []);

  useEffect(() => {
    if (!paletteOpen) {
      return;
    }

    setTerm('');
    setActive(0);
    requestAnimationFrame(() => searchBox.current?.focus());

    // Refresh on every open; an older list stays up until the new one arrives.
    const refreshData = async () => {
      const reply = await fetch('/api/palette', { credentials: 'same-origin' });

      if (reply.ok) {
        setData((await reply.json()) as PaletteData);
      }
    };

    refreshData().catch(() => undefined);
  }, [paletteOpen]);

  const commands = useMemo<Command[]>(() => {
    const go = (href: string) => () => {
      setPaletteOpen(false);
      routeTo(href);
    };

    // Project pages load the workbench; a full navigation keeps them clean.
    const hardNav = (href: string) => () => {
      setPaletteOpen(false);
      window.location.href = href;
    };

    const list: Command[] = [
      {
        id: 'new',
        group: 'Actions',
        label: 'New project',
        icon: 'i-ph:plus',
        keywords: 'create build start',
        shortcut: 'new-project',
        run: hardNav('/'),
      },
      ...(isAdmin
        ? [
            {
              id: 'invite',
              group: 'Actions' as const,
              label: 'Invite a teammate',
              icon: 'i-ph:user-plus',
              keywords: 'add member people colleague email access',
              run: go('/team?invite=1'),
            },
          ]
        : []),
      {
        id: 'new-design',
        group: 'Actions',
        label: 'New design system',
        icon: 'i-ph:palette',
        keywords: 'brand colors fonts tokens studio',
        run: go('/hub/studio?kind=design'),
      },
      {
        id: 'new-skill',
        group: 'Actions',
        label: 'New skill',
        icon: 'i-ph:lightning',
        keywords: 'rules instructions studio',
        run: go('/hub/studio?kind=skill'),
      },
      {
        id: 'theme',
        group: 'Actions',
        label: 'Switch light / dark',
        icon: 'i-ph:circle-half',
        keywords: 'theme dark mode light mode appearance',
        shortcut: 'toggle-theme',
        run: () => {
          toggleTheme();
          setPaletteOpen(false);
        },
      },
      ...(desktop
        ? [
            {
              id: 'desktop-open',
              group: 'Actions' as const,
              label: 'Open a folder from my computer',
              icon: 'i-ph:folder-open',
              keywords: 'import local files desktop finder explorer',
              run: () => {
                setPaletteOpen(false);
                void openFolderFromComputer(routeTo);
              },
            },
            ...(isOpen && window.location.pathname.startsWith('/chat/')
              ? [
                  {
                    id: 'desktop-save',
                    group: 'Actions' as const,
                    label: 'Save to my computer',
                    icon: 'i-ph:floppy-disk',
                    keywords: 'export write local files desktop folder download',
                    run: () => {
                      setPaletteOpen(false);
                      void saveProjectToComputer();
                    },
                  },
                ]
              : []),
          ]
        : []),
      {
        id: 'projects',
        group: 'Go to',
        label: 'Projects',
        icon: 'i-ph:folders',
        shortcut: 'go-projects',
        run: go('/projects'),
      },
      {
        id: 'hub',
        group: 'Go to',
        label: 'Hub',
        icon: 'i-ph:graph',
        keywords: 'skills design systems connectors library',
        shortcut: 'go-hub',
        run: go('/hub'),
      },
      {
        id: 'hub-connectors',
        group: 'Go to',
        label: 'Connectors',
        icon: 'i-ph:plugs-connected',
        keywords: 'hub mcp services tools github',
        run: go('/hub?tab=connectors'),
      },
      {
        id: 'apps',
        group: 'Go to',
        label: 'Apps',
        icon: 'i-ph:rocket-launch',
        keywords: 'published live',
        shortcut: 'go-apps',
        run: go('/apps'),
      },
      ...(isAdmin
        ? [
            {
              id: 'team',
              group: 'Go to',
              label: 'Team & access',
              icon: 'i-ph:users-three',
              keywords: 'members invite people',
              shortcut: 'go-team',
              run: go('/team'),
            } as const,
          ]
        : []),
      { id: 'design', group: 'Go to', label: 'Brand & style guide', icon: 'i-ph:swatches', run: go('/design') },
      {
        id: 'settings',
        group: 'Go to',
        label: 'Settings',
        icon: 'i-ph:gear-six',
        keywords: 'account photo appearance models connectors',
        shortcut: 'go-settings',
        run: go('/settings'),
      },

      // The palette is only mounted for signed-in team members, so it lists what Settings shows them.
      ...visibleSections(isAdmin, true, cloud).map((section) => ({
        id: `s:${section.id}`,
        group: 'Settings' as const,
        label: section.label,
        hint: section.summary,
        icon: section.icon,
        keywords: `settings preferences ${section.id}`,
        run: go(`/settings/${section.id}`),
      })),
      {
        id: 'shortcuts',
        group: 'Help',
        label: 'Keyboard shortcuts',
        icon: 'i-ph:keyboard',
        keywords: 'keys hotkeys',
        shortcut: 'shortcuts',
        run: () => {
          setPaletteOpen(false);
          openShortcutsSheet();
        },
      },
      {
        id: 'docs',
        group: 'Help',
        label: 'How Devr works',
        icon: 'i-ph:book-open-text',
        keywords: 'docs documentation help guide learn',
        run: () => {
          setPaletteOpen(false);
          setHelpOpen(true);
        },
      },
      {
        id: 'tour',
        group: 'Help',
        label: 'Take the welcome tour',
        icon: 'i-ph:map-trifold',
        keywords: 'onboarding intro getting started help',
        run: () => {
          setPaletteOpen(false);

          if (window.location.pathname === '/') {
            window.dispatchEvent(new Event(START_TOUR_EVENT));
          } else {
            window.location.href = '/?tour=1';
          }
        },
      },
      {
        id: 'sign-out',
        group: 'Help',
        label: 'Sign out',
        icon: 'i-ph:sign-out',
        keywords: 'log out logout leave',
        run: () => {
          setPaletteOpen(false);

          const form = document.createElement('form');
          form.method = 'post';
          form.action = '/logout';
          document.body.appendChild(form);
          form.submit();
        },
      },
    ];

    for (const project of data?.projects ?? []) {
      list.push({
        id: `p:${project.ref}`,
        group: 'Projects',
        label: project.name,
        hint: `${project.live ? 'Live · ' : ''}${relative(project.updatedAt)}`,
        icon: project.live ? 'i-ph:globe-simple' : 'i-ph:folder-simple',
        run: hardNav(`/chat/${encodeURIComponent(project.ref)}`),
      });
    }

    for (const project of data?.projects ?? []) {
      if (project.slug) {
        list.push({
          id: `a:${project.slug}`,
          group: 'Apps',
          label: project.name,
          hint: project.live ? 'Live' : 'Not live',
          icon: 'i-ph:app-window',
          keywords: `app published ${project.slug}`,
          run: go(`/apps/${encodeURIComponent(project.slug)}`),
        });
      }
    }

    for (const item of data?.library ?? []) {
      list.push({
        id: `l:${item.id}`,
        group: 'Hub',
        label: item.name,
        hint: item.kind === 'design' ? 'Design system' : 'Skill',
        icon: item.icon || (item.kind === 'design' ? 'i-ph:palette' : 'i-ph:lightning'),
        keywords: item.kind === 'design' ? 'design system' : 'skill',
        run: go(`/hub/studio?kind=${item.kind}&id=${item.id}`),
      });
    }

    return list;
  }, [data, routeTo, desktop, isOpen, isAdmin, cloud]);

  const results = useMemo(() => {
    const scored = commands
      .map((command) => ({ command, score: score(command, term.trim()) }))
      .filter((entry) => entry.score > 0);

    if (!term.trim()) {
      // Without a term: actions, recent projects and apps, pages, then help.
      const recent = scored.filter((entry) => entry.command.group === 'Projects').slice(0, 5);
      const apps = scored.filter((entry) => entry.command.group === 'Apps').slice(0, 3);

      return [
        ...scored.filter((entry) => entry.command.group === 'Actions'),
        ...recent,
        ...apps,
        ...scored.filter((entry) => entry.command.group === 'Go to'),
        ...scored.filter((entry) => entry.command.group === 'Help'),
      ].map((entry) => entry.command);
    }

    // Best matches first, but keep each group together so the headers read cleanly.
    const best = scored.sort((a, b) => b.score - a.score).slice(0, 40);

    const groups = [...new Set(best.map((entry) => entry.command.group))];

    return groups
      .flatMap((group) => best.filter((entry) => entry.command.group === group))
      .map((entry) => entry.command);
  }, [commands, term]);

  useEffect(() => setActive(0), [term]);

  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  // Server render: the portal needs a document.
  if (typeof window === 'undefined') {
    return null;
  }

  let lastGroup = '';

  const help = helpOpen ? (
    <Suspense fallback={null}>
      <HelpPanel open onClose={() => setHelpOpen(false)} />
    </Suspense>
  ) : null;

  if (!paletteOpen) {
    return help;
  }

  const shortcutDef = (id: ShortcutId) => SHORTCUTS.find((item) => item.id === id)!;

  const lastIndex = results.length - 1;

  /* Arrows move the highlight, Enter runs it, Escape closes the palette. */
  const onSearchKey = (pressed: ReactKeyboardEvent<HTMLInputElement>) => {
    switch (pressed.key) {
      case 'Escape':
        setPaletteOpen(false);
        return;
      case 'ArrowDown':
        setActive((at) => Math.min(at + 1, lastIndex));
        break;
      case 'ArrowUp':
        setActive((at) => Math.max(at - 1, 0));
        break;
      case 'Enter':
        results[active]?.run();
        break;
      default:
        return;
    }

    pressed.preventDefault();
  };

  return (
    <>
      {help}
      {createPortal(
        <div
          className="sy-fade fixed inset-0 z-[2000] flex items-start justify-center bg-black/30 px-4 pt-[12vh] backdrop-blur-[2px]"
          onMouseDown={(event) => event.target === event.currentTarget && setPaletteOpen(false)}
        >
          <div
            role="dialog"
            aria-label="Command palette"
            aria-modal="true"
            className="sy-pop w-full max-w-[640px] overflow-hidden rounded-[18px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 shadow-[var(--studio-shadow-lg)]"
          >
            <div className="flex items-center gap-3 border-b border-devr-elements-borderColor px-4">
              <span className="i-ph:magnifying-glass text-lg text-devr-elements-textTertiary" />
              <input
                ref={searchBox}
                value={term}
                onChange={(event) => setTerm(event.target.value)}
                onKeyDown={onSearchKey}
                placeholder="Search projects, apps, settings and actions…"
                className="h-14 flex-1 border-none bg-transparent text-[15px] text-devr-elements-textPrimary outline-none placeholder:text-devr-elements-textTertiary focus-visible:shadow-none"
                aria-label="Search"
              />
              <kbd className="rounded-md border border-devr-elements-borderColor px-1.5 py-0.5 text-[11px] text-devr-elements-textTertiary">
                esc
              </kbd>
            </div>
            <div ref={listRef} className="max-h-[52vh] overflow-y-auto p-1.5" role="listbox">
              {results.length === 0 && (
                <div className="flex flex-col items-center px-3 py-10 text-center">
                  <span className="i-ph:magnifying-glass-minus text-[26px] text-devr-elements-textTertiary" />
                  <p className="mt-2 text-[14px] text-devr-elements-textSecondary">Nothing matches “{term}”.</p>
                  <p className="mt-0.5 text-[12.5px] text-devr-elements-textTertiary">
                    Try a project name, a page such as “usage”, or an action such as “invite”.
                  </p>
                </div>
              )}
              {results.map((command, index) => {
                const header = command.group !== lastGroup ? command.group : null;
                lastGroup = command.group;

                return (
                  <div key={command.id}>
                    {header && (
                      <div className="px-3 pb-1 pt-2.5 text-[11px] font-medium uppercase tracking-wide text-devr-elements-textTertiary">
                        {header}
                      </div>
                    )}
                    <button
                      type="button"
                      role="option"
                      aria-selected={index === active}
                      data-index={index}
                      onMouseMove={() => setActive(index)}
                      onClick={() => command.run()}
                      className={cx(
                        'flex w-full items-center gap-3 rounded-[10px] px-3 py-2 text-left text-[14px] focus-visible:shadow-none',
                        index === active
                          ? 'bg-accent-500 text-onaccent'
                          : 'bg-transparent text-devr-elements-textPrimary',
                      )}
                    >
                      <span className={cx(command.icon, 'shrink-0 text-[17px]', index !== active && 'opacity-70')} />
                      <span className="min-w-0 flex-1 truncate">{command.label}</span>
                      {command.shortcut ? (
                        <Keycaps
                          def={shortcutDef(command.shortcut)}
                          mac={mac}
                          className={cx('shrink-0', index === active ? 'opacity-90' : 'opacity-80')}
                        />
                      ) : command.hint ? (
                        <span
                          className={`hidden max-w-[45%] shrink-0 truncate text-[12px] sm:inline ${index === active ? 'opacity-80' : 'text-devr-elements-textTertiary'}`}
                        >
                          {command.hint}
                        </span>
                      ) : null}
                    </button>
                  </div>
                );
              })}
              {!data && !term.trim() && (
                <div aria-hidden="true" className="px-3 pb-2 pt-2.5">
                  <div className="sy-skeleton mb-3 h-2.5 w-16" />
                  {[0, 1, 2].map((row) => (
                    <div key={row} className="flex items-center gap-3 py-2">
                      <div className="sy-skeleton h-4 w-4" />
                      <div className="sy-skeleton h-3" style={{ width: `${46 - row * 9}%` }} />
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="hidden items-center gap-4 border-t border-devr-elements-borderColor px-4 py-2 text-[11.5px] text-devr-elements-textTertiary sm:flex">
              <span>↑↓ to move</span>
              <span>↵ to open</span>
              <button
                type="button"
                onClick={() => {
                  setPaletteOpen(false);
                  openShortcutsSheet();
                }}
                className="ml-auto rounded-md px-1.5 py-0.5 hover:bg-devr-elements-background-depth-3 hover:text-devr-elements-textSecondary"
              >
                ? for all shortcuts
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
