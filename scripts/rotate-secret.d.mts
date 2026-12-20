export interface SealedRow {
  table: string;
  column?: string;
  keyValues: Record<string, unknown>;
  sealed: string;
  context: string;
}

export const SEALED_TABLES: {
  table: string;
  column: string;
  key: string[];
  context: (row: Record<string, unknown>) => string;
}[];

export function planRotation(
  rows: SealedRow[],
  keys: { oldKey: string; newKey: string },
): Promise<{ updates: (SealedRow & { next: string })[]; current: SealedRow[]; unreadable: SealedRow[] }>;
