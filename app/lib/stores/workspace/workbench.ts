/*
 * The workbench store: the open project's files, editor, previews and terminals,
 * plus the artifacts and actions the model streams in.
 *
 * Ordering: every change the chat makes to the project (model actions, tool
 * mutations, resets) goes through one ActionQueue. A reset bumps the queue's
 * epoch, so anything still in flight for the previous project is dropped
 * instead of landing in the next one.
 *
 * Saving: the editor holds its own copy of each file. A file is "unsaved" while
 * that copy differs from the files store; saving writes it to the runtime (the
 * in-browser runtime or a Devr Sandbox, both behind the same fs API).
 *
 * Locks: a locked file is never written, neither by the person nor by the model.
 */
import * as nano from 'nanostores';
import { ActionQueue as ProjectQueue } from './action-queue';
import { archiveBaseName, collectExportFiles } from './project-export';
import { firstFilePath, resolveProjectPath, toggleMember } from './project-paths';
import { createWorkspaceServices, type WorkspaceServices } from './workspace-services';
import type * as Editor from '~/components/editor/codemirror/CodeMirrorEditor';
import type { FileMap as FileEntries } from '~/lib/common/file-tree';
import type * as Parser from '~/lib/runtime/transcript/markup-decoder';
import { description as projectTitle } from '~/lib/stores/conversation/active-chat';
import type { ActionAlert, DevrAction } from '~/types/actions';
import type { ITerminal as TerminalSink } from '~/types/terminal';
import { createScopedLogger } from '~/utils/logger';

type Runner = ReturnType<WorkspaceServices['createRunner']>;

const log = createScopedLogger('workbench');

/** One artifact the model streamed in, with the runner that carries out its actions. */
export type ArtifactState = {
  id: string;
  title: string;
  type?: string;
  closed: boolean;

  /** Runs this artifact's actions in order and keeps their status. */
  runner: Runner;
};

export type ArtifactUpdateState = Pick<ArtifactState, 'closed' | 'title'>;

export type WorkbenchViewType = 'code' | 'diff' | 'preview' | 'data' | 'settings';

type ActionData = Parser.ActionCallbackData;

/** An embedded workspace owns its state. Only the browser singleton opts into HMR persistence. */
function createWorkspaceState() {
  return {
    artifacts: nano.map<Record<string, ArtifactState>>({}),
    showWorkbench: nano.atom(true),
    projectGeneration: nano.atom(0),
    currentView: nano.atom<WorkbenchViewType>('code'),
    userSelectedView: nano.atom<WorkbenchViewType | undefined>(undefined),
    unsavedFiles: nano.atom(new Set<string>()),
    actionAlert: nano.atom<ActionAlert | undefined>(undefined),
  };
}

export class WorkbenchStore {
  readonly #services: WorkspaceServices;
  readonly artifacts;
  readonly showWorkbench;
  readonly projectGeneration;
  readonly currentView;
  readonly userSelectedView;
  readonly unsavedFiles;
  readonly actionAlert;
  artifactIdList: string[];

  constructor(services: WorkspaceServices = createWorkspaceServices(), state = createWorkspaceState()) {
    this.#services = services;
    this.artifacts = state.artifacts;
    this.showWorkbench = state.showWorkbench;
    this.projectGeneration = state.projectGeneration;
    this.currentView = state.currentView;
    this.userSelectedView = state.userSelectedView;
    this.unsavedFiles = state.unsavedFiles;
    this.actionAlert = state.actionAlert;
    this.artifactIdList = Object.keys(state.artifacts.get());
  }

  #queue = new ProjectQueue((message, error) => log.error(message, error));

  /** Ids of messages loaded from history; their actions already ran, so they raise no alerts. */
  #fromHistory = new Set<string>();

  /** File actions without a path that have been logged once (streaming repeats them). */
  #warnedNoPath = new WeakSet<DevrAction>();

  /* ------------------------------------------------------------ store views */

  get files() {
    return this.#services.files.files;
  }

  get previews() {
    return this.#services.previews.previews;
  }

  get currentDocument(): nano.ReadableAtom<Editor.EditorDocument | undefined> {
    return this.#services.documents.currentDocument;
  }

  get selectedFile(): nano.ReadableAtom<string | undefined> {
    return this.#services.documents.selectedFile;
  }

  get firstArtifact(): ArtifactState | undefined {
    return this.artifactIdList.length ? this.artifacts.get()[this.artifactIdList[0]] : undefined;
  }

  get showTerminal(): WorkspaceServices['terminals']['showTerminal'] {
    return this.#services.terminals.showTerminal;
  }

  /** The terminal Devr runs its own commands in. */
  get devrTerminal(): WorkspaceServices['terminals']['devrTerminal'] {
    return this.#services.terminals.devrTerminal;
  }

  /** Same atom as `actionAlert`, under the name the chat reads. */
  get alert(): WorkbenchStore['actionAlert'] {
    return this.actionAlert;
  }

  /** Dismisses the problem banner shown above the chat box. */
  clearAlert = () => this.actionAlert.set(undefined);

  /* ---------------------------------------------------------------- queue */

  /** Runs `task` once everything queued before it is done; a failure is logged and the queue moves on. */
  addToExecutionQueue(task: () => Promise<void>) {
    return this.#queue.enqueue(task);
  }

  /** Like addToExecutionQueue, but the caller awaits the task's own result (or error). */
  queueProjectMutation<T>(task: () => Promise<T>): Promise<T> {
    return this.#queue.enqueueWithResult(task);
  }

  /** Settles when nothing is queued, coalescing or running. */
  waitForExecutionQueue(): Promise<void> {
    return this.#queue.drain();
  }

  /** Settles when every queued file write has landed. */
  waitForFileActions() {
    return this.#queue.drainFiles();
  }

  /* ---------------------------------------------------------------- reset */

  /**
   * Leaves the open project: aborts its actions and the command it is running,
   * waits for the queue, then empties the workbench and the runtime's folder.
   *
   * `isCurrent` is asked again after every wait; once a newer reset has taken
   * over it answers false and this one stops without clearing anything.
   */
  async resetWorkbench(stillWanted?: () => boolean) {
    const isCurrent = stillWanted ?? (() => true);

    if (!isCurrent()) {
      return;
    }

    // a new epoch first, so no streamed sample starts while we wait
    this.#queue.nextEpoch();
    this.projectGeneration.set(1 + this.projectGeneration.get());
    this.#forEachRunner((runner) => runner.abortAllActions());

    // stop the command running right now, not whatever a newer project starts later
    const command = this.devrTerminal.executionState.get();
    const commandStopped = command?.active ? this.devrTerminal.stop(command.sessionId) : undefined;

    await Promise.all([this.waitForExecutionQueue(), commandStopped]);

    if (!isCurrent()) {
      return;
    }

    // the next project starts from an empty workbench on the Code tab
    this.#services.clearPreviews();
    this.#fromHistory.clear();
    this.artifactIdList.length = 0;
    this.artifacts.set({} as Record<string, ArtifactState>);
    this.unsavedFiles.set(new Set<string>());

    this.setShowWorkbench(true);
    this.selectWorkbenchView('code');
    this.userSelectedView.set(void 0);
    this.#services.documents.setSelectedFile(undefined);
    this.#services.documents.setDocuments({});
    this.clearAlert();

    // an unbooted runtime holds nothing from the old project; booting it just to empty it would be waste
    await this.#services.clearFiles();
  }

  /* -------------------------------------------------------------- terminals */

  toggleTerminal(open?: boolean) {
    this.#services.terminals.toggleTerminal(open);
  }

  writeToDevrTerminal(text: string) {
    this.#services.terminals.writeToDevrTerminal(text);
  }

  attachTerminal(sink: TerminalSink, label?: string) {
    this.#services.terminals.attachTerminal(sink, label);
  }

  attachDevrTerminal(sink: TerminalSink) {
    this.#services.terminals.attachDevrTerminal(sink);
  }

  detachTerminal(sink: TerminalSink) {
    this.#services.terminals.detachTerminal(sink);
  }

  onTerminalResize(columns: number, lines: number) {
    this.#services.terminals.onTerminalResize(columns, lines);
  }

  /* ---------------------------------------------------------------- views */

  setShowWorkbench(visible: boolean) {
    this.showWorkbench.set(visible);
  }

  /**
   * Switches the workbench tab. With `userInitiated` the choice is remembered,
   * and automatic switches (the preview coming up, the model writing code)
   * leave it alone from then on.
   */
  selectWorkbenchView(next: WorkbenchViewType, options?: { userInitiated?: boolean }) {
    if (options?.userInitiated === true) {
      this.userSelectedView.set(next);
    }

    this.currentView.set(next);
  }

  /* --------------------------------------------------------------- editor */

  /** Feeds the file map to the editor and opens the first file if none is open yet. */
  setDocuments(entries: FileEntries) {
    this.#services.documents.setDocuments(entries);

    const fallback = this.currentDocument.get() ? undefined : firstFilePath(entries);

    if (fallback) {
      this.setSelectedFile(fallback);
    }
  }

  setSelectedFile(target: string | undefined) {
    this.#services.documents.setSelectedFile(target);
  }

  /** Puts typed text into the open document and marks it unsaved when it differs from disk. */
  setCurrentDocumentContent(text: string) {
    const open = this.#openPath();

    if (!open) {
      return;
    }

    const onDisk = this.#services.files.getFile(open)?.content;
    this.#services.documents.updateFile(open, text);

    if (this.currentDocument.get() !== undefined) {
      this.#setUnsaved(open, onDisk !== undefined && onDisk !== text);
    }
  }

  setCurrentDocumentScrollPosition(where: Editor.ScrollPosition) {
    const open = this.#openPath();

    if (open) {
      this.#services.documents.updateScrollPosition(open, where);
    }
  }

  /** Throws away the open document's edits, back to the saved text. */
  resetCurrentDocument(): void {
    const open = this.#openPath();
    const saved = open && this.#services.files.getFile(open);

    if (saved) {
      this.setCurrentDocumentContent(saved.content);
    }
  }

  /* --------------------------------------------------------------- saving */

  /** Writes the editor's copy of a file to the project; nothing happens if the editor has none. */
  async saveFile(target: string) {
    const draft = this.#services.documents.documents.get()[target];

    if (draft !== undefined) {
      await this.#services.files.saveFile(target, draft.value);
      this.#setUnsaved(target, false);
    }
  }

  /**
   * Replaces a text file's content (creating the file when it does not exist),
   * through the same path as an editor save so the change is tracked.
   * Refuses binary files and locked files.
   */
  async saveFileContent(target: string, text: string) {
    const existing = this.#services.files.getFile(target);

    if (existing === undefined) {
      return this.createFile(target, text);
    }

    const refusal = existing.isBinary
      ? 'Cannot write text content to a binary file'
      : this.isFileLocked(target).locked
        ? 'Cannot write a locked file'
        : undefined;

    if (refusal) {
      throw new Error(`${refusal}: ${target}`);
    }

    this.#services.documents.updateFile(target, text);
    await this.#services.files.saveFile(target, text);
    this.#setUnsaved(target, false);

    return true;
  }

  /** Saves whichever document is open in the editor. */
  saveCurrentDocument = async (): Promise<void> => {
    const open = this.#openPath();
    return open === undefined ? undefined : this.saveFile(open);
  };

  /* -------------------------------------------------- changes since last send */

  /** The files the person changed since the last message, or undefined when there are none. */
  getModifiedFiles(): ReturnType<WorkspaceServices['files']['getModifiedFiles']> {
    return this.#services.files.getModifiedFiles();
  }

  /** Called after the changes went out with a message (or were written by the model itself). */
  resetAllFileModifications(): void {
    this.#services.files.resetFileModifications();
  }

  /* ---------------------------------------------------------------- locks */

  lockFile(target: string) {
    return this.#services.files.lockFile(target);
  }

  unlockFile(target: string) {
    return this.#services.files.unlockFile(target);
  }

  lockFolder(folder: string) {
    return this.#services.files.lockFolder(folder);
  }

  unlockFolder(folder: string) {
    return this.#services.files.unlockFolder(folder);
  }

  isFileLocked(target: string) {
    return this.#services.files.isFileLocked(target);
  }

  isFolderLocked(folder: string) {
    return this.#services.files.isFolderLocked(folder);
  }

  /* -------------------------------------------------------- tree operations */

  async createFile(target: string, content: string | Uint8Array = '') {
    const made = await this.#logged(`create ${target}`, () => this.#services.files.createFile(target, content));

    if (made) {
      this.setSelectedFile(target);

      // an empty text file has nothing to save yet
      if (content === '') {
        this.#setUnsaved(target, false);
      }
    }

    return made;
  }

  createFolder(folder: string) {
    return this.#logged(`create ${folder}`, () => this.#services.files.createFolder(folder));
  }

  async deleteFile(target: string) {
    const wasOpen = this.#openPath() === target;
    const gone = await this.#logged(`delete ${target}`, () => this.#services.files.deleteFile(target));

    if (gone) {
      this.#setUnsaved(target, false);

      if (wasOpen) {
        this.setSelectedFile(firstFilePath(this.files.get()));
      }
    }

    return gone;
  }

  async deleteFolder(folder: string) {
    const inside = (candidate: string) => candidate.startsWith(`${folder}/`);
    const openInside = inside(this.#openPath() ?? '');
    const gone = await this.#logged(`delete ${folder}`, () => this.#services.files.deleteFolder(folder));

    if (gone) {
      const before = this.unsavedFiles.get();
      const after = new Set([...before].filter((candidate) => !inside(candidate)));

      if (after.size < before.size) {
        this.unsavedFiles.set(after);
      }

      if (openInside) {
        this.setSelectedFile(firstFilePath(this.files.get()));
      }
    }

    return gone;
  }

  /* ------------------------------------------------------------ artifacts */

  /** Remembers which messages came from history, so replaying them stays quiet. */
  setReloadedMessages(messageIds: string[]) {
    this.#fromHistory = new Set(messageIds);
  }

  addArtifact(data: Parser.ArtifactCallbackData) {
    const { id, messageId, title, type } = data;

    if (this.artifacts.get()[id] !== undefined) {
      return;
    }

    // keep arrival order, once per id
    this.artifactIdList = [...new Set([...this.artifactIdList, id])];

    const epoch = this.#queue.epoch;

    const raiseAlert = (problem: ActionAlert) => {
      if (this.#queue.isCurrent(epoch) && !this.#fromHistory.has(messageId)) {
        this.actionAlert.set(problem);
      }
    };

    const runner = this.#services.createRunner(raiseAlert);
    this.artifacts.setKey(id, { id, title, type, closed: false, runner });
  }

  updateArtifact({ artifactId }: Parser.ArtifactCallbackData, patch: Partial<ArtifactUpdateState>) {
    const known = artifactId ? this.artifacts.get()[artifactId] : undefined;

    if (artifactId && known) {
      this.artifacts.setKey(artifactId, { ...known, ...patch });
    }
  }

  /** The stop button: cancels every pending or running action and sends Ctrl-C to the Devr terminal. */
  abortAllActions() {
    this.#forEachRunner((runner) => runner?.abortAllActions());

    try {
      this.devrTerminal?.terminal?.input('\x03');
    } catch (error) {
      log.error('Could not interrupt the terminal', error);
    }

    this.clearAlert();
  }

  /* -------------------------------------------------------------- actions */

  /** Registers a parsed action with its artifact's runner, in queue order. */
  addAction(data: ActionData) {
    void this.addToExecutionQueue(() => this._addAction(data));
  }

  async _addAction(data: ActionData) {
    return this.#artifactOf(data).runner.addAction(data);
  }

  /**
   * Executes an action. While it streams, its samples are merged and the latest
   * runs as soon as the stream pauses; the final version takes its turn in the
   * queue (marked as a file write when it is one).
   */
  runAction(data: ActionData, isStreaming: boolean = false) {
    const epoch = this.#queue.epoch;
    const run = () => this._runAction(data, isStreaming, epoch);

    if (isStreaming) {
      this.#queue.coalesce(`${data.artifactId}:${data.actionId}`, run);
      return;
    }

    const whenCurrent = async () => {
      if (this.#queue.isCurrent(epoch)) {
        await this.#queue.track(run);
      }
    };

    void this.#queue.enqueue(whenCurrent, { touchesFiles: data.action.type === 'file' });
  }

  async _runAction(data: ActionData, isStreaming: boolean = false, generation = this.#queue.epoch) {
    const stale = () => !this.#queue.isCurrent(generation);
    const tracked = stale() ? undefined : this.#artifactOf(data).runner.actions.get()[data.actionId];

    if (!tracked || tracked.executed) {
      return;
    }

    const { runner } = this.#artifactOf(data);
    const { action } = data;

    // shell, start, build and the like belong to the runner alone
    if (action.type === 'file') {
      await this.#writeModelFile(data, runner, tracked, isStreaming, stale);
    } else {
      await runner.runAction(data);
    }
  }

  /**
   * A file the model writes: shown in the editor as it streams, saved once
   * complete, then handed to the runner. Any step stops when a reset made
   * the action stale.
   */
  async #writeModelFile(
    data: ActionData,
    runner: Runner,
    tracked: DevrAction,
    streaming: boolean,
    stale: () => boolean,
  ) {
    const { filePath, content } = data.action as { filePath?: string; content: string };

    if (!filePath) {
      if (!this.#warnedNoPath.has(tracked)) {
        this.#warnedNoPath.add(tracked);
        log.warn('File action has no filePath, so there is nothing to write');
      }

      return;
    }

    const workdir = await this.#services.workdir();
    const target = stale() ? undefined : resolveProjectPath(workdir, filePath);

    if (!target) {
      return;
    }

    // locked: never written. The final version still goes to the runner, which records the refusal.
    if (this.isFileLocked(target).locked) {
      if (!streaming) {
        await runner.runAction(data);
      }

      return;
    }

    this.#followModelInto(target);

    const steps: Array<() => Promise<unknown> | undefined> = [
      // a document the editor has not seen yet is created by the runner first
      () =>
        this.#services.documents.documents.get()[target] === undefined ? runner.runAction(data, streaming) : undefined,

      // the runtime watcher may not have reported a brand-new file yet; register it now
      () =>
        this.#services.files.getFile(target) === undefined
          ? this.#services.files.createFile(target, content)
          : undefined,
    ];

    for (const step of steps) {
      const pending = step();

      if (pending) {
        await pending;

        if (stale()) {
          return;
        }
      }
    }

    this.#services.documents.updateFile(target, content);

    if (streaming) {
      return;
    }

    if (content) {
      await this.saveFile(target);

      if (stale()) {
        return;
      }
    }

    await runner.runAction(data);

    // these edits are the model's own; no need to tell it about them next message
    this.resetAllFileModifications();
  }

  /* --------------------------------------------------------------- export */

  /** Saves the project as `<title>_<suffix>.zip` in the browser's downloads. */
  downloadZip = async (): Promise<void> => {
    const [zipModule, saver, entries] = await Promise.all([
      import('jszip'),
      import('file-saver'),
      collectExportFiles(this.files.get(), this.#services.readBytes),
    ]);

    const archive = new zipModule.default();

    entries.forEach(({ relativePath, content }) => archive.file(relativePath, content));

    const blob = await archive.generateAsync({ type: 'blob' });
    saver.default.saveAs(blob, `${archiveBaseName(projectTitle.get())}.zip`);
  };

  /** Writes the project into a folder the person chose; resolves to the relative paths written. */
  syncFiles = async (targetHandle: FileSystemDirectoryHandle): Promise<string[]> => {
    const entries = await collectExportFiles(this.files.get(), this.#services.readBytes);

    const openFolder = (inside: FileSystemDirectoryHandle, name: string) =>
      inside.getDirectoryHandle(name, { create: true });

    for (const { relativePath, content } of entries) {
      const folders = relativePath.split('/');
      const leaf = folders.pop() as string;

      let parent = targetHandle;

      while (folders.length) {
        parent = await openFolder(parent, folders.shift()!);
      }

      const sink = await (await parent.getFileHandle(leaf, { create: true })).createWritable();
      await sink.write(content as FileSystemWriteChunkType);
      await sink.close();
    }

    return entries.map((entry) => entry.relativePath);
  };

  /* ------------------------------------------------------------ internals */

  #openPath(): string | undefined {
    return this.currentDocument.get()?.filePath;
  }

  #forEachRunner(visit: (runner: Runner) => void) {
    Object.values(this.artifacts.get()).forEach((artifact) => visit(artifact.runner));
  }

  #artifactOf({ artifactId }: ActionData): ArtifactState {
    const found = this.artifacts.get()[artifactId];

    if (found === undefined) {
      throw new Error(`Artifact not found: ${artifactId}`);
    }

    return found;
  }

  /** Opens the file the model is writing, and the Code tab unless the person picked a tab. */
  #followModelInto(target: string) {
    if (this.selectedFile.get() !== target) {
      this.setSelectedFile(target);
    }

    const pickedByPerson = this.userSelectedView.get() !== undefined;

    if (!pickedByPerson && this.currentView.get() !== 'code') {
      this.selectWorkbenchView('code');
    }
  }

  #setUnsaved(target: string, unsaved: boolean) {
    const before = this.unsavedFiles.get();
    const after = toggleMember(before, target, unsaved);

    if (after !== before) {
      this.unsavedFiles.set(after);
    }
  }

  /** Runs a files-store operation, logging (and rethrowing) a failure. */
  async #logged<T>(what: string, operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      log.error(`Could not ${what}`, error);
      throw error;
    }
  }
}

const hot = import.meta.hot?.data;
const browserState: ReturnType<typeof createWorkspaceState> = hot?.workspaceState ?? createWorkspaceState();

if (hot) {
  hot.workspaceState = browserState;
}

export const workbenchStore = new WorkbenchStore(createWorkspaceServices(), browserState);
