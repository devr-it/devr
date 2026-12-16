import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { composerPlaceholder, draftIsSendable, keyAction, partitionImages, sendButtonAction } from './composer-input';

describe('keyAction', () => {
  it('acts only on a plain Enter, stopping when busy and sending otherwise', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('Enter', 'Escape', 'a', 'Tab'),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        (key, shiftKey, isComposing, busy) => {
          const action = keyAction({ key, shiftKey, isComposing, busy });
          const plainEnter = key === 'Enter' && !shiftKey && !isComposing;

          expect(action).toBe(plainEnter ? (busy ? 'stop' : 'send') : 'none');
        },
      ),
    );
  });
});

describe('send button', () => {
  it('is sendable with any text, upload, document or terminal context', () => {
    const empty = { input: '', uploadCount: 0, documentCount: 0, terminalContextCount: 0 };

    expect(draftIsSendable(empty)).toBe(false);
    expect(draftIsSendable({ ...empty, input: 'x' })).toBe(true);
    expect(draftIsSendable({ ...empty, uploadCount: 1 })).toBe(true);
    expect(draftIsSendable({ ...empty, documentCount: 1 })).toBe(true);
    expect(draftIsSendable({ ...empty, terminalContextCount: 1 })).toBe(true);
  });

  it('stops while busy, whether or not there is a draft', () => {
    fc.assert(
      fc.property(fc.boolean(), fc.boolean(), (busy, sendable) => {
        expect(sendButtonAction({ busy, sendable })).toBe(busy ? 'stop' : sendable ? 'send' : 'none');
      }),
    );
  });
});

describe('composerPlaceholder', () => {
  it('explains plan mode, and mentions @ only for teams', () => {
    expect(composerPlaceholder({ chatMode: 'discuss', team: true })).toContain('plan it with you');
    expect(composerPlaceholder({ chatMode: 'build', team: true })).toContain('Type @');
    expect(composerPlaceholder({ chatMode: 'build', team: false })).not.toContain('@');
    expect(composerPlaceholder({ team: false })).toBe('Describe what to build or change.');
  });
});

describe('partitionImages', () => {
  it('splits by media type and keeps every file exactly once', () => {
    fc.assert(
      fc.property(
        fc.array(fc.record({ type: fc.constantFrom('image/png', 'image/jpeg', 'application/zip', '') })),
        (files) => {
          const { images, rejected } = partitionImages(files);

          expect(images.length + rejected.length).toBe(files.length);
          expect(images.every((file) => file.type.startsWith('image/'))).toBe(true);
          expect(rejected.some((file) => file.type.startsWith('image/'))).toBe(false);
        },
      ),
    );
  });
});
