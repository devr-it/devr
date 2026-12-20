import { useStore } from '@nanostores/react';
import { PushToGitHubButton } from '~/components/github/PushToGitHub';
import { PublishButton } from '~/components/publish/PublishButton.client';
import { ShareButton } from '~/components/publish/ShareButton.client';
import { CollabBar } from '~/components/team/Collab.client';
import { useTeamDefaults } from '~/lib/hooks/useTeamDefaults';
import { workbenchStore } from '~/lib/stores/workspace/workbench';

/**
 * Right-hand side of the top bar. In a team workspace it carries presence, sharing
 * and publishing; on its own it offers a GitHub push once a preview is running.
 * `chatStarted` is accepted for the header's signature but does not change anything.
 */
export function HeaderActionButtons(_props: { chatStarted: boolean }) {
  const team = useTeamDefaults();
  const hasPreview = useStore(workbenchStore.previews).length > 0;

  if (team) {
    return (
      <div className="flex items-center gap-1">
        <CollabBar />
        <ShareButton />
        <PublishButton />
      </div>
    );
  }

  return <div className="flex items-center gap-1">{hasPreview ? <PushToGitHubButton /> : null}</div>;
}
