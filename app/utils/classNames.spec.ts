import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { classNames } from './classNames';

/* Class tokens as people write them: non-empty and without whitespace. */
const token = fc.stringMatching(/^[a-z][a-z0-9:_-]{0,11}$/);

describe('classNames', () => {
  describe('plain values', () => {
    it('returns an empty string when called with nothing', () => {
      expect(classNames()).toBe('');
    });

    it('returns a lone class as is', () => {
      expect(classNames('btn')).toBe('btn');
    });

    it('joins several classes with single spaces, in order', () => {
      expect(classNames('a', 'b', 'c')).toBe('a b c');
    });

    it('skips empty strings without leaving gaps or edges', () => {
      expect(classNames('', 'x', '', '', 'y', '')).toBe('x y');
      expect(classNames('', '')).toBe('');
    });

    it('skips null, undefined and both booleans', () => {
      expect(classNames(null, 'one', undefined, true, false, 'two')).toBe('one two');
      expect(classNames(true)).toBe('');
    });

    it('stringifies numbers', () => {
      expect(classNames(4, 'p', 2.5)).toBe('4 p 2.5');
    });

    it('skips zero like every other falsy value, so `count && "badge"` adds nothing', () => {
      expect(classNames(0)).toBe('');
      expect(classNames(null, undefined, false, '', 0, 'a')).toBe('a');
    });

    it('trims each string and drops blank ones', () => {
      expect(classNames(' a ', 'b', '   ')).toBe('a b');
      expect(classNames('x y')).toBe('x y');
    });
  });

  describe('objects', () => {
    it('includes the keys whose values are truthy, in key order', () => {
      expect(classNames({ open: true, hidden: false, active: true })).toBe('open active');
    });

    it('returns an empty string when every value is false', () => {
      expect(classNames({ a: false, b: false })).toBe('');
      expect(classNames({})).toBe('');
    });

    it('accepts truthy non-boolean values at runtime', () => {
      const loose = { yes: 1, no: 0, text: 'x', empty: '' } as unknown as Record<string, boolean>;
      expect(classNames(loose)).toBe('yes text');
    });
  });

  describe('arrays', () => {
    it('flattens an array of classes', () => {
      expect(classNames(['m-1', 'p-2'])).toBe('m-1 p-2');
    });

    it('flattens nested arrays and objects inside them', () => {
      expect(classNames('root', ['a', ['b', { c: true, d: false }, [null, 'e']]], 'f')).toBe('root a b c e f');
    });

    it('contributes nothing for empty arrays', () => {
      expect(classNames([], 'x', [[], []])).toBe('x');
    });
  });

  describe('typical component usage', () => {
    it('handles the cond && "class" pattern both ways', () => {
      const build = (on: boolean) => classNames('base', on && 'on');
      expect(build(true)).toBe('base on');
      expect(build(false)).toBe('base');
    });

    it('combines a base, variants and a caller override', () => {
      const props = { disabled: true, size: 'lg', className: 'ml-auto' };
      expect(
        classNames(
          'button',
          `button--${props.size}`,
          { 'button--disabled': props.disabled, 'button--busy': false },
          props.className,
        ),
      ).toBe('button button--lg button--disabled ml-auto');
    });
  });

  describe('properties', () => {
    it('joining tokens equals a space-separated join', () => {
      fc.assert(
        fc.property(fc.array(token), (tokens) => {
          expect(classNames(...tokens)).toBe(tokens.join(' '));
        }),
      );
    });

    it('nesting tokens in arrays does not change the result', () => {
      fc.assert(
        fc.property(fc.array(token), (tokens) => {
          expect(classNames(tokens)).toBe(classNames(...tokens));
          expect(classNames(tokens.map((t) => [t]))).toBe(classNames(...tokens));
        }),
      );
    });

    it('an object keeps exactly its enabled keys', () => {
      fc.assert(
        fc.property(fc.dictionary(token, fc.boolean()), (flags) => {
          const expected = Object.keys(flags)
            .filter((key) => flags[key])
            .join(' ');
          expect(classNames(flags)).toBe(expected);
        }),
      );
    });

    it('ignored values never affect the output', () => {
      const ignored = fc.constantFrom(null, undefined, true, false, '');
      fc.assert(
        fc.property(fc.array(fc.oneof(token, ignored)), (args) => {
          const kept = args.filter((arg): arg is string => typeof arg === 'string' && arg !== '');
          expect(classNames(...args)).toBe(kept.join(' '));
        }),
      );
    });

    it('never produces leading, trailing or doubled spaces from tokens', () => {
      fc.assert(
        fc.property(fc.array(fc.oneof(token, fc.constant(''), fc.array(token))), (args) => {
          const out = classNames(...args);
          expect(out).not.toMatch(/^ | $| {2}/);
        }),
      );
    });
  });
});
