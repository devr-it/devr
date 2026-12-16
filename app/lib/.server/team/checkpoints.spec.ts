import { describe, expect, it } from 'vitest';
import { planQaRestore } from './checkpoints';

const user = (id: string, email: string, role = 'member') => ({
  id,
  email,
  name: '',
  password_hash: 'hash',
  role,
  disabled: false,
  created_at: '2026-12-01T10:00:00.000Z',
  last_login_at: null,
});

const record = (id: string, data: unknown, updated = '2026-12-01T10:00:00.000Z') => ({
  id,
  collection: 'notes',
  owner_id: 'u-person',
  data,
  created_at: '2026-12-01T10:00:00.000Z',
  updated_at: updated,
});

describe('putting Dev data back after a QA run', () => {
  it('removes what the run added and restores what it changed, leaving untouched rows (and their sessions) alone', () => {
    const snapshot = {
      users: [user('u-person', 'person@example.com', 'admin')],
      records: [record('r-groceries', { title: 'Groceries' }), record('r-trip', { title: 'Trip' })],
      file_ids: ['f-person'],
      invite_ids: [],
    };

    const plan = planQaRestore(snapshot, {
      users: [user('u-person', 'person@example.com', 'admin'), user('u-qa', 'qa+1@example.com')],
      records: [
        { id: 'r-groceries', updated_at: '2026-12-01T10:00:00.000Z' },
        { id: 'r-trip', updated_at: '2026-12-15T01:00:00.000Z' }, // the run edited it
        { id: 'r-qa', updated_at: '2026-12-15T01:00:00.000Z' }, // "Devr test 23082"
      ],
      file_ids: ['f-person', 'f-qa'],
      invite_ids: ['i-qa'],
    });

    expect(plan).toEqual({
      deleteUsers: ['u-qa'],
      putUsers: [],
      deleteRecords: ['r-qa'],
      putRecords: [snapshot.records[1]],
      deleteFiles: ['f-qa'],
      deleteInvites: ['i-qa'],
    });
  });

  it('brings back a row the run deleted and a user it changed', () => {
    const person = user('u-person', 'person@example.com', 'admin');

    const plan = planQaRestore(
      { users: [person], records: [record('r-1', { title: 'Keep' })], file_ids: [], invite_ids: [] },
      { users: [{ ...person, role: 'member' }], records: [], file_ids: [], invite_ids: [] },
    );

    expect(plan.putUsers).toEqual([person]);
    expect(plan.putRecords.map((row) => row.id)).toEqual(['r-1']);
    expect(plan.deleteUsers).toEqual([]);
  });
});
