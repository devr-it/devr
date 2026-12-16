import { it, describe, expect } from 'vitest';
import * as webTools from './prompt-web-tools';
import * as workstyle from './prompt-workstyle';

const research = (browserUseToolNames: string[], webToolNames: string[]) =>
  webTools.getWebResearchInstructions({ webToolNames, browserUseToolNames });

describe('getWebResearchInstructions', () => {
  it('sends everyday research through Browser Use when built-in search is off', () => {
    const text =
      workstyle.withDevelopmentCommentaryWorkstyle('Discuss mode base') + research(['run_browser', 'poll'], []);

    expect(text).toContain('run_browser, poll');
    expect(text).toContain('no special wording from the user is needed');
    expect(text).toContain('Research can happen at any stage in Build or Discuss mode');
    expect(text.includes('web_search')).toBe(false);
    expect(text.includes('web_fetch')).toBe(false);
  });

  it('lists just the built-in tools that exist when Browser Use is off', () => {
    const text = research([], ['web_fetch']);

    expect(text).toContain('Its available tools are: web_fetch.');
    expect(text.includes('Browser Use Cloud is enabled')).toBe(false);
    expect(text.includes('Built-in Web Search is disabled')).toBe(false);
  });

  it('says research is unavailable when neither source is enabled', () => {
    const text = research([], []);

    expect(text).toContain('No web research tools are available');
    expect(text).toContain('Built-in Web Search is disabled or unavailable');
    expect(text.includes('Browser Use Cloud is enabled')).toBe(false);
  });

  it('wraps the guidance in a single web_research_tools block', () => {
    const text = research(['a_tool'], ['b_tool']);
    const lines = text.split('\n');

    expect(lines[0]).toBe('<web_research_tools>');
    expect(lines.at(-1)).toBe('</web_research_tools>');
    expect(text).not.toContain('no special wording');
  });
});
