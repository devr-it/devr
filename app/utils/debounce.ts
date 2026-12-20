/**
 * Returns a wrapper that runs `fn` only once calls have stopped for `delayMs`,
 * with the arguments of the most recent call.
 */
export function debounce<Fn extends (...args: any[]) => any>(
  fn: Fn,
  delayMs: number,
): (...args: Parameters<Fn>) => void {
  let timer: ReturnType<typeof setTimeout> | undefined;

  return (...args: Parameters<Fn>) => {
    if (timer !== undefined) {
      clearTimeout(timer);
    }

    timer = setTimeout(() => {
      timer = undefined;
      fn(...args);
    }, delayMs);
  };
}
