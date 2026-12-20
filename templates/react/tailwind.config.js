/*
 * Every colour is a semantic token from src/index.css, so a brand change is
 * one CSS variable. Opacity modifiers still work (bg-primary/10).
 */
const token = (name) => `color-mix(in srgb, var(--color-${name}) calc(<alpha-value> * 100%), transparent)`;

/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  darkMode: ['variant', ['@media (prefers-color-scheme: dark) { &:not([data-theme=light] *) }', '&:is([data-theme=dark] *)']],
  theme: {
    extend: {
      colors: {
        background: token('background'),
        surface: { DEFAULT: token('surface'), muted: token('surface-muted') },
        border: token('border'),
        foreground: token('text'),
        muted: token('muted'),
        primary: { DEFAULT: token('primary'), foreground: token('primary-text'), ink: token('primary-ink') },
        accent: token('accent'),
        success: token('success'),
        warning: token('warning'),
        danger: token('danger'),
      },
      fontFamily: {
        sans: ['var(--font-body)'],
        heading: ['var(--font-heading)'],
      },
      borderRadius: {
        lg: 'calc(var(--radius) - 4px)',
        xl: 'var(--radius)',
        '2xl': 'calc(var(--radius) + 4px)',
      },
      boxShadow: {
        soft: '0 1px 2px 0 rgb(16 24 40 / 0.04), 0 1px 3px 0 rgb(16 24 40 / 0.06)',
        card: '0 1px 2px 0 rgb(16 24 40 / 0.04), 0 4px 12px -2px rgb(16 24 40 / 0.06)',
        pop: '0 12px 32px -8px rgb(16 24 40 / 0.18), 0 4px 8px -4px rgb(16 24 40 / 0.08)',
      },
      keyframes: {
        'fade-in': { from: { opacity: '0' } },
        'pop-in': { from: { opacity: '0', transform: 'translateY(4px) scale(0.98)' } },
        'slide-in-right': { from: { transform: 'translateX(100%)' } },
        'slide-in-up': { from: { transform: 'translateY(100%)' } },
      },
      animation: {
        'fade-in': 'fade-in 150ms ease-out',
        'pop-in': 'pop-in 180ms cubic-bezier(0.2, 0.9, 0.3, 1)',
        'slide-in-right': 'slide-in-right 240ms cubic-bezier(0.2, 0.9, 0.3, 1)',
        'slide-in-up': 'slide-in-up 240ms cubic-bezier(0.2, 0.9, 0.3, 1)',
      },
    },
  },
  plugins: [],
};
