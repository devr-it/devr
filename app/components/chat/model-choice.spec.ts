import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { findProvider, parseApiKeys, replaceProviderModels, startingModel } from './model-choice';

const AUTO = 'auto';

describe('startingModel', () => {
  it('moves Anthropic and first-time users to Auto once', () => {
    expect(startingModel({ migrated: false, autoModel: AUTO })).toEqual({
      model: AUTO,
      providerName: 'Anthropic',
      migrateToAuto: true,
    });
    expect(
      startingModel({ savedModel: 'claude-x', savedProvider: 'Anthropic', migrated: false, autoModel: AUTO }),
    ).toMatchObject({ model: AUTO, migrateToAuto: true });
  });

  it('keeps a pick made after the move, or a non-Anthropic pick', () => {
    expect(
      startingModel({ savedModel: 'claude-x', savedProvider: 'Anthropic', migrated: true, autoModel: AUTO }),
    ).toEqual({ model: 'claude-x', providerName: 'Anthropic', migrateToAuto: false });
    expect(startingModel({ savedModel: 'gpt-x', savedProvider: 'OpenAI', migrated: false, autoModel: AUTO })).toEqual({
      model: 'gpt-x',
      providerName: 'OpenAI',
      migrateToAuto: false,
    });
  });

  it('falls back to Auto when no model was saved', () => {
    expect(startingModel({ savedProvider: 'OpenAI', migrated: true, autoModel: AUTO }).model).toBe(AUTO);
  });

  it('migrates at most once', () => {
    fc.assert(
      fc.property(fc.option(fc.string()), fc.option(fc.string()), (savedModel, savedProvider) => {
        const result = startingModel({
          savedModel: savedModel ?? undefined,
          savedProvider: savedProvider ?? undefined,
          migrated: true,
          autoModel: AUTO,
        });
        expect(result.migrateToAuto).toBe(false);
      }),
    );
  });
});

describe('findProvider', () => {
  const active = [{ name: 'Anthropic', from: 'active' }];

  const all = [
    { name: 'Anthropic', from: 'all' },
    { name: 'Google', from: 'all' },
  ];

  it('prefers the active list, then the catalogue', () => {
    expect(findProvider('Anthropic', active, all)?.from).toBe('active');
    expect(findProvider('Google', active, all)?.from).toBe('all');
    expect(findProvider('Nope', active, all)).toBeUndefined();
    expect(findProvider(undefined, active, all)).toBeUndefined();
  });
});

describe('parseApiKeys', () => {
  it('reads string keys and ignores anything else', () => {
    expect(parseApiKeys('{"OpenAI":"sk","Bad":3}')).toEqual({ OpenAI: 'sk' });
    expect(parseApiKeys(undefined)).toEqual({});
    expect(parseApiKeys('[1,2]')).toEqual({});
  });

  it('never throws on a damaged cookie', () => {
    fc.assert(
      fc.property(fc.string(), (raw) => {
        expect(typeof parseApiKeys(raw)).toBe('object');
      }),
    );
  });
});

describe('replaceProviderModels', () => {
  it("swaps one provider's models and keeps the rest", () => {
    const current = [
      { provider: 'A', name: 'a1' },
      { provider: 'B', name: 'b1' },
    ];

    expect(replaceProviderModels(current, 'A', [{ provider: 'A', name: 'a2' }])).toEqual([
      { provider: 'B', name: 'b1' },
      { provider: 'A', name: 'a2' },
    ]);
  });
});

describe('mergeVisualCheckpoints', () => {
  it('lets later edits of a file win and keeps every label', async () => {
    const { mergeVisualCheckpoints } = await import('./useVisualCheckpoints');

    expect(
      mergeVisualCheckpoints([
        { files: { '/a.css': 'one', '/b.css': 'b' }, labels: ['colour'] },
        { files: { '/a.css': 'two' }, labels: ['spacing'] },
      ] as never),
    ).toEqual({ files: { '/a.css': 'two', '/b.css': 'b' }, labels: ['colour', 'spacing'] });
  });
});
