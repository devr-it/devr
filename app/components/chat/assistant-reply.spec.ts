import { describe, expect, it } from 'vitest';
import {
  continueBuildPrompt,
  readContextFiles,
  readSummary,
  readUsage,
  relativeToProject,
  usageTooltip,
} from './assistant-reply';

describe('assistant reply data', () => {
  it('reads usage flattened onto the annotation or nested under value', () => {
    const counts = { promptTokens: 10, completionTokens: 5, totalTokens: 15 };

    expect(readUsage([{ type: 'usage', ...counts }])).toEqual({ ...counts, cacheReadTokens: 0 });
    expect(readUsage([{ type: 'usage', value: { ...counts, cacheReadTokens: 4 } }])).toEqual({
      ...counts,
      cacheReadTokens: 4,
    });
  });

  it('ignores missing or incomplete usage', () => {
    expect(readUsage([])).toBeUndefined();
    expect(readUsage([{ type: 'usage', promptTokens: 1, totalTokens: 2 }])).toBeUndefined();
    expect(readUsage([{ type: 'usage', promptTokens: 1, completionTokens: 'x', totalTokens: 2 }])).toBeUndefined();
  });

  it('describes usage, mentioning the cache only when it helped', () => {
    expect(usageTooltip({ promptTokens: 1, completionTokens: 2, totalTokens: 3, cacheReadTokens: 0 })).toBe(
      'prompt: 1, completion: 2',
    );
    expect(usageTooltip({ promptTokens: 1, completionTokens: 2, totalTokens: 3, cacheReadTokens: 9 })).toBe(
      'prompt: 1, completion: 2, reused from cache: 9',
    );
  });

  it('reads the summary and context files the server attached', () => {
    const notes = [
      { type: 'chatSummary', summary: 'Built a shop' },
      { type: 'codeContext', files: ['/home/project/a.ts', 3, 'b.ts'] },
    ];

    expect(readSummary(notes)).toBe('Built a shop');
    expect(readContextFiles(notes)).toEqual(['/home/project/a.ts', 'b.ts']);
    expect(readSummary([{ type: 'chatSummary', summary: '' }])).toBeUndefined();
    expect(readContextFiles([])).toBeUndefined();
  });

  it('shows paths relative to the project folder', () => {
    expect(relativeToProject('/home/project/src/a.ts', '/home/project')).toBe('src/a.ts');
    expect(relativeToProject('/src/a.ts', '/home/project')).toBe('src/a.ts');
    expect(relativeToProject('src/a.ts', '/home/project')).toBe('src/a.ts');
  });

  it('tags the continue prompt with the model and provider', () => {
    expect(continueBuildPrompt('m1', 'P', 'Keep going')).toBe('[Model: m1]\n\n[Provider: P]\n\nKeep going');
  });
});
