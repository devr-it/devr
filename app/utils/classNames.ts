/** Anything a caller may pass when building a class list. */
type ClassValue = undefined | null | string | number | boolean | Record<string, boolean> | ClassValue[];

/**
 * Builds a class attribute from strings, conditional `{ name: flag }` maps and
 * nested lists. Falsy values (including 0) add nothing, and surrounding spaces
 * are ignored, so `count && 'badge'` never leaks a stray "0".
 */
export function classNames(...values: ClassValue[]): string {
  const names: string[] = [];
  collect(values, names);

  return names.join(' ');
}

function collect(value: ClassValue, into: string[]): void {
  if (!value) {
    return;
  }

  if (Array.isArray(value)) {
    value.forEach((item) => collect(item, into));
  } else if (typeof value === 'object') {
    for (const [name, on] of Object.entries(value)) {
      if (on && name.trim()) {
        into.push(name.trim());
      }
    }
  } else if (typeof value === 'string' || typeof value === 'number') {
    const text = String(value).trim();

    if (text) {
      into.push(text);
    }
  }
}
