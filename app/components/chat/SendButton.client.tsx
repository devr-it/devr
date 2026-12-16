import { motion, AnimatePresence, cubicBezier } from 'framer-motion';
import { type MouseEvent as ReactMouseEvent } from 'react';

type SendButtonProps = {
  show: boolean;
  isStreaming?: boolean;
  disabled?: boolean;
  onClick?: (event: ReactMouseEvent<HTMLButtonElement, MouseEvent>) => void;

  /* Part of the shared composer props; the button itself does not take pictures. */
  onImagesSelected?: (images: File[]) => void;
};

const standardEase = cubicBezier(0.4, 0, 0.2, 1);
const lowered = { opacity: 0, y: 10 };
const raised = { opacity: 1, y: 0 };

const LOOK =
  'absolute top-[18px] right-[22px] w-[34px] h-[34px] p-1 flex items-center justify-center rounded-md text-onaccent bg-accent-500 hover:brightness-94 transition-theme disabled:cursor-not-allowed disabled:opacity-50';

/** The round button in the composer: sends the message, or stops the reply while one streams. */
export const SendButton = ({ show, isStreaming = false, disabled, onClick }: SendButtonProps) => {
  const label = isStreaming ? 'Stop generation' : 'Send message';

  const press = (event: ReactMouseEvent<HTMLButtonElement, MouseEvent>) => {
    event.preventDefault();

    if (disabled) {
      return;
    }

    onClick?.(event);
  };

  return (
    <AnimatePresence>
      {show && (
        <motion.button
          initial={lowered}
          animate={raised}
          exit={lowered}
          transition={{ duration: 0.17, ease: standardEase }}
          className={LOOK}
          disabled={disabled}
          title={label}
          aria-label={label}
          onClick={press}
        >
          <div className="text-lg">
            <div className={isStreaming ? 'i-ph:stop-circle-bold' : 'i-ph:arrow-right'} />
          </div>
        </motion.button>
      )}
    </AnimatePresence>
  );
};
