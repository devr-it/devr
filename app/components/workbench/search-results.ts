import type { RipgrepHit } from '~/lib/runtime/search/ripgrep-output';

/*
 * The Search tab's results: matches from the project search, grouped by file,
 * with a short preview around each hit. Pure, so it is easy to test.
 */

export interface SearchHit {
  path: string;

  /** 1-based, as the search reports it. */
  line: number;
  text: string;
  start: number;
  end: number;
}

/** A match as the search reports it; only the path is certain. */
type RawMatch = Pick<RipgrepHit, 'path'> & Partial<RipgrepHit>;

export function toHits(matches: RawMatch[], root: string): SearchHit[] {
  return matches.map((match) => ({
    path: `${root}/${match.path}`,
    line: match.line ?? 1,
    text: match.text ?? '',
    start: match.matchCharStart ?? 0,
    end: match.matchCharEnd ?? 0,
  }));
}

export interface FileHits {
  path: string;
  name: string;
  hits: SearchHit[];
}

/** Hits grouped by file, files in the order the search first reported them. */
export function groupHits(hits: SearchHit[]): FileHits[] {
  const byPath = new Map<string, FileHits>();

  for (const hit of hits) {
    let group = byPath.get(hit.path);

    if (!group) {
      group = { path: hit.path, name: hit.path.split('/').pop() || hit.path, hits: [] };
      byPath.set(hit.path, group);
    }

    group.hits.push(hit);
  }

  return [...byPath.values()];
}

export interface HitPreview {
  /** True when text before the hit was cut off (shown as an ellipsis). */
  clipped: boolean;
  before: string;
  match: string;
  after: string;
}

/** The line split around the hit, keeping only a few characters of lead-in. */
export function previewHit(hit: SearchHit, lead = 7): HitPreview {
  const start = Math.max(0, Math.min(hit.start, hit.text.length));
  const end = Math.max(start, Math.min(hit.end, hit.text.length));
  const from = Math.max(0, start - lead);

  return {
    clipped: from > 0,
    before: hit.text.slice(from, start),
    match: hit.text.slice(start, end),
    after: hit.text.slice(end),
  };
}

/** The editor counts lines from 0; the search from 1. */
export function editorLine(line: number | undefined): number | undefined {
  return typeof line === 'number' ? Math.max(0, line - 1) : undefined;
}
