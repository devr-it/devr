/*
 * The rules for a chat's title, kept apart from the hook that edits it.
 */

export const MAX_DESCRIPTION_LENGTH = 100;

export type DescriptionCheck =
  { kind: 'unchanged' } | { kind: 'invalid'; message: string } | { kind: 'valid'; description: string };

/** Line breaks, tabs and other control characters: a title is one line of text. */
const CONTROL_CHARACTER = /\p{Cc}/u;

/**
 * Checks a typed title against the saved one. Surrounding spaces are
 * dropped; any script, emoji and punctuation is accepted, so titles in
 * Arabic or any other language work.
 */
export function checkDescription(typed: string, saved: string | undefined): DescriptionCheck {
  const description = typed.trim();

  if (description === (saved ?? '').trim()) {
    return { kind: 'unchanged' };
  }

  const length = [...description].length;

  if (length === 0 || length > MAX_DESCRIPTION_LENGTH) {
    return { kind: 'invalid', message: `Description must be between 1 and ${MAX_DESCRIPTION_LENGTH} characters.` };
  }

  if (CONTROL_CHARACTER.test(description)) {
    return { kind: 'invalid', message: 'Description must be a single line of text.' };
  }

  return { kind: 'valid', description };
}
