import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { AgentError, relativeTo, resolveInside } from './paths.mjs';

/** Folders that are generated or installed, never part of what the builder reads. */
export const SKIPPED = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  '.cache',
  '.turbo',
  '.vite',
  '__pycache__',
  '.venv',
  'venv',
  '.pytest_cache',
  '.mypy_cache',
]);

export const LIMITS = {
  listEntries: 5000,
  readBytes: 2 * 1024 * 1024,
  writeBytes: 10 * 1024 * 1024,
  searchResults: 200,
  searchFileBytes: 1024 * 1024,
};

const isBinary = (buffer) => buffer.subarray(0, 8000).includes(0);

/**
 * Files below `dir`. `depth: 1` lists one folder's own entries (installed and generated folders
 * included, as a file browser shows them); deeper listings skip those folders.
 */
export async function listFiles(root, dir = '.', { depth = Infinity } = {}) {
  const start = await resolveInside(root, dir === '' ? '.' : dir);
  const skip = depth !== 1;
  const entries = [];
  let truncated = false;

  async function walk(folder, level) {
    let items;

    try {
      items = await fs.readdir(folder, { withFileTypes: true });
    } catch (error) {
      if (error.code === 'ENOENT' && folder === start) {
        throw new AgentError(404, 'not_found', 'No such folder.');
      }

      return;
    }

    items.sort((a, b) => a.name.localeCompare(b.name));

    for (const item of items) {
      if (entries.length >= LIMITS.listEntries) {
        truncated = true;
        return;
      }

      const full = path.join(folder, item.name);

      if (item.isDirectory()) {
        if (skip && SKIPPED.has(item.name)) {
          continue;
        }

        entries.push({ path: relativeTo(root, full), type: 'dir' });

        if (level + 1 < depth) {
          await walk(full, level + 1);
        }
      } else if (item.isFile()) {
        // A file can go away between the listing and this look (a save replaces files by renaming).
        const stat = await fs.stat(full).catch(() => null);

        if (stat) {
          entries.push({ path: relativeTo(root, full), type: 'file', size: stat.size });
        }
      } else if (item.isSymbolicLink()) {
        entries.push({ path: relativeTo(root, full), type: 'link' });
      }
    }
  }

  await walk(start, 0);

  return { entries, truncated };
}

export async function readFile(root, file) {
  const target = await resolveInside(root, file);
  let stat;

  try {
    stat = await fs.stat(target);
  } catch {
    throw new AgentError(404, 'not_found', `${file} does not exist.`);
  }

  if (!stat.isFile()) {
    throw new AgentError(400, 'not_a_file', `${file} is not a file.`);
  }

  if (stat.size > LIMITS.readBytes) {
    throw new AgentError(413, 'too_large', `${file} is larger than ${LIMITS.readBytes / 1024 / 1024} MB.`);
  }

  const buffer = await fs.readFile(target);

  return isBinary(buffer)
    ? { path: file, encoding: 'base64', content: buffer.toString('base64'), size: stat.size }
    : { path: file, encoding: 'utf8', content: buffer.toString('utf8'), size: stat.size };
}

export async function writeFile(root, file, content, encoding = 'utf8') {
  if (typeof content !== 'string') {
    throw new AgentError(400, 'bad_content', 'content must be a string.');
  }

  if (encoding !== 'utf8' && encoding !== 'base64') {
    throw new AgentError(400, 'bad_encoding', 'encoding is utf8 or base64.');
  }

  const buffer = Buffer.from(content, encoding);

  if (buffer.length > LIMITS.writeBytes) {
    throw new AgentError(413, 'too_large', `Files are limited to ${LIMITS.writeBytes / 1024 / 1024} MB.`);
  }

  const target = await resolveInside(root, file);
  await fs.mkdir(path.dirname(target), { recursive: true });

  // Write next to the file, then rename: a reader never sees half a file.
  const temporary = `${target}.${randomBytes(6).toString('hex')}.tmp`;

  try {
    await fs.writeFile(temporary, buffer);
    await fs.rename(temporary, target);
  } catch (error) {
    await fs.rm(temporary, { force: true });
    throw error;
  }

  return { path: file, size: buffer.length };
}

const count = (text, part) => {
  let total = 0;

  for (let at = text.indexOf(part); at !== -1; at = text.indexOf(part, at + part.length)) {
    total += 1;
  }

  return total;
};

/** Exact replacements, applied in order. Each `old` must occur exactly once at its turn. */
export async function editFile(root, file, edits) {
  if (!Array.isArray(edits) || edits.length === 0 || edits.length > 100) {
    throw new AgentError(400, 'bad_edits', 'edits must list 1 to 100 replacements.');
  }

  const current = await readFile(root, file);

  if (current.encoding !== 'utf8') {
    throw new AgentError(400, 'binary', `${file} is not a text file.`);
  }

  let text = current.content;

  edits.forEach((edit, index) => {
    if (!edit || typeof edit.old !== 'string' || typeof edit.new !== 'string' || edit.old.length === 0) {
      throw new AgentError(400, 'bad_edits', `Edit ${index + 1} needs "old" (not empty) and "new" text.`);
    }

    const found = count(text, edit.old);

    if (found !== 1) {
      throw new AgentError(
        409,
        found === 0 ? 'edit_not_found' : 'edit_ambiguous',
        found === 0
          ? `Edit ${index + 1}: the text to replace is not in ${file}.`
          : `Edit ${index + 1}: the text to replace occurs ${found} times in ${file}; include more surrounding text.`,
      );
    }

    text = text.replace(edit.old, () => edit.new);
  });

  return writeFile(root, file, text);
}

export async function removePath(root, file) {
  const target = await resolveInside(root, file);

  if (target === (await fs.realpath(root))) {
    throw new AgentError(400, 'root', 'The project folder itself cannot be removed.');
  }

  await fs.rm(target, { recursive: true, force: true });

  return { path: file };
}

export async function movePath(root, from, to) {
  const source = await resolveInside(root, from);
  const target = await resolveInside(root, to);

  try {
    await fs.access(source);
  } catch {
    throw new AgentError(404, 'not_found', `${from} does not exist.`);
  }

  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.rename(source, target);

  return { from, to };
}

export async function search(root, { query, regex = false, caseSensitive = false, dir = '.' } = {}) {
  if (typeof query !== 'string' || query.length === 0 || query.length > 500) {
    throw new AgentError(400, 'bad_query', 'query must be 1 to 500 characters.');
  }

  let pattern;

  try {
    pattern = new RegExp(regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), caseSensitive ? '' : 'i');
  } catch {
    throw new AgentError(400, 'bad_regex', 'That is not a valid regular expression.');
  }

  const { entries } = await listFiles(root, dir);
  const matches = [];

  for (const entry of entries) {
    if (entry.type !== 'file' || entry.size > LIMITS.searchFileBytes) {
      continue;
    }

    const buffer = await fs.readFile(path.join(root, entry.path)).catch(() => null);

    if (!buffer || isBinary(buffer)) {
      continue;
    }

    const lines = buffer.toString('utf8').split('\n');

    for (let index = 0; index < lines.length; index += 1) {
      if (pattern.test(lines[index])) {
        matches.push({ path: entry.path, line: index + 1, text: lines[index].slice(0, 300) });

        if (matches.length >= LIMITS.searchResults) {
          return { matches, truncated: true };
        }
      }
    }
  }

  return { matches, truncated: false };
}

export async function makeDir(root, dir) {
  const target = await resolveInside(root, dir);
  await fs.mkdir(target, { recursive: true });

  return { path: dir };
}

/** Many files at once (a project import): each written as writeFile does. */
export async function writeMany(root, files) {
  if (!Array.isArray(files) || files.length === 0 || files.length > 5000) {
    throw new AgentError(400, 'bad_files', 'files must list 1 to 5,000 files.');
  }

  let total = 0;

  for (const file of files) {
    total += typeof file?.content === 'string' ? file.content.length : 0;
  }

  if (total > LIMITS.writeBytes * 5) {
    throw new AgentError(413, 'too_large', 'That is too much to write at once; send it in parts.');
  }

  for (const file of files) {
    if (file?.type === 'dir') {
      await makeDir(root, file.path);
    } else {
      await writeFile(root, file?.path, file?.content, file?.encoding);
    }
  }

  return { written: files.length };
}

/** What each changed path is now: a file, a folder, or gone. */
export async function describePaths(root, paths) {
  const described = [];

  for (const file of paths) {
    try {
      const stat = await fs.stat(await resolveInside(root, file));
      described.push({ path: file, kind: stat.isDirectory() ? 'dir' : 'file' });
    } catch {
      described.push({ path: file, kind: 'gone' });
    }
  }

  return described;
}
