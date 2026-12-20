/* Keyboard logic for <Tabs>, kept apart so it can be tested without a DOM. */

/** Roving focus in a tablist: where an arrow, Home or End key moves from `index`; null for other keys. */
export function tabIndexForKey(key: string, index: number, count: number): number | null {
  if (count <= 0) {
    return null;
  }

  switch (key) {
    case 'ArrowRight':
    case 'ArrowDown':
      return (index + 1) % count;
    case 'ArrowLeft':
    case 'ArrowUp':
      return (index - 1 + count) % count;
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    default:
      return null;
  }
}
