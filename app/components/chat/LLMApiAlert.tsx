import { motion, type MotionProps } from 'framer-motion';
import { llmAlertIcon, llmAlertMessage } from './llm-alert-copy';
import { type LlmErrorAlertType } from '~/types/actions';
import { classNames as cx } from '~/utils/classNames';

interface LlmErrorAlertProps {
  alert: LlmErrorAlertType;
  clearAlert(): void;
}

/* Entrance timings: the card slides down, then the icon, heading, copy and buttons follow. */
const card: MotionProps = {
  initial: { opacity: 0, y: -20 },
  animate: { opacity: 1, y: 0 },
  transition: { duration: 0.3 },
};

const popIcon: MotionProps = { initial: { scale: 0 }, animate: { scale: 1 }, transition: { delay: 0.2 } };

const buttonsRise: MotionProps = {
  initial: { opacity: 0, y: 10 },
  animate: { opacity: 1, y: 0 },
  transition: { delay: 0.3 },
};

const appear = (delay: number): MotionProps => ({
  initial: { opacity: 0 },
  animate: { opacity: 1 },
  transition: { delay },
});

const ACTION_LINK = cx(
  'inline-flex mr-2 px-2 py-1.5 rounded-md text-sm font-medium text-onaccent bg-accent-500 hover:bg-accent-600',
  'focus:outline-none focus:ring-2 focus:ring-accent-500 focus:ring-offset-2',
);

const DISMISS_BUTTON = cx(
  'px-2 py-1.5 rounded-md text-sm font-medium',
  'text-devr-elements-button-secondary-text bg-devr-elements-button-secondary-background hover:bg-devr-elements-button-secondary-backgroundHover',
  'focus:outline-none focus:ring-2 focus:ring-devr-elements-button-secondary-background focus:ring-offset-2',
);

/* Server notices and setup problems are written for people, so they read as text rather than raw error output. */
const isPlainSpoken = (kind: LlmErrorAlertType['errorType']) => kind === 'notice' || kind === 'setup';

function AlertBody({ alert }: { alert: LlmErrorAlertType }) {
  const { description, errorType, provider, summary } = alert;

  let extra = null;

  if (description && isPlainSpoken(errorType)) {
    extra = <p className="mt-2 text-devr-elements-textPrimary">{description}</p>;
  } else if (description) {
    extra = (
      <div className="my-4 p-2 rounded text-xs text-devr-elements-textSecondary bg-devr-elements-background-depth-3">
        {`Error Details: ${description}`}
      </div>
    );
  }

  return (
    <motion.div {...appear(0.2)} className="mt-2 text-sm text-devr-elements-textSecondary">
      <p>{llmAlertMessage(errorType, provider, summary)}</p>
      {extra}
    </motion.div>
  );
}

/** Shown above the composer when the model provider refused or failed a request. */
export default function LlmErrorAlert(props: LlmErrorAlertProps) {
  const { alert, clearAlert } = props;

  return (
    <motion.div
      {...card}
      role="alert"
      className="mb-2 p-4 rounded-lg bg-devr-elements-background-depth-2 border border-devr-elements-borderColor"
    >
      <div className="items-start flex">
        <motion.div {...popIcon} className="flex-shrink-0">
          <div
            className={cx(llmAlertIcon(alert.errorType, alert.icon), 'text-xl text-devr-elements-button-danger-text')}
          />
        </motion.div>

        <div className="flex-1 ml-3">
          <motion.h3 {...appear(0.1)} className="text-sm font-medium text-devr-elements-textPrimary">
            {alert.title}
          </motion.h3>

          <AlertBody alert={alert} />

          <motion.div {...buttonsRise} className="mt-4">
            {alert.action ? (
              <a href={alert.action.href} className={ACTION_LINK}>
                {alert.action.label}
              </a>
            ) : null}
            <button type="button" className={DISMISS_BUTTON} onClick={() => clearAlert()}>
              Dismiss
            </button>
          </motion.div>
        </div>
      </div>
    </motion.div>
  );
}
