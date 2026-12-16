import { cn } from '../../lib/cn';

const sizes = { sm: 'h-7 w-7 text-[11px]', md: 'h-9 w-9 text-xs', lg: 'h-12 w-12 text-sm' };

function initials(name: string) {
  const parts = name.replace(/@.*/, '').split(/[\s._-]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '?') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

/** A person's photo, or their initials when there is none. */
export function Avatar({ name, src, size = 'md', className }: { name: string; src?: string | null; size?: keyof typeof sizes; className?: string }) {
  return src ? (
    <img src={src} alt={name} className={cn('shrink-0 rounded-full object-cover', sizes[size], className)} />
  ) : (
    <span
      role="img"
      aria-label={name}
      className={cn('inline-flex shrink-0 items-center justify-center rounded-full bg-primary/10 font-semibold text-primary-ink', sizes[size], className)}
    >
      {initials(name)}
    </span>
  );
}
