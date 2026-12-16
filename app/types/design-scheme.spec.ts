import { describe, expect, it } from 'vitest';
import { defaultDesignScheme, designFeatures, designFonts, paletteRoles } from './design-scheme';

describe('design scheme options', () => {
  it('describes every colour in the default palette, in the same order', () => {
    expect(paletteRoles.map((role) => role.key)).toEqual(Object.keys(defaultDesignScheme.palette));

    for (const role of paletteRoles) {
      expect(role.label).not.toBe('');
      expect(role.description.length).toBeGreaterThan(10);
    }
  });

  it('defaults to options that exist', () => {
    const featureKeys = designFeatures.map((feature) => feature.key);
    const fontKeys = designFonts.map((font) => font.key);

    expect(featureKeys).toEqual(expect.arrayContaining(defaultDesignScheme.features));
    expect(fontKeys).toEqual(expect.arrayContaining(defaultDesignScheme.font));
  });

  it('offers each feature and font once, fonts previewed as "Aa"', () => {
    expect(new Set(designFeatures.map((f) => f.key)).size).toBe(designFeatures.length);
    expect(new Set(designFonts.map((f) => f.key)).size).toBe(designFonts.length);
    expect(designFonts.every((font) => font.preview === 'Aa')).toBe(true);
  });
});
