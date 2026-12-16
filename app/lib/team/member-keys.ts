import type { RoutedProvider } from './model-catalog';

/**
 * How AI is paid for in the organization (the owner decides):
 * - 'shared': everyone builds on the organization's key; personal keys are not used.
 * - 'shared-byok': the organization's key, and anyone may add their own instead.
 * - 'byok': everyone brings their own key.
 */
export type AiKeysPolicy = 'shared' | 'shared-byok' | 'byok';

export const AI_KEYS_POLICIES: readonly AiKeysPolicy[] = ['shared', 'shared-byok', 'byok'];

/** Reads a stored or submitted value, including the names used before 2026-12. */
export function parseAiKeysPolicy(value: unknown): AiKeysPolicy | null {
  if (value === 'shared' || value === 'shared-byok' || value === 'byok') {
    return value;
  }

  if (value === 'team-fallback') {
    return 'shared-byok';
  }

  if (value === 'own-required') {
    return 'byok';
  }

  return null;
}

/** A saved personal key, as the page sees it: never the key itself. */
export interface MemberKeyStatus {
  provider: RoutedProvider;

  /** The last characters, so a person can tell which key it is. */
  hint: string;
  updatedAt: string;
}

export interface MemberKeysView {
  keys: MemberKeyStatus[];
  policy: AiKeysPolicy;

  /** Services the team has keys for (what people without their own key build with). */
  teamProviders: string[];
  isAdmin: boolean;

  /** Only the owner may change the policy. */
  isOwner: boolean;
}

export interface MemberKeyActionResult {
  ok: boolean;
  message: string;
  view?: MemberKeysView;
}
