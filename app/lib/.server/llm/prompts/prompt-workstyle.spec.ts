import { it, describe, expect } from 'vitest';
import * as workstyle from './prompt-workstyle';
import * as projectPrompts from '~/lib/common/prompts/build-prompt';

const enrich = workstyle.withDevelopmentCommentaryWorkstyle;
const occurrences = (haystack: string, needle: string) => haystack.split(needle).length - 1;

describe('withDevelopmentCommentaryWorkstyle prompt enrichment', () => {
  it('adds both the workstyle and project workflow sections to a bare prompt', () => {
    const seed = 'Plain helper system text.';
    const out = enrich(seed);

    expect(out.slice(0, seed.length)).toBe(seed);
    expect(occurrences(out, '<workstyle>')).toBe(1);
    expect(occurrences(out, '</workstyle>')).toBe(1);
    expect(occurrences(out, '<project_mcp_workflow>')).toBe(1);
    expect(out).toContain('install only when dependencies changed or node_modules is missing');
  });

  it('respects a workstyle that is already present and stays idempotent', () => {
    const seed = 'Seeded text.\n\n<workstyle>\nCustom rules here\n</workstyle>';
    const once = enrich(seed);

    expect(once).toContain('<workstyle>\nCustom rules here\n</workstyle>');
    expect(occurrences(once, '<workstyle>')).toBe(1);
    expect(occurrences(once, '<project_mcp_workflow>')).toBe(1);
    expect(enrich(once)).toBe(once);
  });

  it('returns the full build prompt untouched because it already holds both sections', () => {
    const built = projectPrompts.getProjectToolPrompt({
      cwd: '/workspace/app',
      allowedHtmlElements: ['b'],
      modificationTagName: 'edit',
    });

    expect(enrich(built)).toBe(built);
  });

  it('instructs follow-up turns to keep the project and edit by line numbers', () => {
    const out = enrich('Make the todo list app.');

    for (const phrase of [
      'change only what the request needs',
      'workspace_replace_lines with startLine and endLine',
      'its revision as expectedRevision',
      'Reuse the running dev server',
    ]) {
      expect(out).toContain(phrase);
    }
  });
});
