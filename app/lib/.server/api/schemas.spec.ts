import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import * as apiErrors from './errors';
import * as schema from './schemas';

const ROLES = ['system', 'user', 'assistant'] as const;

function say(text: string, role: (typeof ROLES)[number] = 'user') {
  return { id: `msg-${text.length}`, role, parts: [{ type: 'text', text }] };
}

function chat(extra: Record<string, unknown> = {}) {
  return { messages: [say('make a todo list')], ...extra };
}

function accepts(body: unknown) {
  return schema.chatRequestSchema.safeParse(body).success;
}

function filePart(url: string) {
  return { type: 'file', mediaType: 'image/png', url };
}

function caught(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }

  return undefined;
}

describe('chatRequestSchema: what a client may send', () => {
  it('accepts the smallest valid body', () => {
    expect(accepts(chat())).toBe(true);
  });

  it('accepts a full body as the chat screen builds it, with unknown top-level fields', () => {
    expect(
      accepts(
        chat({
          files: {
            '/app/main.ts': { type: 'file', content: 'console.log(1);', isBinary: false },
            '/app': { type: 'folder' },
            '/app/locked.ts': { type: 'file', content: '', isLocked: true, lockedByFolder: '/app' },
          },
          promptId: 'studio-default',
          contextOptimization: false,
          chatMode: 'discuss',
          agentMode: true,
          timeZone: 'Africa/Cairo',
          designScheme: { palette: { accent: '#123456' }, features: ['shadow'], font: ['serif'] },
          library: { designId: null, skillIds: ['s1'] },
          brief: { stack: 'nextjs', mvp: true },
          voice: false,
          fasterBuilds: true,
          projectId: 'proj-1',
          autoFixAttempt: 2,
          maxLLMSteps: 5,
          webSearchEnabled: false,
          connectorEnabled: { browserUseCloud: false },
          toolEnabled: { search: true },
          someFutureFlag: { nested: 1 },
        }),
      ),
    ).toBe(true);
  });

  it('accepts every known role with either current parts or legacy content, and nothing else as a role', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 50 }), fc.boolean(), (body, current) => {
        const shape = current ? { parts: [{ type: 'text', text: body }] } : { content: body };

        for (const role of ROLES) {
          expect(accepts({ messages: [{ ...shape, role }] })).toBe(true);
        }

        for (const role of [undefined, null, '', 'tool', 'USER']) {
          expect(accepts({ messages: [{ ...shape, role }] })).toBe(false);
        }
      }),
      { numRuns: 30 },
    );
  });

  it('accepts unknown part types with extra fields, so new SDK parts do not break chats', () => {
    expect(
      accepts({ messages: [{ role: 'assistant', parts: [{ type: 'data-something-new', payload: { x: [1] } }] }] }),
    ).toBe(true);
  });

  it('accepts a legacy content array', () => {
    expect(accepts({ messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] })).toBe(true);
  });
});

describe('chatRequestSchema: what it refuses', () => {
  it.each<[string, unknown]>([
    ['no body', undefined],
    ['missing messages', {}],
    ['messages as a string', { messages: 'hello' }],
    ['empty messages', { messages: [] }],
    ['message without parts or content', { messages: [{ role: 'user' }] }],
    ['message without role', { messages: [{ parts: [{ type: 'text', text: 'x' }] }] }],
    ['unknown chatMode', chat({ chatMode: 'autopilot' })],
    ['unknown brief stack', chat({ brief: { stack: 'cobol' } })],
    ['file entry without content', chat({ files: { '/a.ts': { type: 'file' } } })],
    ['unknown entry type', chat({ files: { '/a': { type: 'symlink' } } })],
    ['file part without url', { messages: [{ role: 'user', parts: [{ type: 'file', mediaType: 'image/png' }] }] }],
    ['autoFixAttempt of 0', chat({ autoFixAttempt: 0 })],
    ['autoFixAttempt of 11', chat({ autoFixAttempt: 11 })],
    ['non-boolean toolEnabled value', chat({ toolEnabled: { search: 'yes' } })],
  ])('refuses %s', (_label, body) => {
    expect(accepts(body)).toBe(false);
  });

  it('allows maxLLMSteps only as an integer within 1..MAX_LLM_STEPS', () => {
    fc.assert(
      fc.property(fc.integer({ min: -100, max: 200 }), (steps) => {
        const ok = steps >= 1 && steps <= schema.REQUEST_LIMITS.MAX_LLM_STEPS;
        expect(accepts(chat({ maxLLMSteps: steps }))).toBe(ok);
      }),
      { examples: [[0], [1], [schema.REQUEST_LIMITS.MAX_LLM_STEPS], [schema.REQUEST_LIMITS.MAX_LLM_STEPS + 1]] },
    );

    for (const steps of [2.5, Number.NaN, Number.POSITIVE_INFINITY, 1_000_000, '5']) {
      expect(accepts(chat({ maxLLMSteps: steps }))).toBe(false);
    }
  });

  it('caps the number of messages', () => {
    const at = Array.from({ length: schema.REQUEST_LIMITS.MAX_MESSAGES }, (_, i) => say(`m${i}`));

    expect(accepts({ messages: at })).toBe(true);
    expect(accepts({ messages: [...at, say('one more')] })).toBe(false);
  });

  it('caps a single text part', () => {
    const max = schema.REQUEST_LIMITS.MAX_TEXT_PART_CHARS;

    expect(accepts({ messages: [say('y'.repeat(max))] })).toBe(true);
    expect(accepts({ messages: [say('y'.repeat(max + 1))] })).toBe(false);
  });

  it('caps attachments per message, counting file parts and legacy attachments', () => {
    const max = schema.REQUEST_LIMITS.MAX_ATTACHMENTS_PER_MESSAGE;
    const parts = (n: number) => Array.from({ length: n }, () => filePart('https://cdn.example.test/p.png'));
    const legacy = (n: number) => Array.from({ length: n }, () => ({ name: 'a.png' }));

    expect(accepts({ messages: [{ role: 'user', parts: parts(max) }] })).toBe(true);
    expect(accepts({ messages: [{ role: 'user', parts: parts(max + 1) }] })).toBe(false);
    expect(accepts({ messages: [{ role: 'user', content: 'x', experimental_attachments: legacy(max) }] })).toBe(true);
    expect(accepts({ messages: [{ role: 'user', content: 'x', experimental_attachments: legacy(max + 1) }] })).toBe(
      false,
    );

    // Mixed: neither source alone is over the cap, together they are.
    expect(accepts({ messages: [{ role: 'user', parts: parts(max - 1), experimental_attachments: legacy(2) }] })).toBe(
      false,
    );
  });

  it('gives inline data URLs the large attachment budget but keeps ordinary URLs short', () => {
    const inline = `data:image/png;base64,${'Q'.repeat(200 * 1024)}`;
    const longLink = `https://${'h'.repeat(schema.REQUEST_LIMITS.MAX_URL_CHARS)}`;
    const okLink = `https://${'h'.repeat(schema.REQUEST_LIMITS.MAX_URL_CHARS - 'https://'.length)}`;

    expect(accepts({ messages: [{ role: 'user', parts: [filePart(inline)] }] })).toBe(true);
    expect(accepts({ messages: [{ role: 'user', parts: [filePart(okLink)] }] })).toBe(true);
    expect(accepts({ messages: [{ role: 'user', parts: [filePart(longLink)] }] })).toBe(false);
  });
});

describe('chatRequestSchema: client API keys', () => {
  it('drops apiKeys from the parsed body, whatever they hold, without touching the input', () => {
    fc.assert(
      fc.property(fc.dictionary(fc.string({ minLength: 1 }), fc.string()), (keys) => {
        const input = chat({ apiKeys: keys });
        const outcome = schema.chatRequestSchema.safeParse(input);

        expect(outcome).toMatchObject({ success: true });
        expect(outcome.data).not.toHaveProperty('apiKeys');
        expect((input as { apiKeys?: unknown }).apiKeys).toBe(keys);
      }),
      { numRuns: 30 },
    );
  });

  it('never lets a key value reach the parsed body', () => {
    const parsed = schema.parseBody(schema.chatRequestSchema, chat({ apiKeys: { Acme: 'sk-do-not-keep' } }), 'chat');
    expect(JSON.stringify(parsed)).not.toContain('sk-do-not-keep');
  });
});

describe('enhancer body: message, model and provider are all required', () => {
  const good = { message: 'improve this', model: 'model-a', provider: { name: 'Acme', extra: 1 } };

  it('accepts a complete body', () => {
    expect(schema.enhancerRequestSchema.safeParse(good).success).toBe(true);
  });

  it.each<[string, Record<string, unknown>]>([
    ['empty message', { message: '' }],
    ['empty model', { model: '' }],
    ['missing provider', { provider: undefined }],
    ['nameless provider', { provider: { name: '' } }],
    ['over-long model', { model: 'm'.repeat(257) }],
  ])('refuses %s', (_label, change) => {
    expect(schema.enhancerRequestSchema.safeParse({ ...good, ...change }).success).toBe(false);
  });
});

describe('parseBody turns schema results into data or a 400', () => {
  it('returns the parsed data on success', () => {
    const parsed = schema.parseBody(schema.chatRequestSchema, chat({ maxLLMSteps: 3 }), 'chat');
    expect(parsed.maxLLMSteps).toBe(3);
  });

  it('throws a non-retryable 400 naming the label and the failing path', () => {
    const error = caught(() => schema.parseBody(schema.chatRequestSchema, { messages: [] }, 'chat'));

    expect(error).toBeInstanceOf(apiErrors.ValidationError);

    const failure = error as apiErrors.ValidationError;
    expect(failure.status).toBe(400);
    expect(failure.isRetryable).toBe(false);
    expect(failure.message).toContain('Invalid chat request');
    expect(failure.issues.join('\n')).toContain('messages');
  });

  it('reports a bounded number of issues', () => {
    const messy = { messages: Array.from({ length: 30 }, () => ({ role: 'nobody' })) };

    const failure = caught(() =>
      schema.parseBody(schema.chatRequestSchema, messy, 'chat'),
    ) as apiErrors.ValidationError;

    expect(failure.issues.length).toBeGreaterThan(0);
    expect(failure.issues.length).toBeLessThanOrEqual(5);
  });
});

describe('type restorers', () => {
  it('hand back the validated values unchanged', () => {
    const files = { '/x.ts': { type: 'file', content: 'x', isBinary: false } };
    const scheme = { palette: { a: '#fff' }, features: [], font: [] };
    const parsed = schema.parseBody(schema.chatRequestSchema, chat({ files, designScheme: scheme }), 'chat');

    expect(schema.asMessages(parsed.messages)[0].parts).toEqual([{ type: 'text', text: 'make a todo list' }]);
    expect(schema.asFileMap(parsed.files)).toEqual(files);
    expect(schema.asFileMap(undefined)).toBeUndefined();
    expect(schema.asDesignScheme(parsed.designScheme)).toEqual(scheme);

    const enhancer = schema.enhancerRequestSchema.parse({ message: 'm', model: 'x', provider: { name: 'Acme' } });
    expect(schema.asProviderInfo(enhancer.provider).name).toBe('Acme');
  });
});

describe('legacy message detection (content without parts)', () => {
  it.each<[{ parts?: unknown; content?: unknown }, boolean]>([
    [{ content: 'old' }, true],
    [{ content: '' }, true],
    [{ content: 'old', parts: 'broken' }, true],
    [{ parts: [] }, false],
    [{ parts: [], content: 'both' }, false],
    [{}, false],
  ])('%o -> %s', (message, expected) => {
    expect(schema.isLegacyMessage(message)).toBe(expected);
  });
});
