import type { UIMessage } from 'ai';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { askForSkills, chatTask, clearSkillMemo, forceAutoModel, pickSkills, skillPickPrompt } from './router';
import type { ModelChoice } from './routing';
import { AUTO_CONTINUE_FLAG } from '~/lib/common/planning/agentLoop';
import type { SkillCandidate } from '~/lib/team/skill-catalogue';

const { generateText } = vi.hoisted(() => ({ generateText: vi.fn() }));

vi.mock('ai', async (importOriginal) => ({ ...(await importOriginal<object>()), generateText }));
vi.mock('~/lib/.server/models', () => ({ isKnownProvider: () => true, languageModel: () => ({}) }));

const user = (text: string, flags?: string[]) =>
  ({ role: 'user', parts: [{ type: 'text', text }], ...(flags ? { metadata: { flags } } : {}) }) as UIMessage;

const assistant = { role: 'assistant', parts: [{ type: 'text', text: 'Working on it.' }] } as UIMessage;

describe('chat task routing', () => {
  it('treats an automatic continuation as the same first build, not a new turn', () => {
    const messages = [user('Build a booking app'), assistant, user('Keep building.', ['hidden', AUTO_CONTINUE_FLAG])];
    expect(chatTask({ chatMode: 'build', messages }).signals.firstBuild).toBe(true);

    const followUp = [user('Build a booking app'), assistant, user('Make it blue')];
    expect(chatTask({ chatMode: 'build', messages: followUp }).signals.firstBuild).toBe(false);
  });
});

const fast: ModelChoice = {
  provider: 'Anthropic',
  model: 'claude-haiku',
  strength: 'fast',
  reasoning: 'low',
  reason: '',
};

const skills: SkillCandidate[] = [
  { id: 'sec', name: 'Security baseline', description: 'Secure defaults.', tags: ['security'] },
  { id: 'db', name: 'Database & data model', description: 'Schemas and migrations.', tags: [] },
  { id: 'pony', name: 'ponytail-review', description: 'Imported review skill.', tags: ['github'] },
];

beforeEach(() => {
  clearSkillMemo();
  generateText.mockReset();
});

describe('picking skills up front', () => {
  it('asks the fast model with the request and the whole catalogue', async () => {
    generateText.mockResolvedValue({ text: '```json\n{"skills": [3, 1]}\n```' });

    const picks = await pickSkills({ env: {}, fast, text: 'Review my sign-in code', stack: 'fastapi', skills });

    expect(picks.map((skill) => skill.id)).toEqual(['pony', 'sec']);

    const prompt = generateText.mock.calls[0][0].prompt as string;
    expect(prompt).toContain('Review my sign-in code');
    expect(prompt).toContain('Project stack: fastapi');
    expect(prompt).toContain('1. Security baseline: Secure defaults. [security]');
    expect(prompt).toContain('3. ponytail-review: Imported review skill. [github]');
    expect(prompt).toContain('{"skills": [numbers]}');
  });

  it('keeps the answer for the same message, so a build keeps the same skills', async () => {
    const ask = vi.fn(async () => ['db']);

    const first = await pickSkills({ env: {}, fast, text: 'Add orders', skills, ask });
    const again = await pickSkills({ env: {}, fast, text: 'Add orders', skills, ask });
    const other = await pickSkills({ env: {}, fast, text: 'Add invoices', skills, ask });

    expect(first.map((skill) => skill.id)).toEqual(['db']);
    expect(again).toEqual(first);
    expect(other).toEqual(first);
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('also keeps a failed answer, so every step of the build sees the same (empty) picks', async () => {
    const ask = vi.fn(async () => null);

    expect(await pickSkills({ env: {}, fast, text: 'Add orders', skills, ask })).toEqual([]);
    expect(await pickSkills({ env: {}, fast, text: 'Add orders', skills, ask })).toEqual([]);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('picks none without a fast model, without skills or without a request', async () => {
    const ask = vi.fn(async () => ['db']);

    expect(await pickSkills({ env: {}, fast: null, text: 'Add orders', skills, ask })).toEqual([]);
    expect(await pickSkills({ env: {}, fast, text: 'Add orders', skills: [], ask })).toEqual([]);
    expect(await pickSkills({ env: {}, fast, text: '   ', skills, ask })).toEqual([]);
    expect(ask).not.toHaveBeenCalled();
  });

  it('drops picks that are not among the skills', async () => {
    const ask = vi.fn(async () => ['gone', 'sec']);
    expect((await pickSkills({ env: {}, fast, text: 'x', skills, ask })).map((skill) => skill.id)).toEqual(['sec']);
  });

  it('gives no answer when the call fails, times out or replies with nothing readable', async () => {
    generateText.mockRejectedValueOnce(new Error('timeout'));
    expect(await askForSkills({ env: {}, fast, text: 'x', skills })).toBeNull();

    generateText.mockResolvedValueOnce({ text: 'I am not sure.' });
    expect(await askForSkills({ env: {}, fast, text: 'x', skills })).toBeNull();

    generateText.mockResolvedValueOnce({ text: '{"skills": []}' });
    expect(await askForSkills({ env: {}, fast, text: 'x', skills })).toEqual([]);
  });

  it('reports what the pick used, also when its answer was unreadable, and nothing when it is remembered', async () => {
    const onUsage = vi.fn();
    const usage = { inputTokens: 900, outputTokens: 12 };

    generateText.mockResolvedValue({ text: 'I am not sure.', usage });
    await pickSkills({ env: {}, fast, text: 'Add orders', skills, onUsage });
    await pickSkills({ env: {}, fast, text: 'Add orders', skills, onUsage });

    expect(onUsage.mock.calls).toEqual([[fast, usage]]);
  });

  it('leaves the stack line out when there is none', () => {
    expect(skillPickPrompt('Build a shop', '1. A')).not.toContain('Project stack');
  });
});

describe('forceAutoModel', () => {
  it('turns any model and service a person message names into Auto, and leaves the rest alone', () => {
    const messages = [
      {
        id: 'a',
        role: 'user',
        parts: [{ type: 'text', text: '[Model: claude-opus-5-5]\n\n[Provider: OpenAI]\n\nBuild it' }],
      },
      { id: 'b', role: 'assistant', parts: [{ type: 'text', text: '[Model: kept]\n\nDone' }] },
      { id: 'c', role: 'user', parts: [{ type: 'text', text: 'No marker here' }] },
      { id: 'd', role: 'user', parts: [{ type: 'text', text: '[Model: auto-fast]\n\nQuick one' }] },
    ] as unknown as UIMessage[];

    const texts = forceAutoModel(messages).map((message) => (message.parts[0] as { text: string }).text);

    expect(texts).toEqual([
      '[Model: auto]\n\nBuild it',
      '[Model: kept]\n\nDone',
      'No marker here',
      '[Model: auto]\n\nQuick one',
    ]);
  });

  it('gives the newest message Auto when it names no model, so no default model is used', () => {
    const force = (parts: object[]) => {
      const [message] = forceAutoModel([{ id: 'a', role: 'user', parts }] as unknown as UIMessage[]);
      return message.parts;
    };

    const image = { type: 'file', mediaType: 'image/png', url: 'data:' };

    expect(force([{ type: 'text', text: 'Build it' }])).toEqual([{ type: 'text', text: '[Model: auto]\n\nBuild it' }]);
    expect(force([image])).toEqual([{ type: 'text', text: '[Model: auto]\n\n' }, image]);
    expect(force([{ type: 'text', text: '[Model: a]b]\n\nBuild it' }])).toEqual([
      { type: 'text', text: '[Model: auto]\n\n[Model: a]b]\n\nBuild it' },
    ]);
  });
});
