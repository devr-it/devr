import { describe, expect, it } from 'vitest';
import { activityLabel, explorationSummary, isExplorationTool, pendingIcon, timelineText } from './tool-timeline';

describe('build timeline wording', () => {
  it('describes file work by state, without the project folder', () => {
    const input = { path: '/home/project/src/App.tsx' };

    expect(activityLabel('workspace_read_file', input)).toBe('Read src/App.tsx');
    expect(activityLabel('workspace_write_file', input)).toBe('Writing src/App.tsx');
    expect(activityLabel('workspace_write_file', input, {}, 'output-available')).toBe('Wrote src/App.tsx');
    expect(activityLabel('workspace_write_file', input, { created: true }, 'output-available')).toBe(
      'Created src/App.tsx',
    );
    expect(activityLabel('workspace_patch_file', input, { changed: false }, 'output-available')).toBe(
      'Unchanged src/App.tsx',
    );
    expect(activityLabel('workspace_delete_path', {})).toBe('Deleting project path');
  });

  it('names the team skill the builder loads', () => {
    expect(activityLabel('use_skill', { name: 'Security baseline' })).toBe('Loading skill: Security baseline');
    expect(
      activityLabel('use_skill', { name: 'security baseline' }, { name: 'Security baseline' }, 'output-available'),
    ).toBe('Using skill: Security baseline');
    expect(activityLabel('use_skill', { name: 'Nope' }, { isError: true }, 'output-error')).toBe(
      'Skill not available: Nope',
    );
    expect(pendingIcon('use_skill')).toBe('i-ph:book-open');
  });

  it('describes commands and failures', () => {
    expect(activityLabel('workspace_run_command', { command: 'npm test' }, {}, 'process-running')).toBe(
      'Started npm test',
    );
    expect(activityLabel('workspace_run_command', { command: 'npm test' }, {}, 'output-error')).toBe(
      'Failed: npm test',
    );
    expect(activityLabel('workspace_run_command', {}, { status: 'waiting-for-install', command: 'npm run dev' })).toBe(
      'Waiting for dependencies before npm run dev',
    );
    expect(activityLabel('build_finish', {}, { blocked: true }, 'output-error')).toBe('Task blocked');
    expect(activityLabel('build_finish', {}, { completed: true }, 'output-available')).toBe(
      'Completion criteria checked',
    );
    expect(activityLabel('custom_tool', null)).toBe('Using custom_tool');
  });

  it('summarises exploration', () => {
    expect(isExplorationTool('workspace_list_paths')).toBe(true);
    expect(isExplorationTool('workspace_write_file')).toBe(false);
    expect(
      explorationSummary([
        'workspace_read_file',
        'workspace_read_file',
        'workspace_list_paths',
        'workspace_search_content',
      ]),
    ).toBe('Explored 2 reads, 1 list, 1 search');
  });

  it('picks an icon for waiting calls and strips old build tags from text', () => {
    expect(pendingIcon('workspace_replace_lines')).toBe('i-ph:pen');
    expect(pendingIcon('research_fetch')).toBe('i-ph:file');
    expect(timelineText('Done.<devrArtifact id="a"><devrAction type="file">x</devrAction></devrArtifact>')).toBe(
      'Done.',
    );
  });
});
