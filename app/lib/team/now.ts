/*
 * Today's date and the person's local time for the system prompt, so plans,
 * quarters, deadlines and copy use the real date. Rounded to 15 minutes: the
 * prompt then stays the same between messages, which keeps prompt caching.
 */

export function validTimeZone(value: unknown): string {
  if (typeof value !== 'string' || value.length > 64) {
    return 'UTC';
  }

  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: value });
    return value;
  } catch {
    return 'UTC';
  }
}

export function nowPrompt(timeZone: unknown, now = new Date()): string {
  const zone = validTimeZone(timeZone);
  const rounded = new Date(Math.floor(now.getTime() / 900_000) * 900_000);

  const date = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(rounded);
  const time = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(rounded);

  const year = new Intl.DateTimeFormat('en-GB', { timeZone: zone, year: 'numeric' }).format(rounded);
  const month = Number(new Intl.DateTimeFormat('en-GB', { timeZone: zone, month: 'numeric' }).format(rounded));

  return `<today>
Today is ${date}; the person's local time is about ${time} (${zone}). The current quarter is Q${Math.ceil(month / 3)} ${year}.
Use this for every date, year, quarter, deadline, example and "last updated" note in plans, code, sample text and devr.md. Never assume an earlier year.
</today>`;
}
