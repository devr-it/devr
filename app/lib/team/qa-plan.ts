import { z } from 'zod';
import { briefSections } from '~/lib/team/brief';

/*
 * QA plan: the list of checks Devr's built-in software engineer runs
 * inside the preview after a build. A fast model can write the plan from the
 * product brief and the project's UI code (precise labels, real flows); when
 * it can't, a deterministic plan is built from the brief and the files.
 *
 * Steps are a fixed vocabulary the runner knows how to execute (see
 * qa-runner.ts); nothing in a plan is ever evaluated as code.
 */

export const QA_KINDS = [
  'load',
  'screen',
  'flow',
  'form',
  'persistence',
  'health',
  'empty-state',
  'mobile',
  'dark-mode',
  'criterion',
] as const;

export type QaKind = (typeof QA_KINDS)[number];

const text = (max: number) => z.string().trim().min(1).max(max);

const path = z
  .string()
  .trim()
  .max(200)
  .regex(/^\/(?!\/)[^\s]*$/, 'A same-site path starting with /');

/*
 * `soft` marks a step whose target is a guess (a label inferred from the brief,
 * not read from the code): when it can't be found the check is reported as
 * "not checked" instead of failing and starting a fix round for nothing.
 * `optional` steps are skipped when their target isn't there (a button that
 * opens a form that may already be open, a clean-up click).
 */
const soft = { soft: z.boolean().optional(), optional: z.boolean().optional() };

export const qaStepSchema = z.discriminatedUnion('do', [
  z.object({ do: z.literal('goto'), path, ...soft }),
  z.object({ do: z.literal('reload'), ...soft }),
  z.object({ do: z.literal('click'), name: text(120), near: text(120).optional(), ...soft }),
  z.object({ do: z.literal('fill'), label: text(120), value: text(200), ...soft }),
  z.object({ do: z.literal('fillForm'), value: text(200).optional(), ...soft }),
  z.object({ do: z.literal('submit'), ...soft }),
  z.object({ do: z.literal('expectText'), text: text(200), absent: z.boolean().optional(), ...soft }),
  z.object({ do: z.literal('expectNotBlank'), ...soft }),
  z.object({ do: z.literal('expectNoErrors'), ...soft }),
  z.object({ do: z.literal('expectValidation'), ...soft }),
  z.object({ do: z.literal('expectSavedOnServer'), ...soft }),
  z.object({ do: z.literal('request'), path, status: z.number().int().min(100).max(599).optional(), ...soft }),
  z.object({ do: z.literal('viewport'), width: z.number().int().min(320).max(1920), ...soft }),
  z.object({ do: z.literal('expectNoOverflow'), ...soft }),
  z.object({ do: z.literal('scheme'), scheme: z.enum(['light', 'dark']), ...soft }),
  z.object({ do: z.literal('expectReadable'), ...soft }),
  z.object({ do: z.literal('expectEmptyStateInCode'), ...soft }),
]);

export type QaStep = z.infer<typeof qaStepSchema>;

export const qaCheckSchema = z.object({
  id: z
    .string()
    .trim()
    .max(48)
    .regex(/^[a-z0-9-]+$/)
    .optional(),
  title: text(90),
  kind: z.enum(QA_KINDS),
  criterion: z.string().trim().max(240).optional(),

  /** The brief line (a screen or a "Done when" line) this check proves is built. */
  goal: z.string().trim().max(240).optional(),

  /** The planner found nothing in the app's code for this goal: it is not built yet. */
  missing: z.boolean().optional(),
  steps: z.array(qaStepSchema).max(14).default([]),
});

export type QaCheckInput = z.infer<typeof qaCheckSchema>;

export interface QaCheck {
  id: string;
  title: string;
  kind: QaKind;
  criterion?: string;

  /*
   * A goal from the brief (a screen or an acceptance criterion). Every goal
   * gets a check, so the report can never say "all passed" while part of the
   * brief was never built. `missing`: nothing in the app does it yet, and the
   * check fails as "Missing: <goal>" without running any steps.
   */
  goal?: string;
  missing?: boolean;
  steps: QaStep[];
  source: 'model' | 'brief' | 'files';
}

export interface QaPlan {
  checks: QaCheck[];
  source: 'model' | 'deterministic';
}

/** The model's answer: a JSON object with a list of checks. */
export const modelQaPlanSchema = z.object({ checks: z.array(qaCheckSchema).max(14) });

export const MAX_CHECKS = 14;

/** The brief's lists, from the markdown document that travels with the first request. */
export interface QaBrief {
  title: string;
  screens: string[];
  flows: string[];
  criteria: string[];
  roles: string[];
}

const HEADINGS: Record<string, keyof Omit<QaBrief, 'title'>> = {
  Screens: 'screens',
  'Key flows': 'flows',
  'Done when': 'criteria',
  'Who can do what': 'roles',
};

export function qaBriefFromMarkdown(markdown: string | null | undefined): QaBrief | null {
  if (!markdown?.trim()) {
    return null;
  }

  const { title, sections } = briefSections(markdown);
  const brief: QaBrief = { title, screens: [], flows: [], criteria: [], roles: [] };

  for (const section of sections) {
    const key = HEADINGS[section.heading];

    if (key) {
      brief[key] = section.items.map((item) => item.replace(/\*\*/g, '').trim()).filter(Boolean);
    }
  }

  return brief;
}

/** What the project's files say about the app (paths relative to the project root). */
export interface ProjectFacts {
  routes: string[];
  fullStack: boolean;
  healthPath: string | null;
  darkMode: boolean;
  hasForms: boolean;
  emptyStateInCode: boolean;
  usesLocalStorage: boolean;
}

const SOURCE = /\.(tsx|jsx|ts|js|vue|svelte|astro|html|py)$/;
const SKIP = /(^|\/)(node_modules|dist|build|\.next|\.svelte-kit|coverage|__tests__)\//;

export function sourceFiles(files: Record<string, string>) {
  return Object.entries(files).filter(
    ([file]) => SOURCE.test(file) && !SKIP.test(file) && !/\.(spec|test)\./.test(file),
  );
}

export function projectFacts(files: Record<string, string>): ProjectFacts {
  const sources = sourceFiles(files);
  const routes = new Set<string>();

  let healthPath: string | null = null;

  for (const [file, content] of sources) {
    for (const match of content.matchAll(/\bpath\s*[:=]\s*\{?\s*["'`](\/[A-Za-z0-9/_-]*)["'`]/g)) {
      routes.add(match[1]);
    }

    for (const match of content.matchAll(/\b(?:to|href)\s*=\s*\{?\s*["'`](\/[A-Za-z0-9/_-]*)["'`]/g)) {
      routes.add(match[1]);
    }

    // File-based routes: Next.js app/ and pages/, SvelteKit routes/.
    const page = file.match(
      /(?:^|\/)(?:src\/)?(?:app|pages|routes)\/(.*?)\/?(?:page|index|\+page)\.(?:tsx|jsx|svelte|vue|astro)$/,
    );

    if (page && !/[[(]/.test(page[1]) && !page[1].startsWith('api')) {
      routes.add(`/${page[1]}`.replace(/\/$/, '') || '/');
    }

    if (!healthPath && /(["'`])\/api\/health\1/.test(content)) {
      healthPath = '/api/health';
    }

    if (!healthPath && /(?:^|\/)app\/api\/health\/route\.[jt]s$/.test(file)) {
      healthPath = '/api/health';
    }
  }

  const all = sources.map(([, content]) => content).join('\n');
  const paths = Object.keys(files);

  const fullStack =
    paths.some((file) => /(^|\/)(server|api|backend)\/.+\.(ts|js|py)$/.test(file) && !SKIP.test(file)) ||
    paths.some((file) => /(^|\/)app\/api\/.+\/route\.[jt]s$/.test(file)) ||
    /from\s+["'](express|hono|fastify|koa)["']/.test(all);

  return {
    routes: [...routes]
      .filter((route) => !route.startsWith('/api') && !/\.(png|svg|ico|jpg|css|js)$/.test(route))
      .sort((a, b) => a.length - b.length)
      .slice(0, 20),
    fullStack,
    healthPath,
    darkMode: /\bdark:|prefers-color-scheme|\[data-theme=["']?dark|\.dark\b|darkMode\s*:/.test(all),
    hasForms: /<form\b|<input\b|<textarea\b/.test(all),
    emptyStateInCode: hasEmptyState(all),
    usesLocalStorage: /localStorage\.setItem/.test(all),
  };
}

/** Code that renders something different when a list has no items. */
export function hasEmptyState(code: string) {
  return (
    /\.length\s*===?\s*0/.test(code) ||
    /!\s*[\w.?]+\.length\b/.test(code) ||
    /\.length\s*<\s*1\b/.test(code) ||
    /\.length\s*\?\s*/.test(code) ||
    /\.length\s*>\s*0\s*\?/.test(code) ||
    /\{#if\s+[\w.]+\.length/.test(code) ||
    /v-if="!?[\w.]+\.length/.test(code)
  );
}

/** The short name of a brief line: "Board — drag cards between columns" → "Board". */
export function shortName(item: string) {
  return item
    .replace(/\*\*/g, '')
    .split(/\s+[—–-]\s+|:\s|\s\(/)[0]
    .replace(/^(the|a|an)\s+/i, '')
    .replace(/\s+(screen|page|view)$/i, '')
    .trim()
    .slice(0, 40);
}

const words = (value: string) =>
  value
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 2)
    .map((word) => word.replace(/s$/, ''));

/** The route that best matches a screen name, by shared words ("Team members" → /members). */
export function routeForScreen(name: string, routes: string[]): string | null {
  const wanted = words(name);

  if (wanted.length === 0) {
    return null;
  }

  let best: { route: string; score: number } | null = null;

  for (const route of routes) {
    if (route === '/') {
      continue;
    }

    const have = words(route.replace(/:[^/]+/g, ''));
    const score = wanted.filter((word) => have.includes(word)).length;

    if (score > 0 && (!best || score > best.score)) {
      best = { route, score };
    }
  }

  return best?.route ?? null;
}

const slug = (value: string) =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 32) || 'check';

const HOME = '/';
const PHONE_WIDTH = 375;

/*
 * Accessible names of the controls generated apps use to open a "new item"
 * form and to change or remove an item in a list. These describe UI controls,
 * not what the person asked for, and only steer the fallback plan; every step
 * that uses them is soft, so a miss means "not checked", never a failed check.
 */
const OPEN_FORM_NAMES = 'Add|New|Create|+';
const EDIT_NAMES = 'Edit|Rename|Update';
const REMOVE_NAMES = 'Delete|Remove|Trash';

/** Checks every app gets, whatever the plan source: they rely only on facts, not on labels. */
export function baselineChecks(facts: ProjectFacts): QaCheck[] {
  const checks: QaCheck[] = [
    {
      id: 'load',
      title: 'The app opens without errors',
      kind: 'load',
      source: 'files',
      steps: [{ do: 'goto', path: HOME }, { do: 'expectNotBlank' }, { do: 'expectNoErrors' }],
    },
  ];

  if (facts.healthPath) {
    checks.push({
      id: 'health',
      title: 'The server answers its health check',
      kind: 'health',
      source: 'files',
      steps: [{ do: 'request', path: facts.healthPath, status: 200 }],
    });
  }

  checks.push({
    id: 'mobile',
    title: 'It fits a phone screen',
    kind: 'mobile',
    source: 'files',
    steps: [
      { do: 'viewport', width: PHONE_WIDTH },
      { do: 'goto', path: HOME },
      { do: 'expectNotBlank' },
      { do: 'expectNoOverflow' },
    ],
  });

  if (facts.darkMode) {
    checks.push({
      id: 'dark-mode',
      title: 'Text is readable in dark mode',
      kind: 'dark-mode',
      source: 'files',
      steps: [{ do: 'scheme', scheme: 'dark' }, { do: 'goto', path: HOME }, { do: 'expectReadable' }],
    });
  }

  return checks;
}

/** Most goals one brief can list per section (brief.ts caps screens and criteria at 10). */
export const MAX_GOALS = 10;

/** Words used in the app's screens (not its server), camelCase split, for finding brief goals in the code. */
export function uiWords(files: Record<string, string>): Set<string> {
  const found = new Set<string>();

  for (const [file, content] of sourceFiles(files)) {
    if (/(^|\/)(server|api|backend)\//.test(file)) {
      continue;
    }

    for (const word of words(`${file} ${content}`.replace(/([a-z])([A-Z])/g, '$1 $2'))) {
      found.add(word);
    }
  }

  return found;
}

/*
 * Whether the code has something for a screen: a route that matches its name,
 * or every distinctive word of its name somewhere in the screens' code.
 * Deliberately simple; the model-written plan judges this from the code itself.
 */
export function screenInCode(name: string, routes: string[], code: Set<string>): boolean {
  if (routeForScreen(name, routes)) {
    return true;
  }

  const all = words(name);
  const wanted = all.filter((word) => word.length >= 4);
  const required = wanted.length > 0 ? wanted : all;

  if (required.length === 0) {
    return true;
  }

  const have = required.filter((word) => code.has(word)).length;

  return have === required.length || (required.length >= 3 && have >= required.length - 1);
}

export const missingNote = (goal: string) => `Missing: ${goal}`;

function screenGoalCheck(screen: string, facts: ProjectFacts, code: Set<string>): QaCheck {
  const name = shortName(screen) || screen.slice(0, 40);
  const id = `screen-${slug(name)}`;

  if (!screenInCode(name, facts.routes, code)) {
    return { id, title: `The ${name} screen`, kind: 'screen', source: 'brief', goal: screen, missing: true, steps: [] };
  }

  const route = routeForScreen(name, facts.routes);

  // Reachable by its route when the code has one, else by its link.
  return {
    id,
    title: `The ${name} screen opens`,
    kind: 'screen',
    source: 'brief',
    goal: screen,
    steps: route
      ? [{ do: 'goto', path: route }, { do: 'expectNotBlank' }, { do: 'expectNoErrors' }]
      : [
          { do: 'goto', path: HOME },
          { do: 'click', name, soft: true },
          { do: 'expectNotBlank' },
          { do: 'expectNoErrors' },
        ],
  };
}

function criterionGoalCheck(criterion: string, missing: boolean): QaCheck {
  return {
    id: `criterion-${slug(criterion)}`,
    title: criterion.slice(0, 90),
    kind: 'criterion',
    criterion,
    goal: criterion,
    ...(missing ? { missing: true } : {}),
    source: 'brief',
    steps: [],
  };
}

const normalize = (value: string) =>
  value
    .toLowerCase()
    .replace(/\*\*/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** The brief goal a model check names, matched loosely (the model may shorten or reword the line a little). */
export function matchGoal(text: string | undefined, goals: string[]): string | undefined {
  if (!text) {
    return undefined;
  }

  const wanted = normalize(text);

  if (!wanted) {
    return undefined;
  }

  return (
    goals.find((goal) => normalize(goal) === wanted) ??
    goals.find((goal) => normalize(shortName(goal)) === normalize(shortName(text))) ??
    goals.find((goal) => normalize(goal).startsWith(wanted) || wanted.startsWith(normalize(goal)))
  );
}

/** The brief's goals: every screen and every "Done when" line. */
export function briefGoals(brief: QaBrief | null): string[] {
  return [...(brief?.screens ?? []).slice(0, MAX_GOALS), ...(brief?.criteria ?? []).slice(0, MAX_GOALS)];
}

/** A plan from the brief and the files alone, used when the model can't write one. */
export function deterministicQaPlan(input: { brief: QaBrief | null; files: Record<string, string> }): QaPlan {
  const facts = projectFacts(input.files);
  const checks = baselineChecks(facts);
  const brief = input.brief;

  const code = uiWords(input.files);
  const screens = (brief?.screens ?? []).slice(0, MAX_GOALS);
  const screenChecks = screens.map((screen) => screenGoalCheck(screen, facts, code));
  const nothingBuilt = screenChecks.length > 0 && screenChecks.every((check) => check.missing);

  checks.push(...screenChecks);

  if (facts.hasForms) {
    const flow = brief?.flows[0] ? shortName(brief.flows[0]) : '';
    checks.push({
      id: 'main-flow',
      title: flow ? `${flow}: add, see, change and remove an item` : 'Add, see, change and remove an item',
      kind: 'flow',
      source: brief?.flows.length ? 'brief' : 'files',
      steps: [
        { do: 'goto', path: HOME },
        { do: 'click', name: OPEN_FORM_NAMES, optional: true },
        { do: 'fillForm', value: '{token}', soft: true },
        { do: 'submit', soft: true },
        { do: 'expectText', text: '{token}', soft: true },
        { do: 'click', name: EDIT_NAMES, near: '{token}', soft: true },
        { do: 'fillForm', value: '{token2}', soft: true },
        { do: 'submit', soft: true },
        { do: 'expectText', text: '{token2}', soft: true },
        { do: 'click', name: REMOVE_NAMES, near: '{token2}', soft: true },
        { do: 'expectText', text: '{token2}', absent: true },
        { do: 'expectNoErrors' },
      ],
    });

    checks.push({
      id: 'saved',
      title: 'What you add is still there after a reload',
      kind: 'persistence',
      source: 'files',
      steps: [
        { do: 'goto', path: HOME },
        { do: 'click', name: OPEN_FORM_NAMES, optional: true },
        { do: 'fillForm', value: '{token}', soft: true },
        { do: 'submit', soft: true },
        { do: 'expectText', text: '{token}', soft: true },
        ...(facts.fullStack ? [{ do: 'expectSavedOnServer' } as const] : []),
        { do: 'reload' },
        { do: 'expectText', text: '{token}' },
        { do: 'click', name: REMOVE_NAMES, near: '{token}', optional: true },
      ],
    });

    checks.push({
      id: 'form-validation',
      title: 'Forms catch missing or wrong input',
      kind: 'form',
      source: 'files',
      steps: [
        { do: 'goto', path: HOME },
        { do: 'click', name: OPEN_FORM_NAMES, optional: true },
        { do: 'expectValidation', soft: true },
      ],
    });
  }

  if (brief?.screens.length || facts.hasForms) {
    checks.push({
      id: 'empty-state',
      title: 'Empty lists explain what to do',
      kind: 'empty-state',
      source: 'files',
      steps: [{ do: 'expectEmptyStateInCode', soft: !facts.hasForms }],
    });
  }

  /*
   * Acceptance criteria the fallback can't turn into steps are listed as not
   * checked, unless none of the brief's screens exist: then nothing that
   * meets them can be there either.
   */
  for (const criterion of (brief?.criteria ?? []).slice(0, MAX_GOALS)) {
    checks.push(criterionGoalCheck(criterion, nothingBuilt));
  }

  return { checks: capChecks(uniqueIds(checks)), source: 'deterministic' };
}

/** Every goal check stays (each brief goal must be reported); other checks are capped. */
function capChecks(checks: QaCheck[]) {
  const room = Math.max(MAX_CHECKS + 4 - checks.filter((check) => check.goal).length, 6);

  let others = 0;

  return checks.filter((check) => check.goal || others++ < room);
}

function uniqueIds(checks: QaCheck[]) {
  const seen = new Map<string, number>();

  return checks.map((check) => {
    const count = seen.get(check.id) ?? 0;
    seen.set(check.id, count + 1);

    return count === 0 ? check : { ...check, id: `${check.id}-${count + 1}` };
  });
}

/** The model's JSON, tolerating a code fence or text around it. */
export function parseModelQaPlan(textValue: string): QaCheckInput[] | null {
  const start = textValue.indexOf('{');
  const end = textValue.lastIndexOf('}');

  if (start < 0 || end <= start) {
    return null;
  }

  try {
    const parsed = modelQaPlanSchema.safeParse(JSON.parse(textValue.slice(start, end + 1)));
    return parsed.success && parsed.data.checks.length > 0 ? parsed.data.checks : null;
  } catch {
    return null;
  }
}

const MODEL_KINDS: QaKind[] = ['screen', 'flow', 'form', 'persistence', 'criterion', 'empty-state'];

/*
 * The model's checks for screens, flows and forms (it knows the real labels)
 * on top of the baseline. Kinds the model left out come from the fallback.
 */
export function mergeQaPlan(input: {
  model: QaCheckInput[] | null;
  brief: QaBrief | null;
  files: Record<string, string>;
}): QaPlan {
  const fallback = deterministicQaPlan({ brief: input.brief, files: input.files });

  if (!input.model?.length) {
    return fallback;
  }

  const facts = projectFacts(input.files);
  const goals = briefGoals(input.brief);

  const fromModel: QaCheck[] = input.model
    .filter(
      (check) =>
        MODEL_KINDS.includes(check.kind) && (check.steps.length > 0 || check.kind === 'criterion' || check.missing),
    )
    .map((check) => {
      const goal = matchGoal(check.goal ?? check.criterion, goals) ?? check.goal;
      const missing = Boolean(check.missing && goal);

      return {
        id: check.id ? `m-${check.id}` : `m-${slug(check.title)}`,
        title: check.title,
        kind: check.kind,
        criterion: check.criterion,
        ...(goal ? { goal } : {}),
        ...(missing ? { missing } : {}),
        steps: missing ? [] : check.steps,
        source: 'model' as const,
      };
    });

  if (fromModel.length === 0) {
    return fallback;
  }

  // Brief goals the model left out keep the fallback's check, so every goal is reported.
  const coveredGoals = new Set(fromModel.flatMap((check) => (check.goal ? [check.goal] : [])));
  const covered = new Set(fromModel.filter((check) => !check.goal).map((check) => check.kind));

  const rest = fallback.checks.filter((check) =>
    check.goal
      ? !coveredGoals.has(check.goal)
      : !MODEL_KINDS.includes(check.kind) || (!covered.has(check.kind) && check.kind !== 'criterion'),
  );

  const baseline = new Set(baselineChecks(facts).map((check) => check.id));

  const checks = [
    ...rest.filter((check) => baseline.has(check.id)),
    ...fromModel,
    ...rest.filter((check) => !baseline.has(check.id)),
  ];

  return { checks: capChecks(uniqueIds(checks)), source: 'model' };
}

/*
 * The UI code the model reads to write precise steps: entry and route files
 * first, then components, capped so the request stays small.
 */
export function qaFilesDigest(files: Record<string, string>, maxChars = 24_000) {
  const sources = sourceFiles(files).filter(([file]) => !/(^|\/)(server|api|backend)\//.test(file));

  const rank = (file: string) =>
    /(App|main|index|routes?|router|layout)\.(tsx|jsx|vue|svelte)$/.test(file)
      ? 0
      : /(pages|routes|app|views|screens)\//.test(file)
        ? 1
        : /components\//.test(file)
          ? 2
          : 3;

  const ordered = sources.sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b));
  const parts: string[] = [`Files: ${Object.keys(files).slice(0, 120).join(', ')}`];

  let used = parts[0].length;

  for (const [file, content] of ordered) {
    const body = content.length > 4000 ? `${content.slice(0, 4000)}\n…` : content;
    const part = `\n--- ${file}\n${body}`;

    if (used + part.length > maxChars) {
      break;
    }

    parts.push(part);
    used += part.length;
  }

  return parts.join('\n');
}
