import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useStudioUser } from '~/components/team/StudioRail';
import { hasSeenTour, markTourSeen, START_TOUR_EVENT, TOUR_STEPS } from '~/lib/team/onboarding';

/*
 * A three-step welcome on the empty home screen, once per person. Each step
 * points at the real thing on the page (the prompt box, the idea cards, the
 * menu) with a soft ring, and a small card explains it. Esc, "Skip" or the
 * last "Done" all count as seen. ⌘K → "Take the welcome tour" shows it again.
 */

const CARD_WIDTH = 340;
const GAP = 14;

interface Placement {
  top: number;
  left: number;
  arrow: 'top' | 'bottom' | 'left' | 'none';
}

/** Where the little pointer sits on the card, per side; none draws nothing. */
const ARROW_SIDE: Record<Placement['arrow'], string> = {
  top: '-top-1.5 left-1/2 -ml-1.5 border-l border-t',
  bottom: '-bottom-1.5 left-1/2 -ml-1.5 border-b border-r',
  left: '-left-1.5 top-8 border-b border-l',
  none: '',
};

function place(target: Element | null): Placement {
  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;
  const width = Math.min(CARD_WIDTH, viewportWidth - 24);

  if (!target || viewportWidth < 640) {
    // Phones: a sheet above the bottom edge.
    return { top: viewportHeight - 210 - 72, left: (viewportWidth - width) / 2, arrow: 'none' };
  }

  const rect = target.getBoundingClientRect();

  // Tall, narrow targets (the menu): to their right, near the top.
  if (rect.height > viewportHeight * 0.6 && rect.width < 300) {
    return { top: Math.max(16, Math.min(rect.top + 72, viewportHeight - 240)), left: rect.right + GAP, arrow: 'left' };
  }

  const left = Math.max(12, Math.min(rect.left + rect.width / 2 - width / 2, viewportWidth - width - 12));

  if (rect.bottom + GAP + 200 < viewportHeight) {
    return { top: rect.bottom + GAP, left, arrow: 'top' };
  }

  return { top: Math.max(12, rect.top - GAP - 190), left, arrow: 'bottom' };
}

export function WelcomeTour() {
  const user = useStudioUser();
  const [step, setStep] = useState<number | null>(null);
  const [placement, setPlacement] = useState<Placement | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const primaryRef = useRef<HTMLButtonElement>(null);

  const finish = useCallback(() => {
    if (user) {
      markTourSeen(window.localStorage, user.email);
    }

    setStep(null);
  }, [user]);

  // Show once per person, a moment after the page settles.
  useEffect(() => {
    if (!user) {
      return undefined;
    }

    const params = new URLSearchParams(window.location.search);
    const forced = params.get('tour') === '1';

    const start = () => setStep(0);
    window.addEventListener(START_TOUR_EVENT, start);

    // The tour points at the empty home screen, so it never starts by itself over an open project.
    const onHome = window.location.pathname === '/';

    const firstVisit =
      onHome && !hasSeenTour(window.localStorage, user.email) && params.get('skipOnboarding') !== 'true';

    const pending = forced || firstVisit ? window.setTimeout(start, forced ? 300 : 900) : undefined;

    return () => {
      window.removeEventListener(START_TOUR_EVENT, start);
      window.clearTimeout(pending);
    };
  }, [user]);

  // Point at the current step's target and keep the card beside it.
  useLayoutEffect(() => {
    if (step === null) {
      return undefined;
    }

    const target = document.querySelector(TOUR_STEPS[step].target);
    target?.classList.add('sy-tour-target');
    target?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });

    const update = () => setPlacement(place(target));
    update();

    const settle = setTimeout(update, 320);
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);

    return () => {
      clearTimeout(settle);
      target?.classList.remove('sy-tour-target');
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [step]);

  useEffect(() => {
    if (step === null) {
      return undefined;
    }

    requestAnimationFrame(() => primaryRef.current?.focus({ preventScroll: true }));

    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        finish();
      } else if (event.key === 'ArrowRight' && step < TOUR_STEPS.length - 1) {
        setStep(step + 1);
      } else if (event.key === 'ArrowLeft' && step > 0) {
        setStep(step - 1);
      }
    };

    window.addEventListener('keydown', onKey);

    return () => window.removeEventListener('keydown', onKey);
  }, [step, finish]);

  if (step === null || !placement) {
    return null;
  }

  const current = TOUR_STEPS[step];
  const last = step === TOUR_STEPS.length - 1;

  return (
    <div
      ref={cardRef}
      key={current.id}
      role="dialog"
      aria-labelledby="tour-title"
      aria-describedby="tour-body"
      className="sy-pop fixed z-[1500] rounded-[18px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 p-5 shadow-[var(--studio-shadow-lg)]"
      style={{ top: placement.top, left: placement.left, width: Math.min(CARD_WIDTH, window.innerWidth - 24) }}
    >
      {placement.arrow !== 'none' ? (
        <span
          aria-hidden="true"
          className={`absolute h-3 w-3 rotate-45 border-devr-elements-borderColor bg-devr-elements-background-depth-1 ${ARROW_SIDE[placement.arrow]}`}
        />
      ) : null}
      <header className="flex items-center justify-between">
        <span className="text-[12px] font-medium text-devr-elements-textTertiary">
          {step + 1} of {TOUR_STEPS.length}
        </span>
        <button
          type="button"
          onClick={finish}
          className="rounded-full px-2 py-0.5 text-[12.5px] text-devr-elements-textTertiary transition-colors hover:bg-devr-elements-background-depth-3 hover:text-devr-elements-textPrimary"
        >
          Skip tour
        </button>
      </header>
      <h2 id="tour-title" className="mt-2 text-[17px] font-semibold tracking-[-0.02em] text-devr-elements-textPrimary">
        {current.title}
      </h2>
      <p id="tour-body" className="mt-1 text-[14px] leading-relaxed text-devr-elements-textSecondary">
        {current.body}
      </p>
      <div className="mt-4 flex items-center justify-between">
        <div className="flex gap-1.5" aria-hidden="true">
          {TOUR_STEPS.map((item, index) => (
            <span
              key={item.id}
              className={`h-1.5 rounded-full transition-all duration-300 ${index === step ? 'w-5 bg-accent-500' : 'w-1.5 bg-devr-elements-borderColor'}`}
            />
          ))}
        </div>
        <div className="flex gap-2">
          {step > 0 ? (
            <button
              type="button"
              onClick={() => setStep(step - 1)}
              className="inline-flex h-9 items-center rounded-[10px] px-3 text-[13.5px] font-medium text-devr-elements-textSecondary transition-colors hover:bg-devr-elements-background-depth-3 hover:text-devr-elements-textPrimary"
            >
              Back
            </button>
          ) : null}
          <button
            ref={primaryRef}
            type="button"
            onClick={() => (last ? finish() : setStep(step + 1))}
            className="inline-flex h-9 items-center rounded-[10px] bg-accent-500 px-4 text-[13.5px] font-medium text-onaccent shadow-[var(--studio-shadow-sm)] transition-colors hover:bg-accent-600 active:scale-[0.98]"
          >
            {last ? 'Start building' : 'Next'}
          </button>
        </div>
      </div>
    </div>
  );
}
