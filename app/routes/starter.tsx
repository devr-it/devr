import type { MetaFunction } from 'react-router';
import { ClientOnly } from 'remix-utils/client-only';
import { StarterTemplateImport } from '~/components/chat/StarterTemplateImport.client';
import { BuilderPage, builderHandle } from '~/components/layout/BuilderPage';
import { LoadingOverlay } from '~/components/ui/LoadingOverlay';

export const meta: MetaFunction = () => [{ title: 'Start a blank app · Devr' }];
export const handle = builderHandle;

/** /starter: seeds a new project from the blank template, then hands over to the chat. */
export default function StarterPage() {
  return (
    <BuilderPage rays>
      <ClientOnly fallback={<LoadingOverlay message="Loading starter template..." />}>
        {() => <StarterTemplateImport />}
      </ClientOnly>
    </BuilderPage>
  );
}
