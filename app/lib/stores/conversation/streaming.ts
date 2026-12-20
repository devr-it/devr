import { atom } from 'nanostores';

export const streamingState = atom(false);

const publishers = new Set<symbol>();

/** One screen can unmount while its replacement is already streaming. */
export function createStreamPublisher() {
  const owner = Symbol();

  return (busy: boolean) => {
    if (busy) {
      publishers.add(owner);
    } else {
      publishers.delete(owner);
    }

    streamingState.set(publishers.size > 0);
  };
}
