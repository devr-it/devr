import type { ProgressAnnotation } from '~/types/context';

/**
 * One entry per progress label, in `order`: the latest report for each label,
 * except that a step once complete stays complete.
 */
export function progressSteps(reports: readonly ProgressAnnotation[] | undefined): ProgressAnnotation[] {
  const byLabel = new Map<string, ProgressAnnotation>();

  for (const report of reports ?? []) {
    if (byLabel.get(report.label)?.status !== 'complete') {
      byLabel.set(report.label, report);
    }
  }

  return [...byLabel.values()].sort((a, b) => a.order - b.order);
}
