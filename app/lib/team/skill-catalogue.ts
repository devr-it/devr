/*
 * The team's skills as the AI sees them. Nothing here guesses intent from
 * words: the models read the catalogue and decide which skills fit.
 *   - skillCatalogue: the numbered list the fast routing model picks from.
 *   - parseSkillPicks: its JSON reply, read leniently.
 *   - skillsHubSection: the list in the builder's system prompt, so it can
 *     load any skill itself with use_skill while it works.
 *   - findSkill / closeSkillNames: name lookup for use_skill.
 */

export interface SkillCandidate {
  id: string;
  name: string;
  description: string;
  tags: string[];
}

/** Skills picked up front for one request when the person picked none. */
export const MAX_AUTO_SKILLS = 4;

/** The routing catalogue's size limit in characters (about 6,000 tokens). */
export const CATALOGUE_BUDGET_CHARS = 24_000;

/** The size limit of the "Skills in your Hub" prompt section, in characters. */
export const HUB_SECTION_MAX_CHARS = 6_000;

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

function clip(text: string, max: number) {
  if (text.length <= max) {
    return text;
  }

  return max <= 1 ? '' : `${text.slice(0, max - 1).trimEnd()}…`;
}

/* ---------- the routing catalogue ---------- */

/** Description length and whether tags are shown, tried in order until the catalogue fits its budget. */
const CATALOGUE_DETAIL: Array<{ description: number; tags: boolean }> = [
  { description: 240, tags: true },
  { description: 120, tags: true },
  { description: 60, tags: false },
  { description: 0, tags: false },
];

function catalogueLine(skill: SkillCandidate, index: number, detail: { description: number; tags: boolean }) {
  const description = detail.description > 0 ? clip(oneLine(skill.description), detail.description) : '';
  const tags = detail.tags && skill.tags.length > 0 ? ` [${skill.tags.slice(0, 6).join(', ')}]` : '';

  return `${index + 1}. ${oneLine(skill.name)}${description ? `: ${description}` : ''}${tags}`;
}

/**
 * Every skill as one numbered line: name, description and tags. A large
 * library gets shorter descriptions, then names only, so all of it fits the
 * budget; only past that are the last skills left out (listed says which made it).
 */
export function skillCatalogue(
  skills: SkillCandidate[],
  budget = CATALOGUE_BUDGET_CHARS,
): { text: string; listed: SkillCandidate[] } {
  for (const detail of CATALOGUE_DETAIL) {
    const lines = skills.map((skill, index) => catalogueLine(skill, index, detail));
    const size = lines.reduce((total, line) => total + line.length + 1, 0);

    if (size <= budget || detail.description === 0) {
      const kept: string[] = [];

      let used = 0;

      for (const line of lines) {
        if (used + line.length + 1 > budget) {
          break;
        }

        kept.push(line);
        used += line.length + 1;
      }

      return { text: kept.join('\n'), listed: skills.slice(0, kept.length) };
    }
  }

  return { text: '', listed: [] };
}

/* ---------- reading the routing model's reply ---------- */

/** Every balanced {...} or [...] in the text, outermost first, in order. */
function jsonCandidates(text: string, open: '{' | '[') {
  const close = open === '{' ? '}' : ']';
  const found: string[] = [];

  for (let start = text.indexOf(open); start !== -1; start = text.indexOf(open, start + 1)) {
    let depth = 0;
    let inString = false;

    for (let index = start; index < text.length; index++) {
      const char = text[index];

      if (inString) {
        if (char === '\\') {
          index++;
        } else if (char === '"') {
          inString = false;
        }

        continue;
      }

      if (char === '"') {
        inString = true;
      } else if (char === open) {
        depth++;
      } else if (char === close && --depth === 0) {
        found.push(text.slice(start, index + 1));
        break;
      }
    }
  }

  return found;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * The skill ids a routing reply picked, or null when the reply holds no
 * readable answer. Tolerates code fences and text around the JSON, numbers
 * sent as strings, and skills named instead of numbered. [] means "none fit".
 */
export function parseSkillPicks(reply: string, listed: SkillCandidate[], max = MAX_AUTO_SKILLS): string[] | null {
  let picks: unknown[] | undefined;

  for (const candidate of jsonCandidates(reply, '{')) {
    const value = parseJson(candidate) as { skills?: unknown } | undefined;

    if (value && Array.isArray(value.skills)) {
      picks = value.skills;
      break;
    }
  }

  if (!picks) {
    for (const candidate of jsonCandidates(reply, '[')) {
      const value = parseJson(candidate);

      if (Array.isArray(value)) {
        picks = value;
        break;
      }
    }
  }

  if (!picks) {
    return null;
  }

  const ids: string[] = [];

  for (const pick of picks) {
    const number = typeof pick === 'number' ? pick : typeof pick === 'string' ? Number(pick.trim()) : NaN;

    const skill = Number.isInteger(number)
      ? listed[number - 1]
      : typeof pick === 'string'
        ? findSkill(listed, pick)
        : undefined;

    if (skill && !ids.includes(skill.id)) {
      ids.push(skill.id);
    }
  }

  return ids.slice(0, max);
}

/* ---------- name lookup for use_skill ---------- */

const normalName = (text: string) =>
  text
    .toLowerCase()
    .normalize('NFKC')
    .replace(/^[\s"'`“”‘’]+|[\s"'`“”‘’]+$/g, '')
    .replace(/\s+/g, ' ');

/** The skill with this id or this name (case and spacing ignored), if any. */
export function findSkill<T extends Pick<SkillCandidate, 'id' | 'name'>>(skills: T[], nameOrId: string): T | undefined {
  const wanted = normalName(nameOrId);

  if (!wanted) {
    return undefined;
  }

  return (
    skills.find((skill) => skill.id.toLowerCase() === wanted) ??
    skills.find((skill) => normalName(skill.name) === wanted)
  );
}

function bigrams(text: string) {
  const compact = text.replace(/[^\p{L}\p{N}]+/gu, '');
  const pairs = new Set<string>();

  for (let index = 0; index < compact.length - 1; index++) {
    pairs.add(compact.slice(index, index + 2));
  }

  return pairs;
}

/** How alike two names are, 0 to 1: shared letter pairs, with a bonus when one contains the other. */
export function nameSimilarity(a: string, b: string) {
  const left = normalName(a);
  const right = normalName(b);

  if (!left || !right) {
    return 0;
  }

  if (left === right) {
    return 1;
  }

  const contains = left.includes(right) || right.includes(left) ? 0.5 : 0;
  const leftPairs = bigrams(left);
  const rightPairs = bigrams(right);
  const shared = [...leftPairs].filter((pair) => rightPairs.has(pair)).length;
  const dice = leftPairs.size + rightPairs.size > 0 ? (2 * shared) / (leftPairs.size + rightPairs.size) : 0;

  return Math.min(1, dice + contains);
}

/** The skill names closest to a name that matched none, best first. */
export function closeSkillNames(skills: Pick<SkillCandidate, 'name'>[], name: string, count = 5): string[] {
  return skills
    .map((skill) => ({ name: skill.name, score: nameSimilarity(name, skill.name) }))
    .filter((entry) => entry.score >= 0.3)
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    .slice(0, count)
    .map((entry) => entry.name);
}

/* ---------- the "Skills in your Hub" prompt section ---------- */

/** First sentence of a description, on one line and at most this long. */
function shortDescription(description: string, max = 140) {
  const line = oneLine(description);
  const sentence = line.match(/^.+?[.!?](?=\s|$)/)?.[0] ?? line;

  return clip(sentence, max);
}

/**
 * The system-prompt section listing every skill the person may use, with one
 * line each, so the builder can load a skill itself whenever its description
 * fits the work. Bounded in size: past the limit, the rest are counted.
 */
export function skillsHubSection(
  skills: SkillCandidate[],
  loadedIds: Iterable<string> = [],
  maxChars = HUB_SECTION_MAX_CHARS,
): string {
  if (skills.length === 0) {
    return '';
  }

  const loaded = new Set(loadedIds);

  // Skills already loaded come first, so the mark is never the part that is cut.
  const ordered = [
    ...skills.filter((skill) => loaded.has(skill.id)),
    ...skills.filter((skill) => !loaded.has(skill.id)),
  ];

  const head = `<skills_hub>
Skills in your Hub: your team's instructions for particular kinds of work. Whenever a skill's description fits the work you are about to do, load it first with use_skill (by its name) and follow it; skills marked (already loaded) are in your instructions already.`;

  const tail = '</skills_hub>';

  // Room for the "and N more" line, which is at most this long.
  const moreRoom = 70;
  const lines: string[] = [];

  let used = head.length + tail.length + 2;

  for (const skill of ordered) {
    const description = shortDescription(skill.description);
    const line = `- ${clip(oneLine(skill.name), 80)}${description ? `: ${description}` : ''}${loaded.has(skill.id) ? ' (already loaded)' : ''}`;
    const last = lines.length === ordered.length - 1;

    if (used + line.length + 1 + (last ? 0 : moreRoom) > maxChars) {
      break;
    }

    lines.push(line);
    used += line.length + 1;
  }

  const more = ordered.length - lines.length;

  if (more > 0) {
    lines.push(`- …and ${more} more: call use_skill with a name.`);
  }

  return [head, ...lines, tail].join('\n');
}
