import { useStore } from '@nanostores/react';
import { motion } from 'framer-motion';
import {
  Activity,
  lazy,
  Suspense,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react';
import { toast } from 'react-toastify';
import { HistoryItem } from './HistoryItem';
import * as projectList from './project-list';
import { loadTranscript, transcriptModule } from '~/components/chat/load-transcript';
import { StudioMark } from '~/components/team/StudioMark';
import { useStudioUser } from '~/components/team/StudioRail';
import { Button as UiButton } from '~/components/ui/Button';
import { confirmAction } from '~/components/ui/ConfirmHost';
import { PersonAvatar } from '~/components/ui/PersonAvatar';
import { HelpButton } from '~/components/ui/SettingsButton';
import { ThemeSwitch as ThemeToggle } from '~/components/ui/ThemeSwitch';
import * as prefetching from '~/lib/performance/prefetch';
import * as storage from '~/lib/persistence';
import { profileStore as localProfile } from '~/lib/stores/profile';
import { canDeleteProject, isAdminRole, roleLabel } from '~/lib/team/roles';
import { classNames as cx } from '~/utils/classNames';
import { PANEL_EASE } from '~/utils/motion';
import { userMessage } from '~/utils/userMessage';

/*
 * The projects panel: slides in beside the rail when the header's Projects
 * button fires `studio:toggle-sidebar` (or the page opens with ?projects=1).
 * Lists saved projects grouped by date, with search, rename, duplicate,
 * export and delete (one at a time or several in selection mode).
 */

type Project = storage.ChatHistoryEntry;
type TeamUser = storage.TeamUserInfo | null;

const TOGGLE_EVENT = 'studio:toggle-sidebar';
const OPEN_PARAM = 'projects';

/** Moving the pointer this far right of the panel closes it. */
const CLOSE_DISTANCE = 40;

const HelpPanel = lazy(async () => {
  const docs = await import('~/components/ui/DocumentationPanel');
  return { default: docs.DocumentationPanel };
});

const slideTiming = { duration: 0.2, ease: PANEL_EASE };

/* Off-screen to the left while closed; framer-motion animates between the two. */
const PANEL_STATES = {
  hidden: { x: -360, opacity: 0, visibility: 'hidden' as const, transition: slideTiming },
  shown: { x: 0, opacity: 1, visibility: 'initial' as const, transition: slideTiming },
};

const ICON_BUTTON_LOOK =
  'inline-flex items-center justify-center w-8 h-8 text-devr-elements-textSecondary hover:text-devr-elements-textPrimary hover:bg-devr-elements-background-depth-2';

/* ------------------------------------------------------------- storage */

async function readProjects(): Promise<Project[]> {
  const database = storage.db;

  if (!database) {
    return [];
  }

  const rows = await storage.getAllChatRecords(database, { lite: true });
  const titleOf = (row: (typeof rows)[number]) => storage.getChatHistoryTitle(storage.migrateChatMessages(row));

  return projectList.toProjectEntries(rows, titleOf);
}

async function dropProject(projectId: string) {
  const database = storage.db;

  if (!database) {
    throw new Error('Project storage is not available');
  }

  await storage.deleteById(database, projectId);

  // Lists read through the cache; forget it so the deletion shows at once.
  storage.invalidateChatCache();
}

/** Leaving a deleted project needs a full load so no store keeps its files. */
function leaveIfOpen(deletedIds: string[]) {
  const openId = storage.chatId.get();

  if (openId !== undefined && deletedIds.includes(openId)) {
    window.location.assign('/');
  }
}

/* ------------------------------------------------------- open / close */

/* Drops ?projects=1 from the address bar, keeping every other parameter. */
function stripOpenParam(search: URLSearchParams) {
  search.delete(OPEN_PARAM);

  const rest = search.toString();
  const target = rest ? `${window.location.pathname}?${rest}` : window.location.pathname;
  window.history.replaceState(null, '', target);
}

function usePanelOpen(panelRef: RefObject<HTMLDivElement | null>) {
  const [isOpen, setIsOpen] = useState<boolean>(false);

  useEffect(() => {
    const flip = () => setIsOpen((was) => !was);
    window.addEventListener(TOGGLE_EVENT, flip);

    // Other pages' Projects button links to /?projects=1: open once and tidy the URL.
    const search = new URL(window.location.href).searchParams;

    if (search.get(OPEN_PARAM) === '1') {
      setIsOpen(true);
      stripOpenParam(search);
    }

    return () => window.removeEventListener(TOGGLE_EVENT, flip);
  }, []);

  // It never opens on hover (leaving the window crossed the edge); it closes once the pointer moves well away.
  useEffect(() => {
    if (!isOpen) {
      return undefined;
    }

    const watchPointer = ({ clientX }: MouseEvent) => {
      const bounds = panelRef.current?.getBoundingClientRect();

      if (bounds && clientX - bounds.right > CLOSE_DISTANCE) {
        setIsOpen(false);
      }
    };

    window.addEventListener('mousemove', watchPointer);

    return () => window.removeEventListener('mousemove', watchPointer);
  }, [isOpen, panelRef]);

  return [isOpen, setIsOpen] as const;
}

/* ---------------------------------------------------------------- panel */

export function Menu() {
  const panelRef = useRef<HTMLDivElement>(null);
  const [isOpen, setIsOpen] = usePanelOpen(panelRef);
  const hidePanel = useCallback(() => setIsOpen(false), [setIsOpen]);

  const openProjectId = useStore(storage.chatId);
  const [projects, setProjects] = useState<Project[]>([]);
  const [filterText, setFilterText] = useState('');
  const settledSearch = useDeferredValue(filterText);
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [showHelp, setShowHelp] = useState(false);

  const { duplicateCurrentChat: duplicateProject, exportChat: exportProject } = storage.useChatHistory({
    loadHistory: false,
  });

  const activeDatabase = storage.db;
  const teamUser: TeamUser = storage.isServerDatabase(activeDatabase) ? activeDatabase.user : null;

  const shown = useMemo(() => projectList.filterProjects(projects, settledSearch), [projects, settledSearch]);
  const sections = useMemo(() => projectList.groupByDate(shown), [shown]);

  // In a team only the project's owner or an admin deletes it; projects kept in this browser are all the person's own.
  const inTeam = storage.isServerDatabase(storage.db);

  const mayDelete = useCallback(
    (project: Project) => !inTeam || canDeleteProject(teamUser, project.ownerId),
    [inTeam, teamUser],
  );

  const pickableIds = useMemo(() => shown.filter(mayDelete).map((project) => project.id), [shown, mayDelete]);
  const anyDeletable = projects.some(mayDelete);

  const reload = useCallback(async () => {
    let fresh: Project[];

    try {
      fresh = await readProjects();
    } catch (failure) {
      toast.error(userMessage(failure, 'Could not load projects'));
      return;
    }

    const stillThere = new Set(fresh.map((project) => project.id));
    setProjects(fresh);
    setPicked((before) => before.filter((projectId) => stillThere.has(projectId)));
  }, []);

  // Reload whenever the panel opens and when the open project changes underneath it.
  useEffect(() => {
    if (!isOpen) {
      return;
    }

    reload().catch(() => undefined);
  }, [isOpen, openProjectId, reload]);

  // Opening a project shows its transcript; fetch that code while the list is on screen.
  const hasProjects = projects.length > 0;

  useEffect(() => {
    const transcriptLoaded = Boolean(transcriptModule.get().component);

    if (isOpen && hasProjects && !transcriptLoaded) {
      prefetching.prefetchComponent(() => loadTranscript().catch(() => undefined));
    }
  }, [isOpen, hasProjects]);

  const deleteOne = useCallback(
    async (project: Project) => {
      const agreed = await confirmAction({
        title: 'Delete project?',
        description: `"${project.description}" and its conversation will be deleted. This cannot be undone.`,
        destructive: true,
      });

      if (!agreed) {
        return;
      }

      await dropProject(project.id).then(
        () => {
          toast.success('Project deleted');
          leaveIfOpen([project.id]);
        },
        (failure: unknown) => {
          console.error('Deleting project failed', failure);
          toast.error('Could not delete the project');
        },
      );

      await reload();
    },
    [reload],
  );

  const deletePicked = useCallback(async () => {
    const targets = projects.filter((project) => picked.includes(project.id) && mayDelete(project));
    const total = targets.length;

    if (total === 0) {
      toast.info('Select at least one project to delete');
      return;
    }

    const noun = total === 1 ? 'project' : 'projects';
    const names = projectList.describeNames(targets.map((project) => project.description));

    const agreed = await confirmAction({
      title: `Delete ${total} ${noun}?`,
      description: `${names} will be deleted. This cannot be undone.`,
      confirmLabel: `Delete ${total}`,
      destructive: true,
    });

    if (!agreed) {
      return;
    }

    // One at a time: the server store and IndexedDB both handle a single delete per call.
    const removed: string[] = [];

    for (const target of targets) {
      const ok = await dropProject(target.id).then(
        () => true,
        (failure: unknown) => {
          console.error(`Deleting project ${target.id} failed`, failure);
          return false;
        },
      );

      if (ok) {
        removed.push(target.id);
      }
    }

    const failedCount = total - removed.length;

    if (failedCount === 0) {
      toast.success(`${removed.length} ${noun} deleted`);
    } else {
      toast.warning(`Deleted ${removed.length} of ${total} projects; ${failedCount} failed.`);
    }

    setPicked([]);
    setPicking(false);
    await reload();
    leaveIfOpen(removed);
  }, [projects, picked, mayDelete, reload]);

  const copyProject = useCallback(
    async (projectId: string) => {
      await duplicateProject(projectId);
      await reload();
    },
    [duplicateProject, reload],
  );

  // Leaving selection mode clears the selection; closing the panel keeps it.
  const flipPicking = () => {
    if (picking) {
      setPicked([]);
    }

    setPicking(!picking);
  };

  const pickOne = useCallback(
    (projectId: string) => setPicked((before) => projectList.toggleSelected(before, projectId)),
    [],
  );

  const allShownPicked = projectList.allVisibleSelected(picked, pickableIds);

  let emptyNote: string | undefined;

  if (shown.length === 0) {
    emptyNote = projects.length === 0 ? 'No projects yet. Describe an app to start one.' : 'No projects match.';
  }

  return (
    <>
      <motion.div
        ref={panelRef}
        variants={PANEL_STATES}
        initial="hidden"
        animate={isOpen ? 'shown' : 'hidden'}
        style={{ width: '300px' }}
        className={[
          'selection-accent side-menu fixed top-2 bottom-2 left-[calc(var(--studio-rail-width,0px)+8px)] z-max flex flex-col overflow-hidden rounded-[20px] text-sm',
          'bg-devr-elements-background-depth-1 border border-devr-elements-borderColor shadow-[var(--studio-shadow-lg)]',
        ].join(' ')}
      >
        <PanelHeader onHelp={() => setShowHelp(true)} onHide={hidePanel} />

        <div className="flex-1 flex flex-col w-full overflow-hidden">
          <div className="px-3 pt-1 pb-2 space-y-2">
            <div className="flex gap-2">
              <a
                href="/"
                className="flex-1 flex h-9 items-center justify-center gap-2 rounded-[10px] px-4 bg-accent-500 text-onaccent hover:bg-accent-600 shadow-[0_1px_2px_rgba(0,0,0,0.12)] transition-colors"
              >
                <span className="i-ph:plus h-4 w-4" />
                <span className="text-sm font-medium">New project</span>
              </a>
              {anyDeletable || picking ? <PickModeButton active={picking} onFlip={flipPicking} /> : null}
            </div>
            <label className="relative block w-full">
              <span className="i-ph:magnifying-glass absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-devr-elements-textTertiary" />
              <input
                type="search"
                aria-label="Search projects"
                placeholder="Search projects"
                value={filterText}
                onChange={(event) => setFilterText(event.target.value)}
                className="w-full h-9 pl-9 pr-3 rounded-[10px] border border-transparent bg-devr-elements-background-depth-2 text-[13px] text-devr-elements-textPrimary placeholder-devr-elements-textTertiary outline-none focus:shadow-[var(--studio-focus-ring)]"
              />
            </label>
          </div>

          <div className="flex items-center justify-between px-5 pt-1 text-sm">
            <div className="text-[13px] font-semibold text-devr-elements-textPrimary">
              {teamUser ? 'Team projects' : 'Your projects'}
              <span className="ml-1.5 font-normal text-devr-elements-textTertiary">{projects.length}</span>
            </div>
            {picking ? (
              <div className="flex gap-2 items-center">
                <UiButton
                  variant="ghost"
                  size="sm"
                  disabled={pickableIds.length === 0}
                  onClick={() => setPicked((before) => projectList.toggleAllVisible(before, pickableIds))}
                >
                  {allShownPicked ? 'Deselect all' : 'Select all'}
                </UiButton>
                <UiButton variant="destructive" size="sm" disabled={picked.length === 0} onClick={deletePicked}>
                  Delete selected
                </UiButton>
              </div>
            ) : null}
          </div>

          <div className="modern-scrollbar flex-1 overflow-auto px-3 pb-3">
            {emptyNote ? (
              <div className="mx-2 mt-6 flex flex-col items-center gap-2 text-center text-devr-elements-textTertiary">
                <span className="i-ph:folder-simple-dashed text-3xl" />
                <span className="text-[13px]">{emptyNote}</span>
              </div>
            ) : null}
            <Activity mode={isOpen ? 'visible' : 'hidden'}>
              {sections.map(({ label, items }) => (
                <section key={label} aria-label={label} className="mt-2 first:mt-0 space-y-1">
                  <h3 className="sticky top-0 z-1 px-2 pt-2 pb-1 text-[11px] font-semibold uppercase tracking-wide text-devr-elements-textTertiary bg-devr-elements-background-depth-1/90 backdrop-blur">
                    {label}
                  </h3>
                  <div className="space-y-0.5">
                    {items.map((project) => (
                      <HistoryItem
                        key={project.id}
                        item={project}
                        activeChatId={openProjectId}
                        exportChat={exportProject}
                        selectionMode={picking}
                        isSelected={picked.includes(project.id)}
                        onToggleSelection={mayDelete(project) ? pickOne : undefined}
                        onOpen={hidePanel}
                        onDuplicate={(projectId) => void copyProject(projectId)}
                        onDelete={mayDelete(project) ? () => void deleteOne(project) : undefined}
                      />
                    ))}
                  </div>
                </section>
              ))}
            </Activity>
          </div>

          <AccountFooter teamUser={teamUser} />
        </div>
      </motion.div>

      {showHelp ? (
        <Suspense>
          <HelpPanel open onClose={() => setShowHelp(false)} />
        </Suspense>
      ) : null}
    </>
  );
}

function PanelHeader({ onHelp, onHide }: { onHelp: () => void; onHide: () => void }) {
  return (
    <header className="h-[var(--header-height)] flex items-center justify-between gap-2 px-4">
      <a href="/" aria-label="Devr home" className="flex items-center">
        <StudioMark size="sm" />
      </a>
      <div className="min-w-0 flex gap-2 items-center">
        <HelpButton onClick={onHelp} />
        <button
          type="button"
          aria-label="Hide projects"
          title="Hide projects"
          onClick={onHide}
          className={cx(ICON_BUTTON_LOOK, 'rounded-[9px] bg-transparent')}
        >
          <span className="i-ph:sidebar-simple text-lg" />
        </button>
      </div>
    </header>
  );
}

function PickModeButton({ active, onFlip }: { active: boolean; onFlip: () => void }) {
  const tone = active
    ? 'bg-accent-500 text-onaccent'
    : 'bg-devr-elements-background-depth-2 text-devr-elements-textSecondary hover:text-devr-elements-textPrimary';

  return (
    <button
      type="button"
      aria-pressed={active}
      aria-label={active ? 'Exit selection mode' : 'Select projects'}
      title={active ? 'Done selecting' : 'Select projects'}
      onClick={onFlip}
      className={`flex items-center justify-center w-9 h-9 rounded-[10px] transition-colors ${tone}`}
    >
      <span className={`${active ? 'i-ph:x' : 'i-ph:check-square'} h-4 w-4`} />
    </button>
  );
}

/* -------------------------------------------------------------- footer */

function AccountFooter({ teamUser }: { teamUser: TeamUser }) {
  const studioUser = useStudioUser();
  const localUser = useStore(localProfile);
  const displayName = teamUser?.name || localUser?.username;
  const photo = teamUser ? studioUser?.photoUrl : localUser?.avatar;
  const subtitle = teamUser ? `${roleLabel(teamUser.role)} · ${teamUser.email}` : 'Local workspace';

  return (
    <footer className="border-t border-devr-elements-borderColor px-3 py-2.5">
      <div className="flex items-center gap-2.5 px-1 pb-2">
        <PersonAvatar name={displayName || 'Guest'} photoUrl={photo} className="h-8 w-8 text-[12px]" />
        <p className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[13px] font-medium text-devr-elements-textPrimary">
            {displayName || 'Guest User'}
          </span>
          <span className="truncate text-[11.5px] text-devr-elements-textTertiary">{subtitle}</span>
        </p>
      </div>
      <div className="flex items-center justify-between gap-1">
        <nav className="flex items-center gap-0.5" aria-label="Workspace">
          <FooterLink href="/settings" icon="i-ph:gear-six" label="Settings" />
          {teamUser && isAdminRole(teamUser.role) ? (
            <FooterLink href="/team" icon="i-ph:users-three" label="Team and access" />
          ) : null}
          {teamUser && !isAdminRole(teamUser.role) ? (
            <FooterLink href="/settings/account#security" icon="i-ph:key" label="Password and devices" />
          ) : null}
          <FooterLink href="/hub" icon="i-ph:graph" label="Hub: skills, design systems and connectors" />
          <ThemeToggle />
        </nav>
        {teamUser ? <SignOutButton email={teamUser.email} /> : null}
      </div>
    </footer>
  );
}

function SignOutButton({ email }: { email: string }) {
  return (
    <form method="post" action="/logout">
      <button
        type="submit"
        title={`Sign out ${email}`}
        className="inline-flex items-center gap-1 h-8 rounded-full px-2.5 border-0 bg-transparent text-[12px] text-devr-elements-textSecondary hover:text-devr-elements-textPrimary hover:bg-devr-elements-background-depth-2"
      >
        <span className="i-ph:sign-out text-base" />
        Sign out
      </button>
    </form>
  );
}

function FooterLink({ href, icon, label }: { href: string; icon: string; label: string }) {
  return (
    <a href={href} title={label} aria-label={label} className={cx(ICON_BUTTON_LOOK, 'rounded-full')}>
      <span className={`${icon} text-lg`} />
    </a>
  );
}
