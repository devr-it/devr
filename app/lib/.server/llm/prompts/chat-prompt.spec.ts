import { describe, expect, it } from 'vitest';
import { chatPromptSections, type ChatPromptInput } from './chat-prompt';
import { AGENT_MODE_WORKFLOW } from './system-prompt';
import { TEAM_BUILD_RULES, TEAM_PLAN_RULES } from './team-prompts';
import { discussPrompt } from '~/lib/common/prompts/discuss-prompt';

const build = (overrides: Partial<ChatPromptInput> = {}) =>
  chatPromptSections({ chatMode: 'build', projectTools: false, agentWorkflow: false, teamRules: false, ...overrides });

const file = (content: string, isLocked = false) => ({ type: 'file' as const, content, isBinary: false, isLocked });

describe('chatPromptSections', () => {
  it('builds the build prompt with the working style and, when asked, the team rules and agent workflow', () => {
    const plain = build();
    const full = build({ teamRules: true, agentWorkflow: true, instructions: 'WEB-RESEARCH' });

    expect(plain.stable).toContain('<workstyle>');
    expect(plain.stable).not.toContain(TEAM_BUILD_RULES);
    expect(plain.stable).not.toContain(AGENT_MODE_WORKFLOW);
    expect(full.stable).toContain(TEAM_BUILD_RULES);
    expect(full.stable).toContain(AGENT_MODE_WORKFLOW);
    expect(full.stable.endsWith('WEB-RESEARCH')).toBe(true);
    expect(full.stable.indexOf(TEAM_BUILD_RULES)).toBeLessThan(full.stable.indexOf(AGENT_MODE_WORKFLOW));
  });

  it('uses the project-tool prompt when the project tools are on offer', () => {
    expect(build({ projectTools: true }).stable).toContain('<project_mcp_workflow>');
  });

  it('uses the plan prompt in discuss mode, with the plan rules when they apply', () => {
    const plan = chatPromptSections({ chatMode: 'discuss', projectTools: false, agentWorkflow: true, teamRules: true });

    expect(plan.stable.startsWith(discussPrompt())).toBe(true);
    expect(plan.stable).toContain(TEAM_PLAN_RULES);
    expect(plan.stable).not.toContain(AGENT_MODE_WORKFLOW);
    expect(plan.stable).not.toContain(TEAM_BUILD_RULES);
  });

  it('gives a side call only its own instructions', () => {
    const side = chatPromptSections({
      projectTools: false,
      agentWorkflow: false,
      teamRules: true,
      instructions: 'Rewrite the prompt.',
    });

    expect(side.stable).toBe('Rewrite the prompt.');
  });

  it('puts the team guidance, chosen files, summary and locked files in the context layer', () => {
    const sections = build({
      teamGuidance: 'TEAM-LIBRARY',
      contextOptimization: true,
      contextFiles: { '/home/project/src/App.tsx': file('export const App = 1;') },
      summary: 'They asked for a todo app.',
      files: {
        '/home/project/src/b.ts': file('b', true),
        '/home/project/src/a.ts': file('a', true),
        '/home/project/src/open.ts': file('open'),
      },
    });

    expect(sections.context.startsWith('TEAM-LIBRARY')).toBe(true);
    expect(sections.context).toContain('filePath="src/App.tsx"');
    expect(sections.context).toContain('They asked for a todo app.');
    expect(sections.context).toMatch(/- \/home\/project\/src\/a\.ts\n- \/home\/project\/src\/b\.ts/);
    expect(sections.context).not.toContain('open.ts');
    expect(sections.useSummaryForHistory).toBe(true);
    expect(sections.stable).not.toContain('TEAM-LIBRARY');
  });

  it('leaves out the chosen files when context optimization is off or outside build mode', () => {
    const contextFiles = { '/home/project/src/App.tsx': file('x') };

    expect(build({ contextFiles, summary: 's' })).toMatchObject({ context: '', useSummaryForHistory: false });
    expect(
      chatPromptSections({
        chatMode: 'discuss',
        projectTools: false,
        agentWorkflow: false,
        teamRules: false,
        contextFiles,
        contextOptimization: true,
        summary: 's',
      }).useSummaryForHistory,
    ).toBe(false);
  });

  it('keeps the whole history when there is no summary', () => {
    const sections = build({ contextOptimization: true, contextFiles: { '/home/project/a.ts': file('a') } });

    expect(sections.useSummaryForHistory).toBe(false);
    expect(sections.context).toContain('filePath="a.ts"');
  });
});
