import { describe, expect, it } from 'vitest';
import { isReadable, userMessage } from './userMessage';

const FALLBACK = 'Could not save.';

describe('userMessage', () => {
  it('says the connection failed, whatever the browser calls it', () => {
    for (const text of ['Failed to fetch', 'NetworkError when attempting to fetch resource.', 'Load failed']) {
      expect(userMessage(new TypeError(text), FALLBACK)).toBe('Can’t reach Devr. Check your connection.');
    }

    expect(userMessage(new TypeError('Failed to fetch'), FALLBACK, 'GitHub')).toMatch(/^Can’t reach GitHub/);
  });

  it('turns an HTML page where JSON was expected into a plain sentence', () => {
    let failure: unknown;

    try {
      JSON.parse('<!DOCTYPE html>');
    } catch (error) {
      failure = error;
    }

    expect(userMessage(failure, FALLBACK)).toBe('Devr had a problem. Try again.');
  });

  it('keeps words written for people', () => {
    for (const text of [
      'That name is taken.',
      'Only the owner can do that.',
      'Railway didn’t accept the token (401).',
      'The column “Email” is required.',
    ]) {
      expect(userMessage(new Error(text), FALLBACK)).toBe(text);
    }
  });

  it('never shows internals', () => {
    for (const text of [
      'relation "team_users" does not exist',
      'duplicate key value violates unique constraint "x"',
      'connect ECONNREFUSED 10.0.0.4:5432',
      "Cannot read properties of undefined (reading 'id')",
      'Boom\n    at save (/app/build/server.js:1:2)',
      'ENOENT: no such file, open /app/.env',
      'postgres://devr:secret@postgres:5432/devr refused',
      '<html><body>502 Bad Gateway</body></html>',
      'x'.repeat(500),
      '',
    ]) {
      expect(isReadable(text), text).toBe(false);
      expect(userMessage(new Error(text), FALLBACK)).toBe(FALLBACK);
    }

    expect(userMessage(null, FALLBACK)).toBe(FALLBACK);
    expect(userMessage('thrown text', FALLBACK)).toBe(FALLBACK);
    expect(userMessage({ odd: true }, FALLBACK)).toBe(FALLBACK);
  });
});
