import type { UIMessage } from 'ai';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  composerHeight,
  conversationNeedingSetup,
  includesTag,
  mergeProgress,
  readBrief,
  requestProductBrief,
  STARTER_FILES_TAG,
  starterFallbackNotice,
  starterHandoff,
  textFiles,
  withDisplayText,
} from './chat-turns';
import { DEFAULT_STACK } from '~/lib/team/brief';
import type { ProgressAnnotation } from '~/types/context';

const say = (id: string, role: UIMessage['role'], text: string, extra: object[] = []): UIMessage =>
  ({ id, role, parts: [{ type: 'text', text }, ...extra] }) as UIMessage;

describe('composerHeight', () => {
  it('caps the height and scrolls only past the cap', () => {
    expect(composerHeight(120, 200)).toEqual({ height: '120px', overflowY: 'hidden' });
    expect(composerHeight(260, 200)).toEqual({ height: '200px', overflowY: 'auto' });
  });
});

describe('mergeProgress', () => {
  const line = (label: string, status = 'in-progress') =>
    ({ type: 'progress', label, status, order: 1, message: label }) as unknown as ProgressAnnotation;

  it('replaces a line with the same label and ignores other data', () => {
    const merged = mergeProgress([line('a'), line('b')], line('a', 'complete'));
    expect(merged?.map((entry) => [entry.label, entry.status])).toEqual([
      ['b', 'in-progress'],
      ['a', 'complete'],
    ]);
    expect(mergeProgress([], { type: 'other' })).toBeNull();
    expect(mergeProgress([], undefined)).toBeNull();
  });
});

describe('conversationNeedingSetup', () => {
  const ask = say('u1', 'user', 'make a todo app');

  it('asks for detection after a first blank answer without steps', () => {
    const reply = say('a1', 'assistant', 'Here are the files');
    expect(conversationNeedingSetup([ask], reply, false)?.map((m) => m.id)).toEqual(['u1', 'a1']);
    expect(conversationNeedingSetup([ask, reply], reply, false)?.length).toBe(2);
  });

  it('skips the agent loop, later turns, written steps and project tools', () => {
    const reply = say('a1', 'assistant', 'done');
    expect(conversationNeedingSetup([ask], reply, true)).toBeNull();
    expect(conversationNeedingSetup([ask, reply, say('u2', 'user', 'more')], reply, false)).toBeNull();
    expect(conversationNeedingSetup([ask], say('a2', 'assistant', '<devrAction type="start">'), false)).toBeNull();

    const tooled = say('a3', 'assistant', 'ok', [
      { type: 'tool-workspace_write_file', toolCallId: 't', state: 'output-available', input: {}, output: {} },
    ]);
    expect(conversationNeedingSetup([ask], tooled, false)).toBeNull();
  });
});

describe('starter helpers', () => {
  it('finds the import tag', () => {
    expect(includesTag([say('a', 'assistant', `${STARTER_FILES_TAG} title="x">`)], STARTER_FILES_TAG)).toBe(true);
    expect(includesTag([say('a', 'assistant', 'nothing')], STARTER_FILES_TAG)).toBe(false);
  });

  it('words the hidden follow-up for requests and plans', () => {
    expect(starterHandoff('Use the starter.', { original: 'a shop' })).toBe(
      'Use the starter.\n\nOriginal request:\na shop',
    );
    expect(starterHandoff('Use the starter.', { plan: 'Go.' })).toBe(
      'Use the starter.\n\nBuild the plan agreed above. Go.',
    );
  });

  it('explains why the blank template is used', () => {
    expect(starterFallbackNotice('GitHub rate limit hit')).toMatch(/^Rate limit exceeded/);
    expect(starterFallbackNotice('boom')).toMatch(/^Failed to import starter template/);
    expect(starterFallbackNotice()).toContain('Continuing with blank template');
  });

  it('lists files only, with their text', () => {
    expect(textFiles({ '/a': { type: 'file', content: 'x' }, '/d': { type: 'folder' }, '/e': undefined })).toEqual([
      { path: '/a', content: 'x' },
    ]);
  });
});

describe('product brief', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('defaults an unknown stack and treats a missing brief as none', () => {
    expect(readBrief({ brief: { title: 't', markdown: 'm', stack: 'nonsense' } })?.stack).toEqual(DEFAULT_STACK);
    expect(readBrief({ brief: null })).toBeNull();
    expect(readBrief(null)).toBeNull();
  });

  it('posts the request, trimmed, and returns null when the call fails', async () => {
    const fetchSpy = vi.fn(
      async () => new Response(JSON.stringify({ brief: { title: 't', markdown: 'm', stack: DEFAULT_STACK } })),
    );
    vi.stubGlobal('fetch', fetchSpy);

    const brief = await requestProductBrief('x'.repeat(30_000), 'm1', 'P', 'UTC');
    expect(brief?.title).toBe('t');

    const sent = JSON.parse((fetchSpy.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(sent).toMatchObject({ model: 'm1', provider: { name: 'P' }, timeZone: 'UTC' });
    expect(sent.request).toHaveLength(20_000);

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new Error('offline'))),
    );
    expect(await requestProductBrief('x', 'm', 'P', 'UTC')).toBeNull();
  });
});

describe('withDisplayText', () => {
  it('adds parsed text to assistant replies only', () => {
    const shown = withDisplayText([say('u', 'user', 'hi'), say('a', 'assistant', 'raw')], { 1: 'parsed' });
    expect(shown[0]).not.toHaveProperty('parsedContent');
    expect(shown[1]).toMatchObject({ parsedContent: 'parsed' });
  });
});
