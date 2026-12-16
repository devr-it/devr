import { describe, expect, it } from 'vitest';
import {
  BLANK_PAGE_TITLE,
  blankPageAlert,
  canFrameInWindow,
  choosePreview,
  deviceFrameGeometry,
  frameColor,
  joinPreviewUrl,
  normalizePath,
  PREVIEW_ALLOW,
  sizeLabel,
  standaloneWindowUrl,
} from './preview-model';
import { WINDOW_SIZES, type WindowSize } from './preview-window';

const server = (port: number, baseUrl = `https://p${port}.example`) => ({ port, ready: true, baseUrl });
const phone = WINDOW_SIZES.find((size) => size.frameType === 'mobile') as WindowSize;
const tablet = WINDOW_SIZES.find((size) => size.frameType === 'tablet') as WindowSize;
const laptop = WINDOW_SIZES.find((size) => size.frameType === 'laptop') as WindowSize;

describe('choosePreview', () => {
  it('shows nothing when no server runs', () => {
    expect(choosePreview([], null)).toBeUndefined();
    expect(choosePreview([], 3000)).toBeUndefined();
  });

  it('shows the lowest port by default, whatever order the servers started in', () => {
    expect(choosePreview([server(5173), server(3000), server(8080)], null)?.port).toBe(3000);
  });

  it('keeps the port the person picked while it runs', () => {
    expect(choosePreview([server(3000), server(5173)], 5173)?.port).toBe(5173);
  });

  it('falls back to the lowest port when the picked server stops', () => {
    expect(choosePreview([server(5173), server(4000)], 3000)?.port).toBe(4000);
  });
});

describe('address bar', () => {
  it('turns what was typed into a path', () => {
    expect(normalizePath('about')).toBe('/about');
    expect(normalizePath('  /users/1?tab=2 ')).toBe('/users/1?tab=2');
    expect(normalizePath('   ')).toBe('/');
  });

  it('joins a server and a path with one slash', () => {
    expect(joinPreviewUrl('https://app.example', 'about')).toBe('https://app.example/about');
    expect(joinPreviewUrl('https://app.example/', '/about')).toBe('https://app.example/about');
    expect(joinPreviewUrl('https://app.example', '')).toBe('https://app.example/');
  });
});

describe('standalone windows', () => {
  const inPage = 'https://abc123.local-credentialless.webcontainer-api.io';

  it('reaches an in-page app through the Studio preview route', () => {
    expect(standaloneWindowUrl(inPage)).toEqual({ url: '/webcontainer/preview/abc123', name: 'preview-abc123' });
    expect(canFrameInWindow(inPage)).toBe(true);
  });

  it('opens a sandbox app at its own address', () => {
    expect(standaloneWindowUrl('https://p-5173.sandbox.devr.it')).toEqual({
      url: 'https://p-5173.sandbox.devr.it',
      name: 'devr-preview',
    });
    expect(canFrameInWindow('https://p-5173.sandbox.devr.it')).toBe(false);
  });
});

describe('device sizes', () => {
  it('labels sizes, turning only phones and tablets sideways', () => {
    expect(sizeLabel(phone, false, false)).toBe(`${phone.width} × ${phone.height}`);
    expect(sizeLabel(phone, true, true)).toBe(`${phone.height} × ${phone.width} (with frame)`);
    expect(sizeLabel(tablet, true, false)).toBe(`${tablet.height} × ${tablet.width}`);
    expect(sizeLabel(laptop, true, false)).toBe(`${laptop.width} × ${laptop.height}`);
  });

  it('draws a portrait phone around its exact screen size', () => {
    const geometry = deviceFrameGeometry(phone, false);

    expect(geometry.screen).toEqual({ width: phone.width, height: phone.height });
    expect(geometry.frame).toMatchObject({ width: phone.width + 40, height: phone.height + 80, radius: 36 });
    expect(geometry.frame.padding).toBe('40px 20px');
    expect(geometry.notch).toMatchObject({ top: '20px', width: 60, height: 8 });
  });

  it('turns the screen, the bezel and the notch in landscape', () => {
    const geometry = deviceFrameGeometry(phone, true);

    expect(geometry.screen).toEqual({ width: phone.height, height: phone.width });
    expect(geometry.frame).toMatchObject({ width: phone.height + 120, height: phone.width + 80 });
    expect(geometry.frame.padding).toBe('40px 60px');
    expect(geometry.notch).toMatchObject({ left: '30px', width: 8, height: 60 });
    expect(geometry.homeButton).toMatchObject({ right: '30px', width: 4, height: 40 });
  });

  it('gives tablets and larger a thinner rounded bezel', () => {
    expect(deviceFrameGeometry(tablet, false).frame).toMatchObject({
      width: tablet.width + 60,
      height: tablet.height + 100,
      radius: 20,
      padding: '50px 30px',
    });
    expect(deviceFrameGeometry(tablet, true).frame.padding).toBe('30px 50px');
  });

  it('picks a frame colour that shows against either theme', () => {
    expect(frameColor(true)).not.toBe(frameColor(false));
  });
});

describe('blankPageAlert', () => {
  const quiet = { building: false, current: undefined };

  it('names the first error and lists up to twelve', () => {
    const problems = Array.from({ length: 15 }, (_, index) => `Error ${index}`);
    const alert = blankPageAlert({ path: '/shop', problems }, quiet);

    expect(alert).toMatchObject({ type: 'preview', source: 'preview', title: BLANK_PAGE_TITLE });
    expect(alert?.description).toBe('Error 0');
    expect(alert?.content).toContain('The preview at /shop loaded but rendered nothing.');
    expect(alert?.content).toContain('Error 11');
    expect(alert?.content).not.toContain('Error 12');
  });

  it('suggests where to look when the page reported no error', () => {
    const alert = blankPageAlert({}, quiet);

    expect(alert?.description).toBe('The page loaded but nothing appeared on screen.');
    expect(alert?.content).toContain('The preview at / loaded');
    expect(alert?.content).toContain('index.html');
  });

  it('stays quiet while the AI is building', () => {
    expect(blankPageAlert({}, { building: true, current: undefined })).toBeNull();
  });

  it('never replaces a build error, nor repeats itself', () => {
    const terminal = {
      type: 'error',
      title: 'Build failed',
      description: '',
      content: '',
      source: 'terminal' as const,
    };

    const same = { type: 'preview', title: BLANK_PAGE_TITLE, description: '', content: '', source: 'preview' as const };

    expect(blankPageAlert({}, { building: false, current: terminal })).toBeNull();
    expect(blankPageAlert({}, { building: false, current: same })).toBeNull();
  });

  it('replaces a vaguer preview alert', () => {
    const other = {
      type: 'preview',
      title: 'Uncaught error',
      description: '',
      content: '',
      source: 'preview' as const,
    };

    expect(blankPageAlert({}, { building: false, current: other })).not.toBeNull();
  });
});

it('lets the app use the camera, clipboard and full screen', () => {
  for (const feature of ['camera', 'clipboard-write', 'fullscreen', 'cross-origin-isolated']) {
    expect(PREVIEW_ALLOW.split('; ')).toContain(feature);
  }
});
