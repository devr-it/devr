import type { UIMessageStreamWriter } from 'ai';
import type { ProgressAnnotation } from '~/types/context';

type Label = ProgressAnnotation['label'];
type Status = ProgressAnnotation['status'];

export type ReportProgress = (label: Label, status: Status, message: string) => void;

/**
 * Returns a callback that emits progress parts (routing, summary, file pick,
 * response) with an increasing order number so the client can sort them.
 */
export function progressReporter(writer: Pick<UIMessageStreamWriter, 'write'>): ReportProgress {
  let sequence = 0;

  return function report(label, status, message) {
    sequence++;

    const annotation: ProgressAnnotation = { type: 'progress', label, status, order: sequence, message };
    writer.write({ type: 'data-progress', data: annotation });
  };
}
