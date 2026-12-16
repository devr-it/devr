/*
 * The in-browser runtime adds a hidden frame to the page when it boots. If it
 * boots while React is still hydrating and the server HTML does not match,
 * React renders the document again and drops that frame: the runtime never
 * finishes booting and every build waits on "Creating the project…" forever.
 * So the boot waits until the page has hydrated (or a short safety timeout).
 *
 * The mismatches Devr itself caused are fixed (team defaults read during
 * hydration: hooks/useTeamDefaults; clock and language dependent times:
 * ui/TimeAgo). This stays as a guard against the ones it cannot prevent, such
 * as browser extensions that change the page before React starts; waiting
 * costs only the time until hydration finishes.
 */

const HYDRATED_EVENT = 'devr:hydrated';
const SAFETY_TIMEOUT_MS = 5_000;

let hydrated = false;

export function markHydrated() {
  if (hydrated) {
    return;
  }

  hydrated = true;
  window.dispatchEvent(new Event(HYDRATED_EVENT));
}

export function afterHydration(): Promise<void> {
  if (hydrated || typeof window === 'undefined') {
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    const timer = setTimeout(resolve, SAFETY_TIMEOUT_MS);

    window.addEventListener(
      HYDRATED_EVENT,
      () => {
        clearTimeout(timer);

        // One more frame so a re-render after a hydration mismatch has committed.
        requestAnimationFrame(() => resolve());
      },
      { once: true },
    );
  });
}
