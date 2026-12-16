import { describe, expect, it } from 'vitest';
import { toSafeStreamErrorMessage } from './errors';

describe('out-of-credit provider errors', () => {
  it('tells the person the AI account is out of credit instead of a generic failure', () => {
    const error = Object.assign(
      new Error('Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing.'),
      { statusCode: 400 },
    );
    expect(toSafeStreamErrorMessage(error)).toMatch(/run out of credit/);
  });

  it('treats OpenAI quota errors the same way', () => {
    expect(toSafeStreamErrorMessage(new Error('You exceeded your current quota'))).toMatch(/run out of credit/);
  });
});

describe('rejected key provider errors', () => {
  it('says the key was rejected and where to replace it', () => {
    const error = Object.assign(new Error('invalid x-api-key'), { statusCode: 401 });
    const message = toSafeStreamErrorMessage(error);
    expect(message).toMatch(/rejected the key/);
    expect(message).toMatch(/Workspace keys/);
    expect(message).not.toMatch(/x-api-key/);
  });

  it('recognises a 401 even without a helpful message', () => {
    expect(toSafeStreamErrorMessage(Object.assign(new Error('Unauthorized'), { statusCode: 401 }))).toMatch(
      /rejected the key/,
    );
  });
});
