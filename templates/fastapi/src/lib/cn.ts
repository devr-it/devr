/** Join class names, skipping empty and false ones: cn('a', busy && 'b'). */
export function cn(...classes: unknown[]) {
  return classes.filter((name) => typeof name === 'string' && name).join(' ');
}
