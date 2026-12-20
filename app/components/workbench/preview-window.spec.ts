import { afterEach, describe, expect, it, vi } from 'vitest';
import { framedPreviewHtml, openPreviewWindow, WINDOW_SIZES, type WindowSize } from './preview-window';

const IN_PAGE = 'https://abc123.local-credentialless.webcontainer-api.io';
const phone = WINDOW_SIZES.find((size) => size.frameType === 'mobile') as WindowSize;
const laptop = WINDOW_SIZES.find((size) => size.frameType === 'laptop') as WindowSize;

function fakeWindow(popup: unknown = null) {
  const open = vi.fn((..._args: unknown[]) => popup);
  vi.stubGlobal('window', { open });

  return open;
}

function fakePopup() {
  const written: string[] = [];

  return {
    written,
    popup: {
      document: { open: vi.fn(), close: vi.fn(), write: (html: string) => written.push(html) },
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('WINDOW_SIZES', () => {
  it('gives every size a frame type and the icon that matches it', () => {
    for (const size of WINDOW_SIZES) {
      expect(size.hasFrame).toBe(true);
      expect(size.icon).toMatch(/^i-ph:/);
    }

    expect(phone.icon).toBe('i-ph:device-mobile');
    expect(WINDOW_SIZES.map((size) => size.name)).toContain('4K Display');
  });
});

describe('openPreviewWindow', () => {
  it('does nothing without an address', () => {
    const open = fakeWindow();
    openPreviewWindow({ baseUrl: undefined, size: phone, landscape: false, framed: true, frameColor: () => '#111' });
    expect(open).not.toHaveBeenCalled();
  });

  it('ignores addresses that are not in-page previews', () => {
    const open = fakeWindow();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    openPreviewWindow({
      baseUrl: 'https://p-5173.sandbox.devr.it',
      size: phone,
      landscape: false,
      framed: true,
      frameColor: () => '#111',
    });
    expect(open).not.toHaveBeenCalled();
  });

  it('opens the preview route sized like the device when no frame is wanted', () => {
    const focus = vi.fn();
    const open = fakeWindow({ focus });
    openPreviewWindow({ baseUrl: IN_PAGE, size: phone, landscape: true, framed: false, frameColor: () => '#111' });

    expect(open).toHaveBeenCalledWith(
      '/webcontainer/preview/abc123',
      '_blank',
      expect.stringContaining(`width=${phone.height},height=${phone.width}`),
    );
    expect(focus).toHaveBeenCalled();
  });

  it('does not turn laptops sideways', () => {
    const open = fakeWindow({ focus: vi.fn() });
    openPreviewWindow({ baseUrl: IN_PAGE, size: laptop, landscape: true, framed: false, frameColor: () => '#111' });
    expect(open.mock.calls[0][2]).toContain(`width=${laptop.width},height=${laptop.height}`);
  });

  it('writes a framed page into a blank popup', () => {
    const { popup, written } = fakePopup();
    const open = fakeWindow(popup);
    openPreviewWindow({ baseUrl: IN_PAGE, size: phone, landscape: false, framed: true, frameColor: () => '#555' });

    expect(open).toHaveBeenCalledWith('', '_blank', expect.stringContaining(`width=${phone.width + 40}`));
    expect(written[0]).toContain('src="/webcontainer/preview/abc123"');
    expect(written[0]).toContain('background: #555');
    expect(written[0]).toContain(`width: ${phone.width}px; height: ${phone.height}px`);
  });

  it('reports a blocked popup', () => {
    fakeWindow(null);

    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    openPreviewWindow({ baseUrl: IN_PAGE, size: phone, landscape: false, framed: true, frameColor: () => '#111' });
    expect(error).toHaveBeenCalled();
  });
});

describe('framedPreviewHtml', () => {
  it('escapes the device name and refuses a colour that could break out of the stylesheet', () => {
    const html = framedPreviewHtml({
      size: { ...phone, name: '<img src=x onerror=alert(1)>' },
      landscape: false,
      previewUrl: '/webcontainer/preview/x',
      frameColor: 'red; } body { display: none',
    });

    expect(html).not.toContain('<img');
    expect(html).not.toContain('display: none');
    expect(html).toContain('background: #111');
  });

  it('labels the orientation and keeps the preview sandboxed', () => {
    const html = framedPreviewHtml({ size: phone, landscape: true, previewUrl: '/p', frameColor: '#111' });
    expect(html).toContain('(Landscape)');
    expect(html).toContain('sandbox="allow-scripts');
  });
});
