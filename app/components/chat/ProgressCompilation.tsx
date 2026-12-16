import { motion, AnimatePresence } from 'framer-motion';
import { useState, useMemo } from 'react';
import { progressSteps } from './progress-list';
import { type ProgressAnnotation } from '~/types/context';
import { cubicEasingFn as easeOut } from '~/utils/easings';

const QUICK = 0.15;

/* Motion presets: rows fade, the list grows in height, the toggle grows in width. */
const fade = {
  initial: { opacity: 0 },
  animate: { opacity: 1 },
  exit: { opacity: 0 },
  transition: { duration: QUICK },
};
const grow = {
  initial: { height: 0 },
  animate: { height: 'auto' },
  exit: { height: 0 },
  transition: { duration: QUICK },
};

const widen = { initial: { width: 0 }, animate: { width: 'auto' }, transition: { duration: QUICK, ease: easeOut } };

const STATUS_ICON: Partial<Record<ProgressAnnotation['status'], string>> = {
  'in-progress': 'i-svg-spinners:90-ring-with-bg',
  complete: 'i-ph:check',
};

function StepLine({ step }: { step: ProgressAnnotation }) {
  return (
    <motion.div {...fade} className="text-sm flex gap-3">
      <div className="gap-1.5 flex items-center">
        <div className={STATUS_ICON[step.status] ?? ''} />
      </div>
      {step.message}
    </motion.div>
  );
}

/**
 * What the server reports while it prepares a reply (summarising, choosing
 * context, writing): only the newest step by default, every step on request.
 */
export default function ProgressCompilation(props: { data?: ProgressAnnotation[] }) {
  const { data } = props;
  const steps = useMemo(() => progressSteps(data), [data]);
  const [showAll, setShowAll] = useState(false);

  if (!steps.length) {
    return null;
  }

  const latest = steps[steps.length - 1];

  return (
    <div className="relative z-prompt w-full max-w-chat mx-auto p-1 rounded-lg shadow-lg bg-devr-elements-background-depth-2 border border-devr-elements-borderColor">
      <div className="p-1 flex rounded-lg text-devr-elements-item-contentAccent bg-devr-elements-item-backgroundAccent">
        <div className="flex-[1_1_0%]">
          <AnimatePresence initial={false}>
            {showAll ? (
              <motion.div key="all" {...grow} className="actions">
                {steps.map((step) => (
                  <StepLine key={step.label} step={step} />
                ))}
              </motion.div>
            ) : (
              <StepLine key="latest" step={latest} />
            )}
          </AnimatePresence>
        </div>
        <motion.button
          {...widen}
          type="button"
          aria-expanded={showAll}
          aria-label={showAll ? 'Show only the latest step' : 'Show every step'}
          onClick={() => setShowAll((value) => !value)}
          className="p-1 rounded-lg bg-devr-elements-item-backgroundAccent hover:bg-devr-elements-artifacts-backgroundHover"
        >
          <div className={showAll ? 'i-ph:caret-up-bold' : 'i-ph:caret-down-bold'} />
        </motion.button>
      </div>
    </div>
  );
}
