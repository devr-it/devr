import JSZip from 'jszip';
import { guardedFetch, UnsafeUrlError, type Resolver } from '~/lib/.server/net/public-url';
import { skillsFromFiles, MAX_IMPORT_FILES, type ImportedSkill, type MarkdownFile } from '~/lib/team/skill-import';
import {
  codeloadUrl,
  packLabel,
  parseSkillPackSource,
  withPackSource,
  type SkillPackSource,
} from '~/lib/team/skill-pack';

/*
 * Reads a skill pack: one public GitHub repository's archive, downloaded from
 * codeload.github.com only (the address is built here from a checked owner,
 * repo and branch; redirects are refused), through the public-address guard,
 * with a size and a time limit. Only the markdown files are unpacked, and
 * nothing is saved: the person picks which skills to import afterwards.
 */

export const MAX_PACK_BYTES = 20 * 1024 * 1024;
export const PACK_TIMEOUT_MS = 30_000;

/** Markdown files larger than this are left out (a skill is a page of rules, not a book). */
const MAX_FILE_BYTES = 300 * 1024;

/** All markdown text unpacked from one archive. */
const MAX_TEXT_BYTES = 40 * 1024 * 1024;

const LICENSE_FILE = /^(licen[cs]e|copying|unlicense)(\.(md|txt|markdown|rst))?$/i;

export class SkillPackError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface SkillPack {
  skills: ImportedSkill[];
  label: string;
  license: string | null;
  source: SkillPackSource;
}

/** Drops a response body we are not going to read. */
const discard = (response: Response) => response.body?.cancel().catch(() => undefined);

/**
 * Buffers the archive while counting bytes, and gives up (cancelling the
 * download) the moment it grows past `limit`.
 */
async function readCapped(response: Response, limit: number): Promise<ArrayBuffer> {
  const announced = Number(response.headers.get('content-length'));

  if (Number.isFinite(announced) && announced > limit) {
    await discard(response);
    throw tooLarge(limit);
  }

  const pieces: Uint8Array[] = [];

  let received = 0;

  if (response.body) {
    const stream = response.body.getReader();

    while (true) {
      const next = await stream.read();

      if (next.done) {
        break;
      }

      received += next.value.byteLength;

      if (received > limit) {
        await stream.cancel().catch(() => undefined);
        throw tooLarge(limit);
      }

      pieces.push(next.value);
    }
  }

  return new Blob(pieces as BlobPart[]).arrayBuffer();
}

function tooLarge(limit: number) {
  return new SkillPackError(
    `That repository is larger than ${Math.round(limit / 1024 / 1024)} MB. Point to its skills folder with …/tree/<branch>/<folder>, or download it and import a ZIP of the skills.`,
    413,
  );
}

/** The size JSZip read from the archive's directory, before anything is inflated. */
function declaredSize(entry: JSZip.JSZipObject): number {
  const size = (entry as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize;
  return typeof size === 'number' ? size : 0;
}

/** Markdown files and the license file's name from a codeload archive (one top folder, dropped). */
export async function readPackArchive(
  archive: ArrayBuffer,
  subPath = '',
): Promise<{ files: MarkdownFile[]; license: string | null }> {
  let zip: JSZip;

  try {
    zip = await JSZip.loadAsync(archive);
  } catch {
    throw new SkillPackError('GitHub sent something that is not a ZIP archive. Try again later.', 502);
  }

  const entries = Object.values(zip.files).filter((entry) => !entry.dir);
  const top = entries.find((entry) => entry.name.includes('/'))?.name.split('/')[0];
  const prefix = top ? `${top}/` : '';
  const folder = subPath ? `${subPath.replace(/\/+$/, '')}/` : '';
  const files: MarkdownFile[] = [];

  let license: string | null = null;
  let budget = MAX_TEXT_BYTES;

  for (const entry of entries) {
    if (!entry.name.startsWith(prefix)) {
      continue;
    }

    const path = entry.name.slice(prefix.length);

    if (!license && LICENSE_FILE.test(path)) {
      license = path;
    }

    if (!/\.(md|markdown)$/i.test(path) || (folder && !path.startsWith(folder))) {
      continue;
    }

    const size = declaredSize(entry);

    if (size > MAX_FILE_BYTES || size > budget || files.length >= MAX_IMPORT_FILES) {
      continue;
    }

    const text = await entry.async('string');

    if (text.length > MAX_FILE_BYTES) {
      continue;
    }

    budget -= text.length;
    files.push({ path: folder ? path.slice(folder.length) : path, text });
  }

  return { files, license };
}

/**
 * The same skill often sits in a repository twice (a copy for each agent, in
 * a hidden folder such as .claude/ or .openclaw/): keep one per name, the
 * copy outside hidden folders first.
 */
function onePerName(skills: ImportedSkill[]) {
  const hidden = (skill: ImportedSkill) => skill.source.split('/').some((part) => part.startsWith('.'));
  const sorted = [...skills].sort((a, b) => Number(hidden(a)) - Number(hidden(b)));
  const seen = new Set<string>();
  const kept = new Set<ImportedSkill>();

  for (const skill of sorted) {
    const key = skill.name.toLowerCase();

    if (!seen.has(key)) {
      seen.add(key);
      kept.add(skill);
    }
  }

  return skills.filter((skill) => kept.has(skill));
}

/** Downloads and reads one pack. `fetch` and `resolve` are for tests; the guard always wraps them. */
export async function fetchSkillPack(
  raw: string,
  options: { fetch?: FetchLike; resolve?: Resolver | null } = {},
): Promise<SkillPack> {
  const source = parseSkillPackSource(raw);

  if (!source) {
    throw new SkillPackError(
      'Paste a public GitHub repository: owner/repo, owner/repo#branch, or a github.com link (…/tree/branch/folder works too).',
    );
  }

  const url = codeloadUrl(source);

  // Only codeload.github.com, never a redirect elsewhere, never a private address.
  if (new URL(url).hostname !== 'codeload.github.com') {
    throw new SkillPackError('Only GitHub repositories can be added.');
  }

  const request = guardedFetch({ fetch: options.fetch, resolve: options.resolve, maxRedirects: 0 });

  const response = await request(url, {
    headers: { 'User-Agent': 'Devr-skill-packs', Accept: 'application/zip' },
    signal: AbortSignal.timeout(PACK_TIMEOUT_MS),
  }).catch((error: unknown) => {
    if (error instanceof UnsafeUrlError) {
      throw new SkillPackError(
        error.reason === 'redirects'
          ? 'GitHub answered with a redirect, which is not followed. Check the link.'
          : 'GitHub could not be reached safely from this server.',
        502,
      );
    }

    if ((error as Error)?.name === 'TimeoutError' || (error as Error)?.name === 'AbortError') {
      throw new SkillPackError('GitHub took too long to send that repository. Try again.', 504);
    }

    throw new SkillPackError('GitHub could not be reached. Try again in a moment.', 502);
  });

  if (response.status === 404) {
    await discard(response);
    throw new SkillPackError('That repository or branch was not found. Only public repositories can be added.', 404);
  }

  if (!response.ok) {
    await discard(response);
    throw new SkillPackError(`GitHub answered ${response.status}. Try again later.`, 502);
  }

  const archive = await readCapped(response, MAX_PACK_BYTES);
  const { files, license } = await readPackArchive(archive, source.path);

  // A pack is SKILL.md files; a repository without any is documentation, not skills.
  const skillFiles = files.filter((file) => /(^|\/)skill\.md$/i.test(file.path));
  const skills = onePerName(skillsFromFiles(files)).map((skill) => withPackSource(skill, source, license));

  if (skillFiles.length === 0 || skills.length === 0) {
    throw new SkillPackError(
      source.path
        ? 'No skills were found in that folder.'
        : 'No skills (SKILL.md files) were found in that repository.',
      404,
    );
  }

  return { skills, label: packLabel(source), license, source };
}
