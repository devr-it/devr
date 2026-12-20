import * as rtl from '@testing-library/react';
import * as nano from 'nanostores';
import { afterEach, describe, it, expect, vi } from 'vitest';
import * as card from './Artifact';
import * as status from './artifact-status';

/*
 * The workbench store pulls in a project runtime, so the card is given a
 * small fake carrying only what it reads. vi.hoisted runs ahead of the static
 * imports, which is why nanostores is loaded dynamically in there.
 */
const fakeBench = await vi.hoisted(async () => {
  const stores = await import('nanostores');

  return {
    artifacts: stores.map<Record<string, unknown>>({}),
    previews: stores.atom<unknown[]>([]),
    alert: stores.atom<unknown>(undefined),
    showWorkbench: { get: vi.fn(() => false), set: vi.fn() },
    currentView: { get: vi.fn(() => 'preview'), set: vi.fn() },
    setSelectedFile: vi.fn<(path: string) => void>(),
  };
});

vi.mock('~/lib/stores/workspace/workbench', () => ({ workbenchStore: fakeBench }));

interface Step {
  type: 'file' | 'shell' | 'start';
  status: 'pending' | 'running' | 'complete' | 'failed' | 'aborted';
  filePath?: string;
  content?: string;
}

const stepStore = (steps: Step[]) =>
  nano.map<Record<string, Step>>(Object.fromEntries(steps.map((s, n) => [`k${n}`, s])));

interface Staged {
  title?: string;
  setup?: boolean;
  open?: boolean;
  steps?: nano.MapStore<Record<string, Step>>;
}

function stage(id: string, opts: Staged = {}) {
  const steps = opts.steps ?? stepStore([]);
  fakeBench.artifacts.setKey(id, {
    id,
    title: opts.title ?? 'Untitled build',
    type: opts.setup ? 'bundled' : undefined,
    closed: !opts.open,
    runner: { actions: steps },
  });

  return steps;
}

const show = (id: string) => rtl.render(<card.Artifact messageId="msg-1" artifactId={id} />);
const spinnerCount = (root: HTMLElement) => root.querySelectorAll('[class*="i-svg-spinners:90-ring-with-bg"]').length;

const fileStep = (filePath: string, state: Step['status'] = 'complete'): Step => ({
  type: 'file',
  status: state,
  filePath,
});

afterEach(() => {
  rtl.cleanup();
  vi.clearAllMocks();
  fakeBench.artifacts.set({});
  fakeBench.previews.set([]);
  fakeBench.alert.set(undefined);
});

describe('before and after the workbench knows the artifact', () => {
  it('renders nothing for an unknown id, then the card once the entry shows up', () => {
    const view = show('pending-id');
    expect(view.container.childElementCount).toBe(0);

    rtl.act(() => {
      stage('pending-id', { title: 'Arrived later' });
    });

    expect(view.container.textContent).toContain('Arrived later');
  });

  it('clears itself when the artifacts map is reset (switching chats)', () => {
    stage('old', { title: 'Old chat card' });

    const view = show('old');
    expect(view.container.textContent).toContain('Old chat card');

    rtl.act(() => fakeBench.artifacts.set({}));
    expect(view.container.childElementCount).toBe(0);
  });
});

describe('project setup card', () => {
  const rows: Array<{ label: string; steps: Step[]; open: boolean; heading: string; note: string }> = [
    {
      label: 'a pending shell step',
      steps: [{ type: 'shell', status: 'pending' }],
      open: false,
      heading: 'Creating the project…',
      note: 'Creating the starter files',
    },
    {
      label: 'a file being written',
      steps: [fileStep('a.ts', 'running')],
      open: false,
      heading: 'Creating the project…',
      note: 'Creating the starter files',
    },
    {
      label: 'still streaming with no steps',
      steps: [],
      open: true,
      heading: 'Creating the project…',
      note: 'Creating the starter files',
    },
    {
      label: 'files done and the app started',
      steps: [fileStep('b.ts'), { type: 'start', status: 'running' }],
      open: false,
      heading: 'Project created',
      note: 'Starter files ready',
    },
    {
      label: 'one failed shell step',
      steps: [fileStep('c.ts'), { type: 'shell', status: 'failed' }],
      open: false,
      heading: 'Project setup failed',
      note: 'A setup step failed.',
    },
    {
      label: 'an aborted file step',
      steps: [fileStep('d.ts', 'aborted')],
      open: false,
      heading: 'Project setup stopped',
      note: 'Setup was stopped before it finished.',
    },
    {
      label: 'finished with nothing to do',
      steps: [],
      open: false,
      heading: 'Project setup stopped',
      note: 'There was nothing to set up.',
    },
  ];

  it.each(rows)('summarises $label', ({ steps, open, heading, note }) => {
    stage('setup-card', { setup: true, open, steps: stepStore(steps) });

    const { container } = show('setup-card');
    const text = container.textContent ?? '';

    expect(text.includes(heading)).toBe(true);
    expect(text.includes(note)).toBe(true);
    expect(spinnerCount(container)).toBe(heading === 'Creating the project…' ? 1 : 0);
  });

  it('uses restore wording for the restored-project card', () => {
    stage(status.RESTORED_SETUP_ID, { setup: true, steps: stepStore([fileStep('x.ts')]) });

    const text = show(status.RESTORED_SETUP_ID).container.textContent;

    expect(text).toContain('Project restored');
    expect(text).toContain('Files restored from the last save');
  });

  it('updates live as a running step completes', () => {
    const steps = stage('live', { setup: true, steps: stepStore([{ type: 'shell', status: 'running' }]) });
    const { container } = show('live');

    expect(container.textContent).toContain('Creating the project…');

    rtl.act(() => steps.setKey('k0', { type: 'shell', status: 'complete' }));

    expect(container.textContent).toContain('Project created');
    expect(spinnerCount(container)).toBe(0);
  });

  it('flips workbench visibility on click', () => {
    fakeBench.showWorkbench.get.mockReturnValue(true);
    stage('toggle', { setup: true });

    show('toggle');
    rtl.fireEvent.click(rtl.screen.getByRole('button', { name: /Open the code and preview/ }));

    expect(fakeBench.showWorkbench.set).toHaveBeenCalledTimes(1);
    expect(fakeBench.showWorkbench.set).toHaveBeenCalledWith(false);
  });
});

describe('regular build card', () => {
  it('lists its title, a chip for each file, the command count and the progress track', () => {
    stage('build', {
      title: 'Wire up a signup form',
      steps: stepStore([
        fileStep('app/Signup.tsx'),
        { type: 'shell', status: 'complete', content: 'pnpm add zod' },
        { type: 'start', status: 'running', content: 'pnpm dev' },
      ]),
    });

    const { container } = show('build');

    expect(container.textContent).toContain('Wire up a signup form');
    expect(rtl.screen.getByRole('button', { name: 'app/Signup.tsx' })).toBeTruthy();
    expect(container.textContent).toContain('2 commands');
    expect(rtl.screen.getByRole('list', { name: 'Build progress' })).toBeTruthy();
  });

  it('opens a clicked file chip in the code view under the project folder', () => {
    stage('build', { steps: stepStore([fileStep('pages/home.tsx')]) });

    show('build');
    rtl.fireEvent.click(rtl.screen.getByTitle('Open pages/home.tsx'));

    expect(fakeBench.currentView.set).toHaveBeenCalledWith('code');
    expect(fakeBench.setSelectedFile).toHaveBeenCalledWith('/home/project/pages/home.tsx');
  });

  it('hides chips past the limit behind a "+N more" button that reveals them', () => {
    const extra = 4;
    const count = status.FILE_CHIP_LIMIT + extra;
    const names = Array.from({ length: count }, (_, n) => `mod${n}.js`);
    stage('many', { steps: stepStore(names.map((name) => fileStep(name))) });

    show('many');

    const lastTitle = `Open ${names[count - 1]}`;
    expect(rtl.screen.queryByTitle(lastTitle)).toBeNull();

    rtl.fireEvent.click(rtl.screen.getByRole('button', { name: `+${extra} more` }));

    expect(rtl.screen.queryByTitle(lastTitle)).not.toBeNull();
    expect(rtl.screen.queryByRole('button', { name: `+${extra} more` })).toBeNull();
  });

  it('shows the workbench from its "Open preview" button', () => {
    stage('pv');

    show('pv');
    rtl.fireEvent.click(rtl.screen.getByRole('button', { name: 'Open preview' }));

    expect(fakeBench.showWorkbench.set).toHaveBeenCalledWith(true);
  });

  it('paints a failed file chip in the error colour', () => {
    stage('bad', { steps: stepStore([fileStep('oops.ts', 'failed')]) });

    show('bad');

    expect(rtl.screen.getByTitle('Open oops.ts').className).toContain('text-devr-elements-icon-error');
  });
});
