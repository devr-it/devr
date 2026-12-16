import { useEffect, useMemo, useState } from 'react';
import { toast } from 'react-toastify';
import {
  basicAuthorization,
  cloneWithRetry,
  describeCloneError,
  GIT_PROXY_PATH,
  GitAuthError,
  hostOf,
  splitRepoUrl,
  type RetryOptions,
} from './git-clone';
import { createRuntimeFs, type ClonedFiles } from './git-fs';
import type { ProjectRuntime } from '~/lib/devr-runtime/types';
import { gitCredentialsFor } from '~/lib/github/connection';
import { projectRuntime as projectRuntime } from '~/lib/project-runtime';
import { markWorkspaceUsed as noteRuntimeWrite } from '~/lib/project-runtime/workspace-usage';

export type { ClonedFile, ClonedFiles } from './git-fs';

export interface CloneResult {
  workdir: string;

  /** Every file git wrote, keyed by its path inside the workdir (including .git/). */
  data: ClonedFiles;
}

/** isomorphic-git and its browser transport, fetched only when a clone actually starts. */
async function loadGit() {
  const [core, transport] = await Promise.all([import('isomorphic-git'), import('isomorphic-git/http/web')]);
  return { git: core.default, http: transport.default };
}

/** One shallow clone into the runtime's workdir; returns what git wrote. */
async function shallowClone(runtime: ProjectRuntime, repoUrl: string, retry?: RetryOptions): Promise<ClonedFiles> {
  const { url, ref } = splitRepoUrl(repoUrl);
  const login = gitCredentialsFor(url);

  const headers: Record<string, string> = login
    ? { 'User-Agent': 'Devr', Authorization: basicAuthorization(login) }
    : { 'User-Agent': 'Devr' };

  const { git, http } = await loadGit();

  return cloneWithRetry(async () => {
    const files: ClonedFiles = {};

    const fs = createRuntimeFs({
      fs: runtime.fs,
      workdir: runtime.workdir,
      onWrite: (path, file) => {
        files[path] = file;
      },
      onChange: () => noteRuntimeWrite(runtime),
    });

    await git.clone({
      fs,
      http,
      url,
      ref,
      dir: runtime.workdir,
      depth: 1,
      singleBranch: true,
      corsProxy: GIT_PROXY_PATH,
      headers,

      // Without saved credentials git gives up, so a private repo reports "needs access" rather than prompting.
      onAuth: (target) => gitCredentialsFor(target) ?? { cancel: true },
      onAuthFailure: (target) => {
        throw new GitAuthError(hostOf(target));
      },
    });

    return files;
  }, retry);
}

/**
 * Clones repositories into the project runtime through Devr's git proxy.
 * A `#branch` suffix on the URL picks the branch. GitHub credentials come from
 * the GitHub connection. A failure shows a toast and is rethrown with that text.
 */
export function useGit(retry?: RetryOptions) {
  const [runtime, setRuntime] = useState<ProjectRuntime>();

  useEffect(() => {
    let live = true;

    void projectRuntime.then((container) => live && setRuntime(container));

    return () => {
      live = false;
    };
  }, []);

  return useMemo(() => {
    async function gitClone(repoUrl: string): Promise<CloneResult> {
      if (!runtime) {
        throw new Error('The project is still starting. Try again in a moment.');
      }

      try {
        return { workdir: runtime.workdir, data: await shallowClone(runtime, repoUrl, retry) };
      } catch (error) {
        const { message } = describeCloneError(error);

        toast.error(message);
        throw new Error(message, { cause: error });
      }
    }

    return { ready: runtime !== undefined, gitClone };
  }, [runtime, retry]);
}
