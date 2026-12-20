import { describe, expect, it } from 'vitest';
import { callsToApprove, needsApproval, openCallIds, stepIcon, timelineEntries } from './timeline-rows';
import type { AnyPart } from '~/lib/common/messages/conversation';

const tool = (name: string, id: string, state: string, extra: Record<string, unknown> = {}): AnyPart => ({
  type: 'tool-' + name,
  toolCallId: id,
  state,
  input: {},
  ...extra,
});

describe('timelineEntries', () => {
  it('keeps order and folds every exploration call into one group at the first one', () => {
    const parts = [
      { type: 'text', text: 'Looking.' },
      tool('workspace_read_file', 'r1', 'output-available', { output: {} }),
      tool('workspace_write_file', 'w1', 'output-available', { output: {} }),
      tool('workspace_search_content', 's1', 'output-available', { output: {} }),
      { type: 'text', text: '   ' },
      { type: 'step-start' },
    ];

    const entries = timelineEntries(parts);
    expect(entries.map((entry) => entry.kind)).toEqual(['prose', 'explored', 'step']);

    const group = entries[1];
    expect(group.kind === 'explored' && group.parts.map((part) => part.toolCallId)).toEqual(['r1', 's1']);
    expect(group.kind === 'explored' && group.summary).toBe('Explored 1 read, 1 search');
    expect(entries[2].key).toBe('w1');
  });

  it('strips action markup from prose', () => {
    const entries = timelineEntries([{ type: 'text', text: 'Hi<devrAction type="file">x</devrAction>' }]);
    expect(entries).toEqual([{ kind: 'prose', key: 'text-0', markdown: 'Hi' }]);
  });
});

describe('stepIcon', () => {
  it('shows outcome first, then a spinner while running', () => {
    expect(stepIcon(tool('x', 'a', 'output-available', { output: {} }), false)).toContain('check-circle');
    expect(stepIcon(tool('x', 'a', 'output-error', { errorText: 'no' }), false)).toContain('x-circle');
    expect(stepIcon(tool('x', 'a', 'input-streaming'), false)).toBe('i-svg-spinners:90-ring-with-bg');
    expect(stepIcon(tool('x', 'a', 'input-available'), true)).toBe('i-svg-spinners:90-ring-with-bg');
  });
});

describe('approval', () => {
  it('asks only for waiting calls outside full access', () => {
    expect(needsApproval(tool('search_docs', 'a', 'input-available'), false)).toBe(true);
    expect(needsApproval(tool('search_docs', 'a', 'input-available'), true)).toBe(false);
    expect(needsApproval(tool('search_docs', 'a', 'output-available', { output: {} }), false)).toBe(false);
  });

  it('lists waiting calls not yet handled', () => {
    const parts = [
      tool('search_docs', 'a', 'input-available'),
      tool('search_docs', 'b', 'input-available'),
      tool('search_docs', 'c', 'output-available', { output: {} }),
    ];
    expect(callsToApprove(parts, new Set(['a']))).toEqual([{ tool: 'search_docs', toolCallId: 'b' }]);
  });

  it('collects ids of calls without results', () => {
    const ids = openCallIds([tool('x', 'a', 'input-available'), tool('x', 'b', 'output-available', { output: {} })]);
    expect(ids.has('a')).toBe(true);
  });
});
