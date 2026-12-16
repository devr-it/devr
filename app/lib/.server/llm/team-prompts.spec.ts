import { describe, expect, it } from 'vitest';
import {
  buildEnhancerPrompt,
  compactReply,
  isTeamModeEnv,
  parseSuggestions,
  teamQualityRulesEnabled,
  TEAM_BUILD_RULES,
} from './team-prompts';

describe('team mode detection', () => {
  it('turns quality rules on only in team mode, unless switched off', () => {
    expect(isTeamModeEnv({})).toBe(false);
    expect(teamQualityRulesEnabled({ DATABASE_URL: 'postgres://x' })).toBe(true);
    expect(teamQualityRulesEnabled({ DATABASE_URL: 'postgres://x', TEAM_QUALITY_RULES: 'off' })).toBe(false);
  });

  it('carries the security baseline', () => {
    expect(TEAM_BUILD_RULES).toContain('Row Level Security');
    expect(TEAM_BUILD_RULES).toContain('Never put secrets');
  });
});

describe('prompt improver', () => {
  it('wraps the request and asks for both request kinds', () => {
    const prompt = buildEnhancerPrompt('todo app for drivers');

    expect(prompt).toContain('<request>\ntodo app for drivers\n</request>');
    expect(prompt).toContain('**Done when:**');
    expect(prompt).toContain('precise change request');
  });
});

describe('suggestions', () => {
  it('parses JSON wrapped in prose or fences, dedupes and caps at 4', () => {
    const text =
      'Sure!\n```json\n[{"label":"Add sign-in","prompt":"Add email sign-in."},{"label":"add sign-in","prompt":"dup"},' +
      '{"label":"Dark mode","prompt":"Add a dark mode toggle."},{"label":"Export CSV","prompt":"Export table to CSV."},' +
      '{"label":"Charts","prompt":"Add charts."},{"label":"Search","prompt":"Add search."}]\n```';

    const parsed = parseSuggestions(text);

    expect(parsed.map((item) => item.label)).toEqual(['Add sign-in', 'Dark mode', 'Export CSV', 'Charts']);
  });

  it('returns nothing for malformed output', () => {
    expect(parseSuggestions('no json here')).toEqual([]);
    expect(parseSuggestions('[{"label": 3}]')).toEqual([]);
    expect(parseSuggestions('[not json]')).toEqual([]);
  });

  it('compacts generated files out of the reply', () => {
    const reply =
      'Built it.\n<devrArtifact id="a" title="x"><devrAction type="file" filePath="src/App.tsx">export default 1;</devrAction>' +
      '<devrAction type="shell">npm install</devrAction></devrArtifact>';

    expect(compactReply(reply)).toBe('Built it.\n[wrote src/App.tsx][ran: npm install]');
  });
});
