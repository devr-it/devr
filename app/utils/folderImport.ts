/*
 * Turns a folder the person picked into the opening messages of a new chat:
 * their request, an assistant reply that writes every file, and (when the
 * project can be run) a second exchange that installs and starts it.
 */
import type { UIMessage } from 'ai';
import { generateId } from './fileUtils';
import { createCommandsMessage, detectProjectCommands, escapeDevrTags } from './projectCommands';
import { createMessage } from '~/lib/persistence/messageMigration';
import { filePathAttribute } from '~/utils/zip-entries';

interface TextFile {
  path: string;
  content: string;
}

/** Path inside the picked folder: the browser prefixes it with the folder's own name. */
function pathInsideFolder(file: File): string {
  const [, ...rest] = file.webkitRelativePath.split('/');
  return rest.join('/');
}

function readAsText(file: File): Promise<TextFile> {
  return new Promise((done, fail) => {
    const fileReader = new FileReader();
    fileReader.addEventListener('load', () =>
      done({ path: pathInsideFolder(file), content: String(fileReader.result) }),
    );
    fileReader.addEventListener('error', () => fail(fileReader.error));
    fileReader.readAsText(file);
  });
}

function turn(role: 'user' | 'assistant', text: string): UIMessage {
  return createMessage({ role, id: generateId(), text }) as UIMessage;
}

function skippedNote(binaryPaths: string[]): string {
  if (binaryPaths.length === 0) {
    return '';
  }

  const list = binaryPaths.map((path) => `- ${path}`).join('\n');

  return `\n\nSkipped ${binaryPaths.length} binary files:\n${list}`;
}

function fileActions(files: TextFile[]): string {
  return files
    .map(
      (file) =>
        `<devrAction type="file" ${filePathAttribute(file.path)}>\n${escapeDevrTags(file.content)}\n</devrAction>`,
    )
    .join('\n\n');
}

export async function createChatFromFolder(
  files: File[],
  binaryFiles: string[],
  folderName: string,
): Promise<UIMessage[]> {
  const textFiles = await Promise.all(files.map(readAsText));
  return createChatFromFileContents(textFiles, binaryFiles, folderName);
}

/**
 * The same chat as createChatFromFolder, from files already read as text
 * (the desktop app reads folders itself).
 */
export async function createChatFromFileContents(
  fileArtifacts: TextFile[],
  binaryFiles: string[],
  folderName: string,
): Promise<UIMessage[]> {
  const reply = [
    `I've imported the contents of the "${folderName}" folder.${skippedNote(binaryFiles)}`,
    '',
    '<devrArtifact id="imported-files" title="Imported Files" type="bundled" >',
    fileActions(fileArtifacts),
    '</devrArtifact>',
  ].join('\n');

  const chat = [turn('user', `Import the "${folderName}" folder`), turn('assistant', reply)];

  const runMessage = createCommandsMessage(await detectProjectCommands(fileArtifacts));

  if (runMessage) {
    chat.push(turn('user', 'Setup the codebase and Start the application'), runMessage);
  }

  return chat;
}
