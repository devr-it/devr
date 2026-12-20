import type { UIMessage } from 'ai';
import { describe, expect, it } from 'vitest';
import { changesProject, numberCheckpoints } from './checkpoints';

const text = (id: string, role: 'user' | 'assistant', value: string): UIMessage =>
  ({ id, role, parts: [{ type: 'text', text: value }] }) as UIMessage;

describe('checkpoints', () => {
  it('counts artifacts and agent file writes as changes, not plain answers', () => {
    expect(changesProject(text('a', 'assistant', 'Done <devrArtifact id="x" title="App">'))).toBe(true);
    expect(changesProject(text('b', 'assistant', 'Here is how it works.'))).toBe(false);
    expect(changesProject(text('c', 'user', '<devrArtifact'))).toBe(false);
    expect(
      changesProject({
        id: 'd',
        role: 'assistant',
        parts: [{ type: 'tool-workspace_write_file' }],
      } as unknown as UIMessage),
    ).toBe(true);
    expect(
      changesProject({
        id: 'e',
        role: 'assistant',
        parts: [{ type: 'tool-workspace_read_file' }],
      } as unknown as UIMessage),
    ).toBe(false);
  });

  it('numbers checkpoints in order and marks the last as current', () => {
    const map = numberCheckpoints([
      text('u1', 'user', 'build'),
      text('a1', 'assistant', '<devrArtifact id="1">'),
      text('a2', 'assistant', 'just talking'),
      text('a3', 'assistant', '<devrArtifact id="2">'),
    ]);

    expect([...map.entries()]).toEqual([
      ['a1', { number: 1, latest: false }],
      ['a3', { number: 2, latest: true }],
    ]);
  });
});
