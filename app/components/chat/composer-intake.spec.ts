import { describe, expect, it } from 'vitest';
import { clipboardImages, promptFromEvent, SEND_PROMPT_EVENT } from './composer-intake';

const item = (type: string, file: File | null) => ({ type, getAsFile: () => file });

describe('clipboardImages', () => {
  it('keeps image files only', () => {
    const picture = new File(['x'], 'a.png', { type: 'image/png' });
    expect(clipboardImages([item('text/plain', null), item('image/png', picture), item('image/jpeg', null)])).toEqual([
      picture,
    ]);
  });
});

describe('promptFromEvent', () => {
  it('accepts non-blank strings only', () => {
    expect(promptFromEvent(new CustomEvent(SEND_PROMPT_EVENT, { detail: 'Fix it' }))).toBe('Fix it');
    expect(promptFromEvent(new CustomEvent(SEND_PROMPT_EVENT, { detail: '   ' }))).toBeNull();
    expect(promptFromEvent(new CustomEvent(SEND_PROMPT_EVENT, { detail: 42 }))).toBeNull();
  });
});
