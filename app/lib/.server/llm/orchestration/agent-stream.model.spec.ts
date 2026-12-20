import { describe, expect, it } from 'vitest';
import { replaceDoStream } from './agent-stream';

class FakeModel {
  readonly specificationVersion = 'v3';
  get provider() {
    return 'anthropic.messages';
  }
  get modelId() {
    return 'claude-opus-5-5';
  }
  doStream() {
    return 'original';
  }
}

describe('replaceDoStream', () => {
  it('keeps getters like provider and modelId (a spread copy loses them)', () => {
    const model = replaceDoStream(new FakeModel(), { doStream: () => 'wrapped' });

    expect(model.provider).toBe('anthropic.messages');
    expect(model.modelId).toBe('claude-opus-5-5');
    expect(model.specificationVersion).toBe('v3');
    expect(model.doStream()).toBe('wrapped');
    expect(({ ...new FakeModel() } as Partial<FakeModel>).provider).toBeUndefined();
  });
});
