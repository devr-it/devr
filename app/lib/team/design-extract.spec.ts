import { describe, expect, it } from 'vitest';
import { contrastRatio, FactCollector, factsSummary, normalizeColor } from './design-extract';

describe('design facts', () => {
  it('normalizes colour literals', () => {
    expect(normalizeColor('#abc')).toBe('#AABBCC');
    expect(normalizeColor('#C8471Fcc')).toBe('#C8471F');
    expect(normalizeColor('rgb(200, 71, 31)')).toBe('#C8471F');
    expect(normalizeColor('rgba(0 0 0 / 50%)')).toBe('#000000');
    expect(normalizeColor('hsl(0, 100%, 50%)')).toBe('#FF0000');
    expect(normalizeColor('#12')).toBeNull();
  });

  it('reads named colours, fonts and radii from CSS, Tailwind and token files', () => {
    const collector = new FactCollector();
    collector.addText(
      'brand.css',
      `@import url('https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;700&display=swap');
       :root { --brand-primary: #0B5FD6; --brand-ink: #111827; }
       .btn { background: var(--brand-primary); border-radius: 10px; font-family: "Plus Jakarta Sans", sans-serif; }
       .card { border-radius: 10px; color: #0b5fd6; }`,
    );
    collector.addText(
      'tailwind.config.js',
      `module.exports = { theme: { extend: { colors: { accent: '#F59E0B' }, fontFamily: { display: ['Cairo', 'sans-serif'] }, borderRadius: { xl: '1rem' } } } }`,
    );
    collector.addText('tokens.json', `{ "color": { "danger": { "value": "#DC2626" } } }`);

    const facts = collector.facts();
    const primary = facts.colors.find((color) => color.hex === '#0B5FD6');

    expect(primary?.names).toContain('brand-primary');
    expect(primary?.count).toBeGreaterThanOrEqual(2);
    expect(facts.colors.find((color) => color.hex === '#F59E0B')?.names).toContain('accent');
    expect(facts.colors.find((color) => color.hex === '#DC2626')?.names).toContain('danger');
    expect(facts.fonts).toEqual(expect.arrayContaining(['Plus Jakarta Sans', 'Cairo']));
    expect(facts.fonts).not.toContain('sans-serif');
    expect(facts.radii[0]).toBe(10);
    expect(facts.radii).toContain(16);
    expect(factsSummary(facts)).toContain('#0B5FD6');
  });

  it('computes WCAG contrast', () => {
    expect(contrastRatio('#FFFFFF', '#000000')).toBeCloseTo(21, 0);
    expect(contrastRatio('#C8471F', '#FFFFFF')).toBeGreaterThan(4.5);
  });
});
