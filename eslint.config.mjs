import importX from 'eslint-plugin-import-x';
import prettier from 'eslint-plugin-prettier/recommended';
import tseslint from 'typescript-eslint';

/*
 * Devr's lint rules. Prettier owns how code looks; the rules here are for
 * mistakes, names and how files may import each other.
 */

/** Build output, installed packages and local tool state. */
const GENERATED = ['**/node_modules', '**/dist', '**/build', '**/.wrangler'];

const CODE = ['**/*.{js,mjs,cjs,ts,tsx}'];

const likelyMistakes = {
  curly: ['error', 'all'],
  'consistent-return': 'error',
  'default-case-last': 'error',
  'no-constant-condition': ['error', { checkLoops: false }],
  'no-debugger': 'error',
  'no-eval': 'error',
  'object-shorthand': 'error',
  'prefer-arrow-callback': 'error',

  // `any` is allowed where a library or stored data gives nothing better; an unused name needs a leading "_".
  '@typescript-eslint/no-explicit-any': 'off',
  '@typescript-eslint/no-empty-object-type': 'off',
  '@typescript-eslint/no-this-alias': 'off',
  '@typescript-eslint/no-empty-function': 'off',
  '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', ignoreRestSiblings: true }],
  '@typescript-eslint/ban-ts-comment': ['error', { 'ts-ignore': 'allow-with-description' }],
};

const tidyImports = {
  'import-x/order': ['error', { alphabetize: { order: 'asc', orderImportKind: 'ignore' } }],
};

/** Types are PascalCase everywhere; plain functions are camelCase, and components may be PascalCase. */
const names = (functionFormats) => ({
  '@typescript-eslint/naming-convention': [
    'error',
    { selector: 'typeLike', format: ['PascalCase'] },
    { selector: 'function', format: functionFormats, leadingUnderscore: 'allow' },
  ],
});

/*
 * App code imports through "~/". These files are also loaded by plain Node
 * (the worker service and the app host), which does not know that alias, so
 * they import their neighbours relatively.
 */
const LOADED_BY_PLAIN_NODE = [
  'worker/**',
  'workers/**',
  'app/lib/.server/infra/**',
  'app/lib/.server/connections/app-key.ts',
  'app/lib/.server/team/secrets.ts',
  'app/lib/team/app-address.ts',
];

const throughAlias = {
  'no-restricted-imports': ['error', { patterns: [{ group: ['../*'], message: 'Import it through "~/" instead.' }] }],
};

export default tseslint.config(
  { ignores: GENERATED },
  tseslint.configs.recommended,
  prettier,
  { files: CODE, plugins: { 'import-x': importX }, rules: { ...likelyMistakes, ...tidyImports } },
  { files: ['**/*.ts'], rules: names(['camelCase']) },
  { files: ['**/*.tsx'], rules: names(['camelCase', 'PascalCase']) },
  { files: CODE, ignores: LOADED_BY_PLAIN_NODE, rules: throughAlias },
);
