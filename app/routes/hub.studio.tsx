import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { redirect, useLoaderData, useSearchParams } from 'react-router';
import type { LoaderFunctionArgs, MetaFunction } from 'react-router';
import { DesignShowcase } from '~/components/hub/DesignShowcase';
import { getTeamEnv, isTeamModeConfigured } from '~/lib/.server/team/sql';
import { pageTitle } from '~/lib/brand';
import { contrastRatio, type ColorFact } from '~/lib/team/design-extract';
import {
  COLOR_LABELS,
  DEFAULT_TOKENS,
  FONT_CHOICES,
  type DesignTokens,
  type LibraryItem,
  type LibraryKind,
} from '~/lib/team/library';
import { slimFiles, UPLOAD_BUDGET } from '~/lib/team/slim-upload';
import { classNames as cx } from '~/utils/classNames';
import { userMessage } from '~/utils/userMessage';

export const meta: MetaFunction = () => [{ title: pageTitle('Design System Studio') }];

export async function loader({ context, request }: LoaderFunctionArgs) {
  if (!isTeamModeConfigured(getTeamEnv(context))) {
    return redirect('/');
  }

  if (!context.teamUser) {
    const { pathname, search } = new URL(request.url);
    return redirect(`/login?next=${encodeURIComponent(`${pathname}${search}`)}`);
  }

  return { name: context.teamUser.name };
}

/* The item being shaped in the studio: the library fields the assistant fills in. */
type StudioDraft = Pick<LibraryItem, 'name' | 'description' | 'tags' | 'instructions' | 'tokens'>;

type Speaker = 'user' | 'assistant';

interface Turn {
  role: Speaker;
  content: string;
  files?: string[];
  error?: boolean;
}

interface Facts {
  colors: ColorFact[];
  fonts: string[];
  radii: number[];
}

const ACCEPT =
  '.zip,.pdf,.png,.jpg,.jpeg,.webp,.gif,.svg,.css,.scss,.sass,.less,.json,.js,.cjs,.mjs,.ts,.md,.mdx,.txt,.html,.yaml,.yml';

const STARTERS: Record<LibraryKind, string[]> = {
  design: [
    'Calm, trustworthy fintech for Saudi businesses, Arabic-first',
    'Bold and playful consumer app with big rounded shapes',
    'Dark, data-dense operations console for dispatchers',
    'Minimal, Apple-like product UI with lots of whitespace',
  ],
  skill: [
    'Our REST API conventions: naming, errors, pagination, auth',
    'Accessibility checklist every screen must pass',
    'How we build bilingual Arabic/English interfaces (RTL)',
    'Testing rules: what to unit test, what to e2e test',
  ],
};

function emptyDraft(kind: LibraryKind): StudioDraft {
  return {
    name: '',
    description: '',
    tags: [],
    instructions: '',
    tokens: kind === 'design' ? structuredClone(DEFAULT_TOKENS) : null,
  };
}

function formatBytes(bytes: number) {
  return bytes > 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

const ICON_BY_EXTENSION: Record<string, string> = {
  zip: 'i-ph:file-zip',
  pdf: 'i-ph:file-pdf',
  ...Object.fromEntries(['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg'].map((picture) => [picture, 'i-ph:file-image'])),
};

/* Attachment chip icon; anything unrecognised reads as source code. */
function fileIcon(name: string) {
  const dot = name.lastIndexOf('.');
  const extension = dot < 0 ? '' : name.slice(dot + 1).toLowerCase();

  return ICON_BY_EXTENSION[extension] ?? 'i-ph:file-code';
}

function ContrastBadge({ a, b }: { a: string; b: string }) {
  const ratio = contrastRatio(a, b);
  const pass = ratio >= 4.5;

  return (
    <span
      title={`Contrast ${ratio.toFixed(2)}:1 (AA needs 4.5:1)`}
      className={cx(
        'rounded-full px-1.5 py-0.5 text-[10px] font-semibold',
        pass ? 'bg-green-500/12 text-green-700 dark:text-green-400' : 'bg-red-500/12 text-red-600 dark:text-red-400',
      )}
    >
      {pass ? 'AA' : 'Low'} {ratio.toFixed(1)}
    </span>
  );
}

function Segmented<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { id: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <div className="flex gap-1 rounded-[10px] bg-devr-elements-background-depth-3 p-0.5">
      {options.map(({ id, label }) => (
        <button
          key={id}
          type="button"
          onClick={() => onChange(id)}
          className={cx(
            'h-7 flex-1 rounded-[8px] px-2 text-[12px] font-medium capitalize transition-colors',
            value === id
              ? 'bg-devr-elements-background-depth-1 text-devr-elements-textPrimary shadow-sm'
              : 'bg-transparent text-devr-elements-textSecondary hover:text-devr-elements-textPrimary',
          )}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

function TokenEditor({ tokens, onChange }: { tokens: DesignTokens; onChange: (tokens: DesignTokens) => void }) {
  const setColor = (key: keyof DesignTokens['colors'], value: string) =>
    onChange({ ...tokens, colors: { ...tokens.colors, [key]: value.toUpperCase() } });

  return (
    <div className="flex flex-col gap-6">
      <section>
        <h3 className="mb-3 text-[13px] font-semibold text-devr-elements-textPrimary">Colours</h3>
        <div className="grid gap-2 sm:grid-cols-2">
          {(Object.keys(COLOR_LABELS) as (keyof DesignTokens['colors'])[]).map((key) => (
            <label
              key={key}
              className="flex items-center gap-3 rounded-[12px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 px-3 py-2"
            >
              <span className="relative h-8 w-8 shrink-0 overflow-hidden rounded-[9px] ring-1 ring-black/10 dark:ring-white/15">
                <input
                  type="color"
                  value={tokens.colors[key]}
                  onChange={(event) => setColor(key, event.target.value)}
                  className="absolute -inset-2 h-12 w-12 cursor-pointer border-0 p-0"
                  aria-label={COLOR_LABELS[key]}
                />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[12.5px] font-medium text-devr-elements-textPrimary">
                  {COLOR_LABELS[key]}
                </span>
                <input
                  key={tokens.colors[key]}
                  defaultValue={tokens.colors[key]}
                  onChange={({ target }) => {
                    // Only a complete #RRGGBB value replaces the colour; partial typing is left alone.
                    if (/^#[0-9a-fA-F]{6}$/.test(target.value)) {
                      setColor(key, target.value);
                    }
                  }}
                  className="w-full bg-transparent font-mono text-[11.5px] text-devr-elements-textTertiary outline-none"
                  aria-label={`${COLOR_LABELS[key]} hex`}
                  maxLength={7}
                />
              </span>
              {key === 'primaryText' ? <ContrastBadge a={tokens.colors.primary} b={tokens.colors.primaryText} /> : null}
              {key === 'text' ? <ContrastBadge a={tokens.colors.background} b={tokens.colors.text} /> : null}
              {key === 'muted' ? <ContrastBadge a={tokens.colors.background} b={tokens.colors.muted} /> : null}
            </label>
          ))}
        </div>
      </section>

      <section className="grid gap-4 sm:grid-cols-2">
        {(['heading', 'body'] as const).map((role) => (
          <label key={role} className="block">
            <span className="mb-1.5 block text-[13px] font-semibold capitalize text-devr-elements-textPrimary">
              {role} font
            </span>
            <input
              list="studio-fonts"
              value={tokens.fonts[role]}
              onChange={({ target }) =>
                onChange({ ...tokens, fonts: { ...tokens.fonts, [role]: target.value.slice(0, 60) } })
              }
              className="h-10 w-full rounded-[10px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 px-3 text-[13.5px] text-devr-elements-textPrimary outline-none focus:border-accent-400"
            />
          </label>
        ))}
        <datalist id="studio-fonts">
          {FONT_CHOICES.map((font) => (
            <option key={font} value={font} />
          ))}
        </datalist>
      </section>

      <section className="grid gap-4 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1.5 flex justify-between text-[13px] font-semibold text-devr-elements-textPrimary">
            Corner radius <span className="font-normal text-devr-elements-textTertiary">{tokens.radius}px</span>
          </span>
          <input
            type="range"
            min={0}
            max={32}
            value={tokens.radius}
            onChange={(event) => onChange({ ...tokens, radius: Number(event.target.value) })}
            className="w-full accent-[#111111]"
          />
        </label>
        <div>
          <span className="mb-1.5 block text-[13px] font-semibold text-devr-elements-textPrimary">Mode</span>
          <Segmented
            value={tokens.mode}
            options={[
              { id: 'light', label: 'Light' },
              { id: 'dark', label: 'Dark' },
              { id: 'both', label: 'Both' },
            ]}
            onChange={(mode) => onChange({ ...tokens, mode })}
          />
        </div>
        <div>
          <span className="mb-1.5 block text-[13px] font-semibold text-devr-elements-textPrimary">Density</span>
          <Segmented
            value={tokens.density}
            options={[
              { id: 'compact', label: 'Compact' },
              { id: 'comfortable', label: 'Comfortable' },
              { id: 'spacious', label: 'Spacious' },
            ]}
            onChange={(density) => onChange({ ...tokens, density })}
          />
        </div>
        <div>
          <span className="mb-1.5 block text-[13px] font-semibold text-devr-elements-textPrimary">Shadows</span>
          <Segmented
            value={tokens.shadow}
            options={[
              { id: 'none', label: 'None' },
              { id: 'soft', label: 'Soft' },
              { id: 'strong', label: 'Strong' },
            ]}
            onChange={(shadow) => onChange({ ...tokens, shadow })}
          />
        </div>
      </section>
    </div>
  );
}

function FoundPanel({ facts, onUse }: { facts: Facts | null; onUse: (hex: string) => void }) {
  if (!facts || (!facts.colors.length && !facts.fonts.length)) {
    return (
      <p className="text-[13.5px] text-devr-elements-textSecondary">
        Upload brand files (a ZIP of your CSS or Tailwind config, token JSON, logos, a PDF brand book) and the exact
        colours, fonts and radii found in them appear here.
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <section>
        <h3 className="mb-3 text-[13px] font-semibold text-devr-elements-textPrimary">Colours found in your files</h3>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {facts.colors.map((color) => (
            <button
              key={color.hex}
              type="button"
              title="Copy to clipboard"
              onClick={() => onUse(color.hex)}
              className="overflow-hidden rounded-[12px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 text-left"
            >
              <span className="block h-12" style={{ background: color.hex }} />
              <span className="block px-2.5 py-1.5">
                <span className="block font-mono text-[11.5px] text-devr-elements-textPrimary">{color.hex}</span>
                <span className="block truncate text-[10.5px] text-devr-elements-textTertiary">
                  {color.names[0] ?? `used ${color.count}×`}
                </span>
              </span>
            </button>
          ))}
        </div>
      </section>
      {facts.fonts.length ? (
        <section>
          <h3 className="mb-2 text-[13px] font-semibold text-devr-elements-textPrimary">Fonts found</h3>
          <div className="flex gap-2 flex-wrap">
            {facts.fonts.map((font) => (
              <span
                key={font}
                className="rounded-full bg-devr-elements-background-depth-3 px-3 py-1 text-[12.5px] text-devr-elements-textPrimary"
              >
                {font}
              </span>
            ))}
          </div>
        </section>
      ) : null}
      {facts.radii.length ? (
        <section>
          <h3 className="mb-2 text-[13px] font-semibold text-devr-elements-textPrimary">Corner radii found</h3>
          <p className="text-[12.5px] text-devr-elements-textSecondary">
            {facts.radii.map((radius) => `${radius}px`).join(' · ')}
          </p>
        </section>
      ) : null}
    </div>
  );
}

export default function DesignStudioPage() {
  useLoaderData<typeof loader>();

  const [params] = useSearchParams();
  const kind: LibraryKind = params.get('kind') === 'skill' ? 'skill' : 'design';
  const editId = params.get('id');

  const [draft, setDraft] = useState<StudioDraft>(() => emptyDraft(kind));
  const [versions, setVersions] = useState<StudioDraft[]>([]);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [files, setFiles] = useState<File[]>([]);
  const [prompt, setPrompt] = useState('');
  const [busy, setBusy] = useState(false);
  const [facts, setFacts] = useState<Facts | null>(null);

  const [tab, setTab] = useState<'preview' | 'tokens' | 'guidelines' | 'found'>(
    kind === 'design' ? 'preview' : 'guidelines',
  );

  const [model, setModel] = useState<{ model: string; provider: string } | null>(null);
  const [itemId, setItemId] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [siteUrl, setSiteUrl] = useState('');
  const [previewMode, setPreviewMode] = useState<'light' | 'dark'>('light');
  const [colorSet, setColorSet] = useState<'light' | 'dark'>('light');
  const fileInput = useRef<HTMLInputElement>(null);
  const autoStart = useRef(false);
  const composer = useRef<HTMLTextAreaElement>(null);
  const siteField = useRef<HTMLInputElement>(null);
  const scroller = useRef<HTMLDivElement>(null);

  // The team's default model, when the admin set one; otherwise the server picks.
  useEffect(() => {
    const readTeamDefault = async () => {
      try {
        const reply = await fetch('/api/team-config');

        const { defaultModel, defaultProvider } = (await reply.json()) as {
          defaultModel?: string;
          defaultProvider?: string;
        };

        if (defaultModel && defaultProvider) {
          setModel({ model: defaultModel, provider: defaultProvider });
        }
      } catch {
        // No team config: keep the server default.
      }
    };

    void readTeamDefault();
  }, []);

  // ?id= opens an existing item for refinement.
  useEffect(() => {
    if (!editId) {
      return;
    }

    const openExisting = async () => {
      const reply = await fetch(`/api/hub?id=${encodeURIComponent(editId)}`);
      const { item } = (await reply.json()) as { item?: LibraryItem };

      if (!item) {
        return;
      }

      let startingTokens: DesignTokens | null = null;

      if (item.tokens) {
        startingTokens = structuredClone(item.tokens);
      } else if (item.kind === 'design') {
        startingTokens = structuredClone(DEFAULT_TOKENS);
      }

      const { name, description, tags, instructions } = item;
      setDraft({ name, description, tags, instructions, tokens: startingTokens });

      // Someone else's item opens read-only: saving makes the team a copy instead.
      setItemId(item.canEdit ? item.id : null);

      const copyNote = item.canEdit ? '' : ' You can’t edit this one, so saving creates a copy.';
      setTurns([
        {
          role: 'assistant',
          content: `Loaded “${name}”. Tell me what to change, or upload more brand material.${copyNote}`,
        },
      ]);
    };

    openExisting().catch(() => {
      // A missing or unreadable item just leaves a blank studio.
    });
  }, [editId]);

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: 'smooth' });
  }, [turns, busy]);

  useEffect(() => {
    if (!notice) {
      return undefined;
    }

    const hideNotice = window.setTimeout(() => setNotice(null), 3500);

    return () => window.clearTimeout(hideNotice);
  }, [notice]);

  const hasDraft = Boolean(draft.name || versions.length || itemId);
  const totalSize = useMemo(() => files.reduce((sum, file) => sum + file.size, 0), [files]);

  const addFiles = useCallback((list: FileList | File[]) => {
    // Copy now: the input's FileList is emptied as soon as the input is reset.
    const incoming = Array.from(list);

    setFiles((current) => {
      const next = [...current];

      for (const file of incoming) {
        if (!next.some((existing) => existing.name === file.name && existing.size === file.size)) {
          next.push(file);
        }
      }

      return next.slice(0, 10);
    });

    // Attaching files with nothing typed starts the import straight away.
    autoStart.current = true;
  }, []);

  useEffect(() => {
    if (!autoStart.current || files.length === 0) {
      return;
    }

    autoStart.current = false;

    if (!prompt.trim() && !busy) {
      void send('');
    }
  }, [files]);

  const send = async (text = prompt) => {
    if (busy || (!text.trim() && files.length === 0)) {
      return;
    }

    if (!model) {
      setTurns((current) => [
        ...current,
        { role: 'assistant', content: 'No AI model is configured for the team yet.', error: true },
      ]);
      return;
    }

    const originalFiles = files;

    let sentFiles = files;
    let slimNotes: string[] = [];

    // Big brand kits: keep what shapes a design system, in the browser, so any size works.
    if (totalSize > UPLOAD_BUDGET) {
      setBusy(true);
      setNotice('Large upload: picking out the design files…');

      try {
        const slim = await slimFiles(files);
        sentFiles = slim.files;
        slimNotes = slim.notes;
      } catch {
        setBusy(false);
        setNotice('That ZIP could not be opened. Try exporting it again.');

        return;
      }
    }

    const userTurn: Turn = { role: 'user', content: text.trim(), files: sentFiles.map((file) => file.name) };

    const history = turns
      .filter((turn) => !turn.error && turn.content)
      .slice(-12)
      .map((turn) => ({
        role: turn.role,
        content: turn.files?.length ? `${turn.content}\n[uploaded: ${turn.files.join(', ')}]` : turn.content,
      }));

    setTurns((current) => [...current, userTurn]);
    setPrompt('');
    setFiles([]);
    setBusy(true);

    const form = new FormData();
    form.set('kind', kind);
    form.set('message', text.trim());
    form.set('history', JSON.stringify(history));
    form.set('draft', JSON.stringify(hasDraft ? draft : null));
    form.set('model', model.model);
    form.set('provider', model.provider);

    const url = kind === 'design' ? text.match(/https?:\/\/[^\s<>"']+/i)?.[0] : undefined;

    if (url) {
      form.set('url', url.replace(/[).,;]+$/, ''));
    }

    sentFiles.forEach((file) => form.append('files', file));

    try {
      const response = await fetch('/api/hub/studio', { method: 'POST', body: form });

      const data = (await response.json().catch(() => ({}))) as {
        reply?: string;
        draft?: StudioDraft;
        facts?: Facts;
        read?: { site?: string | null; logo?: boolean; files: number; pdfs: number; images: number; skipped: string[] };
        error?: string;
      };

      if (!response.ok || !data.draft) {
        throw new Error(data.error || 'The AI could not finish this one.');
      }

      setVersions((current) => [...current, draft].slice(-20));
      setDraft({ ...data.draft, tokens: kind === 'design' ? (data.draft.tokens ?? draft.tokens) : null });

      if (data.facts && (data.facts.colors.length || data.facts.fonts.length)) {
        setFacts(data.facts);
      }

      const siteNote = data.read?.site
        ? `\n\nRead ${data.read.site}${data.read.logo ? ' and kept its logo' : ''}.`
        : data.read?.logo && !draft.tokens?.logoSvg
          ? '\n\nKept your logo; builds will use it.'
          : '';

      const readNote =
        data.read && sentFiles.length
          ? `\n\nRead ${
              [
                data.read.files ? `${data.read.files} text file${data.read.files === 1 ? '' : 's'}` : '',
                data.read.pdfs ? `${data.read.pdfs} PDF${data.read.pdfs === 1 ? '' : 's'}` : '',
                data.read.images ? `${data.read.images} image${data.read.images === 1 ? '' : 's'}` : '',
              ]
                .filter(Boolean)
                .join(', ') || 'nothing usable'
            }.${data.read.skipped.length ? ` Skipped ${data.read.skipped.length} more (extra images or very large files).` : ''}`
          : '';

      setTurns((current) => [
        ...current,
        {
          role: 'assistant',
          content: `${data.reply ?? 'Done.'}${readNote}${siteNote}${slimNotes.length ? `\n\n${slimNotes.join('\n')}.` : ''}`,
        },
      ]);
    } catch (error) {
      setFiles(originalFiles);
      setTurns((current) => [
        ...current,
        { role: 'assistant', content: userMessage(error, 'Something went wrong.'), error: true },
      ]);
    } finally {
      setBusy(false);
    }
  };

  const holdDrag = (dragEvent: DragEvent<HTMLElement>) => {
    dragEvent.preventDefault();
    setDragging(true);
  };

  const takeDrop = (dragEvent: DragEvent<HTMLElement>) => {
    dragEvent.preventDefault();
    setDragging(false);
    addFiles(dragEvent.dataTransfer.files);
  };

  /* Accepts a bare domain as well as a full address. */
  const importSite = () => {
    const typed = siteUrl.trim();

    if (!typed) {
      return;
    }

    const address = /^https?:\/\//i.test(typed) ? typed : `https://${typed}`;
    void send(`Import our brand from ${address}`);
    setSiteUrl('');
  };

  const undo = () => {
    const previous = versions.at(-1);

    if (previous) {
      setDraft(previous);
      setVersions((current) => current.slice(0, -1));
      setNotice('Went back one version.');
    }
  };

  const save = async () => {
    if (!draft.name.trim()) {
      setNotice('Give it a name first (top left).');
      return;
    }

    setIsSaving(true);

    try {
      const item = {
        kind,
        name: draft.name.trim(),
        description: draft.description,
        icon: kind === 'skill' ? 'i-ph:lightning' : '',
        instructions: draft.instructions,
        tags: draft.tags,
        tokens: kind === 'design' ? draft.tokens : null,
        visibility: 'team',
      };
      const response = await fetch('/api/hub', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(itemId ? { op: 'update', id: itemId, item } : { op: 'create', item }),
      });

      const data = (await response.json().catch(() => ({}))) as { item?: LibraryItem; error?: string };

      if (!response.ok || !data.item) {
        throw new Error(data.error || 'Could not save.');
      }

      setItemId(data.item.id);
      setNotice(`Saved “${data.item.name}” to the Hub.`);
    } catch (error) {
      setNotice(userMessage(error, 'Could not save.'));
    } finally {
      setIsSaving(false);
    }
  };

  const tabs =
    kind === 'design'
      ? ([
          ['preview', 'Preview', 'i-ph:browsers'],
          ['tokens', 'Tokens', 'i-ph:palette'],
          ['guidelines', 'Guidelines', 'i-ph:list-checks'],
          ['found', 'From your files', 'i-ph:magnifying-glass'],
        ] as const)
      : ([['guidelines', 'Instructions', 'i-ph:list-checks']] as const);

  return (
    <div className="flex h-screen flex-col bg-devr-elements-background-depth-2">
      <header className="flex h-[var(--header-height)] shrink-0 items-center gap-3 border-b border-devr-elements-borderColor bg-devr-elements-background-depth-1 px-4">
        <a
          href={`/hub?tab=${kind === 'design' ? 'designs' : 'skills'}`}
          className="flex h-8 items-center gap-1 rounded-[9px] px-2 text-[13px] text-devr-elements-textSecondary hover:bg-devr-elements-background-depth-2 hover:text-devr-elements-textPrimary"
        >
          <span className="i-ph:caret-left" /> Hub
        </a>
        <span className="text-devr-elements-textTertiary">/</span>
        <input
          value={draft.name}
          onChange={(event) => setDraft({ ...draft, name: event.target.value.slice(0, 60) })}
          placeholder={kind === 'design' ? 'Untitled design system' : 'Untitled skill'}
          className="min-w-0 flex-1 bg-transparent text-[15px] font-semibold text-devr-elements-textPrimary outline-none placeholder:text-devr-elements-textTertiary"
          aria-label="Name"
        />
        {versions.length ? (
          <button
            type="button"
            onClick={undo}
            className="inline-flex h-8 items-center gap-1.5 rounded-[9px] bg-transparent px-2.5 text-[12.5px] text-devr-elements-textSecondary hover:bg-devr-elements-background-depth-2 hover:text-devr-elements-textPrimary"
            title="Undo the last AI change"
          >
            <span className="i-ph:arrow-counter-clockwise" /> Undo
            <span className="text-devr-elements-textTertiary">v{versions.length + 1}</span>
          </button>
        ) : null}
        <button
          type="button"
          onClick={save}
          disabled={isSaving}
          className="inline-flex h-9 items-center gap-1.5 rounded-[10px] bg-accent-500 px-4 text-[13.5px] font-medium text-onaccent shadow-[var(--studio-shadow-sm)] hover:bg-accent-600 disabled:opacity-60"
        >
          <span className="i-ph:floppy-disk" /> {isSaving ? 'Saving…' : itemId ? 'Save changes' : 'Save to Hub'}
        </button>
      </header>

      <div className="flex min-h-0 flex-1">
        {/* Conversation */}
        <section
          className={cx(
            'relative flex w-[420px] shrink-0 flex-col border-r border-devr-elements-borderColor bg-devr-elements-background-depth-1',
            dragging && 'ring-2 ring-inset ring-accent-400',
          )}
          onDragOver={holdDrag}
          onDragLeave={() => setDragging(false)}
          onDrop={takeDrop}
        >
          <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
            {turns.length === 0 ? (
              <div className="flex h-full flex-col">
                <h1 className="text-[24px] font-bold leading-tight tracking-[-0.03em] text-devr-elements-textPrimary">
                  {kind === 'design' ? 'Bring your brand. Get a design system.' : 'Teach Devr how your team builds.'}
                </h1>
                <p className="mt-2 text-[13.5px] leading-[1.55] text-devr-elements-textSecondary">
                  {kind === 'design'
                    ? 'Drop a brand kit (ZIP of CSS, Tailwind config or tokens), a PDF brand book, logos or screenshots, and Devr turns it into tokens and rules every app will follow. Or just describe the look.'
                    : 'Drop guidelines, standards or docs (PDF, Markdown, ZIP), or describe the rules, and Devr writes a skill every build will follow.'}
                </p>
                <button
                  type="button"
                  onClick={() => fileInput.current?.click()}
                  className="mt-5 flex flex-col items-center justify-center gap-2 rounded-[18px] border-2 border-dashed border-devr-elements-borderColor bg-devr-elements-background-depth-2 px-4 py-8 text-center transition-colors hover:border-accent-400 hover:bg-accent-500/5"
                >
                  <span className="flex h-11 w-11 items-center justify-center rounded-[14px] bg-accent-500/10 text-[22px] text-accent-600 dark:text-accent-400">
                    <span className="i-ph:upload-simple" />
                  </span>
                  <span className="text-[14px] font-medium text-devr-elements-textPrimary">
                    Drop files or click to upload
                  </span>
                  <span className="text-[12px] text-devr-elements-textTertiary">
                    ZIP, PDF, PNG/JPG/SVG, CSS, Tailwind, tokens JSON, Markdown · any size
                  </span>
                </button>
                {kind === 'design' ? (
                  <form
                    className="mt-3 flex gap-2"
                    onSubmit={(submitted) => {
                      submitted.preventDefault();
                      importSite();
                    }}
                  >
                    <div className="flex flex-1 items-center gap-2 rounded-[12px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 px-3 focus-within:border-devr-elements-textTertiary">
                      <span className="i-ph:globe-simple text-devr-elements-textTertiary" />
                      <input
                        ref={siteField}
                        value={siteUrl}
                        onChange={(event) => setSiteUrl(event.target.value)}
                        placeholder="Or import from your website: yourbrand.com"
                        aria-label="Website address"
                        className="h-10 flex-1 bg-transparent text-[13px] text-devr-elements-textPrimary outline-none placeholder:text-devr-elements-textTertiary focus-visible:shadow-none"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={!siteUrl.trim() || busy}
                      className="h-10 rounded-[12px] bg-accent-500 px-4 text-[13px] font-medium text-onaccent disabled:opacity-40"
                    >
                      Import
                    </button>
                  </form>
                ) : null}
                <p className="mb-2 mt-6 text-[12px] font-medium uppercase tracking-[0.06em] text-devr-elements-textTertiary">
                  Or start from words
                </p>
                <div className="flex gap-2 flex-col">
                  {STARTERS[kind].map((starter) => (
                    <button
                      key={starter}
                      type="button"
                      onClick={() => void send(starter)}
                      className="rounded-[12px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 px-3.5 py-2.5 text-left text-[13px] text-devr-elements-textPrimary transition-colors hover:border-accent-300 hover:bg-accent-500/5"
                    >
                      {starter}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-4">
                {turns.map((turn, index) => (
                  <div key={index} className={cx('flex', turn.role === 'user' ? 'justify-end' : 'justify-start')}>
                    <div
                      className={cx(
                        'max-w-[88%] whitespace-pre-wrap rounded-[16px] px-3.5 py-2.5 text-[13.5px] leading-[1.5]',
                        turn.role === 'user'
                          ? 'bg-devr-elements-background-depth-3 text-devr-elements-textPrimary'
                          : turn.error
                            ? 'bg-red-500/10 text-red-700 dark:text-red-300'
                            : 'text-devr-elements-textPrimary',
                      )}
                    >
                      {turn.files?.length ? (
                        <div className="mb-1.5 flex flex-wrap gap-1">
                          {turn.files.map((name) => (
                            <span
                              key={name}
                              className="inline-flex items-center gap-1 rounded-full bg-devr-elements-background-depth-1 px-2 py-0.5 text-[11px] text-devr-elements-textSecondary"
                            >
                              <span className={fileIcon(name)} /> {name}
                            </span>
                          ))}
                        </div>
                      ) : null}
                      {turn.content || (turn.files?.length ? 'Turn these into our design system.' : '')}
                    </div>
                  </div>
                ))}
                {busy ? (
                  <div className="flex items-center gap-2 text-[13px] text-devr-elements-textSecondary">
                    <span className="i-svg-spinners:90-ring-with-bg text-accent-500" />
                    {kind === 'design' ? 'Reading your material and shaping the system…' : 'Writing the skill…'}
                  </div>
                ) : null}
              </div>
            )}
          </div>

          <div className="border-t border-devr-elements-borderColor p-3">
            {files.length ? (
              <div className="mb-2 flex flex-wrap gap-1.5">
                {files.map((file) => (
                  <span
                    key={`${file.name}-${file.size}`}
                    className="inline-flex max-w-full items-center gap-1.5 rounded-full bg-devr-elements-background-depth-3 py-1 pl-2.5 pr-1 text-[12px] text-devr-elements-textPrimary"
                  >
                    <span className={fileIcon(file.name)} />
                    <span className="max-w-[160px] truncate">{file.name}</span>
                    <span className="text-devr-elements-textTertiary">{formatBytes(file.size)}</span>
                    <button
                      type="button"
                      aria-label={`Remove ${file.name}`}
                      onClick={() => setFiles((current) => current.filter((item) => item !== file))}
                      className="flex h-5 w-5 items-center justify-center rounded-full bg-transparent text-devr-elements-textTertiary hover:bg-devr-elements-background-depth-1"
                    >
                      <span className="i-ph:x text-[11px]" />
                    </button>
                  </span>
                ))}
              </div>
            ) : null}
            <div className="flex items-end gap-2 rounded-[16px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 p-2 focus-within:border-accent-400">
              <button
                type="button"
                onClick={() => fileInput.current?.click()}
                aria-label="Attach files"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-transparent text-devr-elements-textSecondary hover:bg-devr-elements-background-depth-2 hover:text-devr-elements-textPrimary"
              >
                <span className="i-ph:paperclip text-[18px]" />
              </button>
              <textarea
                ref={composer}
                value={prompt}
                onChange={({ target }) => setPrompt(target.value)}
                onKeyDown={(keyEvent) => {
                  // Enter sends; Shift+Enter keeps typing on a new line.
                  if (keyEvent.key !== 'Enter' || keyEvent.shiftKey) {
                    return;
                  }

                  keyEvent.preventDefault();
                  void send();
                }}
                rows={1}
                placeholder={hasDraft ? 'Ask for a change, e.g. “warmer”…' : 'Describe the look, or attach files…'}
                className="max-h-40 min-h-9 flex-1 resize-none bg-transparent py-2 text-[13.5px] text-devr-elements-textPrimary outline-none placeholder:text-devr-elements-textTertiary"
              />
              <button
                type="button"
                onClick={() => void send()}
                disabled={busy || (!prompt.trim() && files.length === 0)}
                aria-label="Send"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-accent-500 text-onaccent hover:bg-accent-600 disabled:opacity-40"
              >
                <span className="i-ph:arrow-up-bold" />
              </button>
            </div>
            <input
              ref={fileInput}
              type="file"
              multiple
              accept={ACCEPT}
              className="hidden"
              onChange={({ target }) => {
                const chosen = target.files;

                if (chosen) {
                  addFiles(chosen);
                }

                // Reset so picking the same files again still counts as a change.
                target.value = '';
              }}
            />
          </div>
        </section>

        {/* Canvas */}
        {kind === 'design' && turns.length === 0 && !editId ? (
          <section className="flex min-w-0 flex-1 items-center justify-center overflow-y-auto p-8">
            <div className="w-full max-w-[720px]">
              <p className="text-[12px] font-semibold uppercase tracking-wide text-devr-elements-textTertiary">
                Three ways to start
              </p>
              <h2 className="mt-1 text-[26px] font-bold tracking-[-0.03em] text-devr-elements-textPrimary">
                How do you want to make it?
              </h2>
              <div className="mt-6 grid gap-3 md:grid-cols-3">
                {(
                  [
                    {
                      icon: 'i-ph:chat-circle-text',
                      title: 'Describe it',
                      text: 'Tell the assistant the look you want: colours, mood, fonts, a brand you like. Refine it by chatting.',
                      action: () => composer.current?.focus(),
                    },
                    {
                      icon: 'i-ph:file-zip',
                      title: 'Upload your brand',
                      text: 'A design-system ZIP, a PDF brand book, logos or screenshots, any size. It starts as soon as you add them.',
                      action: () => fileInput.current?.click(),
                    },
                    {
                      icon: 'i-ph:globe-simple',
                      title: 'Import from a website',
                      text: 'Paste your site address and Devr reads its colours, fonts and logo.',
                      action: () => siteField.current?.focus(),
                    },
                  ] as const
                ).map((card) => (
                  <button
                    key={card.title}
                    type="button"
                    onClick={card.action}
                    className="flex flex-col items-start gap-3 rounded-[18px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 p-5 text-left transition-colors hover:border-devr-elements-textTertiary"
                  >
                    <span className="flex h-10 w-10 items-center justify-center rounded-[12px] bg-accent-500 text-[20px] text-onaccent">
                      <span className={card.icon} />
                    </span>
                    <span className="text-[15px] font-semibold text-devr-elements-textPrimary">{card.title}</span>
                    <span className="text-[13px] leading-[1.5] text-devr-elements-textSecondary">{card.text}</span>
                  </button>
                ))}
              </div>
              <p className="mt-6 text-[12.5px] text-devr-elements-textTertiary">
                The preview, colours and rules appear here as soon as you start. You can mix all three: upload a ZIP,
                then ask for changes.
              </p>
            </div>
          </section>
        ) : (
          <section className="flex min-w-0 flex-1 flex-col">
            <div className="flex items-center gap-1 border-b border-devr-elements-borderColor px-5 py-2">
              {tabs.map(([id, label, icon]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setTab(id)}
                  className={cx(
                    'inline-flex h-8 items-center gap-1.5 rounded-[9px] px-3 text-[13px] font-medium transition-colors',
                    tab === id
                      ? 'bg-devr-elements-background-depth-1 text-devr-elements-textPrimary shadow-sm'
                      : 'bg-transparent text-devr-elements-textSecondary hover:text-devr-elements-textPrimary',
                  )}
                >
                  <span className={icon} /> {label}
                  {id === 'found' && facts?.colors.length ? (
                    <span className="rounded-full bg-accent-500/12 px-1.5 text-[10.5px] text-accent-700 dark:text-accent-300">
                      {facts.colors.length}
                    </span>
                  ) : null}
                </button>
              ))}
              {draft.description ? (
                <span className="ml-auto hidden max-w-[40%] truncate text-[12.5px] text-devr-elements-textTertiary lg:block">
                  {draft.description}
                </span>
              ) : null}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-6">
              {tab === 'preview' && draft.tokens ? (
                <div className={cx('transition-opacity', busy && 'opacity-60')}>
                  {draft.tokens.dark || draft.tokens.logoSvg ? (
                    <div className="mb-4 flex items-center gap-3">
                      {draft.tokens.logoSvg ? (
                        <span className="flex h-10 items-center gap-2 rounded-[10px] border border-devr-elements-borderColor bg-white px-3">
                          <img
                            src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(draft.tokens.logoSvg)}`}
                            alt="Brand logo"
                            className="h-6 max-w-[140px] object-contain"
                          />
                          <button
                            type="button"
                            onClick={() => setDraft({ ...draft, tokens: { ...draft.tokens!, logoSvg: undefined } })}
                            className="bg-transparent text-[11.5px] text-gray-500 hover:text-gray-900"
                          >
                            Remove
                          </button>
                        </span>
                      ) : null}
                      {draft.tokens.dark ? (
                        <Segmented
                          value={previewMode}
                          onChange={setPreviewMode}
                          options={[
                            { id: 'light', label: 'Light' },
                            { id: 'dark', label: 'Dark' },
                          ]}
                        />
                      ) : null}
                    </div>
                  ) : null}
                  <DesignShowcase
                    tokens={
                      previewMode === 'dark' && draft.tokens.dark
                        ? { ...draft.tokens, colors: draft.tokens.dark }
                        : draft.tokens
                    }
                  />
                </div>
              ) : null}
              {tab === 'tokens' && draft.tokens ? (
                <div className="mx-auto max-w-3xl">
                  <div className="mb-4 flex items-center gap-3">
                    <Segmented
                      value={colorSet}
                      onChange={setColorSet}
                      options={[
                        { id: 'light', label: 'Light colours' },
                        { id: 'dark', label: 'Dark colours' },
                      ]}
                    />
                    {colorSet === 'dark' && !draft.tokens.dark ? (
                      <span className="text-[12.5px] text-devr-elements-textTertiary">
                        No dark palette yet: edit below to add one, or ask “add a dark mode”.
                      </span>
                    ) : null}
                    {colorSet === 'dark' && draft.tokens.dark ? (
                      <button
                        type="button"
                        onClick={() => setDraft({ ...draft, tokens: { ...draft.tokens!, dark: undefined } })}
                        className="bg-transparent text-[12.5px] text-devr-elements-textSecondary hover:text-devr-elements-textPrimary"
                      >
                        Remove dark palette
                      </button>
                    ) : null}
                  </div>
                  <TokenEditor
                    tokens={
                      colorSet === 'dark'
                        ? { ...draft.tokens, colors: draft.tokens.dark ?? draft.tokens.colors }
                        : draft.tokens
                    }
                    onChange={(tokens) =>
                      setDraft({
                        ...draft,
                        tokens:
                          colorSet === 'dark'
                            ? { ...tokens, colors: draft.tokens!.colors, dark: tokens.colors }
                            : { ...tokens, dark: draft.tokens!.dark },
                      })
                    }
                  />
                </div>
              ) : null}
              {tab === 'guidelines' ? (
                <div className="mx-auto flex h-full max-w-3xl flex-col gap-3">
                  <input
                    value={draft.description}
                    onChange={(event) => setDraft({ ...draft, description: event.target.value.slice(0, 240) })}
                    placeholder="One sentence about it"
                    className="h-10 rounded-[10px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 px-3 text-[13.5px] text-devr-elements-textPrimary outline-none focus:border-accent-400"
                  />
                  <textarea
                    value={draft.instructions}
                    onChange={(event) => setDraft({ ...draft, instructions: event.target.value.slice(0, 20_000) })}
                    placeholder={
                      kind === 'design'
                        ? 'Rules for layout, components, typography, imagery, tone and logo use. The AI fills this from your material.'
                        : 'The rules every build should follow. The AI fills this from your documents.'
                    }
                    className="min-h-[420px] flex-1 resize-none rounded-[14px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 p-4 font-mono text-[13px] leading-[1.6] text-devr-elements-textPrimary outline-none focus:border-accent-400"
                  />
                </div>
              ) : null}
              {tab === 'found' ? (
                <div className="mx-auto max-w-3xl">
                  <FoundPanel
                    facts={facts}
                    onUse={(hex) => {
                      void navigator.clipboard?.writeText(hex);
                      setNotice(`Copied ${hex}`);
                    }}
                  />
                </div>
              ) : null}
            </div>
          </section>
        )}
      </div>

      {notice ? (
        <div
          role="status"
          className="fixed bottom-6 left-1/2 z-max -translate-x-1/2 rounded-full bg-gray-900 px-4 py-2 text-[13px] text-white shadow-lg dark:bg-gray-100 dark:text-gray-900"
        >
          {notice}
        </div>
      ) : null}
    </div>
  );
}
