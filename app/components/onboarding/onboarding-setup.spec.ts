import { describe, expect, it } from 'vitest';
import {
  EMPTY_MCP_TEXT,
  keysWithNew,
  LAST_STEP,
  MAX_PHOTO_BYTES,
  parseMcpText,
  photoProblem,
  providerSwitches,
  SETUP_STEPS,
} from './onboarding-setup';

describe('first-run setup', () => {
  it('ends on the appearance step', () => {
    expect(SETUP_STEPS[LAST_STEP].key).toBe('appearance');
    expect(SETUP_STEPS.map((step) => step.key)).toEqual(['profile', 'provider', 'mcp', 'appearance']);
  });

  it('accepts only images up to 2 MB as a photo', () => {
    expect(photoProblem({ type: 'image/png', size: MAX_PHOTO_BYTES })).toBeUndefined();
    expect(photoProblem({ type: 'image/png', size: MAX_PHOTO_BYTES + 1 })).toBe('Choose an image no larger than 2 MB.');
    expect(photoProblem({ type: 'application/pdf', size: 10 })).toBe('Choose an image file.');
  });

  it('accepts the default MCP text and any config with an mcpServers object', () => {
    expect(parseMcpText(EMPTY_MCP_TEXT)).toEqual({ ok: true, config: { mcpServers: {} } });
    expect(parseMcpText('{"mcpServers":{"fs":{"command":"x"}}}').ok).toBe(true);
  });

  it('explains what is wrong with other MCP text', () => {
    expect(parseMcpText('{"servers":{}}')).toEqual({ ok: false, error: 'Include an mcpServers object in the JSON.' });
    expect(parseMcpText('{"mcpServers":[]}').ok).toBe(false);
    expect(parseMcpText('null').ok).toBe(false);

    const broken = parseMcpText('{nope');

    expect(broken.ok).toBe(false);
    expect(broken.ok ? '' : broken.error).not.toBe('');
  });

  it('switches on only the chosen provider, and only with a key', () => {
    expect(providerSwitches(['A', 'B'], 'B', ' key ')).toEqual({ A: false, B: true });
    expect(providerSwitches(['A', 'B'], 'B', '  ')).toEqual({ A: false, B: false });
    expect(providerSwitches(['A', 'B'], '', 'key')).toEqual({ A: false, B: false });
  });

  it('adds the trimmed key to the stored ones', () => {
    expect(keysWithNew({ A: '1' }, 'B', ' 2 ')).toEqual({ A: '1', B: '2' });
    expect(keysWithNew({ A: '1' }, 'B', '')).toBeUndefined();
    expect(keysWithNew({ A: '1' }, '', 'x')).toBeUndefined();
  });
});
