import { describeDestination, isValidBranch, isValidFolder, type GithubDestination } from '../../team/hosting.ts';
import { InfraError } from './errors.ts';
import { commitFilesFromSnapshot, type GitHubClient } from './github.ts';
import type { HostingStore } from './hosting-store.ts';
import type { Job, JobHandler } from './jobs.ts';
import { repoDescription } from './provision.ts';
import { markerFor } from './railway.ts';

/*
 * The "code" slot set to GitHub: on Publish, the worker saves the project's
 * latest files to the chosen repository, folder and branch. GitHub only keeps
 * the code; it doesn't run the app. Same file filters as own hosting
 * (commitFilesFromSnapshot: no node_modules, build output or .env files).
 *
 * The destination is worked out by the Studio when the job is queued (payload),
 * so the worker only needs the GitHub token.
 */

export interface GithubExportDeps {
  hosting: HostingStore;
  snapshot: (projectId: string) => Promise<unknown>;
  github: () => Promise<GitHubClient>;
}

export interface GithubExportPayload {
  destination: GithubDestination;
  message: string;
}

const NAME = /^[A-Za-z0-9_.-]{1,100}$/;

/** The payload as queued, checked again (it came through the database). */
export function readExportPayload(payload: Record<string, unknown>): GithubExportPayload {
  const raw = (payload.destination ?? {}) as Record<string, unknown>;

  const destination: GithubDestination = {
    ownerKind: raw.ownerKind === 'user' ? 'user' : 'org',
    owner: typeof raw.owner === 'string' ? raw.owner : '',
    repo: typeof raw.repo === 'string' ? raw.repo : '',
    path: typeof raw.path === 'string' ? raw.path : '',
    branch: typeof raw.branch === 'string' ? raw.branch : 'main',
    createRepo: raw.createRepo === true,
  };

  if (
    !NAME.test(destination.repo) ||
    (destination.owner && !NAME.test(destination.owner)) ||
    (destination.ownerKind === 'org' && !destination.owner) ||
    !isValidBranch(destination.branch) ||
    (destination.path !== '' && !isValidFolder(destination.path))
  ) {
    throw new InfraError('invalid', 'The GitHub settings for this app are not valid. An admin can check them.');
  }

  const message = typeof payload.message === 'string' && payload.message.trim() ? payload.message.trim() : '';

  return { destination, message: message.slice(0, 200) || 'Update from Devr' };
}

export function createGithubExportHandler(deps: GithubExportDeps): JobHandler {
  return async (job: Job) => {
    if (!job.projectId) {
      throw new InfraError('invalid', 'This task has no project.');
    }

    const projectId = job.projectId;
    const { destination, message } = readExportPayload(job.payload);

    await deps.hosting.updateExport(projectId, { status: 'publishing', error: null });

    const files = commitFilesFromSnapshot(await deps.snapshot(projectId));
    const github = await deps.github();
    const owner = destination.owner || (await github.whoAmI()).login;
    const where = describeDestination({ owner, repo: destination.repo, path: destination.path });

    let repo = await github.getRepo(owner, destination.repo);

    if (repo && destination.createRepo && !repo.description?.includes(markerFor(projectId))) {
      // A repository made for one app is replaced wholesale on every publish: never do that to someone else's.
      throw new InfraError(
        'conflict',
        `${owner}/${destination.repo} already exists and wasn’t made by Devr for this app. An admin can change the repository name pattern.`,
      );
    }

    if (!repo) {
      if (!destination.createRepo) {
        throw new InfraError(
          'configuration',
          `Devr can’t find ${owner}/${destination.repo}, or the token can’t see it. An admin can check the GitHub settings.`,
        );
      }

      repo = await github.createRepo(owner, destination.repo, {
        description: repoDescription(projectId),
        ownerKind: destination.ownerKind,
      });
    }

    if (repo.archived) {
      throw new InfraError('configuration', `${repo.fullName} is archived on GitHub, so Devr can’t save to it.`);
    }

    if (repo.canPush === false) {
      throw new InfraError('configuration', `The GitHub token can read ${repo.fullName} but not save to it.`);
    }

    await github.ensureBranch(repo.owner, repo.name, destination.branch, repo.defaultBranch);

    const result = destination.path
      ? await github.commitFolder(repo.owner, repo.name, destination.branch, destination.path, files, message)
      : await github.commitFiles(repo.owner, repo.name, destination.branch, files, message);

    await deps.hosting.updateExport(projectId, {
      status: 'published',
      where,
      repoUrl: repo.htmlUrl,
      commitUrl: `${repo.htmlUrl}/commit/${result.sha}`,
      branch: destination.branch,
      publishedAt: new Date().toISOString(),
      error: null,
    });
  };
}

/** When the export gives up for good: say why on the app's page. */
export async function recordExportFailure(hosting: HostingStore, job: Job, message: string): Promise<void> {
  if (job.kind === 'github-export' && job.projectId) {
    await hosting.updateExport(job.projectId, { status: 'failed', error: message });
  }
}
