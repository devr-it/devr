import { describe, expect, it } from 'vitest';
import { nextStep, OPTIONAL_STEPS, previousStep, resolveSetupStep, SETUP_STEPS } from './setup-steps';

const ready = { hasAdmin: true, hasAiKey: true };

describe('first-run setup steps', () => {
  it('puts Where apps go right after the AI key, and it can be skipped', () => {
    expect(SETUP_STEPS.map((step) => step.id)).toEqual(['account', 'ai', 'hosting', 'connections', 'done']);
    expect(nextStep('ai')).toBe('hosting');
    expect(nextStep('hosting')).toBe('connections');
    expect(OPTIONAL_STEPS).toContain('hosting');
  });

  it('always shows the account step until there is an admin', () => {
    expect(resolveSetupStep('hosting', { hasAdmin: false, hasAiKey: false })).toBe('account');
  });

  it('never goes back to the account step once the admin exists', () => {
    expect(resolveSetupStep('account', ready)).toBe('done');
    expect(previousStep('ai')).toBe('ai');
    expect(previousStep('hosting')).toBe('ai');
  });

  it('opens the requested step, including Where apps go', () => {
    expect(resolveSetupStep('hosting', ready)).toBe('hosting');
    expect(resolveSetupStep('hosting', { hasAdmin: true, hasAiKey: false })).toBe('hosting');
  });

  it('without a request: the AI step until a key exists, then Done', () => {
    expect(resolveSetupStep(null, { hasAdmin: true, hasAiKey: false })).toBe('ai');
    expect(resolveSetupStep('nonsense', ready)).toBe('done');
  });

  it('Done is the last step', () => {
    expect(nextStep('done')).toBe('done');
  });
});
