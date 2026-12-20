import JSZip from 'jszip';
import type { StarterFile } from './starter-templates';

/*
 * Turning a starter repository's bytes into the file list the chat imports.
 * Starters reach the client as text inside devrAction tags, so anything that
 * is not valid UTF-8 text (images, fonts) is left out rather than mangled.
 */

/** Files at or above this size are skipped, except dependency lockfiles. */
export const TEMPLATE_FILE_SIZE_LIMIT = 100_000;

const LOCKFILE = /(?:^|\/)(?:package-lock\.json|yarn\.lock|pnpm-lock\.yaml)$/;

export function withinTemplateSizeLimit(path: string, size: number): boolean {
  return size < TEMPLATE_FILE_SIZE_LIMIT || LOCKFILE.test(path);
}

/** The repository's own Git data, never part of a project. `.gitignore` and friends are kept. */
export function isGitMetadata(path: string): boolean {
  return path === '.git' || path.startsWith('.git/');
}

const strictUtf8 = new TextDecoder('utf-8', { fatal: true });

/** The bytes as text, or null when they are binary. */
export function readAsText(bytes: Uint8Array): string | null {
  if (bytes.indexOf(0) !== -1) {
    return null;
  }

  try {
    return strictUtf8.decode(bytes);
  } catch {
    return null;
  }
}

export function starterFile(path: string, content: string): StarterFile {
  const slash = path.lastIndexOf('/');

  return { name: path.slice(slash + 1), path, content };
}

/** Bytes of a base64 string such as the GitHub contents API returns (it wraps lines). */
export function decodeBase64(encoded: string): Uint8Array {
  const binary = atob(encoded.replace(/\s+/g, ''));
  const bytes = new Uint8Array(binary.length);

  for (let index = 0; index < binary.length; index++) {
    bytes[index] = binary.charCodeAt(index);
  }

  return bytes;
}

/**
 * Reads a GitHub archive (codeload branch archive or release zipball). GitHub
 * puts every file under one top folder such as `repo-main/`; that folder is
 * dropped from the paths and anything outside it is ignored.
 */
export async function unpackTemplateArchive(archive: ArrayBuffer): Promise<StarterFile[]> {
  const zip = await JSZip.loadAsync(archive);
  const entries = Object.values(zip.files);
  const top = entries.find((entry) => entry.name.includes('/'))?.name.split('/')[0];

  if (!top) {
    throw new Error('The template archive is empty');
  }

  const prefix = `${top}/`;

  const files: Array<StarterFile | null> = await Promise.all(
    entries.map(async (entry) => {
      if (entry.dir || !entry.name.startsWith(prefix)) {
        return null;
      }

      const path = entry.name.slice(prefix.length);
      const bytes = await entry.async('uint8array');

      if (!path || !withinTemplateSizeLimit(path, bytes.byteLength)) {
        return null;
      }

      const text = readAsText(bytes);

      return text === null ? null : starterFile(path, text);
    }),
  );

  return files.filter((file): file is StarterFile => file !== null);
}
