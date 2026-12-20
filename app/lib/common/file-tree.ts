/** `lockedByFolder` is set when the lock is inherited: the locked folder it comes from. */
type LockInfo = Partial<{ isLocked: boolean; lockedByFolder: string }>;

export interface File extends LockInfo {
  type: 'file';
  content: string;

  /** Binary files keep `content` empty (or base64, when Devr wrote them). */
  isBinary: boolean;
}

export interface Folder extends LockInfo {
  type: 'folder';
}

export type FileMap = Record<string, File | Folder | undefined>;
