import { AnimatePresence, motion } from 'framer-motion';
import { problemCardCopy, repairRequest } from './problem-card';
import type { ActionAlert } from '~/types/actions';

interface ProblemCardProps {
  alert: ActionAlert;
  clearAlert(): void;
  postMessage(message: string): void;

  /** Status line shown instead of the explanation while Auto-accept repairs it. */
  autoNote?: string;
}

// The card slides down, then its icon, text and buttons appear one after another.
const fadeIn = (delay: number) => ({ initial: { opacity: 0 }, animate: { opacity: 1 }, transition: { delay } });

const slide = (offset: number, delay?: number) => ({
  initial: { opacity: 0, y: offset },
  animate: { opacity: 1, y: 0 },
  transition: delay === undefined ? { duration: 0.3 } : { delay },
});

const popIn = { initial: { scale: 0 }, animate: { scale: 1 }, transition: { delay: 0.2 } };

const pill = 'flex items-center gap-1.5 rounded-md px-2 py-1.5 text-sm font-medium focus:outline-none focus:ring-2';

const fixLook =
  'bg-devr-elements-button-primary-background text-devr-elements-button-primary-text hover:bg-devr-elements-button-primary-backgroundHover focus:ring-offset-2 focus:ring-devr-elements-button-danger-background';
const dismissLook =
  'bg-devr-elements-button-secondary-background text-devr-elements-button-secondary-text hover:bg-devr-elements-button-secondary-backgroundHover focus:ring-offset-2 focus:ring-devr-elements-button-secondary-background';

export default function ChatAlert({ alert, clearAlert, postMessage, autoNote }: ProblemCardProps) {
  const copy = problemCardCopy(alert, autoNote);

  return (
    <AnimatePresence>
      <motion.div
        className="mb-2 rounded-lg border border-devr-elements-borderColor bg-devr-elements-background-depth-2 p-4"
        {...slide(-20)}
        exit={{ opacity: 0, y: -20 }}
      >
        <div className="flex items-start gap-0">
          <motion.span {...popIn} className="flex-shrink-0">
            <span className="block i-ph:warning-duotone text-xl text-devr-elements-button-danger-text" />
          </motion.span>

          <section className="ml-3 flex-1">
            <motion.h3 {...fadeIn(0.1)} className="text-sm font-medium text-devr-elements-textPrimary">
              {copy.heading}
            </motion.h3>

            <motion.div {...fadeIn(0.2)} className="mt-2 text-sm text-devr-elements-textSecondary">
              <p>{copy.explanation}</p>
              {alert.description ? (
                <div className="my-4 rounded bg-devr-elements-background-depth-3 p-2 text-xs text-devr-elements-textSecondary">
                  Error: {alert.description}
                </div>
              ) : null}
            </motion.div>

            <motion.div {...slide(10, 0.3)} className="mt-4 flex gap-2">
              {copy.offerFix && (
                <button
                  type="button"
                  className={`${pill} ${fixLook}`}
                  onClick={() => postMessage(repairRequest(alert))}
                >
                  <span className="i-ph:chat-circle-duotone" />
                  Fix it
                </button>
              )}
              <button type="button" className={`${pill} ${dismissLook}`} onClick={clearAlert}>
                Dismiss
              </button>
            </motion.div>
          </section>
        </div>
      </motion.div>
    </AnimatePresence>
  );
}
