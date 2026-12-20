import { useStore } from '@nanostores/react';
import { useEffect, useMemo, useState } from 'react';
import { GitHubTokenForm } from './GitHubTokenForm';
import { inputClass, primaryButton, secondaryButton } from '~/components/settings/ui';
import { findRepositories, listBranches, listRepositories, type GitHubBranch, type GitHubRepo } from '~/lib/github/api';
import { githubConnection } from '~/lib/github/connection';
import { userMessage } from '~/utils/userMessage';

function age(date: string | null) {
  if (!date) {
    return '';
  }

  const days = Math.floor((Date.now() - Date.parse(date)) / 86_400_000);

  if (days < 1) {
    return 'today';
  }

  if (days < 31) {
    return `${days} day${days === 1 ? '' : 's'} ago`;
  }

  return new Date(date).toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
}

/** Clone URL, with "#branch" appended only when it is not the default branch. */
const cloneTarget = (repo: GitHubRepo, branch: string) =>
  branch && branch !== repo.default_branch ? `${repo.clone_url}#${branch}` : repo.clone_url;

/* Second step: the chosen repository, a branch menu, and Clone / Back. */
function BranchStep(props: { repo: GitHubRepo; token: string; onBack(): void; onClone(url: string): void }) {
  const { repo, token } = props;
  const fallback: GitHubBranch[] = [{ name: repo.default_branch, protected: false }];
  const [branches, setBranches] = useState<GitHubBranch[] | null>(null);
  const [branch, setBranch] = useState(repo.default_branch);

  useEffect(() => {
    let live = true;
    listBranches(token, repo.full_name).then(
      (found) => live && setBranches(found),
      () => live && setBranches(fallback),
    );

    return () => {
      live = false;
    };
  }, [token, repo.full_name]);

  return (
    <section className="flex flex-col gap-4">
      <header>
        <h3 className="text-[15px] font-semibold text-devr-elements-textPrimary">{repo.full_name}</h3>
        {repo.description && <p className="mt-0.5 text-[13px] text-devr-elements-textSecondary">{repo.description}</p>}
      </header>
      <label className="block text-[13px] font-medium text-devr-elements-textPrimary">
        Branch
        <select
          className={`${inputClass} mt-1.5`}
          disabled={branches === null}
          value={branch}
          onChange={(event) => setBranch(event.target.value)}
        >
          {(branches ?? fallback).map(({ name }) => (
            <option key={name} value={name}>
              {name === repo.default_branch ? `${name} (default)` : name}
            </option>
          ))}
        </select>
      </label>
      <footer className="flex justify-end gap-2">
        <button type="button" className={secondaryButton} onClick={props.onBack}>
          Back
        </button>
        <button type="button" className={primaryButton} onClick={() => props.onClone(cloneTarget(repo, branch))}>
          Clone
        </button>
      </footer>
    </section>
  );
}

type RepoList = { repos: GitHubRepo[] | null; error: string };

/**
 * Lists the person's repositories, then the branches of the one they pick.
 * `onClone` gets the clone URL with the branch after a "#".
 */
export function RepositoryPicker({ onClone }: { onClone: (url: string) => void }) {
  const account = useStore(githubConnection);
  const token = account?.token;
  const [{ repos, error }, setList] = useState<RepoList>({ repos: null, error: '' });
  const [search, setSearch] = useState('');
  const [chosen, setChosen] = useState<GitHubRepo | null>(null);

  useEffect(() => {
    if (!token) {
      return;
    }

    setList({ repos: null, error: '' });
    listRepositories(token).then(
      (found) => setList({ repos: found, error: '' }),
      (failure: unknown) =>
        setList({ repos: null, error: userMessage(failure, 'Your repositories could not be loaded.', 'GitHub') }),
    );
  }, [token]);

  const shown = useMemo(() => findRepositories(repos?.filter((repo) => !repo.archived) ?? [], search), [repos, search]);

  if (!token) {
    return (
      <div className="p-1">
        <GitHubTokenForm submitLabel="Connect and list repositories" />
      </div>
    );
  }

  if (chosen) {
    return <BranchStep repo={chosen} token={token} onBack={() => setChosen(null)} onClone={onClone} />;
  }

  return (
    <div className="flex flex-col gap-3">
      <input
        type="search"
        placeholder="Search your repositories"
        aria-label="Search your repositories"
        autoFocus
        className={inputClass}
        value={search}
        onChange={(event) => setSearch(event.target.value)}
      />
      {error ? (
        <p role="alert" className="text-[13px] text-red-600 dark:text-red-400">
          {error}
        </p>
      ) : repos === null ? (
        <p className="py-6 text-center text-[13px] text-devr-elements-textSecondary">Loading your repositories…</p>
      ) : shown.length === 0 ? (
        <p className="py-6 text-center text-[13px] text-devr-elements-textSecondary">
          {search ? 'No repositories match.' : 'This account has no repositories yet.'}
        </p>
      ) : (
        <ul className="max-h-[50vh] overflow-y-auto rounded-[12px] border border-devr-elements-borderColor">
          {shown.map((repo) => (
            <li key={repo.id} className="border-b border-devr-elements-borderColor last:border-b-0">
              <button
                type="button"
                onClick={() => setChosen(repo)}
                className="flex w-full items-start gap-3 bg-transparent px-4 py-3 text-left hover:bg-devr-elements-background-depth-2"
              >
                <span aria-hidden="true" className="i-ph:git-branch mt-0.5 shrink-0 text-devr-elements-textTertiary" />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2">
                    <span className="truncate text-[14px] font-medium text-devr-elements-textPrimary">
                      {repo.full_name}
                    </span>
                    {repo.private ? (
                      <span className="rounded-full bg-devr-elements-background-depth-3 px-1.5 text-[11px] text-devr-elements-textSecondary">
                        Private
                      </span>
                    ) : null}
                  </span>
                  {repo.description ? (
                    <span className="mt-0.5 block truncate text-[13px] text-devr-elements-textSecondary">
                      {repo.description}
                    </span>
                  ) : null}
                </span>
                <span className="shrink-0 text-[12px] text-devr-elements-textTertiary">
                  {[repo.language, age(repo.pushed_at)].filter(Boolean).join(' · ')}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
