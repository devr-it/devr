import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useSearchParams as useQuery } from 'react-router';
import { toast as notify } from 'react-toastify';
import { ClientOnly as BrowserOnly } from 'remix-utils/client-only';
import { buildCloneImport } from './clone-import';
import { BaseChat as ChatShell } from '~/components/chat/BaseChat';
import { Chat as LiveChat } from '~/components/chat/Chat.client';
import { LoadingOverlay as Busy } from '~/components/ui/LoadingOverlay';
import { useGit as useGitClient } from '~/lib/hooks/useGit';
import { useChatHistory as useHistory } from '~/lib/persistence';
import { createScopedLogger as scopedLogger } from '~/utils/logger';

const log = scopedLogger('GitUrlImport');

const goHome = () => {
  window.location.assign('/');
};

/**
 * The /git?url=… route: clones the repository in the query string once the
 * project runtime and chat history are ready, then opens it as a new chat.
 * Without a url, or when the import fails, it goes back to the homepage.
 */
export function GitUrlImport(): ReactNode {
  const [query] = useQuery();
  const history = useHistory();
  const git = useGitClient();
  const [cloning, setCloning] = useState(true);
  const begun = useRef(false);
  const { importChat } = history;
  const { gitClone } = git;

  useEffect(() => {
    if (begun.current || !history.ready || !git.ready) {
      return;
    }

    begun.current = true;

    const repoUrl = query.get('url');

    if (!repoUrl) {
      goHome();
      return;
    }

    const run = async () => {
      let fetched: Awaited<ReturnType<typeof gitClone>>;

      try {
        fetched = await gitClone(repoUrl);
      } catch (error) {
        // gitClone has already said why in a toast.
        log.error('Clone failed', error);
        setCloning(false);
        goHome();

        return;
      }

      try {
        const { title, messages, metadata } = await buildCloneImport({ repoUrl, ...fetched });
        await importChat(title, messages, metadata);
      } catch (error) {
        log.error('Repository import failed', error);
        notify.error('Could not import that repository');
        goHome();
      } finally {
        setCloning(false);
      }
    };

    void run();
  }, [query, history.ready, git.ready, gitClone, importChat]);

  return (
    <BrowserOnly fallback={<ChatShell />}>
      {() => (
        <>
          <LiveChat />
          {cloning ? <Busy message="Cloning the repository, one moment…" /> : null}
        </>
      )}
    </BrowserOnly>
  );
}
