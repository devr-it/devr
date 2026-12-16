import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/*
 * A date written in the browser's language and time zone differs from the one
 * the server wrote, so React warns and redraws the page. Components show dates
 * with <TimeAgo> and <LocalDateTime> (app/components/ui/TimeAgo.tsx), which
 * agree on the first render.
 *
 * The files below format dates themselves and are drawn only after their data
 * was fetched in the browser, never on the server. Don't add to the list for a
 * page whose dates come from its loader.
 */
const BROWSER_ONLY: Record<string, number> = {
  'app/components/chat/Chat.client.tsx': 1, // reads the time zone's name
  'app/components/github/RepositoryPicker.tsx': 1,
  'app/components/publish/PublishButton.client.tsx': 1,
  'app/components/settings/UsageSection.tsx': 1,
  'app/components/team/MembersPanel.tsx': 1, // waits for hydration itself
  'app/components/usage/SpendChart.tsx': 1,
  'app/components/workbench/ActivityPanel.tsx': 1,
};

/** Numbers use toLocaleString too; only a Date in front of it, or a date-only call, counts. */
const DATE_FORMATTING = [
  /\.toLocale(?:Date|Time)String\(/g,
  /\bnew Date\((?:[^()]|\([^()]*\))*\)\s*\.toLocaleString\(/g,
  /\b(?:date|time|when|at)\.toLocaleString\(/gi,
  /\bIntl\.(?:DateTimeFormat|RelativeTimeFormat)\b/g,
];

const countIn = (source: string) =>
  DATE_FORMATTING.reduce((total, pattern) => total + (source.match(pattern)?.length ?? 0), 0);

const root = fileURLToPath(new URL('../', import.meta.url));

function components(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);

    if (entry.isDirectory()) {
      return components(path);
    }

    return entry.name.endsWith('.tsx') && !entry.name.endsWith('.spec.tsx') ? [path] : [];
  });
}

describe('dates in components', () => {
  it('finds date formatting and leaves numbers alone', () => {
    expect(countIn('new Date(row.at).toLocaleString()')).toBe(1);
    expect(countIn('new Date(Date.parse(x)).toLocaleString(undefined, {})')).toBe(1);
    expect(countIn('date.toLocaleDateString()')).toBe(1);
    expect(countIn('new Intl.DateTimeFormat()')).toBe(1);
    expect(countIn("count.toLocaleString('en-US')")).toBe(0);
  });

  it('are written by TimeAgo or LocalDateTime', () => {
    const extra = components(join(root, 'app')).flatMap((path) => {
      const name = relative(root, path).replaceAll('\\', '/');
      const found = countIn(readFileSync(path, 'utf8'));

      return found > (BROWSER_ONLY[name] ?? 0) ? [name] : [];
    });

    expect(extra, 'Use <TimeAgo> or <LocalDateTime> from ~/components/ui/TimeAgo here').toEqual([]);
  });
});
