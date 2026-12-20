import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Preview } from './Preview';
import { BLANK_PAGE_TITLE } from './preview-model';
import { WINDOW_SIZES } from './preview-window';
import { rememberAccess, sharedSandbox, showAccessFor } from '~/lib/stores/collab';
import { previewReloads, sandboxControls } from '~/lib/stores/sandbox';

const stores = await vi.hoisted(async () => {
  const { atom } = await import('nanostores');

  return {
    previews: atom<{ port: number; ready: boolean; baseUrl: string }[]>([]),
    files: atom<Record<string, unknown>>({}),
    actionAlert: atom<unknown>(undefined),
  };
});

/* The real store boots a runtime; the preview only reads these. */
vi.mock('~/lib/stores/workspace/workbench', () => ({ workbenchStore: stores }));

/* Visual editing and area capture have their own specs; here they are inert. */
vi.mock('./useVisualEditor', () => ({
  useVisualEditor: () => ({
    editMode: false,
    toggleEditMode: vi.fn(),
    selection: null,
    fallback: null,
    busy: false,
    canUndo: false,
    canRedo: false,
  }),
}));
vi.mock('./VisualEditPanel', () => ({ VisualEditPanel: () => null }));
vi.mock('./ScreenshotSelector', () => ({ ScreenshotSelector: () => null }));
vi.mock('~/components/workbench/ExpoQrModal', () => ({ ExpoQrModal: () => null }));

const server = (port: number) => ({ port, ready: true, baseUrl: `https://p-${port}.sandbox.test` });
const frame = () => screen.getByTitle('preview') as HTMLIFrameElement;

let opened: ReturnType<typeof vi.fn>;

beforeEach(() => {
  opened = vi.fn(() => ({ focus: vi.fn() }));
  vi.stubGlobal('open', opened);
  stores.previews.set([]);
  stores.actionAlert.set(undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Preview', () => {
  it('explains what is happening before any server runs', () => {
    render(<Preview />);

    expect(screen.getByRole('status')).toBeInTheDocument();
    expect(screen.queryByTitle('preview')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Page address')).toBeDisabled();
  });

  it('shows the lowest port and keeps a port the person picks', () => {
    stores.previews.set([server(5173), server(3000)]);
    render(<Preview />);

    expect(frame().getAttribute('src')).toBe('https://p-3000.sandbox.test');

    fireEvent.click(screen.getByText('3000'));
    fireEvent.click(screen.getAllByText('5173')[0]);
    expect(frame().getAttribute('src')).toBe('https://p-5173.sandbox.test');

    // Another server starting does not take the picked one away.
    act(() => stores.previews.set([server(5173), server(3000), server(2000)]));
    expect(frame().getAttribute('src')).toBe('https://p-5173.sandbox.test');
  });

  it('moves to a running server when the shown one stops', () => {
    stores.previews.set([server(3000), server(5173)]);
    render(<Preview />);

    act(() => stores.previews.set([server(5173)]));
    expect(frame().getAttribute('src')).toBe('https://p-5173.sandbox.test');
  });

  it('goes to a typed path on Enter', () => {
    stores.previews.set([server(3000)]);
    render(<Preview />);

    const address = screen.getByLabelText('Page address');
    fireEvent.change(address, { target: { value: 'shop/cart' } });
    fireEvent.keyDown(address, { key: 'Enter' });

    expect(frame().getAttribute('src')).toBe('https://p-3000.sandbox.test/shop/cart');
    expect(address).toHaveValue('/shop/cart');
  });

  it('pauses and resumes the app', () => {
    stores.previews.set([server(3000)]);
    render(<Preview />);

    fireEvent.click(screen.getByTitle('Pause Preview'));
    expect(screen.getByText(/Preview paused/)).toBeInTheDocument();
    expect(screen.queryByTitle('preview')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTitle('Resume Preview'));
    expect(frame()).toBeInTheDocument();
  });

  it('opens the current page in a new tab, or the app in its own window', () => {
    stores.previews.set([server(3000)]);
    render(<Preview />);

    const address = screen.getByLabelText('Page address');
    fireEvent.change(address, { target: { value: '/about' } });
    fireEvent.keyDown(address, { key: 'Enter' });

    fireEvent.click(screen.getByTitle('New Window Options'));
    fireEvent.click(screen.getByText('Open in new tab'));
    expect(opened).toHaveBeenLastCalledWith('https://p-3000.sandbox.test/about', '_blank');

    fireEvent.click(screen.getByText('Open in new window'));
    expect(opened).toHaveBeenLastCalledWith(
      'https://p-3000.sandbox.test',
      'devr-preview',
      expect.stringContaining('width=1280,height=720'),
    );
  });

  it('opens a device-sized window and remembers the device', () => {
    stores.previews.set([server(3000)]);
    render(<Preview />);

    const tablet = WINDOW_SIZES.find((size) => size.frameType === 'tablet')!;
    fireEvent.click(screen.getByTitle('New Window Options'));
    fireEvent.click(screen.getByRole('switch', { name: 'Landscape Mode' }));
    fireEvent.click(screen.getByText(tablet.name));

    expect(opened).toHaveBeenLastCalledWith(
      'https://p-3000.sandbox.test',
      '_blank',
      expect.stringContaining(`width=${tablet.height},height=${tablet.width}`),
    );

    fireEvent.click(screen.getByTitle('New Window Options'));
    expect(screen.getByRole('menuitemradio', { name: new RegExp(tablet.name) })).toHaveAttribute(
      'aria-checked',
      'true',
    );
  });

  it('draws the chosen device around the app in device mode', () => {
    stores.previews.set([server(3000)]);

    const { container } = render(<Preview />);

    fireEvent.click(screen.getByTitle('Switch to Device Mode'));
    expect(screen.getAllByTitle('Drag to resize width')).toHaveLength(2);

    fireEvent.click(screen.getByTitle('Show Device Frame'));
    expect(container.querySelector('[data-device-frame="mobile"]')).not.toBeNull();
    expect(frame().style.width).toBe(`${WINDOW_SIZES[0].width}px`);

    fireEvent.click(screen.getByTitle('Switch to Landscape'));
    expect(frame().style.width).toBe(`${WINDOW_SIZES[0].height}px`);
    expect(screen.queryByTitle('Drag to resize width')).not.toBeInTheDocument();
  });

  it('gets a fresh link when the page in the frame says it ran out, but not over and over', () => {
    const refreshPreviews = vi.fn(async () => undefined);
    sandboxControls.set({ resume: async () => undefined, refreshPreviews });
    stores.previews.set([server(3000)]);
    render(<Preview />);

    const say = (status: string, source: MessageEventSource | null = frame().contentWindow) =>
      act(
        () =>
          void window.dispatchEvent(
            new MessageEvent('message', { data: { type: 'DEVR_PREVIEW_STATUS', status }, source }),
          ),
      );

    say('expired', window);
    say('starting');
    expect(refreshPreviews).not.toHaveBeenCalled();

    say('expired');
    say('locked');
    expect(refreshPreviews).toHaveBeenCalledTimes(1);
    sandboxControls.set(null);
  });

  it('loads the page again when asked to, and says it is opening until it has loaded', () => {
    stores.previews.set([server(3000)]);
    render(<Preview />);

    expect(screen.getByText('Opening your app…')).toBeInTheDocument();
    fireEvent.load(frame());
    expect(screen.queryByText('Opening your app…')).not.toBeInTheDocument();

    const assigned = vi.spyOn(frame(), 'src', 'set');
    act(() => previewReloads.set(previewReloads.get() + 1));
    expect(assigned).toHaveBeenCalledTimes(1);
  });

  it('reports a blank page from the app, and ignores other windows', () => {
    stores.previews.set([server(3000)]);
    render(<Preview />);

    const report = { type: 'DEVR_BLANK_PAGE', path: '/', problems: ['main.tsx failed to load'] };

    act(() => {
      window.dispatchEvent(new MessageEvent('message', { data: report, source: window }));
    });
    expect(stores.actionAlert.get()).toBeUndefined();

    act(() => {
      window.dispatchEvent(new MessageEvent('message', { data: report, source: frame().contentWindow }));
    });
    expect(stores.actionAlert.get()).toMatchObject({ title: BLANK_PAGE_TITLE, description: 'main.tsx failed to load' });
  });

  it('lets a viewer use the app but not edit it, test it or send parts of it to the chat', () => {
    rememberAccess({ chatId: 'shared', access: 'view' });
    showAccessFor('shared');
    stores.previews.set([server(3000)]);

    const { unmount } = render(<Preview />);

    expect(frame()).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(screen.queryByTitle(/^Test the app/)).toBeNull();
    unmount();

    showAccessFor(undefined);
    render(<Preview />);
    expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument();
    expect(screen.getByTitle(/^Test the app/)).toBeInTheDocument();
  });

  it('tells a viewer of a shared sandbox that the app is not running, instead of starting it', () => {
    rememberAccess({ chatId: 'shared', access: 'view' });
    showAccessFor('shared');
    sharedSandbox.set(true);
    render(<Preview />);
    expect(screen.getByRole('status')).toHaveTextContent('isn’t running right now');

    sharedSandbox.set(false);
    showAccessFor(undefined);
  });
});
