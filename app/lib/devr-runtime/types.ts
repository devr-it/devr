/*
 * The project runtime's types, for code that works with the open project's files, commands and
 * previews. Projects run in Devr Sandboxes (see docs/sandboxes.md); these are the runtime's own shapes.
 */
import type { DevrRuntime, FileTree, RuntimeProcess, WatchEvent } from './runtime';

export type ProjectRuntime = DevrRuntime;
export type ProjectProcess = RuntimeProcess;
export type PathWatcherEvent = WatchEvent;
export type FileSystemTree = FileTree;
