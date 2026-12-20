/*
 * What one project row in the sidebar shows and links to. Pure, so the row
 * component only renders it.
 */

export interface HistoryRowEntry {
  id: string;
  urlId: string;
  description: string;
  timestamp?: string;
  useRecordId?: boolean;
  ownerName?: string;
}

/** Rows saved before they had a url id are opened by their record id. */
export function chatHref(entry: Pick<HistoryRowEntry, 'urlId' | 'useRecordId'>): string {
  return `/chat/${entry.urlId}${entry.useRecordId ? '?by=record' : ''}`;
}

export function isOpenChat(
  entry: Pick<HistoryRowEntry, 'id' | 'urlId' | 'useRecordId'>,
  route: { activeChatId?: string; urlId?: string; byRecord: boolean },
): boolean {
  if (route.activeChatId === entry.id) {
    return true;
  }

  return route.urlId === entry.urlId && route.byRecord === Boolean(entry.useRecordId);
}

const TILE_PALETTE = ['#C8471F', '#2563EB', '#DB2777', '#EA580C', '#16A34A', '#0891B2', '#4F46E5', '#CA8A04'];

/** A stable colour per project, so a row keeps its tile across sessions. */
export function tileColor(id: string): string {
  let hash = 0;

  for (let index = 0; index < id.length; index++) {
    hash = (Math.imul(hash, 31) + id.charCodeAt(index)) | 0;
  }

  return TILE_PALETTE[Math.abs(hash) % TILE_PALETTE.length];
}

export function tileLetter(title: string): string {
  return (title.trim().charAt(0) || '?').toUpperCase();
}

const MINUTE = 60_000;

export function relativeTime(timestamp: string | undefined, now: number = Date.now()): string {
  const at = timestamp ? new Date(timestamp).getTime() : Number.NaN;

  if (Number.isNaN(at)) {
    return '';
  }

  const minutes = Math.round((now - at) / MINUTE);

  if (minutes < 1) {
    return 'just now';
  }

  if (minutes < 60) {
    return `${minutes} min ago`;
  }

  const hours = Math.round(minutes / 60);

  if (hours < 24) {
    return `${hours} h ago`;
  }

  const days = Math.round(hours / 24);

  return days < 7 ? `${days} d ago` : new Date(at).toLocaleDateString();
}

export function rowSubtitle(entry: Pick<HistoryRowEntry, 'ownerName' | 'timestamp'>, now?: number): string {
  return [entry.ownerName, relativeTime(entry.timestamp, now)].filter(Boolean).join(' · ');
}

export function rowTooltip(title: string, ownerName?: string): string {
  return ownerName ? `${title} · by ${ownerName}` : title;
}

/** A plain left click that the link would handle itself (not a new-tab or modified click). */
export function isPlainClick(event: {
  button: number;
  defaultPrevented: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}): boolean {
  return (
    event.button === 0 &&
    !event.defaultPrevented &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  );
}
