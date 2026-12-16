import fs from 'node:fs/promises';
import path from 'node:path';

export class AgentError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/**
 * The absolute path of `relative` inside `root`, or an error. Refuses anything that leaves the
 * root, by `..`, an absolute path, or a symbolic link anywhere along the way (checked on the
 * deepest part that exists, so a link created later cannot be used to write outside either).
 */
export async function resolveInside(root, relative) {
  if (typeof relative !== 'string' || relative.length === 0 || relative.length > 1024 || relative.includes('\0')) {
    throw new AgentError(400, 'bad_path', 'A path inside the project is required.');
  }

  const cleaned = relative.replace(/\\/g, '/').replace(/^\/+/, '');
  const target = path.resolve(root, cleaned);

  if (target !== root && !target.startsWith(root + path.sep)) {
    throw new AgentError(400, 'outside', 'That path is outside the project.');
  }

  // Walk up to the deepest part that exists and make sure its real location is inside the root.
  let existing = target;

  for (;;) {
    try {
      const real = await fs.realpath(existing);
      const realRoot = await fs.realpath(root);

      if (real !== realRoot && !real.startsWith(realRoot + path.sep)) {
        throw new AgentError(400, 'outside', 'That path is outside the project.');
      }

      break;
    } catch (error) {
      if (error instanceof AgentError) {
        throw error;
      }

      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') {
        throw error;
      }

      const parent = path.dirname(existing);

      if (parent === existing) {
        break;
      }

      existing = parent;
    }
  }

  return target;
}

/** The project-relative form of an absolute path inside the root, with forward slashes. */
export function relativeTo(root, absolute) {
  return path.relative(root, absolute).split(path.sep).join('/');
}
