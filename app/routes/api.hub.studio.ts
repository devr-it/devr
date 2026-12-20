import type { UserContent } from 'ai';
import JSZip from 'jszip';
import type { ActionFunctionArgs } from 'react-router';
import { z } from 'zod';
import { failureText, openOneShot } from '~/lib/.server/chat/one-shot';
import { importSite } from '~/lib/.server/team/site-import';
import { getTeamEnv, isTeamModeConfigured } from '~/lib/.server/team/sql';
import { contrastRatio, FactCollector, factsSummary, type DesignFacts } from '~/lib/team/design-extract';
import { cleanSvg, DEFAULT_TOKENS, designTokensSchema, FONT_CHOICES, type DesignTokens } from '~/lib/team/library';
import { createScopedLogger } from '~/utils/logger';

/*
 * Design System Studio: turns uploaded brand material (ZIP, PDF, images, CSS,
 * Tailwind configs, token JSON, Markdown guidelines) and a conversation into a
 * Hub draft. Nothing is saved here; the Studio page saves through
 * /api/hub like the editor does. Keys, spending limits, allowance and usage
 * follow the chat's rules (ai-access.ts), checked before any file is read or
 * site fetched.
 */

const logger = createScopedLogger('api.hub.studio');

const MAX_TOTAL_BYTES = 25 * 1024 * 1024;
const MAX_FILES = 10;
const MAX_IMAGES = 6;
const MAX_PDFS = 3;
const MAX_ZIP_ENTRIES = 600;
const MAX_ZIP_UNPACKED = 60 * 1024 * 1024;
const MAX_EXCERPT_CHARS = 60_000;

const TEXT_EXT = /\.(css|scss|sass|less|styl|js|cjs|mjs|jsx|ts|tsx|json|jsonc|md|mdx|txt|html?|svg|ya?ml|xml|tokens)$/i;

const IMAGE_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
};

const SKIP_PATH = /(^|\/)(node_modules|\.git|__MACOSX|\.next|coverage)\//;

const historySchema = z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(8000) })).max(24);

const draftSchema = z
  .object({
    name: z.string().max(60).optional(),
    description: z.string().max(240).optional(),
    tags: z.array(z.string().max(24)).max(8).optional(),
    instructions: z.string().max(20_000).optional(),
    tokens: z.unknown().optional(),
  })
  .nullable();

const DESIGN_SYSTEM = `You are a principal brand and product designer. You turn brand material and conversation into a design system that an AI app builder applies to web apps.

Reply with JSON only (no prose, no code fences):
{"reply": string (2-4 short sentences to the user: what you derived or changed, and one useful next tweak they could ask for),
 "name": string (max 40 chars, the brand or style name), "description": string (one sentence), "tags": string[] (max 4, lowercase),
 "tokens": {"mode": "light"|"dark"|"both",
   "colors": {"primary","primaryText","accent","background","surface","text","muted","border","success","warning","danger"} (each "#RRGGBB"),
   "dark": the same 11 keys for dark mode (include it when mode is "both" or "dark"; omit for light-only brands),
   "fonts": {"heading": string, "body": string}, "radius": integer 0-32,
   "density": "compact"|"comfortable"|"spacious", "shadow": "none"|"soft"|"strong"},
 "instructions": string (8-14 markdown bullet points: concrete rules for layout, components, typography scale, iconography, imagery, tone of voice, logo use, motion, and do/don't items found in the material)}

Rules:
- When brand material is provided, use the brand's REAL values. Take colours from the extracted facts, the PDF and the images; never invent a palette that is not there. Map them to roles (primary = main brand/action colour, accent = secondary brand colour, background/surface/text/border from the neutral palette).
- Fonts: use the brand's font names exactly. If a brand font is not a Google Font, still name it and say in the instructions which Google Font to fall back to. Without brand fonts choose from: ${FONT_CHOICES.join(', ')}.
- Text on primary and body text on background must reach WCAG AA (4.5:1), in the dark palette too.
- Dark palette: use the brand's own dark theme when the material has one (dark CSS variables, prefers-color-scheme blocks, dark screenshots); otherwise derive it: near-black neutral background, slightly lighter surfaces, the brand primary adjusted for contrast on dark.
- A website's visible text shows its tone of voice; reflect it in the instructions.
- When a current draft is given, apply the user's latest request to it and keep everything they did not ask to change.
- Make it distinctive and true to the brand, not generic.`;

const SKILL_SYSTEM = `You write reusable "skills": precise instructions that an AI app builder follows when building web apps. You turn uploaded documents (guidelines, standards, API docs, playbooks) and conversation into one skill.

Reply with JSON only (no prose, no code fences):
{"reply": string (2-4 short sentences to the user: what the skill covers and one useful next tweak),
 "name": string (max 40 chars), "description": string (one sentence), "tags": string[] (max 4, lowercase),
 "instructions": string (8-16 markdown bullet points: concrete, testable rules, libraries to use, patterns to follow and mistakes to avoid)}

When a current draft is given, apply the user's latest request to it and keep the rest.`;

interface Gathered {
  logos: string[];
  collector: FactCollector;
  excerpts: { path: string; text: string }[];
  images: { name: string; bytes: Uint8Array; mediaType: string }[];
  pdfs: { name: string; bytes: Uint8Array }[];
  skipped: string[];
}

function extensionOf(name: string) {
  return name.split('.').pop()?.toLowerCase() ?? '';
}

// Brand-relevant files first: tokens, theme and Tailwind configs, variables, guidelines.
function relevance(path: string) {
  const lower = path.toLowerCase();

  if (/token|theme|tailwind\.config|variables|brand|palette|colors?\./.test(lower)) {
    return 0;
  }

  if (/guideline|readme|style/.test(lower)) {
    return 1;
  }

  return /\.(css|scss|less)$/.test(lower) ? 2 : 3;
}

function addTextFile(gathered: Gathered, path: string, text: string) {
  if (/\.svg$/i.test(path) && gathered.logos.length < 3) {
    const svg = cleanSvg(text);

    // Logo-like names first; any other clean SVG only as a fallback.
    if (svg) {
      if (/logo|brand|mark|wordmark/i.test(path)) {
        gathered.logos.unshift(svg);
      } else {
        gathered.logos.push(svg);
      }
    }
  }

  gathered.collector.addText(path, text);
  gathered.excerpts.push({ path, text });
}

function addBinary(gathered: Gathered, name: string, bytes: Uint8Array) {
  const ext = extensionOf(name);

  if (ext === 'pdf') {
    if (gathered.pdfs.length < MAX_PDFS) {
      gathered.pdfs.push({ name, bytes });
    } else {
      gathered.skipped.push(`${name} (only ${MAX_PDFS} PDFs are read)`);
    }

    return;
  }

  if (IMAGE_TYPES[ext]) {
    if (bytes.byteLength > 5 * 1024 * 1024) {
      gathered.skipped.push(`${name} (image over 5 MB)`);
    } else if (gathered.images.length < MAX_IMAGES) {
      gathered.images.push({ name, bytes, mediaType: IMAGE_TYPES[ext] });
    } else {
      gathered.skipped.push(`${name} (only ${MAX_IMAGES} images are read)`);
    }

    return;
  }

  gathered.skipped.push(`${name} (file type not read)`);
}

async function readZip(gathered: Gathered, name: string, bytes: Uint8Array) {
  const zip = await JSZip.loadAsync(bytes);
  const entries = Object.values(zip.files).filter((entry) => !entry.dir && !SKIP_PATH.test(entry.name));

  if (entries.length > MAX_ZIP_ENTRIES) {
    gathered.skipped.push(`${name}: only the first ${MAX_ZIP_ENTRIES} files were read`);
  }

  let unpacked = 0;

  // Images compete for a few slots, so logos and brand marks go first; other files by relevance.
  const logoRank = (path: string) =>
    /logo|wordmark|logomark/i.test(path) ? 0 : /brand|mark/i.test(path) ? 1 : /icon/i.test(path) ? 2 : 3;

  const isImage = (entry: JSZip.JSZipObject) => Boolean(IMAGE_TYPES[extensionOf(entry.name)]);
  const capped = entries.slice(0, MAX_ZIP_ENTRIES);

  const ordered = [
    ...capped.filter(isImage).sort((a, b) => logoRank(a.name) - logoRank(b.name)),
    ...capped.filter((entry) => !isImage(entry)).sort((a, b) => relevance(a.name) - relevance(b.name)),
  ];

  for (const entry of ordered) {
    const declared = (entry as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0;

    if (declared > 15 * 1024 * 1024 || unpacked + declared > MAX_ZIP_UNPACKED) {
      gathered.skipped.push(`${name}/${entry.name} (too large)`);
      continue;
    }

    const ext = extensionOf(entry.name);

    if (TEXT_EXT.test(entry.name)) {
      const text = await entry.async('string');
      unpacked += text.length;
      addTextFile(gathered, `${name}/${entry.name}`, text);
    } else if (ext === 'pdf' || IMAGE_TYPES[ext]) {
      const data = await entry.async('uint8array');
      unpacked += data.byteLength;
      addBinary(gathered, `${name}/${entry.name}`, data);
    } else if (/\.(woff2?|ttf|otf)$/i.test(entry.name)) {
      // A bundled font file tells us the brand font name even without CSS.
      gathered.collector.addText(
        entry.name,
        `@font-face { font-family: "${entry.name
          .split('/')
          .pop()!
          .replace(/[-_ ]?(regular|bold|medium|light|semibold|italic|\d+)?\.(woff2?|ttf|otf)$/i, '')
          .replace(/[-_]/g, ' ')}"; }`,
      );
    }
  }
}

async function gather(files: File[]): Promise<Gathered> {
  const gathered: Gathered = {
    logos: [],
    collector: new FactCollector(),
    excerpts: [],
    images: [],
    pdfs: [],
    skipped: [],
  };

  for (const file of files) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const ext = extensionOf(file.name);

    try {
      if (ext === 'zip') {
        await readZip(gathered, file.name, bytes);
      } else if (TEXT_EXT.test(file.name) || file.type.startsWith('text/')) {
        addTextFile(gathered, file.name, new TextDecoder().decode(bytes));
      } else {
        addBinary(gathered, file.name, bytes);
      }
    } catch (error) {
      logger.warn('Could not read upload', file.name, error instanceof Error ? error.message : error);
      gathered.skipped.push(`${file.name} (could not be read)`);
    }
  }

  return gathered;
}

function excerptText(excerpts: Gathered['excerpts']) {
  let budget = MAX_EXCERPT_CHARS;

  const parts: string[] = [];

  for (const excerpt of [...excerpts].sort((a, b) => relevance(a.path) - relevance(b.path))) {
    if (budget <= 500) {
      break;
    }

    // Minified bundles and huge SVG paths are noise.
    const text = excerpt.text.replace(/\sd="[^"]{200,}"/g, ' d="…"').slice(0, Math.min(budget, 12_000));
    parts.push(`--- ${excerpt.path} ---\n${text}`);
    budget -= text.length;
  }

  return parts.join('\n\n');
}

function extractJson(text: string): Record<string, unknown> {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');

  if (start < 0 || end <= start) {
    throw new Error('No JSON in reply');
  }

  return JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
}

function cleanFontName(value: unknown, fallback: string) {
  const font =
    typeof value === 'string'
      ? value
          .replace(/["';{}<>]/g, '')
          .trim()
          .slice(0, 60)
      : '';
  return font || fallback;
}

/** Valid tokens with readable text: fixes contrast the model got wrong and says so. */
function finalizeTokens(raw: unknown, base: DesignTokens) {
  const candidate = (typeof raw === 'object' && raw ? raw : {}) as Partial<DesignTokens>;

  const darkBase =
    candidate.dark || base.dark ? { ...(base.dark ?? base.colors), ...(candidate.dark ?? {}) } : undefined;

  const merged = {
    ...base,
    ...candidate,
    colors: { ...base.colors, ...(candidate.colors ?? {}) },
    dark: candidate.mode === 'light' && !candidate.dark ? undefined : darkBase,

    // The logo never comes from the model, only from uploads or the current draft.
    logoSvg: base.logoSvg,
    fonts: {
      heading: cleanFontName(candidate.fonts?.heading, base.fonts.heading),
      body: cleanFontName(candidate.fonts?.body, base.fonts.body),
    },
  };

  let parsed = designTokensSchema.safeParse(merged);

  if (!parsed.success && merged.dark) {
    // A bad dark palette should not cost the whole answer.
    parsed = designTokensSchema.safeParse({ ...merged, dark: undefined });
  }

  const tokens = parsed.success ? parsed.data : structuredClone(base);
  const fixes: string[] = [];

  if (contrastRatio(tokens.colors.primary, tokens.colors.primaryText) < 4.5) {
    const white = contrastRatio(tokens.colors.primary, '#FFFFFF');
    const ink = contrastRatio(tokens.colors.primary, '#111111');
    tokens.colors.primaryText = white >= ink ? '#FFFFFF' : '#111111';
    fixes.push('Adjusted the text colour on primary buttons for readable contrast.');
  }

  if (contrastRatio(tokens.colors.background, tokens.colors.text) < 4.5) {
    tokens.colors.text = contrastRatio(tokens.colors.background, '#111111') >= 4.5 ? '#111111' : '#F5F5F5';
    fixes.push('Adjusted the body text colour for readable contrast.');
  }

  if (tokens.dark) {
    if (contrastRatio(tokens.dark.primary, tokens.dark.primaryText) < 4.5) {
      const white = contrastRatio(tokens.dark.primary, '#FFFFFF');
      tokens.dark.primaryText = white >= contrastRatio(tokens.dark.primary, '#111111') ? '#FFFFFF' : '#111111';
      fixes.push('Adjusted the dark-mode button text for readable contrast.');
    }

    if (contrastRatio(tokens.dark.background, tokens.dark.text) < 4.5) {
      tokens.dark.text = contrastRatio(tokens.dark.background, '#F5F5F5') >= 4.5 ? '#F5F5F5' : '#111111';
      fixes.push('Adjusted the dark-mode text colour for readable contrast.');
    }
  }

  return { tokens, fixes };
}

/** The Studio's multipart request, read and bounded; a string is the 400 message to answer with. */
async function readStudioRequest(request: Request) {
  let form: FormData;

  try {
    form = await request.formData();
  } catch {
    return 'Could not read the upload.';
  }

  const text = (name: string, max: number) => String(form.get(name) ?? '').slice(0, max);

  const uploads = form
    .getAll('files')
    .filter((entry): entry is File => typeof entry === 'object' && 'arrayBuffer' in entry);

  try {
    return {
      kind: form.get('kind') === 'skill' ? ('skill' as const) : ('design' as const),
      message: text('message', 8000).trim(),
      siteUrl: text('url', Infinity).trim().slice(0, 500),
      model: text('model', Infinity),
      provider: text('provider', Infinity),
      uploads,
      history: historySchema.parse(JSON.parse(String(form.get('history') ?? '[]'))),
      draft: draftSchema.parse(JSON.parse(String(form.get('draft') ?? 'null'))),
    };
  } catch {
    return 'The conversation could not be read. Reload and try again.';
  }
}

type StudioRequest = Exclude<Awaited<ReturnType<typeof readStudioRequest>>, string>;

/** Why an upload is refused before anything is read, with its status; null when it is fine. */
function uploadProblem({ uploads, message, siteUrl }: StudioRequest): [string, number] | null {
  if (uploads.length > MAX_FILES) {
    return [`Upload at most ${MAX_FILES} files at a time.`, 400];
  }

  if (uploads.reduce((total, upload) => total + upload.size, 0) > MAX_TOTAL_BYTES) {
    return ['Uploads are limited to 25 MB in total.', 413];
  }

  return message || uploads.length || siteUrl ? null : ['Describe what you want or upload brand material.', 400];
}

/** Pulls the person's own website into the material, for design systems. */
async function addSite(gathered: Gathered, url: string) {
  const site = await importSite(url);

  site.files.forEach((page) => addTextFile(gathered, page.path, page.text));

  if (site.logoSvg) {
    gathered.logos.unshift(site.logoSvg);
  }

  gathered.skipped.push(...site.notes);

  return site;
}

type ImportedSite = Awaited<ReturnType<typeof importSite>>;

/** The new user turn: what was read and asked, followed by the PDFs and images themselves. */
function studioTurn(
  ask: StudioRequest,
  gathered: Gathered,
  site: ImportedSite | null,
  facts: DesignFacts,
): UserContent {
  const design = ask.kind === 'design';
  const summary = factsSummary(facts);
  const excerpts = excerptText(gathered.excerpts);
  const attached = [...gathered.pdfs, ...gathered.images].map((item) => item.name);
  const notRead = gathered.skipped.length ? ` Not read: ${gathered.skipped.join('; ')}.` : '';
  const fallbackRequest = design ? 'Turn this material into our design system.' : 'Turn these documents into a skill.';

  const sections = [
    ask.draft ? `Current draft:\n${JSON.stringify(ask.draft).slice(0, 24_000)}` : 'There is no draft yet; create one.',
    ask.uploads.length && `The user uploaded: ${ask.uploads.map((upload) => upload.name).join(', ')}.${notRead}`,
    site && `The user imported their website ${site.url} ("${site.title}"). Its styles and text are below.`,
    gathered.logos.length &&
      'A brand logo (SVG) was found and is kept with the design system; mention it in the instructions (logo use).',
    design && summary && `Facts extracted from the uploaded files:\n${summary}`,
    excerpts && `Relevant file contents:\n${excerpts}`,
    attached.length && `Attached below: ${attached.join(', ')}.`,
    `User's request: ${ask.message || fallbackRequest}`,
  ];

  return [
    { type: 'text', text: sections.filter(Boolean).join('\n\n') },
    ...gathered.pdfs.map((pdf) => ({
      type: 'file' as const,
      data: pdf.bytes,
      mediaType: 'application/pdf',
      filename: pdf.name.split('/').pop(),
    })),
    ...gathered.images.map((picture) => ({
      type: 'image' as const,
      image: picture.bytes,
      mediaType: picture.mediaType,
    })),
  ];
}

/** The model's JSON reply merged over the current draft, with tokens repaired for contrast. */
function studioAnswer(
  replyText: string,
  ask: StudioRequest,
  gathered: Gathered,
  site: ImportedSite | null,
  facts: DesignFacts,
) {
  const fields = extractJson(replyText);
  const previous = ask.draft;
  const current = designTokensSchema.safeParse(previous?.tokens).data ?? DEFAULT_TOKENS;
  const logo = gathered.logos[0];

  const finished =
    ask.kind === 'design' ? finalizeTokens(fields.tokens, logo ? { ...current, logoSvg: logo } : current) : null;

  const note = [String(fields.reply ?? '').slice(0, 1200), ...(finished?.fixes ?? [])].filter(Boolean).join(' ');

  const pick = (key: 'name' | 'description' | 'instructions', max: number) =>
    String(fields[key] ?? previous?.[key] ?? '').slice(0, max);

  return {
    reply: note || 'Here is the draft.',
    draft: {
      name: pick('name', 60),
      description: pick('description', 240),
      tags: Array.isArray(fields.tags)
        ? fields.tags.slice(0, 4).map((tag) => String(tag).slice(0, 24).toLowerCase())
        : (previous?.tags ?? []),
      instructions: pick('instructions', 20_000),
      tokens: finished?.tokens ?? null,
    },
    facts:
      ask.kind === 'design'
        ? { colors: facts.colors.slice(0, 16), fonts: facts.fonts, radii: facts.radii }
        : { colors: [], fonts: [], radii: [] },
    read: {
      site: site?.url ?? null,
      logo: Boolean(logo),
      files: gathered.excerpts.length,
      pdfs: gathered.pdfs.length,
      images: gathered.images.length,
      skipped: gathered.skipped.slice(0, 20),
    },
  };
}

const refuse = (error: string, status: number) => Response.json({ error }, { status });

export async function action({ request, context }: ActionFunctionArgs) {
  const env = getTeamEnv(context);
  const member = isTeamModeConfigured(env) ? context.teamUser : null;

  if (!member) {
    return refuse('Sign in required', 401);
  }

  // Reject oversized bodies before parsing them (the form's own fields add a little).
  if (Number(request.headers.get('Content-Length') ?? 0) > MAX_TOTAL_BYTES + 512 * 1024) {
    return refuse('Uploads are limited to 25 MB in total.', 413);
  }

  const ask = await readStudioRequest(request);

  if (typeof ask === 'string') {
    return refuse(ask, 400);
  }

  const problem = uploadProblem(ask);

  if (problem) {
    return refuse(...problem);
  }

  if (!ask.model) {
    return refuse('No AI provider is available.', 400);
  }

  // Keys, limits and allowance are settled before any upload is read or site fetched.
  const line = await openOneShot({
    request,
    teamEnv: env,
    teamUser: member,
    env,
    routeTask: 'build',
    usageTask: 'hub-studio',
    picked: { model: ask.model, provider: ask.provider },
  });

  if (line.status === 'refused') {
    return line.response;
  }

  if (line.status === 'unavailable') {
    return refuse('No AI provider is available.', 400);
  }

  const gathered = await gather(ask.uploads);

  let site: ImportedSite | null = null;

  if (ask.siteUrl && ask.kind === 'design') {
    try {
      site = await addSite(gathered, ask.siteUrl);
    } catch (error) {
      return refuse(error instanceof Error ? error.message : 'That website could not be read.', 400);
    }
  }

  const facts = gathered.collector.facts();

  try {
    const replyText = await line.ask({
      system: ask.kind === 'design' ? DESIGN_SYSTEM : SKILL_SYSTEM,
      earlier: ask.history,
      user: studioTurn(ask, gathered, site, facts),
      maxOutputTokens: 4000,
      temperature: 0.5,
      timeoutMs: 150_000,
    });

    return Response.json(studioAnswer(replyText, ask, gathered, site, facts));
  } catch (error) {
    logger.warn('Studio draft failed', failureText(error));
    return refuse('The AI could not finish this one. Try again, or upload fewer or smaller files.', 502);
  }
}
