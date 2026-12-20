import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { dataCheckpointsFrom, rewindSearch, rowKeys } from './transcript-model';

describe('transcript rows', () => {
  it('keys rows by message id', () => {
    expect(rowKeys(['a', 'b'])).toEqual(['a', 'b']);
  });

  it('keeps a row key when older messages are added in front', () => {
    expect(rowKeys(['old', 'a', 'b']).slice(1)).toEqual(rowKeys(['a', 'b']));
  });

  it('always produces unique keys, even for repeated or missing ids', () => {
    fc.assert(
      fc.property(fc.array(fc.option(fc.constantFrom('a', 'b', 'a#1', 'row-1', ''), { nil: undefined })), (ids) => {
        const keys = rowKeys(ids);

        expect(new Set(keys).size).toBe(ids.length);
      }),
    );
  });
});

describe('data checkpoints', () => {
  it('maps message ids to the data each checkpoint kept', () => {
    const kept = dataCheckpointsFrom({ checkpoints: [{ messageId: 'm1', users: 2, records: 30 }] });

    expect(kept.get('m1')).toEqual({ users: 2, records: 30 });
  });

  it('skips malformed rows and bodies', () => {
    expect(dataCheckpointsFrom(null).size).toBe(0);
    expect(dataCheckpointsFrom({ checkpoints: 'nope' }).size).toBe(0);
    expect(dataCheckpointsFrom({ checkpoints: [null, { messageId: 'm', users: '1', records: 2 }] }).size).toBe(0);
  });
});

describe('rewind address', () => {
  it('sets rewindTo and keeps other parameters', () => {
    expect(rewindSearch('?by=record', 'm 1')).toBe('by=record&rewindTo=m+1');
    expect(rewindSearch('?rewindTo=old', 'new')).toBe('rewindTo=new');
  });
});
