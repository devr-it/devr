import { describe, expect, it } from 'vitest';
import { rejectsForcedToolChoice, relaxToolChoice } from './tool-choice';

describe('relaxToolChoice', () => {
  it('knows which models reject a forced choice', () => {
    expect(rejectsForcedToolChoice('claude-opus-5-5')).toBe(true);
    expect(rejectsForcedToolChoice('anthropic/claude-sonnet-5.5')).toBe(true);
    expect(rejectsForcedToolChoice('claude-fable-5-2')).toBe(true);
    expect(rejectsForcedToolChoice('claude-haiku-5-5')).toBe(false);
    expect(rejectsForcedToolChoice('gpt-5.5')).toBe(false);
  });

  it('turns required and named choices into auto for those models', () => {
    expect(relaxToolChoice({ toolChoice: 'required' }, 'claude-opus-5-5').toolChoice).toBe('auto');
    expect(
      relaxToolChoice({ toolChoice: { type: 'tool', toolName: 'build_plan' } }, 'claude-opus-5-5').toolChoice,
    ).toBe('auto');
    expect(relaxToolChoice({ toolChoice: 'none' }, 'claude-opus-5-5').toolChoice).toBe('none');
  });

  it('leaves other models alone', () => {
    expect(relaxToolChoice({ toolChoice: 'required' }, 'gpt-5.5').toolChoice).toBe('required');
  });
});
