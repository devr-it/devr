import { githubCodeConnect } from '@devr/cloud/github-code';
import { useId, useState } from 'react';
import { inputClass, primaryButton } from '~/components/settings/ui';
import { connectGitHub, type GitHubConnection } from '~/lib/github/connection';
import { useTeamDefaults } from '~/lib/hooks/useTeamDefaults';
import { classNames } from '~/utils/classNames';
import { userMessage } from '~/utils/userMessage';

export const NEW_TOKEN_URL = 'https://github.com/settings/tokens/new?scopes=repo&description=Devr';

/** Paste a token, check it with GitHub, keep it. */
export function GitHubTokenForm({
  onConnected,
  submitLabel = 'Connect GitHub',
}: {
  onConnected?: (connection: GitHubConnection) => void;
  submitLabel?: string;
}) {
  const id = useId();
  const [token, setToken] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  /*
   * Devr Cloud: GitHub's own "Connect" (repo access asked for then), never a token to paste.
   * (platformKeysOnly: this server runs as Devr Cloud.)
   */
  if (useTeamDefaults()?.platformKeysOnly === true && githubCodeConnect) {
    return <githubCodeConnect.Connect submitLabel={submitLabel} />;
  }

  return (
    <form
      noValidate
      onSubmit={async (event) => {
        event.preventDefault();
        setBusy(true);
        setError('');

        try {
          const connection = await connectGitHub(token);
          setToken('');
          onConnected?.(connection);
        } catch (failure) {
          setError(userMessage(failure, 'GitHub did not accept this token.', 'GitHub'));
        } finally {
          setBusy(false);
        }
      }}
    >
      <p className="text-[13px] leading-relaxed text-devr-elements-textSecondary">
        Create a token on GitHub with the <strong>repo</strong> scope, then paste it here. It stays in this browser and
        is only sent to GitHub.{' '}
        <a
          href={NEW_TOKEN_URL}
          target="_blank"
          rel="noreferrer"
          className="text-accent-600 underline dark:text-accent-400"
        >
          Create a token
        </a>
      </p>
      <label htmlFor={id} className="mt-4 block text-[13px] font-medium text-devr-elements-textPrimary">
        GitHub token
      </label>
      <div className="mt-1.5 flex flex-col gap-2 sm:flex-row">
        <input
          id={id}
          type="password"
          autoComplete="off"
          spellCheck={false}
          placeholder="ghp_… or github_pat_…"
          value={token}
          onChange={(event) => setToken(event.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          className={classNames(inputClass, 'flex-1')}
        />
        <button type="submit" className={primaryButton} disabled={busy || !token.trim()}>
          {busy ? 'Checking…' : submitLabel}
        </button>
      </div>
      {error ? (
        <p id={`${id}-error`} role="alert" className="mt-1.5 text-[12.5px] text-red-600 dark:text-red-400">
          {error}
        </p>
      ) : null}
    </form>
  );
}

export function GitHubAccount({ login, name, avatar }: { login: string; name: string | null; avatar: string }) {
  return (
    <span className="flex min-w-0 items-center gap-3">
      <img src={avatar} alt="" className="h-9 w-9 shrink-0 rounded-full border border-devr-elements-borderColor" />
      <span className="min-w-0">
        <span className="block truncate text-[14px] font-medium text-devr-elements-textPrimary">{name || login}</span>
        <span className="block truncate text-[13px] text-devr-elements-textSecondary">@{login}</span>
      </span>
    </span>
  );
}
