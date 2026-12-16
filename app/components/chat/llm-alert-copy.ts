import type { LlmErrorAlertType } from '~/types/actions';

type ErrorKind = LlmErrorAlertType['errorType'];

const ICONS: Partial<Record<NonNullable<ErrorKind>, string>> = {
  authentication: 'i-ph:key-duotone',
  rate_limit: 'i-ph:clock-duotone',
  quota: 'i-ph:warning-circle-duotone',
  credits: 'i-ph:coins-duotone',
  setup: 'i-ph:wrench-duotone',
  network: 'i-ph:wifi-slash-duotone',
};

/** The icon class for a model error. */
export function llmAlertIcon(kind: ErrorKind): string {
  return (kind && ICONS[kind]) || 'i-ph:warning-duotone';
}

/** One sentence saying what went wrong with the model provider and what to do about it. */
export function llmAlertMessage(kind: ErrorKind, provider?: string): string {
  const who = provider?.trim() || 'the model provider';

  switch (kind) {
    case 'authentication':
      return `Authentication failed with ${who}. Please check your API key.`;
    case 'rate_limit':
      return `Rate limit exceeded for ${who}. Please wait before retrying.`;
    case 'quota':
      return `Quota exceeded for ${who}. Please check your account limits.`;
    case 'credits':
      return 'Your organization’s Devr credits have run out. Your work is saved; building continues once credits are added.';
    case 'setup':
      return 'Devr’s AI isn’t configured on this server yet, so nothing was sent to a model.';
    case 'network':
      return `Could not reach ${who}. Check your connection and try again.`;
    default:
      return 'An error occurred while processing your request.';
  }
}
