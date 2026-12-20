import JSZip from 'jszip';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, redirect, useLoaderData, useNavigate, useSearchParams } from 'react-router';
import type { LoaderFunctionArgs, MetaFunction } from 'react-router';
import { toast } from 'react-toastify';
import { ClientOnly } from 'remix-utils/client-only';
import { ConnectorsManager } from '~/components/connectors/ConnectorsManager';
import { DesignPreview, DesignSwatch } from '~/components/hub/DesignPreview';
import { FeaturedPacks } from '~/components/hub/FeaturedPacks';
import { ImportSkillsDialog, type ImportSource } from '~/components/hub/ImportSkillsDialog';
import { soloHubBackend, teamHubBackend, type HubBackend } from '~/components/hub/hub-backend';
import { StudioEmptyState, studioPrimaryAction, studioSecondaryAction } from '~/components/team/StudioEmptyState';
import { inputClass, primaryButtonClass, secondaryButtonClass } from '~/components/team/TeamShell';
import { ActionMenu, ActionMenuDivider, ActionMenuEntry } from '~/components/ui/ActionMenu';
import { confirmAction } from '~/components/ui/ConfirmHost';
import { getTeamEnv, isTeamModeConfigured } from '~/lib/.server/team/sql';
import { pageTitle } from '~/lib/brand';
import {
  COLOR_LABELS,
  DEFAULT_TOKENS,
  FONT_CHOICES,
  renderDesignSystemPrompt,
  renderSkillsPrompt,
  type DesignTokens,
  type LibraryItem,
  type LibraryKind,
} from '~/lib/team/library';
import { isAdminRole } from '~/lib/team/roles';
import { skillSlug, skillToMarkdown } from '~/lib/team/skill-import';
import { classNames as cx } from '~/utils/classNames';
import { userMessage } from '~/utils/userMessage';

export const meta: MetaFunction = () => [{ title: pageTitle('Hub') }];

/*
 * The Hub: everything the AI builder can use, in three tabs (?tab=skills,
 * designs or connectors). Skills and design systems are kept in the team
 * library tables in team mode, and in this browser in solo mode (with the
 * built-in ones from the server; see hub-backend.ts). Connectors work in both.
 */

export const HUB_TABS = ['skills', 'designs', 'connectors'] as const;

export type HubTab = (typeof HUB_TABS)[number];

export function hubTab(value: string | null): HubTab {
  return HUB_TABS.includes(value as HubTab) ? (value as HubTab) : 'skills';
}

export async function loader({ request, context }: LoaderFunctionArgs) {
  const teamMode = isTeamModeConfigured(getTeamEnv(context));
  const user = context.teamUser;

  if (teamMode && !user) {
    const { pathname, search } = new URL(request.url);
    return redirect(`/login?next=${encodeURIComponent(`${pathname}${search}`)}`);
  }

  return { teamMode, isAdmin: Boolean(user && isAdminRole(user.role)) };
}

/* The editor's working copy: the stored item's fields, plus whether it may be changed. */
interface Draft extends Pick<
  LibraryItem,
  'kind' | 'name' | 'description' | 'icon' | 'instructions' | 'tags' | 'tokens' | 'visibility'
> {
  id?: string;
  readOnly?: boolean;
}

const SKILL_ICONS = [
  'i-ph:lightning',
  'i-ph:shield-check',
  'i-ph:person-simple-circle',
  'i-ph:translate',
  'i-ph:chart-bar',
  'i-ph:textbox',
  'i-ph:check-square-offset',
  'i-ph:megaphone',
  'i-ph:device-mobile',
  'i-ph:database',
  'i-ph:plugs-connected',
  'i-ph:wallet',
  'i-ph:envelope',
  'i-ph:map-pin',
  'i-ph:robot',
  'i-ph:books',
];

function blankDraft(kind: LibraryKind): Draft {
  return {
    kind,
    name: '',
    description: '',
    icon: kind === 'skill' ? 'i-ph:lightning' : '',
    instructions: '',
    tags: [],
    tokens: kind === 'design' ? structuredClone(DEFAULT_TOKENS) : null,
    visibility: 'team',
  };
}

function Segmented<T extends string>({
  value,
  options,
  onChange,
  disabled,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
  disabled?: boolean;
}) {
  return (
    <div className="inline-flex rounded-[10px] bg-devr-elements-background-depth-2 p-0.5">
      {options.map(({ value: choice, label }) => (
        <button
          key={choice}
          type="button"
          disabled={disabled}
          onClick={() => onChange(choice)}
          className={cx(
            'h-7 rounded-[8px] px-3 text-[12.5px] transition-colors',
            value === choice
              ? 'bg-devr-elements-background-depth-1 font-medium text-devr-elements-textPrimary shadow-sm'
              : 'bg-transparent text-devr-elements-textSecondary hover:text-devr-elements-textPrimary',
          )}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

/* Comma-separated tags as typed, trimmed, blanks dropped, at most eight. */
function splitTags(typed: string): string[] {
  const tags: string[] = [];

  for (const piece of typed.split(',')) {
    const tag = piece.trim();

    if (tag && tags.length < 8) {
      tags.push(tag);
    }
  }

  return tags;
}

/** Asks the server for a first draft from a one-line description; throws with a message to show. */
async function requestAiDraft(kind: LibraryKind, prompt: string, ai: { model: string; provider: string }) {
  const payload = { kind, prompt, model: ai.model, provider: { name: ai.provider } };

  const response = await fetch('/api/hub/generate', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });

  const answer = (await response.json()) as { draft?: Partial<Draft>; error?: string };

  if (!response.ok || !answer.draft) {
    throw new Error(answer.error || 'The AI draft failed.');
  }

  return answer.draft;
}

function Label({ children }: { children: React.ReactNode }) {
  return <span className="mb-1.5 block text-[12px] font-medium text-devr-elements-textSecondary">{children}</span>;
}

function Editor({
  initial,
  onClose,
  onSaved,
  aiModel,
  backend,
}: {
  initial: Draft;
  onSaved: (item: LibraryItem) => void;
  onClose(): void;
  aiModel: { model: string; provider: string } | null;
  backend: HubBackend;
}) {
  const [draft, setDraft] = useState<Draft>(initial);
  const [problem, setProblem] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [aiPrompt, setAiPrompt] = useState('');
  const [generating, setGenerating] = useState(false);
  const [showPrompt, setShowPrompt] = useState(false);
  const readOnly = Boolean(draft.readOnly);
  const tokens = draft.tokens ?? DEFAULT_TOKENS;

  const setTokens = (patch: Partial<DesignTokens>) =>
    setDraft((value) => ({ ...value, tokens: { ...tokens, ...patch } }));

  const setColor = (key: keyof DesignTokens['colors'], color: string) =>
    setTokens({ colors: { ...tokens.colors, [key]: color } });

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);

    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const generate = async () => {
    if (!aiModel || aiPrompt.trim().length < 3) {
      return;
    }

    setGenerating(true);
    setProblem(null);

    try {
      const suggested = await requestAiDraft(draft.kind, aiPrompt, aiModel);

      setDraft((value) => ({
        ...value,
        name: suggested.name || value.name,
        description: suggested.description || value.description,
        tags: suggested.tags?.length ? suggested.tags : value.tags,
        instructions: suggested.instructions || value.instructions,
        tokens: value.kind === 'design' ? (suggested.tokens ?? value.tokens) : null,
      }));
    } catch (cause) {
      setProblem(userMessage(cause, 'The AI draft failed.'));
    } finally {
      setGenerating(false);
    }
  };

  const save = async () => {
    setIsSaving(true);
    setProblem(null);

    try {
      const item = {
        kind: draft.kind,
        name: draft.name,
        description: draft.description,
        icon: draft.icon,
        instructions: draft.instructions,
        tags: draft.tags,
        tokens: draft.kind === 'design' ? tokens : null,
        visibility: draft.visibility,
      };
      onSaved(await backend.save(draft.id, item));
    } catch (cause) {
      setProblem(userMessage(cause, 'Could not save.'));
    } finally {
      setIsSaving(false);
    }
  };

  const promptText =
    draft.kind === 'design'
      ? renderDesignSystemPrompt({ ...draft, tokens })
      : renderSkillsPrompt([{ name: draft.name || 'Untitled', instructions: draft.instructions }]);

  return (
    <div
      className="fixed inset-0 z-max flex items-stretch justify-end bg-black/30 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={draft.id ? `Edit ${draft.name}` : draft.kind === 'design' ? 'New design system' : 'New skill'}
        onClick={(event) => event.stopPropagation()}
        className="flex h-full w-full max-w-[1100px] flex-col bg-devr-elements-background-depth-1 shadow-2xl md:m-3 md:h-[calc(100%-24px)] md:rounded-[24px]"
      >
        <header className="flex items-center gap-3 border-b border-devr-elements-borderColor px-6 py-4">
          <span className="flex h-9 w-9 items-center justify-center rounded-[10px] bg-accent-500/10 text-accent-600">
            <span className={draft.kind === 'design' ? 'i-ph:palette' : draft.icon || 'i-ph:lightning'} />
          </span>
          <div className="flex-1 min-w-0">
            <h2 className="truncate text-[17px] font-semibold tracking-[-0.01em] text-devr-elements-textPrimary">
              {readOnly
                ? draft.name
                : draft.id
                  ? `Edit ${draft.name}`
                  : draft.kind === 'design'
                    ? 'New design system'
                    : 'New skill'}
            </h2>
            {readOnly ? (
              <p className="text-[12px] text-devr-elements-textTertiary">
                Built-in or someone else's. Duplicate it to make your own version.
              </p>
            ) : null}
          </div>
          {!readOnly ? (
            <button
              type="button"
              disabled={isSaving}
              onClick={() => void save()}
              className={cx(primaryButtonClass, 'h-9 text-[13.5px]')}
            >
              {isSaving ? 'Saving…' : 'Save'}
            </button>
          ) : null}
          <button type="button" aria-label="Close" onClick={onClose} className={cx(secondaryButtonClass, 'w-9 px-0')}>
            <span aria-hidden="true" className="i-ph:x" />
          </button>
        </header>

        <div className="grid min-h-0 flex-1 grid-cols-1 overflow-y-auto md:grid-cols-[1fr_420px] md:overflow-hidden">
          <div className="space-y-5 p-6 md:overflow-y-auto">
            {!readOnly && aiModel ? (
              <div className="rounded-[16px] border border-accent-500/25 bg-accent-500/5 p-3">
                <Label>
                  <span className="inline-flex items-center gap-1.5 text-accent-700 dark:text-accent-300">
                    <span className="i-ph:sparkle" /> Generate with AI
                  </span>
                </Label>
                <div className="flex gap-2 items-stretch">
                  <input
                    value={aiPrompt}
                    onChange={(event) => setAiPrompt(event.target.value)}
                    onKeyDown={(event) => event.key === 'Enter' && void generate()}
                    placeholder={
                      draft.kind === 'design'
                        ? 'e.g. Premium dark dashboard for fuel stations, green brand, very clean'
                        : 'e.g. How we build approval workflows with roles and audit history'
                    }
                    className={cx(inputClass, 'h-10 text-[14px]')}
                  />
                  <button
                    type="button"
                    disabled={generating || aiPrompt.trim().length < 3}
                    onClick={() => void generate()}
                    className={cx(primaryButtonClass, 'h-10 shrink-0 px-4 text-[13.5px]')}
                  >
                    {generating ? <span className="i-svg-spinners:90-ring-with-bg" /> : 'Generate'}
                  </button>
                </div>
              </div>
            ) : null}

            {problem ? (
              <p className="rounded-[12px] bg-red-500/10 px-3 py-2 text-[13px] text-red-700 dark:text-red-300">
                {problem}
              </p>
            ) : null}

            <fieldset disabled={readOnly} className="space-y-5">
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="block">
                  <Label>Name</Label>
                  <input
                    value={draft.name}
                    maxLength={60}
                    onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                    className={cx(inputClass, 'h-10 text-[14px]')}
                  />
                </label>
                <label className="block">
                  <Label>Tags (comma separated)</Label>
                  <input
                    value={draft.tags.join(', ')}
                    onChange={({ target }) => setDraft({ ...draft, tags: splitTags(target.value) })}
                    className={cx(inputClass, 'h-10 text-[14px]')}
                  />
                </label>
              </div>
              <label className="block">
                <Label>Description</Label>
                <input
                  maxLength={240}
                  value={draft.description}
                  onChange={({ target }) => setDraft({ ...draft, description: target.value })}
                  className={cx(inputClass, 'h-10 text-[14px]')}
                />
              </label>

              <div className="flex flex-wrap items-center gap-6">
                {backend.solo ? null : (
                  <div>
                    <Label>Who can use it</Label>
                    <Segmented
                      value={draft.visibility}
                      disabled={readOnly}
                      options={[
                        { value: 'team', label: 'Whole team' },
                        { value: 'private', label: 'Only me' },
                      ]}
                      onChange={(visibility) => setDraft({ ...draft, visibility })}
                    />
                  </div>
                )}
                {draft.kind === 'skill' ? (
                  <div>
                    <Label>Icon</Label>
                    <div className="flex flex-wrap gap-1">
                      {SKILL_ICONS.map((icon) => (
                        <button
                          key={icon}
                          type="button"
                          aria-label={icon.replace('i-ph:', '')}
                          onClick={() => setDraft({ ...draft, icon })}
                          className={cx(
                            'flex h-8 w-8 items-center justify-center rounded-[8px]',
                            draft.icon === icon
                              ? 'bg-accent-500 text-onaccent'
                              : 'bg-devr-elements-background-depth-2 text-devr-elements-textSecondary',
                          )}
                        >
                          <span className={`${icon}`} />
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>

              {draft.kind === 'design' ? (
                <>
                  <div>
                    <Label>Colors</Label>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                      {(Object.keys(COLOR_LABELS) as (keyof DesignTokens['colors'])[]).map((key) => (
                        <label
                          key={key}
                          className="flex items-center gap-2 rounded-[12px] border border-devr-elements-borderColor px-2 py-1.5"
                        >
                          <input
                            type="color"
                            value={tokens.colors[key]}
                            onChange={(event) => setColor(key, event.target.value.toUpperCase())}
                            className="h-7 w-7 shrink-0 cursor-pointer rounded-[8px] border-0 bg-transparent p-0"
                          />
                          <span className="block min-w-0">
                            <span className="block truncate text-[12px] text-devr-elements-textSecondary">
                              {COLOR_LABELS[key]}
                            </span>
                            <input
                              value={tokens.colors[key]}
                              maxLength={7}
                              onChange={(event) => setColor(key, event.target.value)}
                              className="w-full bg-transparent font-mono text-[12px] text-devr-elements-textPrimary outline-none"
                            />
                          </span>
                        </label>
                      ))}
                    </div>
                  </div>

                  <div className="grid gap-4 sm:grid-cols-2">
                    {(['heading', 'body'] as const).map((role) => (
                      <label key={role} className="block">
                        <Label>{role === 'heading' ? 'Heading font' : 'Body font'}</Label>
                        <select
                          value={tokens.fonts[role]}
                          onChange={(event) => setTokens({ fonts: { ...tokens.fonts, [role]: event.target.value } })}
                          className={cx(inputClass, 'h-10 text-[14px]')}
                        >
                          {FONT_CHOICES.map((font) => (
                            <option key={font}>{font}</option>
                          ))}
                        </select>
                      </label>
                    ))}
                  </div>

                  <div className="flex flex-wrap items-end gap-6">
                    <label className="block w-48">
                      <Label>Corner radius · {tokens.radius}px</Label>
                      <input
                        type="range"
                        min={0}
                        max={32}
                        value={tokens.radius}
                        onChange={(event) => setTokens({ radius: Number(event.target.value) })}
                        className="w-full accent-[var(--studio-accent)]"
                      />
                    </label>
                    <div>
                      <Label>Mode</Label>
                      <Segmented
                        value={tokens.mode}
                        disabled={readOnly}
                        options={[
                          { value: 'light', label: 'Light' },
                          { value: 'dark', label: 'Dark' },
                          { value: 'both', label: 'Both' },
                        ]}
                        onChange={(mode) => setTokens({ mode })}
                      />
                    </div>
                    <div>
                      <Label>Density</Label>
                      <Segmented
                        value={tokens.density}
                        disabled={readOnly}
                        options={[
                          { value: 'compact', label: 'Compact' },
                          { value: 'comfortable', label: 'Comfortable' },
                          { value: 'spacious', label: 'Spacious' },
                        ]}
                        onChange={(density) => setTokens({ density })}
                      />
                    </div>
                    <div>
                      <Label>Shadows</Label>
                      <Segmented
                        value={tokens.shadow}
                        disabled={readOnly}
                        options={[
                          { value: 'none', label: 'None' },
                          { value: 'soft', label: 'Soft' },
                          { value: 'strong', label: 'Bold' },
                        ]}
                        onChange={(shadow) => setTokens({ shadow })}
                      />
                    </div>
                  </div>
                </>
              ) : null}

              <label className="block">
                <Label>
                  {draft.kind === 'design'
                    ? 'Guidelines (layout, components, motion, do and don’t)'
                    : 'Instructions the AI follows'}
                </Label>
                <textarea
                  value={draft.instructions}
                  onChange={(event) => setDraft({ ...draft, instructions: event.target.value })}
                  rows={draft.kind === 'design' ? 8 : 16}
                  maxLength={20000}
                  placeholder="- One rule per line, written as an instruction"
                  className="w-full rounded-[12px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 px-3.5 py-3 font-mono text-[13px] leading-relaxed text-devr-elements-textPrimary outline-none focus:border-accent-500 focus:shadow-[var(--studio-focus-ring)]"
                />
              </label>
            </fieldset>
          </div>

          <aside className="border-t border-devr-elements-borderColor bg-devr-elements-background-depth-2 p-6 md:overflow-y-auto md:border-l md:border-t-0">
            {draft.kind === 'design' ? (
              <>
                <Label>Live preview</Label>
                <div className="h-[260px] overflow-hidden rounded-[16px] border border-devr-elements-borderColor shadow-sm">
                  <DesignPreview tokens={tokens} name={draft.name || 'Orders'} />
                </div>
              </>
            ) : null}
            <button
              type="button"
              onClick={() => setShowPrompt((value) => !value)}
              className="mt-4 inline-flex items-center gap-1 bg-transparent text-[12.5px] text-devr-elements-textSecondary hover:text-devr-elements-textPrimary"
            >
              <span className={showPrompt || draft.kind === 'skill' ? 'i-ph:caret-down' : 'i-ph:caret-right'} />
              What the AI receives
            </button>
            {showPrompt || draft.kind === 'skill' ? (
              <pre className="mt-2 max-h-[520px] overflow-auto whitespace-pre-wrap rounded-[12px] bg-devr-elements-background-depth-1 p-3 text-[11.5px] leading-relaxed text-devr-elements-textSecondary">
                {promptText}
              </pre>
            ) : null}
          </aside>
        </div>
      </div>
    </div>
  );
}

/* Saves a blob through a throwaway anchor; the object URL is freed once the download has started. */
function downloadBlob(name: string, blob: Blob) {
  const objectUrl = URL.createObjectURL(blob);
  const anchor = Object.assign(document.createElement('a'), { href: objectUrl, download: name });
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

async function downloadSkill(backend: HubBackend, summary: LibraryItem) {
  const item = await backend.get(summary);
  downloadBlob(`${skillSlug(item.name)}.md`, new Blob([skillToMarkdown(item)], { type: 'text/markdown' }));
}

/** Every skill as <name>/SKILL.md in one ZIP: the same layout Import reads. */
async function exportAllSkills(backend: HubBackend) {
  const skills = await backend.exportSkills();

  const archive = new JSZip();
  const used = new Set<string>();

  for (const skill of skills) {
    let folder = skillSlug(skill.name);

    for (let suffix = 2; used.has(folder); suffix++) {
      folder = `${skillSlug(skill.name)}-${suffix}`;
    }

    used.add(folder);
    archive.file(`skills/${folder}/SKILL.md`, skillToMarkdown(skill));
  }

  downloadBlob('devr-skills.zip', await archive.generateAsync({ type: 'blob' }));

  return skills.length;
}

const PAGE = 60;

function ItemCard({
  item,
  index = 0,
  isAdmin,
  backend,
  onOpen,
  onChanged,
}: {
  item: LibraryItem;
  index?: number;
  isAdmin: boolean;
  backend: HubBackend;
  onOpen: () => void;
  onChanged: (message: string, failed?: boolean) => void;
}) {
  const [busy, setBusy] = useState(false);

  const act = async (run: () => Promise<unknown>, message: string) => {
    setBusy(true);

    try {
      await run();
      onChanged(message);
    } catch (cause) {
      onChanged(userMessage(cause, 'That did not work. Try again.'), true);
    } finally {
      setBusy(false);
    }
  };

  const askThenDelete = async () => {
    const agreed = await confirmAction({
      title: `Delete "${item.name}"?`,
      description: 'Projects using it go back to the defaults.',
      destructive: true,
    });

    if (agreed) {
      await act(() => backend.remove(item), `Deleted ${item.name}`);
    }
  };

  return (
    <div
      style={{ ['--sy-i' as string]: index }}
      className="sy-enter group flex flex-col overflow-hidden rounded-[18px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 transition-shadow hover:shadow-[var(--studio-shadow-md)]"
    >
      <button type="button" onClick={onOpen} className="block bg-transparent p-0 text-left">
        {item.kind === 'design' && item.tokens ? (
          <div className="h-[150px] border-b border-devr-elements-borderColor">
            <DesignPreview tokens={item.tokens} name={item.name} compact />
          </div>
        ) : null}
        <div className="flex items-start gap-3 p-4 pb-2">
          {item.kind === 'skill' ? (
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] bg-accent-500/10 text-[20px] text-accent-600 dark:text-accent-400">
              <span className={item.icon || 'i-ph:lightning'} />
            </span>
          ) : null}
          <div className="min-w-0 flex-1">
            <div className="flex gap-2 items-center">
              <h3 className="truncate text-[15px] font-semibold tracking-[-0.01em] text-devr-elements-textPrimary">
                {item.name}
              </h3>
              {item.kind === 'design' ? <DesignSwatch tokens={item.tokens} size={10} /> : null}
            </div>
            <p className="mt-0.5 line-clamp-2 text-[12.5px] leading-snug text-devr-elements-textSecondary">
              {item.description || 'No description'}
            </p>
          </div>
        </div>
      </button>
      <div className="mt-auto flex flex-wrap items-center gap-1.5 px-4 pb-3 pt-1">
        {item.isDefault ? (
          <span className="rounded-full bg-accent-500/12 px-2 py-0.5 text-[10.5px] font-semibold text-accent-700 dark:text-accent-300">
            Recommended
          </span>
        ) : null}
        {item.builtIn ? (
          <span className="rounded-full bg-devr-elements-background-depth-2 px-2 py-0.5 text-[10.5px] text-devr-elements-textTertiary">
            Built-in
          </span>
        ) : item.createdBy ? (
          <span className="rounded-full bg-devr-elements-background-depth-2 px-2 py-0.5 text-[10.5px] text-devr-elements-textTertiary">
            by {item.createdBy}
          </span>
        ) : null}
        {item.visibility === 'private' ? (
          <span className="rounded-full bg-amber-500/12 px-2 py-0.5 text-[10.5px] text-amber-700 dark:text-amber-300">
            Only me
          </span>
        ) : null}
        <span className="ml-auto flex items-center gap-1">
          <a
            href={`/?${item.kind === 'design' ? 'design' : 'skill'}=${item.id}`}
            title="Start a new project with this"
            className="inline-flex h-8 items-center gap-1.5 rounded-full border border-devr-elements-borderColor bg-devr-elements-background-depth-1 px-3 text-[12.5px] font-medium text-devr-elements-textPrimary no-underline transition-colors hover:bg-devr-elements-background-depth-3"
          >
            <span aria-hidden="true" className="i-ph:play-fill text-[12px]" />
            Use
          </a>
          <ActionMenu label={`More for ${item.name}`}>
            {backend.solo ? null : (
              <ActionMenuEntry
                icon="i-ph:sparkle"
                label="Refine with AI"
                href={`/hub/studio?kind=${item.kind}&id=${item.id}`}
              />
            )}
            {item.kind === 'skill' ? (
              <ActionMenuEntry
                icon="i-ph:download-simple"
                label="Download SKILL.md"
                onSelect={() =>
                  void downloadSkill(backend, item).catch((cause: unknown) =>
                    onChanged(userMessage(cause, 'The download did not work. Try again.'), true),
                  )
                }
              />
            ) : null}
            <ActionMenuEntry
              icon="i-ph:copy"
              label="Duplicate"
              disabled={busy}
              onSelect={() => void act(() => backend.duplicate(item), `Duplicated ${item.name}`)}
            />
            {isAdmin && !backend.solo && item.kind === 'design' && !item.isDefault && item.visibility === 'team' ? (
              <ActionMenuEntry
                icon="i-ph:star"
                label="Mark as recommended"
                disabled={busy}
                onSelect={() => void act(() => backend.setDefault(item), `${item.name} is now recommended`)}
              />
            ) : null}
            {item.canEdit && !item.isDefault ? (
              <>
                <ActionMenuDivider />
                <ActionMenuEntry
                  icon="i-ph:trash"
                  label="Delete"
                  danger
                  disabled={busy}
                  onSelect={() => void askThenDelete()}
                />
              </>
            ) : null}
          </ActionMenu>
        </span>
      </div>
    </div>
  );
}

const TAB_INFO: Record<HubTab, { label: string; icon: string; what: string }> = {
  skills: {
    label: 'Skills',
    icon: 'i-ph:lightning',
    what: 'A skill is a set of written rules the AI follows while it builds, such as how your team names things or reviews code.',
  },
  designs: {
    label: 'Design systems',
    icon: 'i-ph:palette',
    what: 'A design system sets the colours, type and feel of every app built with it.',
  },
  connectors: {
    label: 'Connectors',
    icon: 'i-ph:plugs-connected',
    what: 'A connector is a service the AI can use while it builds, such as GitHub or any remote MCP server.',
  },
};

const actionClass =
  'inline-flex h-10 items-center gap-1.5 rounded-[12px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 px-3.5 text-[13.5px] font-medium text-devr-elements-textPrimary hover:bg-devr-elements-background-depth-2';

function HubTabs({
  tab,
  counts,
  onChange,
}: {
  tab: HubTab;
  counts: Partial<Record<HubTab, number>>;
  onChange: (tab: HubTab) => void;
}) {
  return (
    <div role="tablist" aria-label="Hub" className="inline-flex rounded-[12px] bg-devr-elements-background-depth-3 p-1">
      {HUB_TABS.map((id) => (
        <button
          key={id}
          type="button"
          role="tab"
          id={`hub-tab-${id}`}
          aria-selected={tab === id}
          aria-controls="hub-panel"
          onClick={() => onChange(id)}
          className={cx(
            'inline-flex h-8 items-center gap-1.5 rounded-[9px] px-3 text-[13px] transition-colors',
            tab === id
              ? 'bg-devr-elements-background-depth-1 font-medium text-devr-elements-textPrimary shadow-sm'
              : 'bg-transparent text-devr-elements-textSecondary hover:text-devr-elements-textPrimary',
          )}
        >
          <span aria-hidden="true" className={TAB_INFO[id].icon} />
          {TAB_INFO[id].label}
          {counts[id] !== undefined ? (
            <span className="text-[11.5px] text-devr-elements-textTertiary">{counts[id]}</span>
          ) : null}
        </button>
      ))}
    </div>
  );
}

export default function HubPage() {
  const { teamMode, isAdmin } = useLoaderData<typeof loader>();
  const backend = teamMode ? teamHubBackend : soloHubBackend;
  const [params, setParams] = useSearchParams();
  const tab = hubTab(params.get('tab'));
  const kind: LibraryKind | null = tab === 'skills' ? 'skill' : tab === 'designs' ? 'design' : null;
  const [items, setItems] = useState<LibraryItem[] | null>(null);
  const [filterText, setFilterText] = useState('');
  const [editing, setEditing] = useState<Draft | null>(null);
  const [aiModel, setAiModel] = useState<{ model: string; provider: string } | null>(null);

  const [importing, setImporting] = useState<{ startOn?: ImportSource; pack?: string } | null>(
    params.get('import') === 'skills' ? {} : null,
  );

  const [shown, setShown] = useState(PAGE);

  const setTab = useCallback(
    (next: HubTab) => {
      setParams(
        (current) => {
          const updated = new URLSearchParams(current);
          updated.set('tab', next);
          updated.delete('import');
          updated.delete('item');

          return updated;
        },
        { preventScrollReset: true },
      );
      setFilterText('');
    },
    [setParams],
  );

  useEffect(() => setShown(PAGE), [tab, filterText]);

  const refreshItems = useCallback(async () => {
    const listed = await backend.list().catch(() => null);

    if (listed === null) {
      toast.error('Your skills and design systems could not be loaded. Reload the page to try again.');
    }

    setItems(listed ?? []);
  }, [backend]);

  useEffect(() => {
    void refreshItems();

    if (!teamMode) {
      return;
    }

    // Team mode can draft with AI using the admin's default model, when one is set.
    const readTeamDefault = async () => {
      const reply = await fetch('/api/team-config');

      const { defaultModel, defaultProvider } = (await reply.json()) as {
        defaultModel?: string;
        defaultProvider?: string;
      };

      if (defaultModel && defaultProvider) {
        setAiModel({ model: defaultModel, provider: defaultProvider });
      }
    };

    readTeamDefault().catch(() => {
      // Without a default the AI draft box stays hidden.
    });
  }, [refreshItems, teamMode]);

  // /hub?new=design (or skill) opens the quick form straight away.
  useEffect(() => {
    const next = params.get('new');

    if (next === 'design' || next === 'skill') {
      setEditing(blankDraft(next));
      setParams(
        (current) => {
          const updated = new URLSearchParams(current);
          updated.delete('new');
          updated.set('tab', next === 'design' ? 'designs' : 'skills');

          return updated;
        },
        { replace: true },
      );
    }
  }, []);

  const visible = useMemo(() => {
    const needle = filterText.trim().toLowerCase();

    return (items ?? []).filter(
      (item) =>
        item.kind === kind &&
        (!needle ||
          item.name.toLowerCase().includes(needle) ||
          item.description.toLowerCase().includes(needle) ||
          item.tags.some((tag) => tag.toLowerCase().includes(needle)) ||
          item.instructions.toLowerCase().includes(needle)),
    );
  }, [items, kind, filterText]);

  const counts: Partial<Record<HubTab, number>> = {
    skills: items?.filter((item) => item.kind === 'skill').length,
    designs: items?.filter((item) => item.kind === 'design').length,
  };

  /*
   * An opened skill or design is part of the address (?item=<id>), so the browser's Back closes
   * it and returns to the list instead of leaving the Hub, and a link can open one directly.
   */
  const navigate = useNavigate();
  const openedHere = useRef(false);

  const open = async (summary: LibraryItem, fromAddress = false) => {
    let item = summary;

    if (summary.size !== undefined) {
      try {
        item = await backend.get(summary);
      } catch (cause) {
        toast.error((cause as Error).message);
        return;
      }
    }

    setEditing({
      id: item.canEdit ? item.id : undefined,
      kind: item.kind,
      name: item.name,
      description: item.description,
      icon: item.icon,
      instructions: item.instructions,
      tags: item.tags,
      tokens: item.tokens ? structuredClone(item.tokens) : null,
      visibility: item.visibility,
      readOnly: !item.canEdit,
    });

    if (!fromAddress && params.get('item') !== item.id) {
      openedHere.current = true;
      setParams(
        (current) => {
          const updated = new URLSearchParams(current);
          updated.set('item', item.id);

          return updated;
        },
        { preventScrollReset: true },
      );
    }
  };

  const itemInAddress = params.get('item');

  // Back (or a link) changed ?item=: follow it.
  useEffect(() => {
    if (!itemInAddress) {
      openedHere.current = false;
      setEditing((current) => (current?.id || current?.readOnly ? null : current));

      return;
    }

    const wanted = items?.find((entry) => entry.id === itemInAddress);

    if (wanted && editing?.name !== wanted.name) {
      void open(wanted, true);
    }
  }, [itemInAddress, items]);

  const closeEditor = () => {
    setEditing(null);

    if (!params.get('item')) {
      return;
    }

    if (openedHere.current) {
      // Undo the step Open added, so Back from the list leaves the Hub as expected.
      openedHere.current = false;
      navigate(-1);
    } else {
      setParams(
        (current) => {
          const updated = new URLSearchParams(current);
          updated.delete('item');

          return updated;
        },
        { replace: true, preventScrollReset: true },
      );
    }
  };

  const info = TAB_INFO[tab];

  return (
    <div className="min-h-screen bg-devr-elements-background-depth-2">
      <main className="sy-page mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-10">
        {teamMode ? null : (
          <a
            href="/"
            className="mb-4 inline-flex items-center gap-1.5 text-[13px] font-medium text-devr-elements-textSecondary hover:text-devr-elements-textPrimary"
          >
            <span aria-hidden="true" className="i-ph:arrow-left" /> Back to Devr
          </a>
        )}
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-[34px] font-bold tracking-[-0.025em] text-devr-elements-textPrimary">Hub</h1>
            <p className="mt-1 max-w-xl text-[15px] text-devr-elements-textSecondary">
              Everything the AI can use when it builds: skills, design systems and connectors. Pick skills and a design
              system per project under the chat box, or type{' '}
              <kbd className="rounded bg-devr-elements-background-depth-3 px-1">@</kbd> to use one for a single message.
            </p>
          </div>
          {kind ? (
            <div className="flex flex-wrap items-center gap-2">
              {kind === 'skill' ? (
                <>
                  <button type="button" onClick={() => setImporting({ startOn: 'github' })} className={actionClass}>
                    <span className="i-ph:github-logo" /> Add a skill pack from GitHub
                  </button>
                  <button type="button" onClick={() => setImporting({})} className={actionClass}>
                    <span className="i-ph:download-simple" /> Import skills
                  </button>
                  {counts.skills ? (
                    <button
                      type="button"
                      title="Every skill as SKILL.md files in one ZIP"
                      onClick={() =>
                        void exportAllSkills(backend)
                          .then((count) => toast.success(`Exported ${count} skills`))
                          .catch(() => toast.error('Export failed. Try again.'))
                      }
                      className={actionClass}
                    >
                      <span className="i-ph:export" /> Export all
                    </button>
                  ) : null}
                </>
              ) : null}
              {/* No Studio without a team workspace: the form is the way to make one. */}
              {backend.solo ? (
                <button
                  type="button"
                  onClick={() => setEditing(blankDraft(kind))}
                  className={cx(primaryButtonClass, 'h-10 gap-1.5 text-[14px]')}
                >
                  <span className="i-ph:plus" />
                  {kind === 'design' ? 'New design system' : 'New skill'}
                </button>
              ) : (
                <>
                  <button type="button" onClick={() => setEditing(blankDraft(kind))} className={actionClass}>
                    <span className="i-ph:sliders-horizontal" /> Quick form
                  </button>
                  <a href={`/hub/studio?kind=${kind}`} className={cx(primaryButtonClass, 'h-10 gap-1.5 text-[14px]')}>
                    <span className="i-ph:sparkle" />
                    {kind === 'design' ? 'New design system' : 'New skill'}
                  </a>
                </>
              )}
            </div>
          ) : null}
        </div>

        <div className="mt-8 flex flex-wrap items-center justify-between gap-3">
          <HubTabs tab={tab} counts={counts} onChange={setTab} />
          {tab === 'connectors' || (items?.length ?? 0) > 0 ? (
            <div className="relative w-full max-w-xs">
              <span className="i-ph:magnifying-glass absolute left-3 top-1/2 -translate-y-1/2 text-devr-elements-textTertiary" />
              <input
                type="search"
                value={filterText}
                onChange={({ target }) => setFilterText(target.value)}
                placeholder={`Search ${info.label.toLowerCase()}`}
                aria-label={`Search ${info.label.toLowerCase()}`}
                className={cx(inputClass, 'h-9 pl-9 text-[13.5px]')}
              />
            </div>
          ) : null}
        </div>

        <div id="hub-panel" role="tabpanel" aria-labelledby={`hub-tab-${tab}`}>
          <p className="mt-4 text-[13px] text-devr-elements-textTertiary">
            {info.what}
            {backend.solo && kind ? ' Yours are saved in this browser; the built-in ones come with Devr.' : ''}
          </p>

          {tab === 'connectors' ? (
            <div className="mt-6 max-w-[760px]">
              <ClientOnly fallback={<div role="status" aria-label="Loading" className="sy-skeleton h-40" />}>
                {() => <ConnectorsManager query={filterText} />}
              </ClientOnly>
            </div>
          ) : (
            <>
              {tab === 'skills' ? (
                <FeaturedPacks items={items} onAdd={(pack) => setImporting({ pack })} disabled={importing !== null} />
              ) : null}

              {items === null ? (
                <div role="status" aria-label="Loading" className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {[0, 1, 2, 3, 4, 5].map((card) => (
                    <div
                      key={card}
                      className="overflow-hidden rounded-[18px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1"
                    >
                      <div className="sy-skeleton h-[150px] rounded-none" />
                      <div className="block p-4">
                        <div className="sy-skeleton h-4 w-1/2" />
                        <div className="sy-skeleton mt-2.5 h-3 w-5/6" />
                        <div className="sy-skeleton mt-1.5 h-3 w-2/3" />
                      </div>
                    </div>
                  ))}
                </div>
              ) : visible.length === 0 ? (
                filterText.trim() ? (
                  <StudioEmptyState
                    compact
                    icon="i-ph:magnifying-glass"
                    title={`Nothing matches “${filterText.trim()}”`}
                    actions={
                      <button type="button" onClick={() => setFilterText('')} className={studioSecondaryAction}>
                        Clear search
                      </button>
                    }
                  >
                    Try a different name or tag.
                  </StudioEmptyState>
                ) : (
                  <StudioEmptyState
                    icon={info.icon}
                    title={kind === 'design' ? 'No design systems yet' : 'No skills yet'}
                    actions={
                      <>
                        {backend.solo && kind ? (
                          <button
                            type="button"
                            onClick={() => setEditing(blankDraft(kind))}
                            className={studioPrimaryAction}
                          >
                            <span aria-hidden="true" className="i-ph:plus" />
                            {kind === 'design' ? 'Create a design system' : 'Create a skill'}
                          </button>
                        ) : (
                          <a href={`/hub/studio?kind=${kind}`} className={studioPrimaryAction}>
                            <span aria-hidden="true" className="i-ph:sparkle" />
                            {kind === 'design' ? 'Create a design system' : 'Create a skill'}
                          </a>
                        )}
                        {kind === 'skill' ? (
                          <button type="button" onClick={() => setImporting({})} className={studioSecondaryAction}>
                            Import skills
                          </button>
                        ) : null}
                      </>
                    }
                  >
                    {info.what}
                  </StudioEmptyState>
                )
              ) : (
                <>
                  {kind === 'skill' ? (
                    <h2 className="mt-8 text-[14px] font-semibold text-devr-elements-textPrimary">Your skills</h2>
                  ) : null}
                  <div className={cx('grid gap-4 sm:grid-cols-2 lg:grid-cols-3', kind === 'skill' ? 'mt-3' : 'mt-6')}>
                    {visible.slice(0, shown).map((item, index) => (
                      <ItemCard
                        key={item.id}
                        index={index}
                        item={item}
                        isAdmin={isAdmin}
                        backend={backend}
                        onOpen={() => void open(item)}
                        onChanged={(message, failed) => {
                          if (failed) {
                            toast.error(message);
                          } else {
                            toast.success(message);
                          }

                          void refreshItems();
                        }}
                      />
                    ))}
                  </div>
                </>
              )}

              {visible.length > shown ? (
                <div className="mt-6 flex justify-center">
                  <button
                    type="button"
                    onClick={() => setShown(shown + PAGE)}
                    className="rounded-[12px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 px-4 py-2 text-[13.5px] text-devr-elements-textPrimary hover:bg-devr-elements-background-depth-2"
                  >
                    Show more ({visible.length - shown} left)
                  </button>
                </div>
              ) : null}
            </>
          )}
        </div>

        {tab === 'designs' ? (
          <p className="mt-12 text-center text-[12.5px] text-devr-elements-textTertiary">
            Looking for Devr’s own interface guide?{' '}
            <Link to="/design" className="text-accent-600">
              Open the Devr style guide
            </Link>
          </p>
        ) : null}
      </main>

      {importing ? (
        <ImportSkillsDialog
          backend={backend}
          pack={importing.pack}
          startOn={importing.startOn}
          onClose={() => setImporting(null)}
          onImported={(message) => {
            setImporting(null);
            setTab('skills');
            toast.success(message);
            void refreshItems();
          }}
        />
      ) : null}

      {editing ? (
        <Editor
          key={editing.id ?? `new-${editing.kind}-${editing.name}`}
          initial={editing}
          aiModel={aiModel}
          backend={backend}
          onClose={closeEditor}
          onSaved={(item) => {
            closeEditor();
            toast.success(`Saved ${item.name}`);
            void refreshItems();
          }}
        />
      ) : null}
    </div>
  );
}
