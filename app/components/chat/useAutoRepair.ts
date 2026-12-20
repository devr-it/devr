import { useEffect, useMemo, useRef } from 'react';
import { autoFixStatus, type ChatMode } from './chat-request';
import { workbenchStore } from '~/lib/stores/workspace/workbench';
import {
  autoFixMessage,
  EMPTY_AUTO_FIX,
  MAX_AUTO_FIXES,
  recordAutoFix,
  SETTLE_MS,
  shouldAutoFix,
  type AutoFixState,
} from '~/lib/team/auto-fix';
import type { ActionAlert } from '~/types/actions';

/**
 * The automatic-fix budget of the current request. Each fix Devr asks for on
 * its own spends one attempt; a message the person sends starts a fresh
 * budget. Once it runs out, Devr pauses and leaves the error to the person.
 */
export function useRepairBudget() {
  const spent = useRef<AutoFixState>(EMPTY_AUTO_FIX);
  const automaticNext = useRef(false);
  const attemptForServer = useRef<number | undefined>(undefined);

  return useMemo(
    () => ({
      state: () => spent.current,

      /** Spends an attempt on `alert`; the next send counts as automatic. */
      spend(alert: ActionAlert, tellServer: boolean) {
        spent.current = recordAutoFix(spent.current, alert);
        automaticNext.current = true;

        if (tellServer) {
          // Lets routing on the server know this request is an automatic fix.
          attemptForServer.current = spent.current.attempts;
        }

        workbenchStore.clearAlert();

        return spent.current;
      },

      /** True once if the send in progress was started by Devr, not the person. */
      takeAutomatic() {
        const automatic = automaticNext.current;
        automaticNext.current = false;

        return automatic;
      },

      /** The attempt number for the request being sent, read once. */
      takeServerAttempt() {
        const attempt = attemptForServer.current;
        attemptForServer.current = undefined;

        return attempt;
      },

      renew() {
        attemptForServer.current = undefined;
        spent.current = EMPTY_AUTO_FIX;
      },
    }),
    [],
  );
}

export type RepairBudget = ReturnType<typeof useRepairBudget>;

/**
 * In Auto-accept mode, an error still showing a short while after a build
 * finished is sent off for fixing. While the app check runs its own report
 * decides, and view-only collaborators never trigger it. Returns the status
 * line shown on the error card.
 */
export function useAutoRepair(options: {
  budget: RepairBudget;
  alert: ActionAlert | undefined;
  chatMode: ChatMode;
  busy: boolean;
  checking: boolean;
  viewOnly: () => boolean;
  send: (text: string) => void;
}) {
  const { budget, alert, chatMode, busy, checking } = options;
  const latest = useRef(options);
  latest.current = options;

  useEffect(() => {
    if (latest.current.viewOnly() || checking) {
      return undefined;
    }

    if (!alert || !shouldAutoFix({ alert, chatMode, busy, state: budget.state() })) {
      return undefined;
    }

    const wait = setTimeout(() => {
      // Only if the very same error is still up.
      if (workbenchStore.alert.get() === alert) {
        const state = budget.spend(alert, true);
        latest.current.send(autoFixMessage(alert, state.attempts, state));
      }
    }, SETTLE_MS);

    return () => clearTimeout(wait);
  }, [alert, chatMode, busy, checking]);

  return autoFixStatus({
    hasAlert: Boolean(alert),
    chatMode,
    attempts: budget.state().attempts,
    maxAttempts: MAX_AUTO_FIXES,
    willAutoFix: shouldAutoFix({ alert, chatMode, busy: false, state: budget.state() }),
  });
}
