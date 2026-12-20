// @unocss-include: the class names below are only written here.
/*
 * Which Phosphor icon and colour represent a file, decided from its name.
 * Whole names (package.json, Dockerfile…) win over extensions.
 */

export interface FileIconKind {
  icon: string;
  color: string;
}

const BY_NAME: Record<string, FileIconKind> = {
  'package.json': { icon: 'i-ph:package', color: 'text-red-400' },
  'tsconfig.json': { icon: 'i-ph:file-ts', color: 'text-blue-500' },
  'readme.md': { icon: 'i-ph:book-open', color: 'text-blue-400' },
  license: { icon: 'i-ph:scales', color: 'text-gray-500' },
  '.gitignore': { icon: 'i-ph:git-branch', color: 'text-orange-500' },
};

const DOCKERFILE: FileIconKind = { icon: 'i-ph:file-code', color: 'text-blue-500' };
const ENV_FILE: FileIconKind = { icon: 'i-ph:file-lock', color: 'text-green-500' };
export const FALLBACK_FILE_ICON: FileIconKind = { icon: 'i-ph:file', color: 'text-gray-400' };

/** [icon, colour, extensions] — one row per look. */
const BY_EXTENSION_ROWS: Array<[string, string, string]> = [
  ['i-ph:file-js', 'text-yellow-500', 'js jsx mjs cjs'],
  ['i-ph:file-js', 'text-blue-500', 'ts tsx mts cts'],
  ['i-ph:file-html', 'text-orange-500', 'html htm xhtml'],
  ['i-ph:file-css', 'text-blue-400', 'css scss sass less'],
  ['i-ph:brackets-curly', 'text-yellow-400', 'json jsonc'],
  ['i-ph:file-text', 'text-gray-500', 'md markdown txt toml ini conf config'],
  ['i-ph:file-py', 'text-green-500', 'py pyc pyd pyo'],
  ['i-ph:file-code', 'text-red-500', 'java class jar'],
  ['i-ph:file-code', 'text-purple-500', 'php'],
  ['i-ph:file-rs', 'text-red-600', 'rb ruby'],
  ['i-ph:file-cpp', 'text-blue-600', 'c cpp h hpp cc'],
  ['i-ph:file-rs', 'text-cyan-500', 'go'],
  ['i-ph:file-rs', 'text-orange-600', 'rs rust'],
  ['i-ph:file-code', 'text-orange-500', 'swift'],
  ['i-ph:file-code', 'text-purple-400', 'kt kotlin'],
  ['i-ph:file-code', 'text-cyan-400', 'dart'],
  ['i-ph:file-cloud', 'text-purple-300', 'yml yaml'],
  ['i-ph:file-code', 'text-orange-300', 'xml'],
  ['i-ph:file-code', 'text-green-400', 'svg'],
  ['i-ph:file-pdf', 'text-red-500', 'pdf'],
  ['i-ph:file-doc', 'text-blue-600', 'doc docx'],
  ['i-ph:file-xls', 'text-green-600', 'xls xlsx'],
  ['i-ph:file-ppt', 'text-red-600', 'ppt pptx'],
  ['i-ph:file-image', 'text-pink-500', 'jpg jpeg png gif bmp webp ico tiff'],
  ['i-ph:file-audio', 'text-green-500', 'mp3 wav ogg flac aac'],
  ['i-ph:file-video', 'text-blue-500', 'mp4 avi mov wmv flv webm mkv'],
  ['i-ph:file-zip', 'text-yellow-600', 'zip rar 7z tar gz bz2'],
];

const BY_EXTENSION = new Map<string, FileIconKind>(
  BY_EXTENSION_ROWS.flatMap(([icon, color, extensions]) =>
    extensions.split(' ').map((extension): [string, FileIconKind] => [extension, { icon, color }]),
  ),
);

export function fileIconKind(filename: string): FileIconKind {
  const base = filename.slice(filename.lastIndexOf('/') + 1);
  const lower = base.toLowerCase();

  if (Object.hasOwn(BY_NAME, lower)) {
    return BY_NAME[lower];
  }

  if (base.startsWith('Dockerfile')) {
    return DOCKERFILE;
  }

  if (lower === '.env' || lower.startsWith('.env.')) {
    return ENV_FILE;
  }

  const dot = lower.lastIndexOf('.');

  return dot === -1 ? FALLBACK_FILE_ICON : (BY_EXTENSION.get(lower.slice(dot + 1)) ?? FALLBACK_FILE_ICON);
}
