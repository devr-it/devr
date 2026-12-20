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
    expect(text).toContain('does not have to ask for it by name');
    expect(text).toContain('while building or just talking');
    expect(text.includes('research_search')).toBe(false);
    expect(text.includes('research_fetch')).toBe(false);
  });

  it('lists just the built-in tools that exist when Browser Use is off', () => {
    const text = research([], ['research_fetch']);

    expect(text).toContain('Tools: research_fetch.');
    expect(text.includes('Browser Use Cloud is enabled')).toBe(false);
    expect(text.includes('Web search is off')).toBe(false);
  });

  it('says research is unavailable when neither source is enabled', () => {
    const text = research([], []);

    expect(text).toContain('Nothing here can reach the web');
    expect(text).toContain('Web search is off');
    expect(text.includes('Browser Use Cloud is enabled')).toBe(false);
  });

  it('wraps the guidance in a single web_research_tools block', () => {
    const text = research(['a_tool'], ['b_tool']);
    const lines = text.split('\n');

    expect(lines[0]).toBe('<web_research_tools>');
    expect(lines.at(-1)).toBe('</web_research_tools>');
    expect(text).not.toContain('ask for it by name');
  });
});
