import blitzPlugin from '@blitz/eslint-plugin';
import { jsFileExtensions as JS_FILES } from '@blitz/eslint-plugin/dist/configs/javascript.js';
import {
  getNamingConventionRule as namingRule,
  tsFileExtensions as TS_FILES,
} from '@blitz/eslint-plugin/dist/configs/typescript.js';

/* Never linted: build output, installed packages, local tool state. */
const NOT_LINTED = ['**/dist', '**/node_modules', '**/.wrangler', '**/devr/build', '**/.history'];

const asError = (options) => ['error', options];

/* Preset opinions the house style does not follow. */
const SWITCHED_OFF = [
  '@blitz/catch-error-name',
  '@blitz/comment-syntax',
  '@blitz/block-scope-case',
  '@typescript-eslint/no-this-alias',
  '@typescript-eslint/no-empty-object-type',
];

/* Plain on/off checks the house style adds. */
const ALWAYS_ERRORS = ['curly', 'no-eval', 'consistent-return'];

/* House style on top of the shared preset. */
const houseRules = {
  ...Object.fromEntries(SWITCHED_OFF.map((rule) => [rule, 'off'])),
  ...Object.fromEntries(ALWAYS_ERRORS.map((rule) => [rule, 'error'])),
  semi: asError('always'),
  'linebreak-style': asError('unix'),
  'array-bracket-spacing': asError('never'),
  'object-curly-newline': asError({ consistent: true }),
  'keyword-spacing': asError({ before: true, after: true }),
  'arrow-spacing': asError({ before: true, after: true }),
};

/*
 * App code imports through the '~/' alias. The infrastructure library also runs
 * in the worker service (plain Node with type stripping, no path aliases), so it
 * imports its neighbours relatively. studio.ts is Studio-only and still uses '~/'.
 * app-key.ts (also loaded by the worker) and app-address.ts import
 * apphost/app-address.mjs, the one source of truth for addresses of published
 * apps, which lives outside app/.
 */
const RELATIVE_IMPORTS_ALLOWED = [
  'workers/**/*',
  'worker/**/*',
  'app/lib/.server/infra/**/*',
  'app/lib/.server/connections/app-key.ts',
  'app/lib/.server/team/secrets.ts',
  'app/lib/team/app-address.ts',
];

const aliasOnly = {
  'no-restricted-imports': asError({
    patterns: [{ group: ['../'], message: "Relative imports are not allowed. Please use '~/' instead." }],
  }),
};

const sharedPreset = blitzPlugin.configs.recommended();

export default [
  { ignores: NOT_LINTED },
  ...sharedPreset,
  { rules: houseRules },
  { files: ['**/*.tsx'], rules: namingRule({}, true) },
  { files: [...TS_FILES, ...JS_FILES, '**/*.tsx'], ignores: RELATIVE_IMPORTS_ALLOWED, rules: aliasOnly },
];
