/*
 * What leaves the browser when a project is downloaded or copied to a folder.
 */
import type { FileMap } from '~/lib/common/file-tree';
import { extractRelativePath } from '~/utils/diff';

export interface ExportedFile {
  /** Path inside the project, e.g. `src/App.tsx`. */
  relativePath: string;
  content: string | Uint8Array;
}

/** `My Shop` -> `my_shop_<6 chars>`; the suffix keeps repeated downloads apart. */
export function archiveBaseName(projectDescription: string | undefined, now = Date.now()) {
  const name = (projectDescription?.trim() || 'project').toLocaleLowerCase().split(/\s+/).join('_');
  return `${name}_${now.toString(36).slice(-6)}`;
}

function decodeBase64(value: string) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);

  for (let index = 0; index < binary.length; index++) {
    bytes[index] = binary.charCodeAt(index);
  }

  return bytes;
}

/**
 * Every file of the map, ready to write. Text goes as is. Binary files are
 * read from the runtime by `readBytes`; when that fails, the base64 body kept
 * for files created in the editor is used, and a binary with neither is left out.
 */
export async function collectExportFiles(
  files: FileMap,
  readBytes: (relativePath: string) => Promise<Uint8Array | undefined>,
): Promise<ExportedFile[]> {
  const exported: ExportedFile[] = [];

  for (const [filePath, entry] of Object.entries(files)) {
    if (entry?.type !== 'file') {
      continue;
    }

    const relativePath = extractRelativePath(filePath);

    if (!entry.isBinary) {
      exported.push({ relativePath, content: entry.content });
      continue;
    }

    let bytes: Uint8Array | undefined;

    try {
      bytes = await readBytes(relativePath);
    } catch {
      bytes = undefined;
    }

    if (!bytes && entry.content) {
      try {
        bytes = decodeBase64(entry.content);
      } catch {
        bytes = undefined;
      }
    }

    if (bytes) {
      exported.push({ relativePath, content: bytes });
    }
  }

  return exported;
}
