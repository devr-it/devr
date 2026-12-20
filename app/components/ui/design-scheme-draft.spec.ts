import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { draftFromScheme, draftSummary, featureCardLook, toggled } from './design-scheme-draft';
import { defaultDesignScheme, designFeatures } from '~/types/design-scheme';

describe('draftFromScheme', () => {
  it('starts from the defaults when nothing is saved, as a copy', () => {
    const draft = draftFromScheme();

    expect(draft).toEqual(defaultDesignScheme);
    draft.palette.primary = '#000000';
    draft.features.push('shadow');
    expect(defaultDesignScheme.palette.primary).not.toBe('#000000');
    expect(defaultDesignScheme.features).not.toContain('shadow');
  });

  it('lays saved colours over the defaults and keeps saved lists, even empty ones', () => {
    const draft = draftFromScheme({ palette: { primary: '#123456', brand: '#abcdef' }, features: [], font: ['serif'] });

    expect(draft.palette).toEqual({ ...defaultDesignScheme.palette, primary: '#123456', brand: '#abcdef' });
    expect(draft.features).toEqual([]);
    expect(draft.font).toEqual(['serif']);
  });
});

describe('toggled', () => {
  it('adds a missing key, removes a present one, and is its own inverse', () => {
    fc.assert(
      fc.property(fc.uniqueArray(fc.string()), fc.string(), (list, key) => {
        const once = toggled(list, key);

        expect(once.includes(key)).toBe(!list.includes(key));
        expect(toggled(once, key).sort()).toEqual([...list].sort());
      }),
    );
  });
});

describe('draftSummary', () => {
  it('counts colours, fonts and features', () => {
    expect(draftSummary(draftFromScheme())).toBe('11 colors • 1 fonts • 1 features');
  });
});

describe('featureCardLook', () => {
  it('previews each feature on its own card', () => {
    expect(featureCardLook('rounded', true).className).toContain('rounded-3xl');
    expect(featureCardLook('rounded', false).className).toContain('rounded-xl');
    expect(featureCardLook('border', true).className).toContain('border-3');
    expect(featureCardLook('border', false).className).toContain('border-2');
    expect(featureCardLook('shadow', true).className).toContain('shadow-xl');
    expect(featureCardLook('gradient', true).style?.background).toContain('linear-gradient');
    expect(featureCardLook('gradient', false).style?.background).toBe('var(--devr-elements-bg-depth-3)');
  });

  it('gives an inline style only to the gradient card', () => {
    for (const { key } of designFeatures) {
      for (const selected of [true, false]) {
        expect(featureCardLook(key, selected).style === undefined, key).toBe(key !== 'gradient');
      }
    }
  });
});
