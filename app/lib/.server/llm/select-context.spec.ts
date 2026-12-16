import type { UIMessage } from 'ai';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  generateText: vi.fn(),
  resolveContextProvider: vi.fn(async () => ({ name: 'Anthropic' })),
  languageModel: vi.fn(() => 'model'),
}));

vi.mock('ai', async (original) => ({ ...(await original<typeof import('ai')>()), generateText: mocks.generateText }));
vi.mock('./context-messages', async (original) => ({
  ...(await original<typeof import('./context-messages')>()),
  resolveContextProvider: mocks.resolveContextProvider,
}));
vi.mock('~/lib/.server/models', () => ({ languageModel: mocks.languageModel }));

const { selectContext } = await import('./select-context');

const file = (content: string) => ({ type: 'file' as const, content, isBinary: false });

const files = {
  '/home/project/src/App.tsx': file('export function App() {}'),
  '/home/project/src/api.ts': file('export const api = 1;'),
  '/home/project/src/old.ts': file('export const old = 1;'),
};

function message(id: string, role: 'user' | 'assistant', text: string, data: UIMessage['parts'] = []): UIMessage {
  return { id, role, parts: [{ type: 'text', text }, ...data] };
}

const chat = (loaded: string[]) => [
  message('u1', 'user', 'Build a todo app'),
  message('a1', 'assistant', 'Done', [{ type: 'data-codeContext', data: { files: loaded } }]),
  message('u2', 'user', 'Add an API call'),
];

const answer = (body: string) => ({ text: `<updateContextBuffer>${body}</updateContextBuffer>`, usage: {} });

describe('selectContext', () => {
  beforeEach(() => {
    mocks.generateText.mockReset();
  });

  it('shows the model the files the previous turn loaded and keeps them', async () => {
    mocks.generateText.mockResolvedValue(answer('<includeFile path="src/api.ts"/>'));

    const selected = await selectContext({ messages: chat(['src/App.tsx']), files, summary: 'notes' });

    const { system } = mocks.generateText.mock.calls[0][0];
    const buffer = system.slice(system.indexOf('Files already in the context buffer'));
    expect(buffer).toContain('src/App.tsx');
    expect(buffer).toContain('export function App() {}');

    expect(Object.keys(selected).sort()).toEqual(['src/App.tsx', 'src/api.ts']);
  });

  it('keeps the earlier selection when the model changes nothing', async () => {
    mocks.generateText.mockResolvedValue(answer(''));

    const selected = await selectContext({ messages: chat(['src/App.tsx', 'src/old.ts']), files, summary: 'notes' });

    expect(Object.keys(selected).sort()).toEqual(['src/App.tsx', 'src/old.ts']);
  });

  it('drops the files the model excludes', async () => {
    mocks.generateText.mockResolvedValue(
      answer('<excludeFile path="/home/project/src/old.ts"/><includeFile path="src/api.ts"/>'),
    );

    const selected = await selectContext({ messages: chat(['src/App.tsx', 'src/old.ts']), files, summary: 'notes' });

    expect(Object.keys(selected).sort()).toEqual(['src/App.tsx', 'src/api.ts']);
  });

  it('fails when nothing is selected at all', async () => {
    mocks.generateText.mockResolvedValue(answer(''));

    await expect(selectContext({ messages: chat([]), files, summary: 'notes' })).rejects.toThrow(/select files/);
  });
});
