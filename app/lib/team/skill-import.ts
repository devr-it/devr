/*
 * Bring your own skills, all as markdown. A skill is a SKILL.md file (YAML
 * front matter with name and description, then the instructions), the format
 * used by Agent Skills; a plain .md file works too (name from its first heading
 * or file name). In a folder or ZIP, every SKILL.md is one skill and the other
 * .md files next to it are added as its references; with no SKILL.md anywhere,
 * each .md file is a skill. Skills export back to the same SKILL.md format.
 */

export const MAX_SKILL_CHARS = 100_000;
export const MAX_IMPORT_FILES = 2000;

export interface ImportedSkill {
  name: string;
  description: string;
  instructions: string;
  tags: string[];

  /** Where it came from (file path), shown in the import preview. */
  source: string;
}

export interface MarkdownFile {
  path: string;
  text: string;
}

type FrontValue = string | string[];

/** Small YAML subset: key: value, key: [a, b], "- item" lists, and | or > blocks. */
export function parseFrontMatter(text: string): { data: Record<string, FrontValue>; body: string } {
  const normalized = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const match = /^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(normalized);

  if (!match) {
    return { data: {}, body: normalized };
  }

  const data: Record<string, FrontValue> = {};
  const lines = match[1].split('\n');
  const unquote = (value: string) => value.trim().replace(/^(['"])([\s\S]*)\1$/, '$2');

  for (let index = 0; index < lines.length; index++) {
    const line = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(lines[index]);

    if (!line) {
      continue;
    }

    const key = line[1].toLowerCase();
    const value = line[2].trim();

    if (value === '|' || value === '>' || value === '|-' || value === '>-' || value === '') {
      const block: string[] = [];

      while (index + 1 < lines.length && (/^\s+\S/.test(lines[index + 1]) || lines[index + 1].trim() === '')) {
        block.push(lines[++index]);
      }

      const items = block.filter((item) => /^\s*-\s+/.test(item));

      if (value === '' && items.length > 0 && items.length === block.filter((item) => item.trim()).length) {
        data[key] = items.map((item) => unquote(item.replace(/^\s*-\s+/, '')));
      } else {
        const lined = block.map((item) => item.trim());
        data[key] = (value.startsWith('|') ? lined.join('\n') : lined.join(' ')).trim();
      }
    } else if (value.startsWith('[') && value.endsWith(']')) {
      data[key] = value.slice(1, -1).split(',').map(unquote).filter(Boolean);
    } else {
      data[key] = unquote(value);
    }
  }

  return { data, body: normalized.slice(match[0].length) };
}

function asText(value: FrontValue | undefined) {
  return Array.isArray(value) ? value.join(', ') : (value ?? '');
}

function asList(value: FrontValue | undefined) {
  if (!value) {
    return [];
  }

  return (Array.isArray(value) ? value : value.split(',')).map((item) => item.trim()).filter(Boolean);
}

/** "pdf-forms" → "Pdf forms"; keeps names that already have capitals. */
export function humanizeName(raw: string) {
  const base = raw.replace(/\.(md|markdown)$/i, '').trim();

  if (/[A-Z]/.test(base) && /\s/.test(base)) {
    return base;
  }

  const spaced = base.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();

  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function clip(text: string, max: number) {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

function firstParagraph(body: string) {
  for (const block of body.split(/\n\s*\n/)) {
    const text = block.trim();

    if (text && !text.startsWith('#') && !text.startsWith('```') && !text.startsWith('|') && !text.startsWith('<')) {
      return text.replace(/\s+/g, ' ').replace(/[*_`]/g, '');
    }
  }

  return '';
}

/** One markdown text as a skill; null when there is nothing to follow. */
export function parseSkillMarkdown(text: string, fallbackName: string, source = fallbackName): ImportedSkill | null {
  const { data, body } = parseFrontMatter(text);

  let instructions = body.trim();

  const heading = /^#\s+(.+)$/m.exec(instructions)?.[1]?.trim();
  const name = clip(asText(data.name).trim() || heading || humanizeName(fallbackName) || 'Untitled skill', 60);

  const description = clip(
    (asText(data.description) || asText(data.when_to_use) || firstParagraph(instructions)).trim(),
    240,
  );

  if (instructions.length > MAX_SKILL_CHARS) {
    instructions = `${instructions.slice(0, MAX_SKILL_CHARS - 40).trimEnd()}\n\n[… cut to fit the size limit]`;
  }

  if (instructions.replace(/^#.*$/gm, '').trim().length < 20) {
    return null;
  }

  const tags = [...new Set(asList(data.tags ?? data.keywords).map((tag) => clip(tag.toLowerCase(), 24)))].slice(0, 8);

  return { name, description, instructions, tags, source };
}

const IGNORED = /(^|\/)(__MACOSX|node_modules|\.git)(\/|$)|(^|\/)\.[^/]+$/;

function dirname(path: string) {
  const index = path.lastIndexOf('/');
  return index < 0 ? '' : path.slice(0, index);
}

function basename(path: string) {
  return path.slice(path.lastIndexOf('/') + 1);
}

/** Skills from a set of markdown files (a ZIP, a folder, a GitHub tree). */
export function skillsFromFiles(input: MarkdownFile[]): ImportedSkill[] {
  const files = input
    .map((file) => ({ ...file, path: file.path.replace(/^\/+/, '') }))
    .filter((file) => /\.(md|markdown)$/i.test(file.path) && !IGNORED.test(file.path))
    .slice(0, MAX_IMPORT_FILES);

  const skillFiles = files.filter((file) => /^skill\.md$/i.test(basename(file.path)));

  if (skillFiles.length === 0) {
    return files
      .filter(
        (file) => !/^(readme|license|changelog|contributing)\.md$/i.test(basename(file.path)) || files.length === 1,
      )
      .map((file) => parseSkillMarkdown(file.text, basename(file.path), file.path))
      .filter((skill): skill is ImportedSkill => skill !== null);
  }

  const roots = skillFiles.map((file) => dirname(file.path));

  // Each reference belongs to the deepest skill folder that contains it.
  const owner = (path: string) =>
    roots
      .filter((root) => root === '' || path === root || path.startsWith(`${root}/`))
      .sort((a, b) => b.length - a.length)[0];

  return skillFiles
    .map((file) => {
      const root = dirname(file.path);
      const fallback = root ? basename(root) : 'skill';
      const skill = parseSkillMarkdown(file.text, fallback, file.path);

      if (!skill) {
        return null;
      }

      const references = files.filter(
        (other) => other !== file && !/^skill\.md$/i.test(basename(other.path)) && owner(other.path) === root,
      );

      let instructions = skill.instructions;

      for (const reference of references) {
        const relative = root ? reference.path.slice(root.length + 1) : reference.path;
        const addition = `\n\n---\n\n## Reference: ${relative}\n\n${parseFrontMatter(reference.text).body.trim()}`;

        if (instructions.length + addition.length > MAX_SKILL_CHARS) {
          instructions += `\n\n[Reference ${relative} left out: the skill reached its size limit]`;
          continue;
        }

        instructions += addition;
      }

      return { ...skill, instructions };
    })
    .filter((skill): skill is ImportedSkill => skill !== null);
}

/* ---------- export ---------- */

function yamlValue(value: string) {
  return /^[\w ,.()/&+-]*$/.test(value) && !/^[\s-]/.test(value) && value.trim() === value
    ? value
    : JSON.stringify(value);
}

export function skillToMarkdown(skill: { name: string; description: string; tags: string[]; instructions: string }) {
  const lines = ['---', `name: ${yamlValue(skill.name)}`, `description: ${yamlValue(skill.description)}`];

  if (skill.tags.length) {
    lines.push(`tags: [${skill.tags.map(yamlValue).join(', ')}]`);
  }

  return `${lines.join('\n')}\n---\n\n${skill.instructions.trim()}\n`;
}

/** A folder name for a skill in an export. */
export function skillSlug(name: string) {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'skill'
  );
}
