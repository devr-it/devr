/** Where the screen and the stored copy of a chat stand when the stored copy is read again. */
export type Reread = {
  sameChat: boolean;

  /** The first load has been shown. */
  loaded: boolean;
  onScreen: number;
  stored: number;
};

/**
 * Whether to keep the messages on screen instead of the stored ones: the open
 * chat was only read again, and neither side is empty. The screen may be ahead
 * of storage, never the other way round.
 */
export const keepsScreen = ({ sameChat, loaded, onScreen, stored }: Reread): boolean =>
  sameChat && loaded && Math.min(onScreen, stored) > 0;
