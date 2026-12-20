/*
 * Files nobody writes by hand: installed packages, build output, tool state and logs. Imports skip them and the model
 * never sees them. Written as .gitignore patterns.
 */

const FOLDERS = ['.cache', '.git', '.idea', '.next', '.vscode', 'build', 'coverage', 'dist', 'node_modules'];

export const GENERATED_FILES: readonly string[] = [
  ...FOLDERS.map((folder) => `${folder}/**`),
  '**/.DS_Store',
  '**/*.log',

  // A crashed package manager numbers its logs: npm-debug.log.1
  ...['npm-debug', 'yarn-debug', 'yarn-error'].map((name) => `**/${name}.log*`),
];

/** Lock files are kept in a project but are too long, and too dull, to show a model. */
export const LOCK_FILES: readonly string[] = ['json', 'yml'].map((extension) => `**/*lock.${extension}`);
