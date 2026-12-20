import { atom } from 'nanostores';
import type { QaOutcome } from '~/lib/team/qa-report';
import type { QaReport } from '~/lib/team/qa-runner';

/*
 * The automatic app check after a build (see app/components/chat/useQaStage.ts):
 * what the chat's QA card shows, and whether a run is in progress (auto-fix
 * of preview errors waits while it is).
 */

export type QaView =
  | { status: 'idle' }
  | { status: 'planning' }
  | { status: 'running'; done: number; total: number; title: string; recheck: boolean }
  | { status: 'fixing'; report: QaReport; round: number; max: number }
  | { status: 'done'; report: QaReport; outcome: QaOutcome; summary: string }
  | { status: 'unavailable'; reason: string };

export const qaView = atom<QaView>({ status: 'idle' });

export const qaActive = atom(false);

/*
 * The check is pausing the dev server to copy or put back the app's data
 * (app/lib/team/qa-data.ts): the preview's boot watchdog must not restart it
 * in the middle.
 */
export const qaDataBusy = atom(false);
