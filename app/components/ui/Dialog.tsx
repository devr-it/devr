/*
 * Devr's modal shell. A caller owns the open flag via <DialogRoot open onOpenChange>,
 * and places one <Dialog> inside: that brings the portal, the dimmed backdrop, the
 * fade/zoom transition and an optional close button. <ConfirmationDialog> is the one
 * ready-made dialog; ConfirmHost drives it for promise-style confirmations.
 */
import * as Radix from '@radix-ui/react-dialog';
import { motion, type Transition, type Variants } from 'framer-motion';
import { memo, useEffect, useState, type PropsWithChildren } from 'react';
import { Button } from './Button';
import { IconButton } from './IconButton';
import { phraseMatches } from './dialog-logic';
import { classNames as cx } from '~/utils/classNames';
import { cubicEasingFn as easeCurve } from '~/utils/easings';

export const DialogRoot = Radix.Root;

/* The panel is centred by translate, so both keyframes carry the -50% offsets. */
const FADE: Transition = { duration: 0.15, ease: easeCurve };

const SHADE_MOTION: Variants = {
  hidden: { opacity: 0, transition: FADE },
  shown: { opacity: 1, transition: FADE },
};

const PANEL_MOTION: Variants = {
  hidden: { opacity: 0, scale: 0.96, x: '-50%', y: '-40%', transition: FADE },
  shown: { opacity: 1, scale: 1, x: '-50%', y: '-50%', transition: FADE },
};

const ENTER_EXIT = { initial: 'hidden', animate: 'shown', exit: 'hidden' } as const;

const SHADE_CLASS = 'fixed inset-0 z-[9999] bg-black/70 backdrop-blur-sm dark:bg-black/80';

const PANEL_CLASS =
  'fixed left-1/2 top-1/2 z-[9999] w-[520px] -translate-x-1/2 -translate-y-1/2 rounded-lg border ' +
  'border-devr-elements-borderColor bg-white shadow-xl focus:outline-none dark:bg-gray-950';

/* ------------------------------------------------------------------ headings */

export const DialogTitle = memo((props: Radix.DialogTitleProps) => {
  const { className, ...rest } = props;
  const look = 'flex items-center gap-2 text-lg font-medium text-devr-elements-textPrimary';

  return <Radix.Title {...rest} className={cx(look, className)} />;
});

export const DialogDescription = memo((props: Radix.DialogDescriptionProps) => {
  const { className, ...rest } = props;

  return <Radix.Description {...rest} className={cx('mt-1 text-sm text-devr-elements-textSecondary', className)} />;
});

/* --------------------------------------------------------------------- shell */

/* Everything is optional except the content itself. */
type DialogProps = Readonly<
  PropsWithChildren<
    Partial<{
      /** Extra panel classes: callers adjust width, padding and background here. */
      className: string;

      /** Extra classes for the dimmed layer behind the panel. */
      backdropClassName: string;

      /** The × in the top-right corner; on unless set to false. */
      showCloseButton: boolean;

      /** Runs when the × is pressed, in addition to the root's onOpenChange(false). */
      onClose(): void;

      /** Runs when the dimmed layer is clicked. */
      onBackdrop(): void;
    }>
  >
>;

export const Dialog = memo((props: DialogProps) => {
  const withCloseButton = props.showCloseButton !== false;

  return (
    <Radix.Portal>
      <Radix.Overlay asChild>
        <motion.div
          {...ENTER_EXIT}
          variants={SHADE_MOTION}
          className={cx(SHADE_CLASS, props.backdropClassName)}
          onClick={props.onBackdrop}
        />
      </Radix.Overlay>
      <Radix.Content asChild>
        <motion.div {...ENTER_EXIT} variants={PANEL_MOTION} className={cx(PANEL_CLASS, props.className)}>
          <div className="flex flex-col">
            {props.children}
            {withCloseButton && (
              <Radix.Close asChild onClick={props.onClose}>
                <IconButton
                  icon="i-ph:x"
                  title="Close"
                  className="absolute right-3 top-3 text-devr-elements-textTertiary hover:text-devr-elements-textSecondary"
                />
              </Radix.Close>
            )}
          </div>
        </motion.div>
      </Radix.Content>
    </Radix.Portal>
  );
});

/* -------------------------------------------------------------- confirmation */

type ButtonLook = 'default' | 'destructive' | 'outline' | 'secondary' | 'ghost' | 'link';

/** Copy shown in the panel: a heading and body text whose line breaks are kept. */
type ConfirmCopy = Record<'title' | 'description', string>;

/** Optional button captions; they default to Confirm and Cancel. */
type ConfirmCaptions = Partial<Record<'confirmLabel' | 'cancelLabel', string>>;

export type ConfirmationDialogProps = Readonly<
  ConfirmCopy &
    ConfirmCaptions & {
      isOpen: boolean;

      /** Pressing confirm (or Enter in the phrase box once it matches). */
      onConfirm(): void;

      /** Cancel, Escape or a click outside the panel. */
      onClose(): void;
      variant?: ButtonLook;

      /** Spinner on the confirm button; both buttons are disabled meanwhile. */
      isLoading?: boolean;

      /** For irreversible actions: confirm stays disabled until exactly this text is typed. */
      typeToConfirm?: string;
    }
>;

const CONFIRM_LOOK = {
  danger: 'bg-red-500 text-white hover:bg-red-600',
  normal:
    'bg-devr-elements-item-backgroundAccent text-devr-elements-item-contentAccent hover:bg-devr-elements-button-primary-backgroundHover',
};

const PHRASE_INPUT_CLASS =
  'mt-1.5 block h-9 w-full rounded-md border border-devr-elements-borderColor bg-transparent px-3 text-sm ' +
  'text-devr-elements-textPrimary focus:outline-none focus:ring-2 focus:ring-red-500/40';

/** Prefer `confirmAction()` from ConfirmHost over mounting this yourself. */
export function ConfirmationDialog(props: ConfirmationDialogProps) {
  const { isOpen, typeToConfirm: phrase, isLoading: busy = false } = props;
  const look = props.variant ?? 'default';
  const [typed, setTyped] = useState('');
  const canConfirm = !busy && phraseMatches(typed, phrase);

  // every opening, and every new phrase, starts with an empty box
  useEffect(() => setTyped(''), [isOpen, phrase]);

  return (
    <Radix.Root open={isOpen} onOpenChange={props.onClose}>
      <Dialog showCloseButton={false}>
        <div className="relative z-10 bg-white p-6 dark:bg-gray-950">
          <DialogTitle>{props.title}</DialogTitle>
          <DialogDescription className="mb-4 whitespace-pre-line">{props.description}</DialogDescription>

          {phrase && (
            <label className="mb-4 block text-sm text-devr-elements-textSecondary">
              Type <span className="font-semibold text-devr-elements-textPrimary">{phrase}</span> to confirm
              <input
                autoFocus
                aria-label={`Type ${phrase} to confirm`}
                className={PHRASE_INPUT_CLASS}
                value={typed}
                onChange={(event) => setTyped(event.target.value)}
                onKeyDown={({ key }) => key === 'Enter' && canConfirm && props.onConfirm()}
              />
            </label>
          )}

          <footer className="flex justify-end gap-2">
            <Button variant="outline" disabled={busy} onClick={props.onClose}>
              {props.cancelLabel ?? 'Cancel'}
            </Button>
            <Button
              variant={look}
              disabled={!canConfirm}
              className={look === 'destructive' ? CONFIRM_LOOK.danger : CONFIRM_LOOK.normal}
              onClick={props.onConfirm}
            >
              {busy && <span aria-hidden="true" className="i-ph-spinner-gap-bold mr-2 h-4 w-4 animate-spin" />}
              {props.confirmLabel ?? 'Confirm'}
            </Button>
          </footer>
        </div>
      </Dialog>
    </Radix.Root>
  );
}
