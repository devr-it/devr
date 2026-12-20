import { ClientOnly } from 'remix-utils/client-only';
import { BaseChat } from '~/components/chat/BaseChat';
import { Chat } from '~/components/chat/Chat.client';
import { BuilderPage, builderHandle, builderMeta } from '~/components/layout/BuilderPage';
import { FirstRunOnboarding } from '~/components/onboarding/FirstRunOnboarding';
import { WelcomeTour } from '~/components/onboarding/WelcomeTour';

export const meta = builderMeta;
export const handle = builderHandle;

/*
 * Home: the composer. The server renders the static chat shell and the live
 * chat takes over in the browser, along with the first-run tour. Settings
 * stay in the sidebar rather than on this page.
 */
export default function HomePage() {
  const liveChat = () => <Chat />;
  const tour = () => <WelcomeTour />;

  return (
    <BuilderPage>
      <ClientOnly fallback={<BaseChat />}>{liveChat}</ClientOnly>
      <FirstRunOnboarding />
      <ClientOnly>{tour}</ClientOnly>
    </BuilderPage>
  );
}
