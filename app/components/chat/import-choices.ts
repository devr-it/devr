/*
 * Decisions behind the "Import ZIP" and "Import Folder" buttons, kept free
 * of React and the file pickers so they can be tested on their own.
 */
import { MAX_FILES, shouldIncludeFile } from '~/utils/fileUtils';

/** localStorage key read by a new chat on mount: the prompt it sends by itself after a ZIP import. */
export const ZIP_AUTORUN_KEY = 'devr_zip_autorun';

const EXPO_REVIEW_PROMPT =
  'This is an Expo/React Native project. Review the code structure and give me a summary of what the app does and how it is organized. Do not run any install or dev server commands - I will run this locally with Expo CLI.';

const START_PROMPT = 'Install the dependencies and start the development server.';

/**
 * What the new chat should ask first after a ZIP import: a review for Expo
 * apps (the in-browser runtime cannot run native code), a start for any
 * other Node project, nothing otherwise.
 */
export function zipFollowUpPrompt(zip: { hasExpoConfig: boolean; hasPackageJson: boolean }): string | undefined {
  if (zip.hasExpoConfig) {
    return EXPO_REVIEW_PROMPT;
  }

  return zip.hasPackageJson ? START_PROMPT : undefined;
}

/** The chat title for an archive: its file name without the .zip extension. */
export function zipChatTitle(fileName: string): string {
  return fileName.replace(/\.zip$/i, '');
}

/** "Skipping 1 binary file" / "Skipping 3 binary files". */
export function skippedBinaryMessage(count: number): string {
  return `Skipping ${count} binary file${count === 1 ? '' : 's'}`;
}

/** A picked file's path inside the chosen folder (the folder's own name removed). */
export function pathInFolder(file: Pick<File, 'webkitRelativePath'>): string {
  return file.webkitRelativePath.split('/').slice(1).join('/');
}

export type FolderPick<T> =
  { kind: 'empty' } | { kind: 'too-many'; count: number } | { kind: 'ok'; folderName: string; files: T[] };

/**
 * The files of a picked folder worth importing. Generated and dependency
 * folders are dropped first, so a project is not refused for its
 * node_modules; what is left must fit under the file limit.
 */
export function pickFolderFiles<T extends Pick<File, 'webkitRelativePath'>>(
  picked: readonly T[],
  maxFiles = MAX_FILES,
): FolderPick<T> {
  const files = picked.filter((file) => {
    const path = pathInFolder(file);
    return path !== '' && shouldIncludeFile(path);
  });

  if (files.length === 0) {
    return { kind: 'empty' };
  }

  if (files.length > maxFiles) {
    return { kind: 'too-many', count: files.length };
  }

  return { kind: 'ok', folderName: files[0].webkitRelativePath.split('/')[0] || 'Unknown Folder', files };
}

/** The toast for a folder over the file limit. */
export function tooManyFilesMessage(count: number, maxFiles = MAX_FILES): string {
  return `This folder contains ${count.toLocaleString()} files. This product is not yet optimized for very large projects. Please select a folder with fewer than ${maxFiles.toLocaleString()} files.`;
}
