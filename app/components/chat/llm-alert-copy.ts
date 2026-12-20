import type { LlmErrorAlertType } from '~/types/actions';

type ErrorKind = LlmErrorAlertType['errorType'];

const ICONS: Partial<Record<NonNullable<ErrorKind>, string>> = {
  authentication: 'i-ph:key-duotone',
  rate_limit: 'i-ph:clock-duotone',
  quota: 'i-ph:warning-circle-duotone',
  notice: 'i-ph:info-duotone',
  setup: 'i-ph:wrench-duotone',
  network: 'i-ph:wifi-slash-duotone',
};

/** The icon class for a model error (a server notice may name its own). */
export function llmAlertIcon(kind: ErrorKind, own?: string): string {
  return own || (kind && ICONS[kind]) || 'i-ph:warning-duotone';
}

/** One sentence saying what went wrong with the model provider and what to do about it. */
export function llmAlertMessage(kind: ErrorKind, provider?: string, summary?: string): string {
  if (summary) {
    return summary;
  }

  const who = provider?.trim() || 'the model provider';

  switch (kind) {
    case 'authentication':
      return `Authentication failed with ${who}. The API key may be wrong or expired.`;
    case 'rate_limit':
      return `Rate limit exceeded for ${who}. Give it a minute, then retry.`;
    case 'quota':
      return `Quota exceeded for ${who}. Raise the limit in that account, or use another one.`;
    case 'notice':
      return 'This server can’t run that request right now.';
    case 'setup':
      return 'Devr’s AI isn’t configured on this server yet, so nothing was sent to a model.';
    case 'network':
      return `Could not reach ${who}. Check your connection and try again.`;
    default:
      return 'Something went wrong while answering.';
  }
}
