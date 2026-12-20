import { act, fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ScreenshotSelector } from './ScreenshotSelector';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('react-toastify', () => ({ toast }));

class FakeStream extends EventTarget {
  track = { stop: vi.fn() };
  getTracks() {
    return [this.track];
  }
}

let stream: FakeStream;
let getDisplayMedia: ReturnType<typeof vi.fn>;
let drawImage: ReturnType<typeof vi.fn>;

function container() {
  const element = document.createElement('div');
  element.getBoundingClientRect = () => ({ left: 0, top: 0 }) as DOMRect;

  const ref = createRef<HTMLElement>() as { current: HTMLElement | null };
  ref.current = element;

  return ref;
}

/** Renders the selector; `active` is whether selection mode is on. */
function mount(active = true) {
  const props = { isSelectionMode: active, setIsSelectionMode: vi.fn(), containerRef: container() };

  return { ...render(<ScreenshotSelector {...props} />), setIsSelectionMode: props.setIsSelectionMode };
}

function drag(from: [number, number], to: [number, number]) {
  const overlay = screen.getByTestId('screenshot-selector');
  overlay.getBoundingClientRect = () => ({ left: 0, top: 0 }) as DOMRect;
  fireEvent.mouseDown(overlay, { clientX: from[0], clientY: from[1] });
  fireEvent.mouseMove(overlay, { clientX: to[0], clientY: to[1] });

  return overlay;
}

/** Lets go of the mouse and lets the capture pipeline (timers and promises) run to the end. */
function release(overlay: HTMLElement) {
  return act(() => {
    fireEvent.mouseUp(overlay);
    return vi.runAllTimersAsync().then(() => undefined);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  stream = new FakeStream();
  getDisplayMedia = vi.fn(async () => stream);
  Object.defineProperty(navigator, 'mediaDevices', { value: { getDisplayMedia }, configurable: true });
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
  drawImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage } as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback) => {
    callback(new Blob(['png'], { type: 'image/png' }));
  });
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  toast.success.mockReset();
  toast.error.mockReset();

  for (const key of ['__DEVR_SET_UPLOADED_FILES__', '__DEVR_SET_IMAGE_DATA_LIST__']) {
    delete (window as unknown as Record<string, unknown>)[key];
  }
});

describe('ScreenshotSelector', () => {
  it('renders nothing outside selection mode', () => {
    mount(false);

    expect(screen.queryByTestId('screenshot-selector')).toBeNull();
  });

  it('draws the dragged area in either direction', () => {
    mount();
    drag([120, 90], [20, 40]);

    const area = screen.getByTestId('screenshot-area');
    expect(area.style.left).toBe('20px');
    expect(area.style.top).toBe('40px');
    expect(area.style.width).toBe('100px');
    expect(area.style.height).toBe('50px');
  });

  it('drops the selection when the pointer leaves', () => {
    mount();

    const overlay = drag([0, 0], [50, 50]);
    fireEvent.mouseLeave(overlay);

    expect(screen.queryByTestId('screenshot-area')).toBeNull();
  });

  it('treats a click as no selection and does not ask to share the screen', async () => {
    const { setIsSelectionMode } = mount();
    await release(drag([10, 10], [11, 11]));

    expect(getDisplayMedia).not.toHaveBeenCalled();
    expect(setIsSelectionMode).not.toHaveBeenCalled();
  });

  it('captures the area, adds it to the chat and leaves selection mode', async () => {
    const setFiles = vi.fn();
    const setImages = vi.fn();
    Object.assign(window, { __DEVR_SET_UPLOADED_FILES__: setFiles, __DEVR_SET_IMAGE_DATA_LIST__: setImages });

    const { setIsSelectionMode } = mount();
    await release(drag([10, 20], [110, 70]));

    expect(getDisplayMedia).toHaveBeenCalledOnce();
    expect(drawImage).toHaveBeenCalledWith(
      expect.any(HTMLVideoElement),
      expect.any(Number),
      expect.any(Number),
      expect.any(Number),
      expect.any(Number),
      0,
      0,
      100,
      50,
    );
    expect(setFiles).toHaveBeenCalledWith([expect.objectContaining({ name: 'screenshot.png', type: 'image/png' })]);
    expect(setImages).toHaveBeenCalledWith([expect.stringMatching(/^data:image\/png;base64,/)]);
    expect(toast.success).toHaveBeenCalledWith('Screenshot captured and added to chat');
    expect(setIsSelectionMode).toHaveBeenCalledWith(false);
  });

  it('says so when no chat input is listening', async () => {
    mount();
    await release(drag([0, 0], [50, 50]));

    expect(toast.error).toHaveBeenCalledWith('Could not add screenshot to chat');
  });

  it('reuses the shared screen and stops it on unmount', async () => {
    const { rerender, setIsSelectionMode, unmount } = mount();
    await release(drag([0, 0], [50, 50]));

    rerender(<ScreenshotSelector isSelectionMode setIsSelectionMode={setIsSelectionMode} containerRef={container()} />);
    await release(drag([0, 0], [60, 60]));

    expect(getDisplayMedia).toHaveBeenCalledOnce();
    expect(document.querySelectorAll('video')).toHaveLength(1);

    unmount();
    expect(stream.track.stop).toHaveBeenCalled();
    expect(document.querySelectorAll('video')).toHaveLength(0);
  });

  it('reports a refused screen share and leaves selection mode', async () => {
    getDisplayMedia.mockRejectedValueOnce(new DOMException('denied', 'NotAllowedError'));

    const { setIsSelectionMode } = mount();
    await release(drag([0, 0], [50, 50]));

    expect(toast.error).toHaveBeenCalledWith('Failed to initialize screen capture');
    expect(setIsSelectionMode).toHaveBeenCalledWith(false);
    expect(document.querySelectorAll('video')).toHaveLength(0);
  });

  it('closes and leaves selection mode when the user stops sharing', async () => {
    const { setIsSelectionMode } = mount();
    await release(drag([0, 0], [50, 50]));
    setIsSelectionMode.mockClear();

    act(() => {
      stream.dispatchEvent(new Event('inactive'));
    });

    expect(stream.track.stop).toHaveBeenCalled();
    expect(setIsSelectionMode).toHaveBeenCalledWith(false);
  });

  it('reports an encoding failure and releases the screen', async () => {
    vi.mocked(HTMLCanvasElement.prototype.toBlob).mockImplementation((callback) => callback(null));

    mount();
    await release(drag([0, 0], [50, 50]));

    expect(toast.error).toHaveBeenCalledWith('Failed to capture screenshot');
    expect(stream.track.stop).toHaveBeenCalled();
  });
});
