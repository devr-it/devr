/*
 * Dragging the edges of the resizable preview screen. The screen is centred
 * in its track, so moving one edge by N pixels changes the width by 2N: that
 * keeps the edge under the pointer. Pure, so the arithmetic is tested alone.
 */

export type ResizeEdge = 'left' | 'right';

/** Marks the element whose width the handles control (the preview screen). */
export const PREVIEW_SCREEN_ATTRIBUTE = 'data-preview-screen';
export const PREVIEW_SCREEN_SELECTOR = `[${PREVIEW_SCREEN_ATTRIBUTE}]`;

export const DEFAULT_WIDTH_PERCENT = 37.5;
export const MIN_WIDTH_PERCENT = 10;
export const MAX_WIDTH_PERCENT = 90;

export function clampWidthPercent(percent: number): number {
  if (!Number.isFinite(percent)) {
    return DEFAULT_WIDTH_PERCENT;
  }

  return Math.min(MAX_WIDTH_PERCENT, Math.max(MIN_WIDTH_PERCENT, percent));
}

export interface DragInput {
  edge: ResizeEdge;
  startPercent: number;
  startX: number;
  x: number;

  /** Width in pixels the percentage is relative to. */
  trackWidth: number;
}

export function dragWidthPercent({ edge, startPercent, startX, x, trackWidth }: DragInput): number {
  if (!(trackWidth > 0)) {
    return clampWidthPercent(startPercent);
  }

  const outward = edge === 'right' ? x - startX : startX - x;

  return clampWidthPercent(startPercent + ((2 * outward) / trackWidth) * 100);
}

export function widthInPixels(trackWidth: number, percent: number): number {
  return trackWidth > 0 ? Math.round((trackWidth * percent) / 100) : 0;
}

/** The first positive width, for when a layout has not been measured yet. */
export function firstMeasured(...widths: Array<number | undefined>): number {
  return widths.find((width): width is number => typeof width === 'number' && width > 0) ?? 0;
}
