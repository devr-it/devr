import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createScopedLogger, formatParts, logger } from './logger';

describe('logger', () => {
  let output: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    output = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    output.mockRestore();
    logger.setLevel('debug');
  });

  const printed = () => output.mock.calls.map((call: unknown[]) => call.map(String).join(' ')).join('\n');

  it('writes messages at or above the level and drops the rest', () => {
    logger.setLevel('warn');
    logger.info('quiet');
    logger.warn('loud');
    logger.error('louder');

    expect(output).toHaveBeenCalledTimes(2);
    expect(printed()).toContain('loud');
    expect(printed()).not.toContain('quiet');
  });

  it('writes nothing at level none', () => {
    logger.setLevel('none');
    logger.error('hidden');
    expect(output).not.toHaveBeenCalled();
  });

  it('shares the level across scoped loggers and names the scope', () => {
    const scoped = createScopedLogger('Preview');
    logger.setLevel('trace');
    scoped.trace('ready');

    expect(printed()).toContain('TRACE');
    expect(printed()).toContain('Preview');
    expect(printed()).toContain('ready');
  });

  it('removes secrets from what it writes', () => {
    logger.error('request failed with key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789');
    expect(printed()).not.toContain('abcdefghijklmnopqrstuvwxyz0123456789');
  });
});

describe('formatParts', () => {
  it('joins strings, objects and errors', () => {
    const text = formatParts(['saved', { files: 2 }, new Error('disk full')]);

    expect(text).toContain('saved {"files":2}');
    expect(text).toContain('disk full');
  });

  it('survives values that cannot be serialized', () => {
    const loop: Record<string, unknown> = {};
    loop.self = loop;

    expect(formatParts([loop])).toBe('[object Object]');
  });
});
