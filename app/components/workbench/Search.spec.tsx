import { act, cleanup, fireEvent, render } from '@testing-library/react';
import * as fc from 'fast-check';
import { expect, vi, it } from 'vitest';
import * as panel from './Search';
import * as constants from '~/utils/constants';

const spies = vi.hoisted(() => ({ rg: vi.fn(), open: vi.fn(), jump: vi.fn() }));

vi.mock('~/lib/runtime/search/ripgrepClient', () => ({ searchWithRipgrep: spies.rg }));
vi.mock('~/lib/stores/workspace/workbench', () => {
  const store = {
    files: { get: () => Object.create(null) },
    setSelectedFile: spies.open,
    setCurrentDocumentScrollPosition: spies.jump,
  };
  return { workbenchStore: store };
});

const settleTimers = () => act(() => vi.runAllTimersAsync());
const dropTimers = () => vi.clearAllTimers();

it('jumps to the zero-based editor line of whichever hit is clicked, never below line 0', async () => {
  vi.useFakeTimers();

  const stemArb = fc.stringMatching(/^[a-z][a-z0-9_]{0,14}$/);
  const lineArb = fc.option(fc.nat({ max: 5000 }), { nil: undefined });

  try {
    await fc.assert(
      fc.asyncProperty(stemArb, lineArb, async (stem, reported) => {
        spies.open.mockReset();
        spies.jump.mockReset();

        const rel = `lib/${stem}.md`;
        spies.rg.mockResolvedValue({ matches: [{ path: rel, line: reported, text: 'needle in hay' }] });

        const view = render(<panel.Search />);

        try {
          fireEvent.change(view.getByLabelText('Search the project'), { target: { value: 'needle' } });
          await settleTimers();
          fireEvent.click(view.getByTitle(`Line ${reported ?? 1}`));

          expect(spies.open).toHaveBeenCalledTimes(1);
          expect(spies.open).toHaveBeenCalledWith(`${constants.WORK_DIR}/${rel}`);
          expect(spies.jump).toHaveBeenCalledTimes(1);
          expect(spies.jump).toHaveBeenCalledWith({ column: 0, line: reported ? reported - 1 : 0 });
        } finally {
          cleanup();
          dropTimers();
        }
      }),
      {
        numRuns: 20,
        examples: [
          ['zero', 0],
          ['one', 1],
          ['missing', undefined],
          ['deep', 250],
        ],
      },
    );
  } finally {
    vi.useRealTimers();
  }
});
