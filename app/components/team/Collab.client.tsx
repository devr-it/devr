import { useStore as useNano } from '@nanostores/react';
import { useEffect, useRef, useState } from 'react';
import * as Modal from '~/components/ui/Dialog';
import { chatId as openChatId } from '~/lib/persistence/history/useChatHistory';
import { callStore, StoreRequestError } from '~/lib/persistence/storage/db';
import { baseRevision, presentUsers, projectAccess, saveConflict } from '~/lib/stores/collab';
import { streamingState as generationRunning } from '~/lib/stores/conversation/streaming';
import { userMessage } from '~/utils/userMessage';

/*
 * Collaboration UI in the project header: who else is here (and generating),
 * the Share dialog, the save-conflict dialog, and a notice when a teammate
 * saved newer work.
 */

const HEARTBEAT_MS = 12_000;

function initials(name: string) {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase())
      .join('') || '?'
  );
}

const AVATAR_COLORS = ['#C8471F', '#2563EB', '#0E9F6E', '#D97706', '#DB2777', '#0891B2'];

function colorFor(id: string) {
  let hash = 0;

  for (const char of id) {
    hash = (hash * 31 + char.charCodeAt(0)) | 0;
  }

  return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];
}

/* One presence ping; `keepalive` lets the leaving ping outlive the page. */
function sendPresence(payload: { project: string; generating: boolean; leave?: boolean }, keepalive = false) {
  return fetch('/api/presence', {
    method: 'POST',
    credentials: 'same-origin',
    keepalive,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

function usePresence() {
  const id = useNano(openChatId);
  const building = useNano(generationRunning);
  const [newerBy, setNewerBy] = useState<string | null>(null);
  const streamingRef = useRef(building);
  streamingRef.current = building;

  useEffect(() => {
    presentUsers.set([]);
    setNewerBy(null);

    if (!id) {
      return undefined;
    }

    let unmounted = false;

    const beat = async (leave = false) => {
      try {
        const response = await sendPresence({ project: id, generating: streamingRef.current, leave }, leave);

        const body = (await response.json()) as {
          result?: {
            users: { id: string; name: string; generating: boolean }[];
            revision: number;
            updatedBy: string | null;
          };
        };

        if (unmounted || leave || !body.result) {
          return;
        }

        presentUsers.set(body.result.users);

        const known = baseRevision(id);

        if (known !== undefined && body.result.revision > known && !streamingRef.current) {
          setNewerBy(body.result.updatedBy ?? 'A teammate');
        }
      } catch {
        // Presence is best effort.
      }
    };

    void beat();

    const timer = setInterval(() => void beat(), HEARTBEAT_MS);
    const onHide = () => void beat(true);
    window.addEventListener('pagehide', onHide);

    return () => {
      unmounted = true;
      clearInterval(timer);
      window.removeEventListener('pagehide', onHide);
      void beat(true);
    };
  }, [id]);

  // Tell teammates promptly when a generation starts or ends.
  useEffect(() => {
    if (!id) {
      return;
    }

    sendPresence({ project: id, generating: building }).catch(() => undefined);
  }, [id, building]);

  return { newerBy, dismissNewer: () => setNewerBy(null) };
}

export function CollabBar() {
  const id = useNano(openChatId);
  const users = useNano(presentUsers);
  const access = useNano(projectAccess);
  const conflict = useNano(saveConflict);
  const { newerBy, dismissNewer } = usePresence();
  const [sharing, setSharing] = useState(false);
  const [keeping, setKeeping] = useState(false);
  const generating = users.find((user) => user.generating);
  const viewOnly = access?.chatId === id && access?.access === 'view';

  if (!id) {
    return null;
  }

  return (
    <div className="flex gap-2 items-center">
      {viewOnly ? (
        <span className="rounded-full bg-amber-500/15 px-2.5 py-1 text-[11.5px] font-medium text-amber-700 dark:text-amber-300">
          View only
        </span>
      ) : null}
      {generating ? (
        <span className="hidden items-center gap-1.5 rounded-full bg-accent-500/10 px-2.5 py-1 text-[11.5px] font-medium text-accent-700 dark:text-accent-300 md:inline-flex">
          <span className="i-svg-spinners:90-ring-with-bg text-[12px]" />
          {generating.name.split(' ')[0]} is building…
        </span>
      ) : null}
      {users.length > 0 ? (
        <div className="flex -space-x-1.5" aria-label={`Also here: ${users.map((user) => user.name).join(', ')}`}>
          {users.slice(0, 4).map((user) => (
            <span
              key={user.id}
              title={`${user.name}${user.generating ? ' (building)' : ''} is here`}
              className={`flex h-7 w-7 items-center justify-center rounded-full text-[10.5px] font-semibold text-white ring-2 ring-devr-elements-background-depth-1${user.generating ? ' animate-pulse' : ''}`}
              style={{ background: colorFor(user.id) }}
            >
              {initials(user.name)}
            </span>
          ))}
          {users.length > 4 ? (
            <span className="flex h-7 w-7 items-center justify-center rounded-full bg-devr-elements-background-depth-3 text-[10.5px] font-semibold text-devr-elements-textSecondary ring-2 ring-devr-elements-background-depth-1">
              +{users.length - 4}
            </span>
          ) : null}
        </div>
      ) : null}
      <button
        type="button"
        onClick={() => setSharing(true)}
        className="inline-flex h-8 items-center gap-1.5 rounded-full border border-devr-elements-borderColor bg-devr-elements-background-depth-1 px-3 text-[12.5px] font-medium text-devr-elements-textPrimary hover:bg-devr-elements-background-depth-2"
      >
        <span className="i-ph:users-three" /> Share
      </button>

      {sharing ? <ShareDialog projectId={id} onClose={() => setSharing(false)} /> : null}

      {newerBy && !conflict ? (
        <div className="fixed bottom-5 left-1/2 z-[9998] flex -translate-x-1/2 items-center gap-3 rounded-[14px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 px-4 py-2.5 text-[13px] shadow-lg">
          <span className="text-devr-elements-textPrimary">{newerBy} saved newer changes to this project.</span>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="h-8 rounded-[9px] bg-accent-500 px-3 text-[12.5px] font-medium text-onaccent hover:bg-accent-600"
          >
            Load their changes
          </button>
          <button
            type="button"
            onClick={dismissNewer}
            className="bg-transparent text-[12.5px] text-devr-elements-textSecondary"
          >
            Later
          </button>
        </div>
      ) : null}

      <Modal.DialogRoot open={!!conflict}>
        {conflict ? (
          <Modal.Dialog showCloseButton={false} className="w-[460px] p-6">
            <Modal.DialogTitle className="text-[17px] font-semibold">
              {conflict.updatedBy} changed this project
            </Modal.DialogTitle>
            <p className="mt-2 text-[13.5px] leading-relaxed text-devr-elements-textSecondary">
              They saved after you opened it, so your last change was not saved yet. Load their version to keep working
              from the latest, or keep yours to replace their change.
            </p>
            <div className="mt-5 flex gap-2 justify-end">
              <button
                type="button"
                disabled={keeping}
                onClick={() => {
                  setKeeping(true);
                  conflict
                    .keepMine()
                    .catch((reason: unknown) => console.error('Keeping my version failed', reason))
                    .finally(() => setKeeping(false));
                }}
                className="h-9 rounded-[10px] border border-devr-elements-borderColor bg-transparent px-3.5 text-[13px] text-devr-elements-textPrimary hover:bg-devr-elements-background-depth-2 disabled:opacity-60"
              >
                Keep mine
              </button>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="h-9 rounded-[10px] bg-accent-500 px-3.5 text-[13px] font-medium text-onaccent hover:bg-accent-600"
              >
                Load their version
              </button>
            </div>
          </Modal.Dialog>
        ) : null}
      </Modal.DialogRoot>
    </div>
  );
}

interface Sharing {
  canManage: boolean;
  canInviteToTeam: boolean;
  teamAccess: 'edit' | 'view' | 'none';
  owner: { id: string; name: string } | null;

  /** Emails come only for those who can change sharing. */
  members: { userId: string; name: string; email?: string; role: 'editor' | 'viewer' }[];
  teammates: { id: string; name: string; email: string }[];
}

const TEAM_ACCESS_LABEL = {
  edit: 'Everyone in the team can edit',
  view: 'Everyone in the team can view',
  none: 'Only people added below',
};

const ROLE_LABEL = { editor: 'Can edit', viewer: 'Can view' } as const;

/* What someone who cannot change sharing sees: who has access, read-only. */
function WhoHasAccess({ state }: { state: Sharing }) {
  return (
    <div className="mt-5 space-y-5">
      <div>
        <span className="mb-1.5 block text-[12px] font-medium text-devr-elements-textSecondary">General access</span>
        <p className="text-[13.5px] text-devr-elements-textPrimary">{TEAM_ACCESS_LABEL[state.teamAccess]}</p>
      </div>
      <div>
        <span className="mb-1.5 block text-[12px] font-medium text-devr-elements-textSecondary">Who has access</span>
        <ul className="divide-y divide-devr-elements-borderColor rounded-[12px] border border-devr-elements-borderColor">
          {state.owner ? (
            <li className="flex items-center justify-between px-3 py-2 text-[13px]">
              <span className="truncate text-devr-elements-textPrimary">{state.owner.name}</span>
              <span className="text-[12px] text-devr-elements-textTertiary">Owner</span>
            </li>
          ) : null}
          {state.members.map((member) => (
            <li key={member.userId} className="flex items-center justify-between gap-2 px-3 py-2 text-[13px]">
              <span className="truncate text-devr-elements-textPrimary">{member.name}</span>
              <span className="shrink-0 text-[12px] text-devr-elements-textTertiary">{ROLE_LABEL[member.role]}</span>
            </li>
          ))}
        </ul>
      </div>
      <p className="text-right text-[12.5px] text-devr-elements-textTertiary">
        Only the owner or an admin can change sharing.
      </p>
    </div>
  );
}

function ShareDialog({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const [state, setState] = useState<Sharing | null>(null);
  const [problem, setProblem] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [adding, setAdding] = useState('');

  useEffect(() => {
    callStore<Sharing>('getSharing', { id: projectId })
      .then(setState)
      .catch((reason: unknown) => setProblem(userMessage(reason, 'Could not load sharing.')));
  }, [projectId]);

  const update = (patch: Partial<Sharing>) => {
    setSaved(false);
    setState((current) => (current ? { ...current, ...patch } : current));
  };

  const save = async () => {
    if (!state) {
      return;
    }

    setIsSaving(true);
    setProblem('');

    try {
      const next = await callStore<Sharing>('setSharing', {
        id: projectId,
        teamAccess: state.teamAccess,
        members: state.members.map((member) => ({ userId: member.userId, role: member.role })),
      });
      setState(next);
      setSaved(true);
    } catch (reason) {
      setProblem(reason instanceof StoreRequestError ? reason.message : 'Could not save sharing.');
    } finally {
      setIsSaving(false);
    }
  };

  const candidates =
    state?.teammates.filter(
      (teammate) => teammate.id !== state.owner?.id && !state.members.some((member) => member.userId === teammate.id),
    ) ?? [];

  return (
    <Modal.DialogRoot open onOpenChange={(open) => !open && onClose()}>
      <Modal.Dialog onClose={onClose} onBackdrop={onClose} className="w-[520px] max-w-[94vw] p-6">
        <Modal.DialogTitle className="text-[17px] font-semibold">Share project</Modal.DialogTitle>
        <p className="mt-1 text-[13px] text-devr-elements-textSecondary">
          People with edit access can chat, build and publish to Dev. Only the owner or an admin can promote to Prod.
        </p>

        {problem ? (
          <p className="mt-3 rounded-[10px] bg-red-500/10 px-3 py-2 text-[12.5px] text-red-600">{problem}</p>
        ) : null}

        {!state ? (
          !problem && <p className="mt-6 text-[13px] text-devr-elements-textTertiary">Loading…</p>
        ) : !state.canManage ? (
          <WhoHasAccess state={state} />
        ) : (
          <div className="mt-5 space-y-5">
            <label className="block">
              <span className="mb-1.5 block text-[12px] font-medium text-devr-elements-textSecondary">
                General access
              </span>
              <select
                value={state.teamAccess}
                onChange={(event) => update({ teamAccess: event.target.value as Sharing['teamAccess'] })}
                className="h-9 w-full rounded-[10px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 px-2.5 text-[13.5px] text-devr-elements-textPrimary"
              >
                {(Object.keys(TEAM_ACCESS_LABEL) as Sharing['teamAccess'][]).map((key) => (
                  <option key={key} value={key}>
                    {TEAM_ACCESS_LABEL[key]}
                  </option>
                ))}
              </select>
            </label>

            <div>
              <span className="mb-1.5 block text-[12px] font-medium text-devr-elements-textSecondary">People</span>
              <ul className="divide-y divide-devr-elements-borderColor rounded-[12px] border border-devr-elements-borderColor">
                {state.owner ? (
                  <li className="flex items-center justify-between px-3 py-2 text-[13px]">
                    <span className="text-devr-elements-textPrimary">{state.owner.name}</span>
                    <span className="text-[12px] text-devr-elements-textTertiary">Owner</span>
                  </li>
                ) : null}
                {state.members.map((member) => (
                  <li key={member.userId} className="flex items-center justify-between gap-2 px-3 py-2 text-[13px]">
                    <span className="block min-w-0">
                      <span className="block truncate text-devr-elements-textPrimary">{member.name}</span>
                      <span className="block truncate text-[11.5px] text-devr-elements-textTertiary">
                        {member.email}
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-1.5">
                      <select
                        value={member.role}
                        onChange={({ target }) => {
                          const role = target.value as 'editor' | 'viewer';

                          const members = state.members.map((item) =>
                            item.userId === member.userId ? { ...item, role } : item,
                          );
                          update({ members });
                        }}
                        className="h-8 rounded-[8px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 px-2 text-[12.5px]"
                      >
                        <option value="editor">Can edit</option>
                        <option value="viewer">Can view</option>
                      </select>
                      <button
                        type="button"
                        aria-label={`Remove ${member.name}`}
                        onClick={() =>
                          update({ members: state.members.filter((item) => item.userId !== member.userId) })
                        }
                        className="bg-transparent p-1 text-devr-elements-textTertiary hover:text-red-600"
                      >
                        <span aria-hidden="true" className="i-ph:x" />
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
              {candidates.length > 0 ? (
                <div className="mt-2 flex gap-2">
                  <select
                    value={adding}
                    onChange={(event) => setAdding(event.target.value)}
                    className="h-9 flex-1 rounded-[10px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 px-2.5 text-[13px]"
                  >
                    <option value="">Add a teammate…</option>
                    {candidates.map((teammate) => (
                      <option key={teammate.id} value={teammate.id}>
                        {teammate.name} ({teammate.email})
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={!adding}
                    onClick={() => {
                      const teammate = candidates.find((item) => item.id === adding);

                      if (teammate) {
                        update({
                          members: [
                            ...state.members,
                            { userId: teammate.id, name: teammate.name, email: teammate.email, role: 'editor' },
                          ],
                        });
                        setAdding('');
                      }
                    }}
                    className="h-9 rounded-[10px] border border-devr-elements-borderColor bg-transparent px-3 text-[13px] disabled:opacity-50"
                  >
                    Add
                  </button>
                </div>
              ) : null}
              {state.canInviteToTeam ? (
                <p className="mt-2 text-[12px] text-devr-elements-textTertiary">
                  Someone new? Invite them to the team first from{' '}
                  <a href="/team" className="text-accent-600 underline">
                    Team
                  </a>
                  .
                </p>
              ) : null}
            </div>

            <div className="flex items-center justify-end gap-3">
              {saved ? <span className="text-[12.5px] text-green-600">Saved</span> : null}
              <button
                type="button"
                disabled={isSaving}
                onClick={save}
                className="h-9 rounded-[10px] bg-accent-500 px-4 text-[13px] font-medium text-onaccent hover:bg-accent-600 disabled:opacity-60"
              >
                {isSaving ? 'Saving…' : 'Save'}
              </button>
            </div>
          </div>
        )}
      </Modal.Dialog>
    </Modal.DialogRoot>
  );
}
