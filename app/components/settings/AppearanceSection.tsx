import { useStore } from '@nanostores/react';
import { useRef, type KeyboardEvent } from 'react';
import { SectionHeader, focusRing } from './ui';
import { BRAND } from '~/lib/brand';
import { setTheme, themeStore } from '~/lib/stores/theme';
import { THEMES, type Theme } from '~/types/theme';
import { classNames } from '~/utils/classNames';

/*
 * The preview is drawn with fixed colours (not theme tokens) so each card
 * always shows its own look, whichever theme is active.
 */
const PREVIEW: Record<
  Theme,
  { page: string; rail: string; card: string; line: string; strong: string; accent: string }
> = {
  light: {
    page: '#F5F5F7',
    rail: '#EBEBEF',
    card: BRAND.paper,
    line: '#D9D9DE',
    strong: BRAND.ink,
    accent: BRAND.ink,
  },
  dark: {
    page: '#0B0B0D',
    rail: '#151517',
    card: '#1C1C1E',
    line: '#3A3A3C',
    strong: '#F5F5F7',
    accent: BRAND.paper,
  },
};

const DESCRIPTIONS: Record<Theme, string> = {
  light: 'Bright and clear, for daytime.',
  dark: 'Easy on the eyes in low light.',
};

function Preview({ theme }: { theme: Theme }) {
  const colors = PREVIEW[theme];

  return (
    <svg viewBox="0 0 240 150" aria-hidden="true" className="block h-auto w-full">
      <rect width="240" height="150" fill={colors.page} />
      <rect width="34" height="150" fill={colors.rail} />
      <rect x="9" y="10" width="16" height="16" rx="5" fill={colors.strong} />
      {[38, 56, 74].map((y) => (
        <rect key={y} x="11" y={y} width="12" height="12" rx="4" fill={colors.line} />
      ))}
      <rect x="48" y="16" width="70" height="9" rx="4.5" fill={colors.strong} />
      <rect x="48" y="31" width="110" height="6" rx="3" fill={colors.line} />
      <rect x="48" y="48" width="178" height="86" rx="12" fill={colors.card} stroke={colors.line} strokeWidth="1" />
      <rect x="62" y="62" width="96" height="7" rx="3.5" fill={colors.strong} opacity="0.85" />
      <rect x="62" y="77" width="142" height="5" rx="2.5" fill={colors.line} />
      <rect x="62" y="88" width="120" height="5" rx="2.5" fill={colors.line} />
      <rect x="62" y="108" width="52" height="15" rx="7.5" fill={colors.accent} />
    </svg>
  );
}

export default function AppearanceSection() {
  const current = useStore(themeStore);
  const refs = useRef<Record<Theme, HTMLButtonElement | null>>({ light: null, dark: null });

  const choose = (theme: Theme, focus = false) => {
    if (theme !== current) {
      setTheme(theme);
    }

    if (focus) {
      refs.current[theme]?.focus();
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
      event.preventDefault();
      choose(current === 'dark' ? 'light' : 'dark', true);
    }
  };

  return (
    <>
      <SectionHeader title="Appearance" description="Choose how Devr looks on this device." />
      <div role="radiogroup" aria-label="Theme" className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {THEMES.map(({ id, name }) => {
          const selected = current === id;

          return (
            <button
              key={id}
              ref={(element) => {
                refs.current[id] = element;
              }}
              type="button"
              role="radio"
              aria-checked={selected}
              tabIndex={selected ? 0 : -1}
              onClick={() => choose(id)}
              onKeyDown={onKeyDown}
              className={classNames(
                'group overflow-hidden rounded-[18px] border bg-devr-elements-background-depth-1 p-0 text-left transition-all duration-200',
                focusRing,
                selected
                  ? 'border-accent-500 shadow-[0_0_0_1px_rgb(var(--sy-accent-500))]'
                  : 'border-devr-elements-borderColor hover:-translate-y-0.5 hover:shadow-[var(--studio-shadow-md)]',
              )}
            >
              <div className="border-b border-devr-elements-borderColor">
                <Preview theme={id} />
              </div>
              <div className="flex items-center gap-3 px-4 py-3.5">
                <span
                  aria-hidden="true"
                  className={classNames(
                    'flex h-5 w-5 shrink-0 items-center justify-center rounded-full border transition-colors',
                    selected ? 'border-accent-500 bg-accent-500 text-onaccent' : 'border-devr-elements-borderColor',
                  )}
                >
                  {selected ? <span className="i-ph:check-bold text-[11px]" /> : null}
                </span>
                <span className="min-w-0">
                  <span className="block text-[14px] font-medium text-devr-elements-textPrimary">{name}</span>
                  <span className="block text-[13px] text-devr-elements-textSecondary">{DESCRIPTIONS[id]}</span>
                </span>
              </div>
            </button>
          );
        })}
      </div>
    </>
  );
}
