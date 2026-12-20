import { BRAND } from '~/lib/brand';
import { classNames } from '~/utils/classNames';

/*
 * Devr brand mark: a lowercase d (an open bowl on a tall stem) with a small
 * half-lit spark beside it, the idea before it is built; plus the wordmark.
 */
export function BrandGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" aria-hidden="true" className={className}>
      {/* Ink tile with a paper d; inverted in dark mode through the accent variables. */}
      <rect width="64" height="64" rx="15" style={{ fill: 'rgb(var(--sy-accent-500))' }} />
      <g style={{ fill: 'rgb(var(--sy-on-accent))' }}>
        <path
          fillRule="evenodd"
          d="M32 22.5a14.5 14.5 0 1 0 0 29a14.5 14.5 0 1 0 0-29Zm0 7a7.5 7.5 0 1 1 0 15a7.5 7.5 0 1 1 0-15Z"
        />
        <rect x="39.5" y="12" width="7" height="39.5" rx="3.5" />
        <circle cx="19.5" cy="17.5" r="3.5" fillOpacity="0.5" />
      </g>
    </svg>
  );
}

export function StudioMark({ size = 'md', showName = true }: { size?: 'sm' | 'md' | 'lg'; showName?: boolean }) {
  const tile = { sm: 'w-6 h-6', md: 'w-7 h-7', lg: 'w-11 h-11' }[size];
  const text = { sm: 'text-[15px]', md: 'text-[17px]', lg: 'text-[24px]' }[size];

  return (
    <span className="inline-flex items-center gap-2 select-none">
      <BrandGlyph className={classNames(tile, 'shrink-0 drop-shadow-[0_1px_2px_rgba(0,0,0,0.12)]')} />
      {showName ? (
        <span className={classNames(text, 'font-bold tracking-[-0.035em] text-devr-elements-textPrimary')}>
          {BRAND.name.toLowerCase()}
        </span>
      ) : null}
    </span>
  );
}
