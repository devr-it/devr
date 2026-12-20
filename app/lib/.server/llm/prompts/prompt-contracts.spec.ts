import { describe, expect, it } from 'vitest';
import { getWebResearchInstructions } from '~/lib/.server/llm/prompts/prompt-web-tools';
import { withDevelopmentCommentaryWorkstyle } from '~/lib/.server/llm/prompts/prompt-workstyle';
import {
  AGENT_MODE_WORKFLOW,
  assembleSystemPrompt,
  contextBufferSection,
  joinSystemPrompt,
  lockedFilesSection,
} from '~/lib/.server/llm/prompts/system-prompt';
import {
  BRIEF_SYSTEM,
  ENHANCER_SYSTEM,
  SUGGESTIONS_SYSTEM,
  TEAM_BUILD_RULES,
  TEAM_PLAN_RULES,
  buildEnhancerPrompt,
} from '~/lib/.server/llm/prompts/team-prompts';
import starterTemplates from '~/lib/.server/starter-templates.json';
import { LIBRARY_SEEDS } from '~/lib/.server/team/library-seeds';
import { getAgentLoopInstructions, getAgentLoopProgress } from '~/lib/common/planning/agentLoop';
import { getProjectToolPrompt } from '~/lib/common/prompts/build-prompt';
import { CONTINUE_PROMPT, getSystemPrompt } from '~/lib/common/prompts/build-prompt';
import { IMPLEMENT_AUTO_EXAMPLE, discussPrompt } from '~/lib/common/prompts/discuss-prompt';
import { autoFixMessage } from '~/lib/team/auto-fix';
import { STACK_IDS, briefPrompt } from '~/lib/team/build-brief';
import { nowPrompt } from '~/lib/team/now';
import { implementAction } from '~/lib/team/plan-approval';

/*
 * Contracts every prompt Devr sends must keep. They pin product decisions
 * (no made-up records, real storage, the plan-approval action) and guard
 * against old text creeping back (seeded data, shouting, other brands).
 */

const options = { cwd: '/home/project', allowedHtmlElements: [], modificationTagName: 'modifications' };
const buildPrompt = withDevelopmentCommentaryWorkstyle(getProjectToolPrompt(options));

const templatePrompts = Object.entries(starterTemplates as Record<string, Array<{ path: string; content: string }>>)
  .map(([name, files]) => [name, files.find((file) => file.path === '.devr/prompt')?.content ?? ''] as const)
  .filter(([, content]) => content.length > 0);

const livePrompts: Array<[string, string]> = [
  ['build prompt', buildPrompt],
  ['legacy build prompt', getSystemPrompt(options.cwd)],
  ['plan prompt', discussPrompt()],
  ['team build rules', TEAM_BUILD_RULES],
  ['team plan rules', TEAM_PLAN_RULES],
  ['agent mode', AGENT_MODE_WORKFLOW],
  ['brief system', BRIEF_SYSTEM],
  ['enhancer', `${ENHANCER_SYSTEM}\n${buildEnhancerPrompt('a CRM')}`],
  ['suggestions', SUGGESTIONS_SYSTEM],
  ['continue', CONTINUE_PROMPT],
  ['auto-fix', autoFixMessage({ type: 'preview', title: 't', description: 'd', content: 'c', source: 'preview' }, 1)],
  ...STACK_IDS.flatMap((stack): Array<[string, string]> => [
    [`brief ${stack} first`, briefPrompt({ stack, mvp: true }, 1)],
    [`brief ${stack} later`, briefPrompt({ stack, mvp: true }, 3)],
  ]),
  ...LIBRARY_SEEDS.map((seed): [string, string] => [
    `seed ${seed.seedKey}`,
    `${seed.description}\n${seed.instructions}`,
  ]),
  ...templatePrompts.map(([name, content]): [string, string] => [`template ${name}`, content]),
];

const sentences = (text: string) => text.split(/(?<=[.;:!?])\s+|\n/);
const forbids = (sentence: string) => /\b(never|no|not|only as an option|asks? for)\b/i.test(sentence);

/** Sentences that ask for sample, seed or mock data, rather than forbid or merely offer it. */
function fakeDataInstructions(text: string) {
  return sentences(text).filter(
    (sentence) =>
      /\b(seed(ed)?|sample|mock|demo|dummy|fake)\s+(data|records?|rows?|accounts?|api|responses?|figures)\b/i.test(
        sentence,
      ) && !forbids(sentence),
  );
}

/** Sentences that keep app data in browser storage, rather than forbid it. */
function browserStorageInstructions(text: string) {
  return sentences(text).filter(
    (sentence) =>
      /(store|keep|save|persist)\w* (\w+ ){0,4}in (localStorage|sessionStorage|IndexedDB)|persist for the session/i.test(
        sentence,
      ) && !forbids(sentence),
  );
}

describe('every live prompt', () => {
  it.each(livePrompts)('%s asks for no made-up data', (_name, text) => {
    expect(fakeDataInstructions(text)).toEqual([]);
    expect(text).not.toMatch(/\bseeded\b|lowdb|realistic (seed|sample)|5-10 items minimum/i);
  });

  it.each(livePrompts)('%s never treats browser storage as the database', (_name, text) => {
    expect(browserStorageInstructions(text)).toEqual([]);
  });

  it.each(livePrompts)('%s speaks at a normal volume', (_name, text) => {
    expect(text).not.toMatch(/\b(CRITICAL|IMPORTANT|MANDATORY|ULTRA|MUST|NEVER|ALWAYS|FORBIDDEN)\b/);
    expect(text).not.toMatch(/!!/);
  });

  it.each(livePrompts)('%s states no hard-coded year', (_name, text) => {
    expect(text).not.toMatch(/The year is 20\d\d/i);
  });
});

describe('the build prompt', () => {
  it('states the product bar', () => {
    for (const rule of [
      'product people, not engineers',
      'no made-up records',
      'saved for real',
      'sign-in, and roles',
      'loading, empty and error states',
      'light and dark mode',
      'WCAG AA',
      'plain product language',
    ]) {
      expect(buildPrompt).toContain(rule);
    }
  });

  it('explains the starters, with Full stack as the default and FastAPI for Python work', () => {
    expect(buildPrompt).toMatch(/Full stack \(the default\)[^\n]*Hono[^\n]*Drizzle[^\n]*PGlite/);
    expect(buildPrompt).toMatch(/FastAPI: used when the work needs Python/);
  });

  it('asks the AI to verify its work and fix errors itself', () => {
    expect(buildPrompt).toContain('<verify_your_work>');
    expect(buildPrompt).toContain('Fix problems yourself instead of asking the person');
    expect(buildPrompt).toContain('read their output');
  });

  it('starts the dev server early so the preview shows the app growing, without made-up data', () => {
    expect(buildPrompt).toContain(
      'run the install and the dev server in the same step, on the starter, before building features',
    );
    expect(buildPrompt).toContain('Build in vertical slices');
    expect(buildPrompt).toContain('Never import a file that does not exist yet');
    expect(buildPrompt).toContain('Keep that one dev server running for the whole build');
    expect(buildPrompt).toContain('no made-up records');
  });

  it('keeps the team rules consistent with the starters and the built-in backend', () => {
    expect(TEAM_BUILD_RULES).toContain('A project with its own server');
    expect(TEAM_BUILD_RULES).toContain('A front-end project (no server of its own) uses the Devr built-in backend');
    expect(TEAM_BUILD_RULES).toContain('"only": true');
    expect(TEAM_BUILD_RULES).toContain('Build all of it in this run');
    expect(TEAM_BUILD_RULES).not.toMatch(/custom Express server|Default to Vite \+ React/);

    // The basename regex reaches the model intact.
    expect(TEAM_BUILD_RULES).toContain("pathname.replace(/\\/$/, '')");
  });
});

describe('the plan prompt', () => {
  it('teaches the auto-build action exactly as the client parses it', () => {
    const plan = discussPrompt();

    expect(plan).toContain(IMPLEMENT_AUTO_EXAMPLE);
    expect(implementAction(IMPLEMENT_AUTO_EXAMPLE)).toEqual({
      auto: true,
      message: 'Build the roadmap app from the plan above',
    });
    expect(plan).toContain('in any words or language');
    expect(plan).toContain('never on a first plan');
  });

  it('shows the first-plan action without auto', () => {
    const firstAction = discussPrompt().match(/<devr-quick-action type="implement"(?! auto)[^>]*>/)?.[0] ?? '';

    expect(implementAction(firstAction)).toEqual({ auto: false, message: 'Build the roadmap app from the plan above' });
  });

  it('agrees with the team plan rules and project memory on the plan shape', () => {
    expect(discussPrompt()).toContain('"- [ ]" items');
    expect(TEAM_PLAN_RULES).toContain('Sign in with your Devr account');
    expect(TEAM_PLAN_RULES).not.toContain('auto="true"');
  });
});

describe('system prompt assembly', () => {
  const base = {
    base: buildPrompt,
    teamRules: TEAM_BUILD_RULES,
    agentMode: true,
    webResearch: getWebResearchInstructions({
      browserUseToolNames: [],
      webToolNames: ['research_search', 'research_fetch'],
    }),
  };

  it('keeps the stable part identical when only volatile inputs change', () => {
    const monday = assembleSystemPrompt({
      ...base,
      memory: '<project_memory>v1</project_memory>',
      today: nowPrompt('UTC', new Date('2026-12-14T09:00:00Z')),
    });
    const tuesday = assembleSystemPrompt({
      ...base,
      library: '<team_skills>x</team_skills>',
      memory: '<project_memory>v2</project_memory>',
      context: contextBufferSection('src/App.tsx', 'earlier chat'),
      lockedFiles: lockedFilesSection(['b.ts', 'a.ts']),
      today: nowPrompt('UTC', new Date('2026-12-15T17:30:00Z')),
    });

    expect(tuesday.stable).toBe(monday.stable);
    expect(monday.stable).not.toMatch(/Today is|<project_memory>|<locked_files>/);
    expect(tuesday.volatile).not.toBe(monday.volatile);
  });

  it('puts stable content before volatile content, most volatile last', () => {
    const parts = assembleSystemPrompt({
      ...base,
      library: '<design_direction>d</design_direction>',
      brief: briefPrompt({ stack: 'auto', mvp: true }, 1),
      memory: '<project_memory>m</project_memory>',
      lockedFiles: lockedFilesSection(['a.ts']),
      today: nowPrompt('UTC', new Date('2026-12-14T09:00:00Z')),
    });

    const prompt = joinSystemPrompt(parts);

    const order = [
      '<product_bar>',
      '<team_quality_rules>',
      '<agent_mode_workflow>',
      '<web_research_tools>',
      '<design_direction>',
      '<build_brief>',
      '<project_memory>',
      '<locked_files>',
      '<today>',
    ].map((marker) => prompt.indexOf(marker));

    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(prompt.startsWith(parts.stable)).toBe(true);
  });

  it('writes locked files in a fixed order', () => {
    expect(lockedFilesSection(['src/b.ts', 'src/a.ts', 'src/b.ts'])).toBe(lockedFilesSection(['src/a.ts', 'src/b.ts']));
    expect(lockedFilesSection([])).toBe('');
  });

  it('keeps the fixed prompts free of dates and request ids', () => {
    for (const text of [buildPrompt, discussPrompt(), TEAM_BUILD_RULES, TEAM_PLAN_RULES, AGENT_MODE_WORKFLOW]) {
      expect(text).not.toMatch(/\b20\d\d-\d\d-\d\d\b|Today is|[0-9a-f]{8}-[0-9a-f]{4}-/);
    }
  });
});

describe('agent loop guidance', () => {
  it('asks for a plain-language summary when the task is accepted', () => {
    const ready = getAgentLoopInstructions({ ...getAgentLoopProgress([], false), status: 'ready' } as never);

    expect(ready).toContain('plain words');
  });
});

describe('library skill seeds', () => {
  it('upgrade only from their exact earlier text', () => {
    for (const seed of LIBRARY_SEEDS.filter((item) => item.replaces)) {
      expect(seed.replaces).not.toContain(seed.instructions);
    }
  });
});
