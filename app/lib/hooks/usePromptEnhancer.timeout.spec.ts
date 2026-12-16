// @vitest-environment jsdom
/*
 * Edge cases of the prompt enhancer: the two-minute quiet limit, and the
 * rate-limit marker arriving in pieces or being only imitated by the text.
 */
import * as rtl from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { RATE_LIMIT_STREAM_MARKER as MARKER } from './prompt-enhancer-stream';
import * as enhancer from './usePromptEnhancer';

const notices = vi.hoisted(() => ({ error: vi.fn(), warning: vi.fn() }));

vi.mock('react-toastify', () => ({ toast: notices }));

type Enhancer = ReturnType<typeof enhancer.usePromptEnhancer>;
type Vendor = Parameters<Enhancer['enhancePrompt']>[3];

const vendor = { name: 'Contoso', staticModels: [] } as unknown as Vendor;
const QUIET_LIMIT_MS = 2 * 60 * 1000;

/** Every fetch streams `chunks`; the body stays open when `hang` is set. */
function serverSends(chunks: string[], hang = false) {
  const encoder = new TextEncoder();

  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) {
          controller.enqueue(encoder.encode(chunk));
        }

        if (!hang) {
          controller.close();
        }
      },
    });

    return new Response(stream);
  });
}

/** Mounts the hook and starts enhancing `draft`; `done` settles when the enhancer gives up or finishes. */
async function begin(draft: string) {
  const view = rtl.renderHook(() => enhancer.usePromptEnhancer());
  const input = vi.fn<(value: string) => void>();

  let done: Promise<void> = Promise.resolve();

  await rtl.act(async () => {
    done = view.result.current.enhancePrompt(draft, input, 'model-q', vendor);
  });

  return { view, input, done };
}

/** Runs one enhancement to the end. */
async function enhance(draft: string) {
  const run = await begin(draft);
  await rtl.act(() => run.done);

  return run;
}

afterEach(() => {
  notices.error.mockReset();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('gives up quietly after two minutes without a byte and restores the draft', async () => {
  vi.useFakeTimers();
  serverSends([], true);

  const { view, input, done } = await begin('my draft');

  await rtl.act(() => vi.advanceTimersByTimeAsync(QUIET_LIMIT_MS).then(() => done));

  expect(input).toHaveBeenLastCalledWith('my draft');
  expect(notices.error).not.toHaveBeenCalled();
  expect(view.result.current.enhancingPrompt).toBe(false);
});

it('measures the quiet limit from the last chunk, not from the request', async () => {
  vi.useFakeTimers();
  serverSends(['first words'], true);

  const { view, input, done } = await begin('my draft');

  await rtl.act(() => vi.advanceTimersByTimeAsync(QUIET_LIMIT_MS - 1));

  expect(view.result.current.enhancingPrompt).toBe(true);
  expect(input.mock.calls).toEqual([['first words']]);

  await rtl.act(() => vi.advanceTimersByTimeAsync(1).then(() => done));

  expect(input).toHaveBeenLastCalledWith('my draft');
  expect(view.result.current.enhancingPrompt).toBe(false);
});

it('never writes part of a marker split across chunks, and ends on the draft', async () => {
  serverSends(['Sharper ', 'wording', MARKER.slice(0, 6), MARKER.slice(6)]);

  const { view, input } = await enhance('my draft');
  const shown = input.mock.calls.map(([value]) => value);

  expect(shown.some((value) => value.includes('\u0000'))).toBe(false);
  expect(shown.at(-1)).toBe('my draft');
  expect(view.result.current.promptEnhanced).toBe(false);
});

it('shows a final tail that only looks like the start of the marker', async () => {
  serverSends(['Final text', MARKER.slice(0, 3)]);

  const { view, input } = await enhance('my draft');

  expect(input).toHaveBeenLastCalledWith(`Final text${MARKER.slice(0, 3)}`);
  expect(view.result.current.promptEnhanced).toBe(true);
});

it('undo restores what was typed, and a second undo does nothing', async () => {
  serverSends(['Polished prompt']);

  const { view } = await enhance('rough prompt');
  const restored = vi.fn<(value: string) => void>();

  rtl.act(() => view.result.current.undoEnhancement(restored));

  expect(restored.mock.calls).toEqual([['rough prompt']]);
  expect(view.result.current.promptEnhanced).toBe(false);

  rtl.act(() => view.result.current.undoEnhancement(restored));

  expect(restored).toHaveBeenCalledOnce();
});
