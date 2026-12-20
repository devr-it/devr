/*
 * POSIX path helpers that work in the browser as well as on the server.
 *
 * Project files always use forward slashes, whichever runtime hosts the
 * project (in-browser or a Devr Sandbox), so only the POSIX flavour is
 * offered. path-browserify carries Node's POSIX implementation, and its
 * functions do not depend on `this`, so they can be handed out directly.
 */
import type { ParsedPath } from 'node:path';
import posix from 'path-browserify';

interface ProjectPath {
  join(...segments: string[]): string;
  dirname(target: string): string;
  basename(target: string, suffix?: string): string;
  extname(target: string): string;
  relative(from: string, to: string): string;
  isAbsolute(target: string): boolean;
  normalize(target: string): string;
  parse(target: string): ParsedPath;
  format(parts: ParsedPath): string;
}

export const path: ProjectPath = Object.freeze({
  join: posix.join,
  dirname: posix.dirname,
  basename: posix.basename,
  extname: posix.extname,
  relative: posix.relative,
  isAbsolute: posix.isAbsolute,
  normalize: posix.normalize,
  parse: posix.parse,
  format: posix.format,
});
