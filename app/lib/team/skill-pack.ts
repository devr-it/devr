import type { ImportedSkill } from './skill-import';

/*
 * Skill packs: public GitHub repositories full of SKILL.md skills. A person
 * pastes "owner/repo", "owner/repo#branch", ".../tree/branch/sub/path" or the
 * full github.com link; the server downloads that one repository's archive
 * from codeload.github.com (and nowhere else) and reads its skills. Nothing
 * from these repositories is bundled with Devr: it is fetched when someone
 * clicks Add.
 */

export interface SkillPackSource {
  owner: string;
  repo: string;

  /** Branch, tag or commit; null means the default branch (HEAD). */
  ref: string | null;

  /** Only skills under this folder ("" for the whole repository). */
  path: string;
}

export interface FeaturedPack {
  /** "owner/repo", the same text a person could paste. */
  source: string;
  name: string;
  description: string;
  license: string;
}

/** Shown in the Hub with a one-click Add. Each was checked to exist and hold SKILL.md files. */
export const FEATURED_PACKS: readonly FeaturedPack[] = [
  {
    source: 'DietrichGebert/ponytail',
    name: 'Ponytail',
    description: 'A lazy-senior-developer rule set: write less code, review, audit and pay down debt.',
    license: 'MIT',
  },
  {
    source: 'obra/superpowers',
    name: 'Superpowers',
    description: 'Brainstorm, plan, test first, debug step by step and review before calling work done.',
    license: 'MIT',
  },
  {
    source: 'vercel-labs/agent-skills',
    name: 'Vercel agent skills',
    description: 'React and React Native best practices, web design guidelines and writing guidelines.',
    license: 'MIT',
  },
  {
    source: 'anthropics/skills',
    name: 'Anthropic skills',
    description: 'Example skills for documents, design, testing web apps and building MCP servers.',
    license: 'Apache-2.0 (most skills)',
  },
];

/** GitHub user and organisation names: letters, digits and single hyphens, up to 39 characters. */
const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;

/** Repository names: letters, digits, ".", "_" and "-", up to 100 characters, never "." or "..". */
const REPO = /^[A-Za-z0-9._-]{1,100}$/;

/** Branch or tag names, kept to plain characters; ".." and "//" are refused separately. */
const REF = /^[A-Za-z0-9._\-/]{1,200}$/;

const PATH_PART = /^[A-Za-z0-9._ \-@+]{1,200}$/;

function validRef(ref: string) {
  return REF.test(ref) && !ref.includes('..') && !ref.includes('//') && !ref.startsWith('/') && !ref.endsWith('/');
}

function decode(part: string) {
  try {
    return decodeURIComponent(part);
  } catch {
    return null;
  }
}

/**
 * What a person pasted → which repository, branch and folder; null when it is
 * not a public GitHub repository reference. Only github.com links are taken.
 */
export function parseSkillPackSource(raw: string): SkillPackSource | null {
  let text = raw.trim();

  if (!text || text.length > 500 || /\s/.test(text)) {
    return null;
  }

  let hashRef: string | null = null;

  const hash = text.indexOf('#');

  if (hash >= 0) {
    hashRef = text.slice(hash + 1) || null;
    text = text.slice(0, hash);
  }

  text = text.replace(/[?].*$/, '');

  if (/^[a-z][a-z0-9+.-]*:/i.test(text) || /^(www\.)?github\.com\//i.test(text)) {
    let url: URL;

    try {
      url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`);
    } catch {
      return null;
    }

    if (
      (url.protocol !== 'https:' && url.protocol !== 'http:') ||
      url.username ||
      url.password ||
      url.port ||
      !/^(www\.)?github\.com$/i.test(url.hostname)
    ) {
      return null;
    }

    text = url.pathname;
  }

  const parts = text.split('/').filter(Boolean);

  if (parts.length < 2) {
    return null;
  }

  const owner = parts[0];
  const repo = parts[1].replace(/\.git$/i, '');

  if (!OWNER.test(owner) || !REPO.test(repo) || repo === '.' || repo === '..') {
    return null;
  }

  let ref: string | null = null;
  let path = '';

  if (parts.length > 2) {
    if (parts[2] !== 'tree' || parts.length < 4) {
      return null;
    }

    ref = decode(parts[3]);

    const rest = parts.slice(4).map(decode);

    if (rest.some((part) => part === null || part === '.' || part === '..' || !PATH_PART.test(part))) {
      return null;
    }

    path = rest.join('/');
  }

  if (hashRef !== null) {
    if (ref !== null) {
      return null;
    }

    ref = decode(hashRef);
  }

  if (ref !== null && !validRef(ref)) {
    return null;
  }

  return { owner, repo, ref, path };
}

/** The only address a pack is ever downloaded from. */
export function codeloadUrl(source: SkillPackSource) {
  const ref = (source.ref ?? 'HEAD').split('/').map(encodeURIComponent).join('/');
  return `https://codeload.github.com/${encodeURIComponent(source.owner)}/${encodeURIComponent(source.repo)}/zip/${ref}`;
}

/** "owner/repo" plus the branch and folder when given, for labels. */
export function packLabel(source: SkillPackSource) {
  return `${source.owner}/${source.repo}${source.path ? `/${source.path}` : ''}${source.ref ? ` (${source.ref})` : ''}`;
}

function clip(text: string, max: number) {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/**
 * Marks a skill with where it came from, so people can see it in the Hub:
 * a "github" tag and the repository's name as tags, and "From github.com/…"
 * (with the license file's name when the repository has one) at the end of
 * the description. Both stay inside the library's limits (8 tags of 24
 * characters, 240-character descriptions).
 */
export function withPackSource(skill: ImportedSkill, source: SkillPackSource, license: string | null): ImportedSkill {
  const origin = `From github.com/${source.owner}/${source.repo}${license ? ` (${license})` : ''}`;
  const room = 240 - origin.length - 3;
  const base = skill.description.trim();
  const description = base && room > 20 ? `${clip(base, room)} · ${origin}` : clip(origin, 240);
  const added = ['github', source.repo.toLowerCase().slice(0, 24)];
  const tags = [...new Set([...skill.tags.filter((tag) => !added.includes(tag)).slice(0, 8 - added.length), ...added])];

  return { ...skill, description, tags };
}
