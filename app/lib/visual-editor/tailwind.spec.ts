import { describe, expect, it } from 'vitest';
import {
  colorOf,
  currentToken,
  customColor,
  groupOf,
  parseToken,
  setGroupToken,
  themeColors,
  tokenFor,
  usedColors,
  valueOf,
} from './tailwind';

describe('token groups', () => {
  it.each([
    ['p-4', 'padding'],
    ['px-2', 'padding-x'],
    ['pl-3', 'padding-x'],
    ['pt-1', 'padding-y'],
    ['-mt-2', 'margin-y'],
    ['mx-auto', 'margin-x'],
    ['text-gray-900', 'text-color'],
    ['text-primary', 'text-color'],
    ['text-[#123456]', 'text-color'],
    ['text-white/80', 'text-color'],
    ['text-2xl', 'font-size'],
    ['text-[13px]', 'font-size'],
    ['text-center', 'text-align'],
    ['font-semibold', 'font-weight'],
    ['bg-neutral-50', 'bg-color'],
    ['bg-card', 'bg-color'],
    ['rounded', 'radius'],
    ['rounded-t-lg', 'radius'],
    ['hidden', 'hidden'],
    ['!p-4', 'padding'],
  ])('%s → %s', (token, group) => {
    expect(groupOf(token)).toBe(group);
  });

  it.each([
    'hover:p-4',
    'md:text-xl',
    'dark:bg-black',
    'font-mono',
    'text-ellipsis',
    'bg-cover',
    'bg-gradient-to-r',
    'place-items-center',
    'max-w-md',
    'pointer-events-none',
    'flex',
  ])('%s is left alone', (token) => {
    expect(groupOf(token)).toBeNull();
  });

  it('splits variants, important and negative', () => {
    expect(parseToken('md:hover:!-mt-[3px]')).toEqual({
      raw: 'md:hover:!-mt-[3px]',
      variant: 'md:hover:',
      important: true,
      negative: true,
      utility: 'mt-[3px]',
    });
    expect(parseToken('bg-[url(a:b)]').variant).toBe('');
  });
});

describe('setGroupToken', () => {
  it('replaces in place and keeps everything else', () => {
    expect(setGroupToken('flex p-4 text-sm', 'padding', 'p-6')).toBe('flex p-6 text-sm');
    expect(setGroupToken('text-gray-900 text-sm', 'text-color', 'text-slate-900')).toBe('text-slate-900 text-sm');
    expect(setGroupToken('text-gray-900 text-sm', 'font-size', 'text-lg')).toBe('text-gray-900 text-lg');
  });

  it('clears narrower groups when setting a wider one', () => {
    expect(setGroupToken('px-4 py-2 font-medium pt-1', 'padding', 'p-3')).toBe('p-3 font-medium');
    expect(setGroupToken('p-4 px-2', 'padding-x', 'px-6')).toBe('p-4 px-6');
    expect(setGroupToken('rounded-t-lg rounded-b', 'radius', 'rounded-xl')).toBe('rounded-xl');
  });

  it('leaves variant tokens and appends when missing', () => {
    expect(setGroupToken('p-2 md:p-8 hover:bg-gray-100', 'padding', 'p-4')).toBe('p-4 md:p-8 hover:bg-gray-100');
    expect(setGroupToken('flex dark:bg-black', 'bg-color', 'bg-white')).toBe('flex dark:bg-black bg-white');
    expect(setGroupToken('', 'text-align', 'text-center')).toBe('text-center');
  });

  it('removes a group, keeping the spacing tidy', () => {
    expect(setGroupToken('hidden flex', 'hidden', null)).toBe('flex');
    expect(setGroupToken('flex hidden gap-2', 'hidden', null)).toBe('flex gap-2');
    expect(setGroupToken('\n  flex hidden\n', 'hidden', null)).toBe('\n  flex\n');
  });

  it('keeps multi-line formatting', () => {
    expect(setGroupToken('flex\n  p-4\n  text-sm', 'padding', 'p-6')).toBe('flex\n  p-6\n  text-sm');
  });
});

describe('values', () => {
  it('maps values to tokens and back', () => {
    expect(tokenFor('padding-x', '4')).toBe('px-4');
    expect(tokenFor('radius', '')).toBe('rounded');
    expect(tokenFor('radius', 'lg')).toBe('rounded-lg');
    expect(tokenFor('bg-color', 'blue-500')).toBe('bg-blue-500');
    expect(valueOf('radius', 'rounded')).toBe('');
    expect(valueOf('text-color', 'text-blue-500')).toBe('blue-500');
    expect(valueOf('padding', '!p-4')).toBe('4');
    expect(currentToken('p-2 p-4 md:p-8', 'padding')).toBe('p-4');
  });

  it('turns custom colours into arbitrary values', () => {
    expect(customColor('#1E40AF')).toBe('[#1e40af]');
    expect(customColor('red; x')).toBeNull();
  });

  it('knows palette, arbitrary and theme colours', () => {
    expect(colorOf('blue-500')).toBe('#3b82f6');
    expect(colorOf('neutral-950/50')).toBe('#0a0a0a');
    expect(colorOf('[#abcdef]')).toBe('#abcdef');
    expect(colorOf('white')).toBe('#ffffff');
    expect(colorOf('brand', [{ name: 'brand', css: '#ff0000' }])).toBe('#ff0000');
    expect(colorOf('primary')).toBeNull();
  });
});

describe('project colours', () => {
  it('reads theme colours from tailwind.config and @theme', () => {
    const config = `export default {
      theme: {
        extend: {
          colors: {
            brand: { DEFAULT: '#0d99ff', 50: '#eef8ff', dark: 'hsl(var(--brand-dark))' },
            'ink': '#111111',
            primary: 'hsl(var(--primary))',
          },
        },
      },
    };`;

    const css = '@theme { --color-mint: #3eb489; --color-surface: var(--x); }';

    expect(themeColors({ config, css })).toEqual([
      { name: 'brand', css: '#0d99ff' },
      { name: 'brand-50', css: '#eef8ff' },
      { name: 'brand-dark', css: null },
      { name: 'ink', css: '#111111' },
      { name: 'primary', css: null },
      { name: 'mint', css: '#3eb489' },
      { name: 'surface', css: null },
    ]);
    expect(themeColors({ config: 'export default { theme: { extend: {} } }' })).toEqual([]);
  });

  it('counts the colours the code already uses', () => {
    const code = [
      '<div className="bg-white text-gray-900 hover:bg-gray-100">',
      '<p className="text-gray-900 border-gray-200 text-sm">',
    ];
    expect(usedColors(code)).toEqual(['gray-900', 'white', 'gray-100', 'gray-200']);
  });
});
