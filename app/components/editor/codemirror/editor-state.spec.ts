import { EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { externalEdit, flashLockNotice, lockEditing, lockExtensions, lockReason } from './editor-state';

const fresh = () => EditorState.create({ doc: 'hello', extensions: lockExtensions });

describe('editor read-only state', () => {
  it('starts editable with no reason', () => {
    const state = fresh();

    expect(state.field(lockReason)).toBeNull();
    expect(state.readOnly).toBe(false);
  });

  it('turns read-only while a reason is set and back when cleared', () => {
    const locked = fresh().update({ effects: lockEditing.of('This file is locked') }).state;

    expect(locked.readOnly).toBe(true);
    expect(locked.field(lockReason)).toBe('This file is locked');

    const unlocked = locked.update({ effects: lockEditing.of(null) }).state;
    expect(unlocked.readOnly).toBe(false);
  });

  it('keeps the last reason when several arrive in one transaction', () => {
    const state = fresh().update({ effects: [lockEditing.of('first'), lockEditing.of('second')] }).state;
    expect(state.field(lockReason)).toBe('second');
  });

  it('keeps the reason across unrelated transactions', () => {
    const locked = fresh().update({ effects: lockEditing.of('busy') }).state;
    const moved = locked.update({ selection: { anchor: 2 }, effects: flashLockNotice.of(true) }).state;

    expect(moved.field(lockReason)).toBe('busy');
  });

  it('tags prop-driven edits so they can be told apart', () => {
    const transaction = fresh().update({ changes: { from: 0, insert: 'x' }, annotations: externalEdit.of(true) });

    expect(transaction.annotation(externalEdit)).toBe(true);
    expect(
      fresh()
        .update({ changes: { from: 0, insert: 'y' } })
        .annotation(externalEdit),
    ).toBeUndefined();
  });
});
