import { logoKeyFor, logoKeyForUrl, logoSrc } from '~/lib/team/service-logos';
import { classNames } from '~/utils/classNames';

type Size = 'xs' | 'sm' | 'md' | 'lg';

const TILE: Record<Size, string> = {
  xs: 'h-4 w-4 rounded-[4px]',
  sm: 'h-6 w-6 rounded-[7px]',
  md: 'h-9 w-9 rounded-[10px]',
  lg: 'h-11 w-11 rounded-[12px]',
};

const MARK: Record<Size, string> = {
  xs: 'h-3 w-3',
  sm: 'h-4 w-4',
  md: 'h-[22px] w-[22px]',
  lg: 'h-7 w-7',
};

const TEXT: Record<Size, string> = {
  xs: 'text-[8px]',
  sm: 'text-[10px]',
  md: 'text-[13px]',
  lg: 'text-[15px]',
};

/**
 * A service's real logo on a small white tile (white in light and dark, like app icons, so every brand reads in its
 * own colours). Without a known logo it shows `fallbackIcon` or the service's initials.
 */
export function ServiceLogo({
  id,
  name,
  url,
  fallbackIcon,
  size = 'md',
  className,
}: {
  /** A service id or name: 'anthropic', 'railway-postgres', 'Google Sheets'. */
  id?: string;

  /** Shown as initials when there is no logo, and used to find one. */
  name?: string;

  /** A connector's address, used to recognise the service when the id is not known. */
  url?: string;
  fallbackIcon?: string;
  size?: Size;
  className?: string;
}) {
  const key = logoKeyFor(id) ?? logoKeyFor(name) ?? logoKeyForUrl(url);

  if (key) {
    return (
      <span
        aria-hidden="true"
        className={classNames(
          'inline-grid shrink-0 place-items-center bg-white shadow-[0_0_0_1px_rgba(0,0,0,0.08)] dark:shadow-[0_0_0_1px_rgba(255,255,255,0.12)]',
          TILE[size],
          className,
        )}
      >
        <img
          src={logoSrc(key)}
          alt=""
          className={classNames('object-contain', MARK[size])}
          loading="lazy"
          draggable={false}
        />
      </span>
    );
  }

  const initials = (name || id || '?')
    .replace(/\(.*\)/g, '')
    .split(/[\s\-_]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0]?.toUpperCase())
    .join('');

  return (
    <span
      aria-hidden="true"
      className={classNames(
        'inline-grid shrink-0 place-items-center bg-devr-elements-background-depth-3 text-devr-elements-textSecondary shadow-[0_0_0_1px_rgba(0,0,0,0.06)] dark:shadow-[0_0_0_1px_rgba(255,255,255,0.08)]',
        TILE[size],
        className,
      )}
    >
      {fallbackIcon ? (
        <span className={classNames(fallbackIcon, MARK[size])} />
      ) : (
        <span className={classNames('font-semibold', TEXT[size])}>{initials}</span>
      )}
    </span>
  );
}
