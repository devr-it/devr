import ignore from 'ignore';
import { filePathAttribute } from '~/utils/zip-entries';

/** Upper bound on files accepted from one folder or archive import. */
export const MAX_FILES = 1000;

/* Folders and files an import skips: installed packages, VCS data, build output, editor state and logs. */
const skippedOnImport = ignore().add([
  'node_modules/**',
  '.git/**',
  'dist/**',
  'build/**',
  '.next/**',
  'coverage/**',
  '.cache/**',
  '.vscode/**',
  '.idea/**',
  '**/*.log',
  '**/.DS_Store',
  '**/npm-debug.log*',
  '**/yarn-debug.log*',
  '**/yarn-error.log*',
]);

/** Short random id for imported chat messages (not for anything security sensitive). */
export const generateId = () => Math.random().toString(36).substring(2, 15);

const TAB = 9;
const LINE_FEED = 10;
const CARRIAGE_RETURN = 13;
const SNIFF_BYTES = 1024;

/** Treats a file as binary when its first kilobyte has a NUL or a control byte other than tab/CR/LF. */
export async function isBinaryFile(file: File): Promise<boolean> {
  const head = new Uint8Array(await file.slice(0, SNIFF_BYTES).arrayBuffer());

  return head.some(
    (value) => value === 0 || (value < 32 && value !== TAB && value !== LINE_FEED && value !== CARRIAGE_RETURN),
  );
}

/** True unless the relative path falls under one of the import skip rules. */
export function shouldIncludeFile(path: string): boolean {
  return !skippedOnImport.ignores(path);
}

/** Wraps edited files as a file-action artifact so the model sees the person's own changes. */
export function filesToArtifacts(files: { [path: string]: { content: string } }, id: string): string {
  const actions = Object.entries(files).map(([path, { content }]) =>
    ['', `<devrAction type="file" ${filePathAttribute(path)}>`, content, '</devrAction>', ''].join('\n'),
  );

  return ['', `<devrArtifact id="${id}" title="User Updated Files">`, actions.join('\n'), '</devrArtifact>', '  '].join(
    '\n',
  );
}
