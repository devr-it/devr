import { useStore } from '@nanostores/react';
import { Suspense, lazy, type ReactNode } from 'react';
import { ClientOnly } from 'remix-utils/client-only';
import { AccountMenuSlot } from './AccountMenu';
import { transcriptModule as transcriptLoader } from '~/components/chat/load-transcript';
import { StudioMark } from '~/components/team/StudioMark';
import { useCloudEdition, useStudioUser } from '~/components/team/StudioRail';
import { ChatDescription as ChatTitle } from '~/lib/persistence/history/ChatDescription.client';
import { chatStore as chatState } from '~/lib/stores/conversation/chat';
import { classNames as cx } from '~/utils/classNames';

// Devr Cloud only: its badge in the top bar. The Community tree has no Cloud code and shows nothing.
const CloudBadge = lazy(() =>
  import('@devr/cloud/ui').then((module) => ({ default: module.HeaderBadge ?? (() => null) })),
);

const ActionButtons = lazy(async () => ({
  default: (await import('./HeaderActionButtons.client')).HeaderActionButtons,
}));

/* Browser-only content that may still be loading: nothing until it is ready. */
function OnClient({ children }: { children: () => ReactNode }) {
  return <ClientOnly>{() => <Suspense fallback={null}>{children()}</Suspense>}</ClientOnly>;
}

/** The bar across the top of the builder: home and projects on the left, the chat's title and actions once it starts. */
export function Header() {
  const { started } = useStore(chatState);
  const railUser = useStudioUser();
  const cloud = useCloudEdition();
  const transcript = useStore(transcriptLoader);
  const showBadge = Boolean(cloud && railUser);
  const actionsReady = Boolean(transcript.component || transcript.failed);

  return (
    <header
      className={cx(
        'h-[var(--header-height)] flex items-center px-5 border-b',
        started ? 'border-devr-elements-borderColor studio-glass !border-x-0 !border-t-0' : 'border-transparent',
      )}
    >
      <div
        className="z-logo flex items-center gap-2 text-devr-elements-textPrimary"
        style={railUser ? { display: 'none' } : undefined}
      >
        <ClientOnly>
          {() => (
            <button
              type="button"
              title="Projects"
              aria-label="Show projects"
              onClick={() => window.dispatchEvent(new Event('studio:toggle-sidebar'))}
              className="inline-flex items-center justify-center w-8 h-8 rounded-[9px] bg-transparent text-devr-elements-textSecondary hover:text-devr-elements-textPrimary hover:bg-devr-elements-background-depth-2 transition-colors"
            >
              <span className="i-ph:sidebar-simple text-lg" />
            </button>
          )}
        </ClientOnly>
        <a href="/" className="flex items-center rounded-lg" aria-label="Devr home">
          <StudioMark />
        </a>
      </div>

      {started ? (
        <>
          {railUser ? (
            <nav aria-label="Breadcrumb" className="flex min-w-0 flex-1 items-center gap-1.5 pr-4 text-[14px]">
              <a
                href="/projects"
                className="shrink-0 rounded-[8px] px-1.5 py-1 text-devr-elements-textSecondary transition-colors hover:bg-devr-elements-background-depth-2 hover:text-devr-elements-textPrimary"
              >
                Projects
              </a>
              <span className="shrink-0 text-devr-elements-textTertiary">/</span>
              <span className="min-w-0 truncate font-medium text-devr-elements-textPrimary">
                <ClientOnly>{() => <ChatTitle />}</ClientOnly>
              </span>
            </nav>
          ) : (
            <span className="px-4 flex-1 text-center truncate text-devr-elements-textPrimary">
              <ClientOnly>{() => <ChatTitle />}</ClientOnly>
            </span>
          )}
          {showBadge ? <OnClient>{() => <CloudBadge />}</OnClient> : null}
          {actionsReady ? <OnClient>{() => <ActionButtons chatStarted />}</OnClient> : null}
          <AccountMenuSlot className="ml-2" />
        </>
      ) : null}

      {started ? null : (
        <div className="ml-auto flex items-center gap-2">
          {showBadge ? <OnClient>{() => <CloudBadge />}</OnClient> : null}
          <AccountMenuSlot />
        </div>
      )}
    </header>
  );
}
