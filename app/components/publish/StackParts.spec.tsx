import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { StackLine } from './StackParts';
import type { ProjectHostingView, StackAdvice } from '~/lib/team/hosting';

/*
 * The top of the Publish panel. Devr Cloud: one line saying the app goes live on Devr, with
 * nothing to choose or connect. Community: the recommendation, its options and "Needs setup".
 */

vi.mock('react-toastify', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const appHost = { code: 'none', compute: 'devr', database: 'devr', files: 'devr' } as const;
const railway = { code: 'github', compute: 'railway', database: 'railway-postgres', files: 'devr' } as const;

const advice: StackAdvice = {
  stack: appHost,
  headline: 'Devr app host',
  reason: 'your app is pages and data',
  ready: true,
  needsSetup: [],
  comingSoon: false,
  reasons: ['Nothing to set up.'],
  alternatives: [
    {
      stack: railway,
      headline: 'Railway (app + database)',
      reason: 'a server of its own',
      ready: false,
      needsSetup: ['railway', 'github'],
      comingSoon: false,
    },
  ],
};

function view(extra: Partial<ProjectHostingView> = {}): ProjectHostingView {
  return {
    stack: appHost,
    overridden: [],
    workspace: appHost,
    choice: 'pick',
    inherited: true,
    mode: 'ask',
    advice,
    needsAnswer: true,
    codeWhere: null,
    ready: { code: ['none'], compute: ['devr'], database: ['devr'], files: ['devr'] },
    issues: [],
    canChange: true,
    github: null,
    ...extra,
  };
}

describe('where a published app goes', () => {
  it('is one line in Devr Cloud: nothing to choose, connect or set up', () => {
    render(
      <StackLine
        projectId="p1"
        hosting={view({ platformRuns: true, needsAnswer: false, mode: 'auto', canChange: false })}
        onChange={() => undefined}
      />,
    );

    expect(screen.getByText(/Goes live on/).textContent).toBe('Goes live on Devr, with its data built in.');
    expect(screen.queryByText(/Needs setup|connect/i)).toBeNull();
    expect(screen.queryByText(/Railway|GitHub|Where your apps go/)).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('says an app with its own server still goes live on Devr in Devr Cloud', () => {
    render(
      <StackLine
        projectId="p1"
        hosting={view({ platformRuns: true, stack: railway, needsAnswer: false })}
        onChange={() => undefined}
      />,
    );

    expect(screen.getByText(/Goes live on/).textContent).toBe('Goes live on Devr, on a server of its own.');
    expect(screen.queryByText(/Railway/)).toBeNull();
  });

  it('keeps the recommendation, its options and what to connect in Community', () => {
    render(<StackLine projectId="p1" hosting={view()} onChange={() => undefined} />);

    expect(screen.getByText('Recommended for this app')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Use this' })).toBeTruthy();
    expect(screen.getByText(/Needs setup: connect Railway and GitHub/)).toBeTruthy();
  });

  it('does not offer an option Devr can’t publish to yet', () => {
    const later = { ...advice.alternatives[0], headline: 'Fly (app + database)', comingSoon: true };

    render(
      <StackLine
        projectId="p1"
        hosting={view({ advice: { ...advice, alternatives: [later] } })}
        onChange={() => undefined}
      />,
    );

    expect(screen.queryByText(/Fly|coming soon|Other options/i)).toBeNull();
  });
});
