import { stopIfCancelled, type BridgeScope, type ToolResult, type ToolServer } from './projectMcp.scope';
import * as rules from './projectMcp.support';
import { MAX_LIST_RESULTS, projectToolDefinitions as tools } from '~/lib/common/tools/projectMcp.shared';
import * as edits from '~/lib/runtime/edits/projectFilePatch';
import { getFileRevision as revisionOf, checkProjectSource } from '~/lib/runtime/edits/projectFileValidation';
import { searchWithRipgrep as ripgrepSearch } from '~/lib/runtime/search/ripgrepClient';
import { WORK_DIR as PROJECT_ROOT } from '~/utils/constants';

/*
 * The file tools (read, write, patch, make folder, delete) and the discovery
 * tools (list, search, related files). Every change goes through the
 * workbench's mutation queue and re-checks that the bridge is still live
 * before it touches anything.
 */

/** Largest text file the tools read or write. */
const TEXT_LIMIT_BYTES = 256_000;

const STALE_PATCH =
  'Patch conflict: expectedContent is not what the file holds now. Sending the same patch again cannot work: read the file and pass its new revision as expectedRevision.';

/** What the model is told when a file tool refuses; the wording is part of the tool contract. */
const REFUSE = {
  untracked: 'The project has this file, but the workbench has not loaded it.',
  folderTarget: 'The target path is a directory.',
  exists: 'There is already a file here. Pass overwrite: true if it should be replaced.',
  tooBig: 'Content exceeds the text file size limit.',
  tooBigAfterRepair: 'Content is over the text file size limit once its JSX syntax was corrected.',
  needsRevision: 'A line edit needs a fresh numbered read: pass that revision as expectedRevision.',
  patchTooBig: 'Patched file exceeds the text file size limit.',
  needsRecursive: 'Deleting a directory requires recursive: true.',
  missingPath: (relative: string) => `Path does not exist: ${relative}`,
  missingFile: (relative: string) => `File does not exist: ${relative}`,
};

const lockedText = (path: string, holder?: string) => `The path is locked${holder ? ` by ${holder}` : ''}: ${path}`;

const parentOf = (absolute: string) => absolute.slice(0, absolute.lastIndexOf('/')) || '/';

const insideProject = (absolute: string) => absolute === PROJECT_ROOT || absolute.startsWith(PROJECT_ROOT + '/');

/** Refuses a locked file or folder, and anything below a locked folder of the project. */
function requireUnlocked(workbench: BridgeScope['workspace'], absolute: string, isFolder = false) {
  const own = isFolder ? workbench.isFolderLocked(absolute) : workbench.isFileLocked(absolute);
  const lockedItself = ('locked' in own && own.locked) || ('isLocked' in own && own.isLocked);

  if (lockedItself) {
    throw new Error(lockedText(absolute, own.lockedBy));
  }

  for (let folder = parentOf(absolute); insideProject(folder); folder = parentOf(folder)) {
    const lock = workbench.isFolderLocked(folder);

    if (lock.isLocked) {
      throw new Error(lockedText(folder, lock.lockedBy));
    }

    if (folder === PROJECT_ROOT) {
      return;
    }
  }
}

/** UTF-8 text of a project file, refusing anything over the text limit or not valid UTF-8. */
const strictUtf8 = new TextDecoder('utf-8', { fatal: true });

const readText = async (scope: BridgeScope, relative: string) => {
  const { fs } = await scope.runtime();
  const raw = await fs.readFile(relative);

  if (raw.byteLength <= TEXT_LIMIT_BYTES) {
    return strictUtf8.decode(raw);
  }

  throw new Error(`File exceeds the ${TEXT_LIMIT_BYTES}-byte text limit.`);
};

/** True when the path exists on disk; only "not found" counts as absent. */
async function existsOnDisk(scope: BridgeScope, relative: string): Promise<boolean> {
  try {
    await (await scope.runtime()).fs.readFile(relative);
    return true;
  } catch (failure) {
    if (rules.isNotFoundError(failure)) {
      return false;
    }

    throw failure;
  }
}

const tooBig = (text: string) => rules.byteLength(text) > TEXT_LIMIT_BYTES;

interface WriteOutcome {
  created: boolean;
  changed: boolean;
  saved: string;
  sourceRepair?: string;
}

interface PatchRequest {
  path: string;
  newText: string;
  oldText?: string;
  lineRange?: { start: number; end: number };
  expectedRevision?: string;
  expectedContent?: string;
}

export function registerFileTools(server: ToolServer, scope: BridgeScope) {
  const workbench = scope.workspace;
  const { generation } = scope;

  server.registerTool('workspace_read_file', tools.workspace_read_file, async ({ path, numbered }) => {
    try {
      const target = rules.resolveProjectPath(path);
      await workbench.waitForExecutionQueue();
      scope.ensureLive();

      const content = await readText(scope, target.relative).catch((failure: unknown) => {
        const npmMetadata = rules.isNotFoundError(failure) && rules.isNpmInstallMetadata(target.relative);
        throw npmMetadata ? new Error(rules.MISSING_NPM_METADATA_MESSAGE) : failure;
      });

      scope.ensureLive();

      const revision = await scope.noteRevision(target.relative, content);

      if (!numbered) {
        return rules.toolSuccess({ path: target.relative, revision, content, truncated: false });
      }

      const numberedLines = edits.numberProjectLines(content);
      const reply = { path: target.relative, revision, lineCount: numberedLines.length };

      return rules.toolSuccess({ ...reply, content: numberedLines.join('\n'), truncated: false });
    } catch (failure) {
      return rules.toolFailure(failure);
    }
  });

  /** Runs inside the mutation queue. A ToolResult means "answer with this"; otherwise the write happened. */
  type Target = ReturnType<typeof rules.resolveProjectPath>;

  const writeQueued = async (target: Target, content: string, overwrite: boolean | undefined, cancel: AbortSignal) => {
    const signal = cancel;
    stopIfCancelled(signal);
    scope.ensureLive();

    const tracked = workbench.files.get()[target.absolute];

    // A file on disk that the workbench does not track must never be replaced blindly.
    const strayOnDisk = !tracked && (await existsOnDisk(scope, target.relative));
    stopIfCancelled(signal);

    const refusal = strayOnDisk
      ? REFUSE.untracked
      : tracked?.type === 'folder'
        ? REFUSE.folderTarget
        : tracked && overwrite === false
          ? REFUSE.exists
          : undefined;

    if (refusal) {
      throw new Error(refusal);
    }

    requireUnlocked(workbench, target.absolute);

    const sameAs = (text: string) => tracked?.type === 'file' && tracked.content === text;

    const unchanged = (saved: string): WriteOutcome => ({ created: false, changed: false, saved });

    if (sameAs(content)) {
      return unchanged(content);
    }

    // A brand-new file that fails the source check answers with a retry hint instead of throwing.
    const checked = await checkProjectSource(target.relative, content, { repairJsxMap: true }).catch(
      (failure: unknown) => {
        if (tracked) {
          throw failure;
        }

        return rules.toolFailure(failure, { retryCreatePath: target.relative });
      },
    );

    if ('isError' in checked) {
      return checked as ToolResult;
    }

    if (checked.sourceRepair && tooBig(checked.content)) {
      throw new Error(REFUSE.tooBigAfterRepair);
    }

    stopIfCancelled(signal);
    scope.ensureLive();

    const finalText = checked.content;

    if (sameAs(finalText)) {
      return unchanged(finalText);
    }

    await (tracked?.type === 'file'
      ? workbench.saveFileContent(target.absolute, finalText)
      : workbench.createFile(target.absolute, finalText));

    const written: WriteOutcome = {
      created: !tracked,
      changed: true,
      saved: finalText,
      sourceRepair: checked.sourceRepair,
    };

    return written;
  };

  const writeTool = tools.workspace_write_file;

  server.registerTool('workspace_write_file', writeTool, async ({ path, content, overwrite }, { signal }) => {
    try {
      if (tooBig(content)) {
        throw new Error(REFUSE.tooBig);
      }

      const target = rules.resolveProjectPath(path);
      const outcome = await workbench.queueProjectMutation(() => writeQueued(target, content, overwrite, signal));

      if ('content' in outcome) {
        return outcome;
      }

      const revision = await scope.noteRevision(target.relative, outcome.saved);
      const repairNote = outcome.sourceRepair ? { sourceRepair: outcome.sourceRepair } : {};

      const { created, changed } = outcome;
      const where = target.relative;

      return rules.toolSuccess({
        path: where,
        written: true,
        created,
        changed,
        revision,
        generation,
        ...repairNote,
      });
    } catch (failure) {
      return rules.toolFailure(failure);
    }
  });

  const patch = async (request: PatchRequest, signal: AbortSignal) => {
    try {
      const target = rules.resolveProjectPath(request.path);

      return await workbench.queueProjectMutation(async () => {
        stopIfCancelled(signal);
        requireUnlocked(workbench, target.absolute);

        const before = await readText(scope, target.relative);
        stopIfCancelled(signal);
        scope.ensureLive();

        const guard = request.expectedRevision ?? scope.seenRevision(target.relative);

        /*
         * Line numbers are only meaningful against the revision they were read
         * from. A text patch protects itself (oldText must occur exactly once),
         * so it may proceed without a prior read.
         */
        if (request.lineRange && guard === undefined && request.expectedContent === undefined) {
          throw new Error(REFUSE.needsRevision);
        }

        const staleRevision = guard !== undefined && (await revisionOf(before)) !== guard;
        const staleContent = request.expectedContent !== undefined && request.expectedContent !== before;

        if (staleRevision || staleContent) {
          throw new Error(STALE_PATCH);
        }

        const { lineRange, oldText = '', newText } = request;

        const after = lineRange
          ? edits.replaceProjectLines(before, lineRange, newText)
          : edits.replaceProjectText(before, oldText, newText);

        if (tooBig(after)) {
          throw new Error(REFUSE.patchTooBig);
        }

        scope.ensureLive();

        const changed = after !== before;

        if (changed) {
          await checkProjectSource(target.relative, after);
          stopIfCancelled(signal);
          scope.ensureLive();
          await workbench.saveFileContent(target.absolute, after);
        }

        // The new revision lets the next edit follow on without another read.
        const revision = await scope.noteRevision(target.relative, after);

        return rules.toolSuccess({ path: target.relative, patched: true, changed, revision, generation });
      });
    } catch (failure) {
      return rules.toolFailure(
        rules.isNotFoundError(failure) ? new Error(rules.MISSING_PATCH_TARGET_MESSAGE) : failure,
      );
    }
  };

  server.registerTool('workspace_patch_file', tools.workspace_patch_file, (input, { signal }) => patch(input, signal));

  server.registerTool('workspace_replace_lines', tools.workspace_replace_lines, (input, { signal }) => {
    const { path, startLine, endLine, expectedRevision, newText } = input;
    return patch({ path, newText, expectedRevision, lineRange: { start: startLine, end: endLine } }, signal);
  });

  server.registerTool('workspace_create_directory', tools.workspace_create_directory, async ({ path }, { signal }) => {
    try {
      const target = rules.resolveProjectPath(path);

      if (rules.isDependencyPath(target.relative)) {
        throw new Error(rules.NODE_MODULES_CREATE_MESSAGE);
      }

      await workbench.queueProjectMutation(async () => {
        stopIfCancelled(signal);
        scope.ensureLive();
        requireUnlocked(workbench, target.absolute, true);
        await workbench.createFolder(target.absolute);
      });

      return rules.toolSuccess({ path: target.relative, created: true, generation });
    } catch (failure) {
      return rules.toolFailure(failure);
    }
  });

  server.registerTool('workspace_delete_path', tools.workspace_delete_path, async ({ path, recursive }, { signal }) => {
    try {
      const target = rules.resolveProjectPath(path);

      await workbench.queueProjectMutation(async () => {
        stopIfCancelled(signal);
        scope.ensureLive();

        const tree = workbench.files.get();
        const entry = tree[target.absolute];

        if (!entry) {
          throw new Error(REFUSE.missingPath(target.relative));
        }

        const folder = entry.type === 'folder';
        requireUnlocked(workbench, target.absolute, folder);

        if (folder && recursive !== true) {
          throw new Error(REFUSE.needsRecursive);
        }

        if (folder) {
          const below = `${target.absolute}/`;

          for (const [nested, nestedEntry] of Object.entries(tree)) {
            if (nested.startsWith(below)) {
              requireUnlocked(workbench, nested, nestedEntry?.type === 'folder');
            }
          }
        }

        stopIfCancelled(signal);

        await (folder ? workbench.deleteFolder(target.absolute) : workbench.deleteFile(target.absolute));
      });

      return rules.toolSuccess({ path: target.relative, deleted: true, generation });
    } catch (failure) {
      return rules.toolFailure(failure);
    }
  });
}

export function registerDiscoveryTools(server: ToolServer, scope: BridgeScope) {
  const workbench = scope.workspace;
  server.registerTool(
    'workspace_list_paths',
    tools.workspace_list_paths,
    async ({ path, limit = MAX_LIST_RESULTS }) => {
      try {
        const under = path ? rules.resolveProjectPath(path, true).relative : '.';

        if (rules.isDependencyPath(under)) {
          return rules.toolSuccess({ entries: [], truncated: false, note: rules.DEPENDENCY_DISCOVERY_NOTE });
        }

        await workbench.waitForExecutionQueue();
        scope.ensureLive();

        return rules.toolSuccess(rules.listProjectEntries(workbench.files.get(), under, limit));
      } catch (failure) {
        return rules.toolFailure(failure);
      }
    },
  );

  const searchTool = tools.workspace_search_content;

  server.registerTool('workspace_search_content', searchTool, async ({ query, path = '.', limit = 50 }, { signal }) => {
    try {
      const within = rules.resolveProjectPath(path, true).relative;
      await workbench.waitForExecutionQueue();
      scope.ensureLive();

      const files = workbench.files.get();
      const hits = await ripgrepSearch({ query, path: within, limit, files, projectRoot: PROJECT_ROOT }, signal);
      scope.ensureLive();

      return rules.toolSuccess(hits);
    } catch (failure) {
      return rules.toolFailure(failure);
    }
  });

  server.registerTool(
    'workspace_find_related_files',
    tools.workspace_find_related_files,
    async ({ path, limit = 20 }) => {
      try {
        const target = rules.resolveProjectPath(path);
        scope.ensureLive();
        await workbench.waitForExecutionQueue();
        scope.ensureLive();

        const tree = workbench.files.get();

        if (tree[target.absolute]?.type !== 'file') {
          throw new Error(REFUSE.missingFile(target.relative));
        }

        return rules.toolSuccess({ source: target.relative, ...rules.findRelatedFiles(tree, target.relative, limit) });
      } catch (failure) {
        return rules.toolFailure(failure);
      }
    },
  );
}
