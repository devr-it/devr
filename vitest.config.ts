import { existsSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { cloudAlias } from './scripts/vite/cloud-alias';

/*
 * Tests run in two environments.
 *
 *   node: everything by default. Fast, and a test that reaches for `window`
 *         fails instead of passing by accident.
 *   dom:  only the files listed below, which render React or use browser
 *         storage, history or workers.
 *
 * Moving a file between them is a one-line change here; test/config.spec.ts
 * checks that every test file lands in exactly one environment.
 */

/** `folder/file` for each file: keeps the list grouped by folder. A plain full path works too. */
const under = (folder: string, ...files: string[]) => files.map((file) => `${folder}/${file}`);

const root = fileURLToPath(new URL('./', import.meta.url));

/** The Devr Cloud code's React tests: every *.spec.tsx under app/cloud/ outside .server (none without that folder). */
function cloudDomTests(): string[] {
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name);

      if (entry.isDirectory()) {
        return entry.name === '.server' ? [] : walk(path);
      }

      return entry.name.endsWith('.spec.tsx') ? [relative(root, path)] : [];
    });

  const cloud = join(root, 'app/cloud');

  return existsSync(cloud) ? walk(cloud).sort() : [];
}

export const DOM_TESTS: string[] = [
  ...under('app', 'routes.spec.tsx'),
  ...under(
    'app/components/chat',
    'APIKeyManager.spec.tsx',
    'Artifact.spec.tsx',
    'ChatBox.models.spec.tsx',
    'ChatBox.spec.tsx',
    'CodeBlock.spec.tsx',
    'ImportFolderButton.spec.tsx',
    'ImportZipButton.spec.tsx',
    'Markdown.spec.tsx',
    'ModelSettingsPanel.spec.tsx',
    'ToolApprovalTray.spec.tsx',
    'ToolInvocations.spec.tsx',
    'UserMessage.spec.tsx',
    'ViewOnlyNotice.spec.tsx',
  ),
  ...under('app/components/connectors', 'ConnectorTools.spec.tsx'),
  ...under('app/components/editor/codemirror', 'CodeMirrorEditor.spec.tsx'),
  ...under('app/components/github', 'GitHubTokenForm.spec.tsx', 'PushToGitHub.spec.tsx'),
  ...under('app/components/publish', 'PublishButton.client.spec.tsx', 'StackParts.spec.tsx'),
  ...under('app/components/header', 'AccountMenu.spec.tsx'),
  ...under('app/components/onboarding', 'FirstRunOnboarding.spec.tsx'),
  ...under('app/components/settings', 'UsageSection.spec.tsx'),
  ...under('app/components/sidebar', 'HistoryItem.spec.tsx', 'Menu.spec.tsx'),
  ...under(
    'app/components/team',
    'CommandPalette.spec.tsx',
    'InviteDialog.spec.tsx',
    'OrganizationPanel.spec.tsx',
    'SignedInNotice.spec.tsx',
  ),
  ...under('app/components/ui', 'ColorSchemeDialog.spec.tsx', 'Dialog.spec.tsx', 'Tabs.spec.tsx', 'Tooltip.spec.tsx'),
  ...under(
    'app/components/workbench',
    'ChangedFilesPopover.spec.tsx',
    'EditorPanel.spec.tsx',
    'FileTree.spec.tsx',
    'LockManager.spec.tsx',
    'PortDropdown.spec.tsx',
    'Preview.spec.tsx',
    'PreviewWaiting.spec.tsx',
    'ScreenshotSelector.spec.tsx',
    'Search.spec.tsx',
    'SecretsSection.spec.tsx',
    'VisualEditPanel.spec.tsx',
    'Workbench.client.spec.tsx',
    'WorkbenchReopenButton.spec.tsx',
    'preview-resize.spec.tsx',
  ),
  ...under('app/components/workbench/terminal', 'TerminalTabs.spec.tsx'),
  ...under('app/lib/api', 'cookies.spec.ts'),
  ...under('app/lib/github', 'connection.spec.ts'),
  ...under(
    'app/lib/hooks',
    'useGit.spec.ts',
    'useMessageParser.spec.ts',
    'usePromptEnhancer.spec.ts',
    'useTeamDefaults.spec.tsx',
  ),
  ...under('app/lib/persistence', 'history/chatCache.spec.ts', 'file-locks.spec.ts', 'history/useChatHistory.spec.tsx'),
  ...under('app/lib/security', 'sanitize.spec.ts'),
  ...under('app/lib/stores', 'library-solo.spec.ts', 'integrations/providers.spec.ts'),
  ...under('app/lib/team', 'shortcuts.spec.ts'),
  ...under('app/routes', 'hub.solo.spec.tsx', 'hub.spec.tsx', 'invite.spec.tsx', 'team.spec.tsx', 'welcome.spec.tsx'),
  ...under('app/utils', 'folderImport.spec.ts'),
  ...cloudDomTests(),
];

const IGNORED = [
  ...['node_modules', 'dist', 'build', '.{git,cache,output,temp}'].map((folder) => `**/${folder}/**`),
  'e2e/**', // Playwright, against a running Studio
  'templates/**', // starter apps carry their own tests
  'desktop/**', // its own package
  'sandbox/**', // node --test
  'worker/**', // node --test
  'apphost/**', // node --test
  '.claude/**',
];

const TEST_FILES = '**/*.{test,spec}.{ts,tsx}';

/** One vitest project. Both get test globals, node-setup.ts, and no Vite HMR object. */
function testProject(name: 'node' | 'dom', options: { include: string[]; exclude: string[]; extraSetup?: string }) {
  return {
    name,
    environment: name === 'dom' ? 'jsdom' : name,
    globals: true,
    define: { 'import.meta.hot': 'undefined' },
    setupFiles: ['./test/node-setup.ts', ...(options.extraSetup ? [options.extraSetup] : [])],
    include: options.include,
    exclude: options.exclude,
  };
}

const projects = [
  testProject('node', { include: [TEST_FILES], exclude: [...IGNORED, ...DOM_TESTS] }),
  testProject('dom', { include: DOM_TESTS, exclude: IGNORED, extraSetup: './test/dom-setup.ts' }),
];

const alias = [...cloudAlias(), { find: '~', replacement: fileURLToPath(new URL('./app', import.meta.url)) }];

export default defineConfig({
  test: {
    projects: projects.map((test) => ({ resolve: { alias }, test })),
    coverage: { provider: 'v8', reporter: ['text', 'html'], include: ['app/**'], exclude: [TEST_FILES, '**/*.d.ts'] },
  },
});
