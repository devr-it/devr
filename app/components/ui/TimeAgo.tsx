import { useHydrated } from 'remix-utils/use-hydrated';
import { localDateTime, stableDate, stableDateTime, timeAgo, type TimeAgoOptions } from '~/lib/team/time-ago';

/**
 * "3 min ago", rendered the same on the server and during hydration (a plain
 * date) and switched to the relative time once the page runs, so the clock or
 * the browser's language never makes the server HTML disagree with the page.
 */
export function TimeAgo({
  value,
  empty = 'never',
  ...options
}: { value: string | number | Date | null | undefined; empty?: string } & TimeAgoOptions) {
  const hydrated = useHydrated();

  if (value === null || value === undefined || value === '') {
    return <>{empty}</>;
  }

  const iso = new Date(value).toISOString();

  return <time dateTime={iso}>{hydrated ? timeAgo(value, Date.now(), options) : stableDate(value)}</time>;
}

/** A date and time in the browser's language and time zone, after a UTC first render that matches the server. */
export function LocalDateTime({ value }: { value: string | number | Date }) {
  const hydrated = useHydrated();

  return (
    <time dateTime={new Date(value).toISOString()}>{hydrated ? localDateTime(value) : stableDateTime(value)}</time>
  );
}
