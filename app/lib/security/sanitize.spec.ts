import * as fc from 'fast-check';
import { it, describe, expect } from 'vitest';
import * as purifier from './sanitize';

const wordArb = fc.stringMatching(/^[A-Za-z][A-Za-z0-9]{0,15}$/);

describe('markup sanitizers keep allowlisted formatting and strip the rest', () => {
  it('keeps the span and its class, drops foreign attributes and inputs, and is stable on re-run', () => {
    fc.assert(
      fc.property(wordArb, wordArb, (label, cls) => {
        const kept = `<span class="${cls}">${label}</span>`;
        const raw = `${kept.replace('">', '" data-probe="x1">')}<input name="field-q"><strong>loud</strong>`;

        const general = purifier.sanitizeHtml(raw);
        const forCode = purifier.sanitizeCodeHtml(raw);

        expect(general).toBe(`${kept}<strong>loud</strong>`);
        expect(forCode).toBe(`${kept}loud`);
        expect(purifier.sanitizeHtml(general)).toBe(general);
        expect(purifier.sanitizeCodeHtml(forCode)).toBe(forCode);
      }),
    );
  });
});
