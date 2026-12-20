/*
 * Messages made in memory never pass through load-time migration, so
 * createMessage writes both layouts at once. These cases read the result
 * back through the shared readers and through live.
 */
import * as fc from 'fast-check';
import { expect, it, describe } from 'vitest';
import * as mm from './messageMigration';
import * as live from '~/lib/common/messages/conversation';

describe('createMessage writes both layouts', () => {
  it('stores the words as string content and as a single text part', () => {
    const made = live.createMessage({ id: 'cm-1', role: 'user', text: 'paint it teal' });

    expect([made.id, made.role, made.content]).toEqual(['cm-1', 'user', 'paint it teal']);
    expect(made.parts).toStrictEqual([{ type: 'text', text: 'paint it teal' }]);
    expect(live.getMessageText(made)).toBe('paint it teal');
    expect(live.getFirstTextPart(made)).toBe('paint it teal');
  });

  it('is never classed as v4, so loading cannot migrate it a second time', () => {
    const made = live.createMessage({ role: 'assistant', text: 'ok' });

    expect(mm.isLegacyV4Message(made)).toBe(false);
  });

  it('invents a distinct string id when the caller gives none', () => {
    const ids = new Set(Array.from({ length: 25 }, () => live.createMessage({ role: 'system', text: 's' }).id));

    expect(ids.size).toBe(25);
    expect([...ids].every((value) => typeof value === 'string' && value.length > 0)).toBe(true);
  });

  it('puts flags in metadata and repeats them as v4 annotations', () => {
    const made = live.createMessage({ role: 'assistant', text: 'quiet', flags: ['no-store', 'hidden'] });

    expect(live.getMessageFlags(made)).toEqual(['no-store', 'hidden']);
    expect(made.annotations).toEqual(['no-store', 'hidden']);
    expect(live.hasMessageFlag(made, 'hidden')).toBe(true);
  });

  it('leaves metadata and annotations off when no flags are given', () => {
    const plain = live.createMessage({ role: 'user', text: 'nothing special' });
    const emptyFlags = live.createMessage({ role: 'user', text: 'nothing special', flags: [] });

    for (const made of [plain, emptyFlags]) {
      expect(made.metadata).toBeUndefined();
      expect('annotations' in made).toBe(false);
    }
  });

  it('uses an empty parts list for empty text instead of a blank part', () => {
    const made = live.createMessage({ role: 'assistant', text: '' });

    expect(made.parts).toHaveLength(0);
    expect(made.content).toBe('');
    expect(live.getMessageText(made)).toBe('');
  });

  it('comes out of migrateLegacyMessages exactly as it went in', () => {
    const made = live.createMessage({ id: 'cm-2', role: 'assistant', text: 'reply text', flags: ['hidden'] });
    const [after] = mm.migrateLegacyMessages([made]);

    expect(after).toBe(made);
    expect(after).toEqual(live.createMessage({ id: 'cm-2', role: 'assistant', text: 'reply text', flags: ['hidden'] }));
  });

  it('has no structured annotations unless some were added', () => {
    expect(live.getMessageAnnotations(live.createMessage({ role: 'assistant', text: 'bare' }))).toHaveLength(0);
    expect(live.getMessageAnnotations(live.createMessage({ role: 'assistant', text: 'b', flags: ['hidden'] }))).toEqual(
      [],
    );
  });

  it('reads back the same text and flags for any input', () => {
    const role = fc.constantFrom<'system' | 'user' | 'assistant'>('system', 'user', 'assistant');
    const flagList = fc.uniqueArray(fc.string({ minLength: 1, maxLength: 6 }), { maxLength: 4 });

    fc.assert(
      fc.property(role, fc.string(), flagList, (who, text, flags) => {
        const made = live.createMessage({ role: who, text, flags });

        expect(live.getMessageText(made)).toBe(text);
        expect(live.getMessageFlags(made)).toEqual(flags);
        expect(mm.isLegacyV4Message(made)).toBe(false);
      }),
    );
  });
});
