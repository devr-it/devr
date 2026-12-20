import type { PreviewInfo } from '~/lib/stores/preview/previews';

export interface PortChoice {
  port: number;

  /** Position of this preview in the list the menu was given (what the parent selects by). */
  position: number;
}

/** The previews as menu rows, lowest port first, each remembering where it came from. */
export function portChoices(previews: readonly PreviewInfo[]): PortChoice[] {
  const rows = previews.map(({ port }, position) => ({ port, position }));
  return rows.sort((left, right) => left.port - right.port);
}

/** The port of the selected preview, or undefined while the selection points nowhere. */
export function selectedPort(previews: readonly PreviewInfo[], selected: number): number | undefined {
  return Number.isInteger(selected) && selected >= 0 ? previews[selected]?.port : undefined;
}
