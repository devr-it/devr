import { useEffect, useRef } from 'react';
import { useLoaderData, type LoaderFunctionArgs } from 'react-router';
import { PREVIEW_SANDBOX } from '~/components/workbench/preview-model';

/*
 * /webcontainer/preview/:id, the pop-out preview. An app running in the
 * in-page runtime has no address of its own to open, so the workbench opens
 * this page (see standaloneWindowUrl); it frames the app and reloads it when
 * the builder announces that files changed.
 */

/** BroadcastChannel name shared with the previews store. */
const UPDATES = 'preview-updates';

/** Announcements that should restart the framed app. */
const RESTARTING = ['file-change', 'refresh-preview'];

export async function loader({ params: { id } }: LoaderFunctionArgs) {
  if (!id) {
    throw new Response('Preview ID is required', { status: 400 });
  }

  if (!/^[a-z0-9-]+$/i.test(id)) {
    throw new Response('Invalid preview ID', { status: 400 });
  }

  return Response.json({ previewId: id });
}

/** Address the in-page runtime serves the app with this id at. */
export function inPagePreviewUrl(previewId: string): string {
  return `https://${previewId}.local-credentialless.webcontainer-api.io`;
}

/** Whether a channel message is a restart request meant for this preview. */
export function shouldReload(message: unknown, previewId: string): boolean {
  const note = (message ?? null) as { type?: unknown; previewId?: unknown } | null;

  return (
    typeof note === 'object' &&
    note !== null &&
    note.previewId === previewId &&
    typeof note.type === 'string' &&
    RESTARTING.includes(note.type)
  );
}

export default function PreviewWindow() {
  const { previewId } = useLoaderData<typeof loader>();
  const frameRef = useRef<HTMLIFrameElement>(null);
  const appUrl = inPagePreviewUrl(previewId);

  useEffect(() => {
    if (typeof BroadcastChannel !== 'function') {
      return undefined;
    }

    const updates = new BroadcastChannel(UPDATES);
    const frame = frameRef.current;

    const sayReady = () =>
      updates.postMessage({ type: 'preview-ready', previewId, url: appUrl, timestamp: Date.now() });

    updates.onmessage = ({ data }: MessageEvent) => {
      if (!frame || !shouldReload(data, previewId)) {
        return;
      }

      // Through a blank page first, so the app boots from scratch.
      frame.src = 'about:blank';
      requestAnimationFrame(() => {
        frame.src = appUrl;
      });
    };

    frame?.addEventListener('load', sayReady);
    sayReady();

    return () => {
      frame?.removeEventListener('load', sayReady);
      updates.close();
    };
  }, [previewId, appUrl]);

  return (
    <iframe
      ref={frameRef}
      src={appUrl}
      title="App preview"
      sandbox={PREVIEW_SANDBOX}
      allow="cross-origin-isolated"
      loading="eager"
      className="block w-full h-full border-none"
    />
  );
}
