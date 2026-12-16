import { useStore } from '@nanostores/react';
import { toast } from 'react-toastify';
import { GitHubAccount, GitHubTokenForm } from './GitHubTokenForm';
import { Group, Row, SectionHeader, secondaryButton } from '~/components/settings/ui';
import { confirmAction } from '~/components/ui/ConfirmHost';
import { disconnectGitHub, githubConnection } from '~/lib/github/connection';

/** Hub → Connectors → GitHub. */
export default function GitHubConnector() {
  const connection = useStore(githubConnection);

  return (
    <>
      <SectionHeader
        title="GitHub"
        description="Open projects from your repositories and save projects back to them."
      />

      {connection ? (
        <Group title="Account">
          <Row
            label={
              <GitHubAccount
                login={connection.user.login}
                name={connection.user.name}
                avatar={connection.user.avatar_url}
              />
            }
          >
            <a href={connection.user.html_url} target="_blank" rel="noreferrer" className={secondaryButton}>
              Open GitHub
            </a>
            <button
              type="button"
              className={secondaryButton}
              onClick={async () => {
                const confirmed = await confirmAction({
                  title: 'Disconnect GitHub?',
                  description: 'The token is removed from this browser. Repositories on GitHub are not changed.',
                  confirmLabel: 'Disconnect',
                  destructive: true,
                });

                if (confirmed) {
                  disconnectGitHub();
                  toast.info('GitHub disconnected.');
                }
              }}
            >
              Disconnect
            </button>
          </Row>
        </Group>
      ) : (
        <Group title="Connect">
          <div className="px-5 py-4">
            <GitHubTokenForm onConnected={({ user }) => toast.success(`Connected as @${user.login}.`)} />
          </div>
        </Group>
      )}

      <Group title="What you can do">
        <Row label="Clone a repository" description="On the home page, choose Clone a repo and pick one of yours." />
        <Row
          label="Save a project to GitHub"
          description="In a project, choose Push to GitHub. Devr creates the repository if it does not exist."
        />
      </Group>
    </>
  );
}
