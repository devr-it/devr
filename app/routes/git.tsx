import type { LoaderFunctionArgs } from 'react-router';
import { ClientOnly } from 'remix-utils/client-only';
import { BaseChat } from '~/components/chat/BaseChat';
import { GitUrlImport } from '~/components/git/GitUrlImport.client';
import { BuilderPage, builderHandle, builderMeta } from '~/components/layout/BuilderPage';

export const meta = builderMeta;
export const handle = builderHandle;

/** Passes the repository address from the URL through to the page. */
export function loader({ params }: LoaderFunctionArgs) {
  return Response.json({ url: params.url });
}

/** /git?url=…: clones a repository into a fresh project; the empty chat shows while it loads. */
export default function GitImportPage() {
  const cloning = () => <GitUrlImport />;

  return (
    <BuilderPage rays>
      <ClientOnly fallback={<BaseChat />}>{cloning}</ClientOnly>
    </BuilderPage>
  );
}
