/*
 * "3 min ago" style times for lists of projects, apps, sign-ins and files.
 *
 * A relative time depends on the clock and the browser's language, so the
 * server and the browser can disagree about it (a minute ticks over, or the
 * browser writes dates in another language or time zone). Pages render
 * `stableDate` first, which is the same everywhere, and switch to `timeAgo`
 * once the page has hydrated: see components/ui/TimeAgo.
 */

export interface TimeAgoOptions {
  /** After this many days show the date instead of "n d ago". Default: always "n d ago". */
  dateAfterDays?: number;

  /** After this many hours show the date instead of "n h ago". */
  dateAfterHours?: number;
}

export function timeAgo(value: string | number | Date, now: number, options: TimeAgoOptions = {}): string {
  const time = new Date(value).getTime();
  const minutes = Math.round((now - time) / 60_000);

  if (minutes < 1) {
    return 'just now';
  }

  if (minutes < 60) {
    return `${minutes} min ago`;
  }

  const hours = Math.round(minutes / 60);

  if (hours < 24) {
    return `${hours} h ago`;
  }

  if (options.dateAfterHours !== undefined && hours >= options.dateAfterHours) {
    return new Date(time).toLocaleDateString();
  }

  const days = Math.round(hours / 24);

  if (options.dateAfterDays !== undefined && days >= options.dateAfterDays) {
    return new Date(time).toLocaleDateString();
  }

  return `${days} d ago`;
}

const STABLE_FORMAT = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});

/** The same text on the server and in every browser, whatever its language, time zone or clock. */
export function stableDate(value: string | number | Date): string {
  const date = new Date(value);

  return Number.isNaN(date.getTime()) ? '' : STABLE_FORMAT.format(date);
}

const STABLE_DATE_TIME_FORMAT = new Intl.DateTimeFormat('en-US', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'UTC',
});

/** Date and time in UTC, the same text on the server and in every browser. */
export function stableDateTime(value: string | number | Date): string {
  const date = new Date(value);

  return Number.isNaN(date.getTime()) ? '' : `${STABLE_DATE_TIME_FORMAT.format(date)} UTC`;
}

/** Date and time in the browser's own language and time zone. */
export function localDateTime(value: string | number | Date): string {
  return new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}
