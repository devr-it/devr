/*
 * Turns a ZIP archive into the two chat messages of an imported project: the
 * person's request and an assistant message whose Devr artifact writes every
 * readable file. Importing through messages, rather than writing straight
 * into the project runtime, lets the project survive the navigation that
 * opens the new chat.
 */
import type { UIMessage as ChatMessage } from 'ai';
import JSZip from 'jszip';
import { generateId as newId, shouldIncludeFile as importable } from './fileUtils';
import { escapeDevrTags } from './projectCommands';
import {
  filePathAttribute,
  isArchiveClutter,
  isExpoProject,
  looksBinary,
  sharedRootFolder,
  skippedBinaryNote,
  withoutRunnableScripts,
} from './zip-entries';
import { createMessage as buildMessage } from '~/lib/common/messages/conversation';

/** The chat messages for an imported archive, plus counts and project traits for the import toast. */
export type ZipImportResult = { messages: ChatMessage[] } & Record<
  'skippedBinary' | 'skippedIgnored' | 'totalFiles',
  number
> &
  Record<'hasPackageJson' | 'hasExpoConfig', boolean>;

interface TextFile {
  path: string;
  content: string;
}

const EMPTY_ARCHIVE = 'The ZIP file contains no files.';

function fileAction(file: TextFile): string {
  return `<devrAction type="file" ${filePathAttribute(file.path)}>\n${escapeDevrTags(file.content)}\n</devrAction>`;
}

/*
 * createMessage fills both the legacy `content` string and `parts`, so every
 * reader of stored chats understands these messages.
 */
function importMessages(projectName: string, files: TextFile[], binaryPaths: string[]): ChatMessage[] {
  const say = (role: 'user' | 'assistant', text: string) => buildMessage({ role, id: newId(), text }) as ChatMessage;
  const request = say('user', `Import the "${projectName}" project from ZIP`);

  const artifact = [
    '<devrArtifact id="imported-files" title="Imported Files" type="bundled">',
    files.map(fileAction).join('\n\n'),
    '</devrArtifact>',
  ].join('\n');

  const summary = `I've imported the contents of the "${projectName}" ZIP archive.${skippedBinaryNote(binaryPaths)}`;

  return [request, say('assistant', `${summary}\n\n${artifact}`)];
}

export async function createChatFromZip(zipFile: File): Promise<ZipImportResult> {
  const archive = await new JSZip().loadAsync(zipFile);
  const entries = Object.values(archive.files).filter((entry) => !entry.dir);

  if (entries.length === 0) {
    throw new Error(EMPTY_ARCHIVE);
  }

  const kept = entries.filter((entry) => !isArchiveClutter(entry.name));
  const root = sharedRootFolder(kept.map((entry) => entry.name));
  const decoder = new TextDecoder('utf-8');

  const files: TextFile[] = [];
  const binaryPaths: string[] = [];

  let skippedIgnored = entries.length - kept.length;

  for (const entry of kept) {
    const path = entry.name.slice(root.length);

    if (!importable(path)) {
      skippedIgnored++;
      continue;
    }

    const raw = await entry.async('uint8array');

    if (looksBinary(raw)) {
      binaryPaths.push(path);
    } else {
      files.push({ path, content: decoder.decode(raw) });
    }
  }

  if (files.length === 0) {
    throw new Error('No readable text files in this ZIP: everything in it was binary or ignored.');
  }

  const hasPackageJson = files.some((file) => file.path === 'package.json' || file.path.endsWith('/package.json'));
  const hasExpoConfig = isExpoProject(files);

  // An Expo app runs on a phone, not here: leave it nothing to start.
  const importedFiles = hasExpoConfig
    ? files.map((file) =>
        file.path === 'package.json' ? { ...file, content: withoutRunnableScripts(file.content) } : file,
      )
    : files;

  return {
    messages: importMessages(zipFile.name.replace(/\.zip$/i, ''), importedFiles, binaryPaths),
    skippedBinary: binaryPaths.length,
    skippedIgnored,
    totalFiles: files.length + binaryPaths.length + skippedIgnored,
    hasPackageJson,
    hasExpoConfig,
  };
}
