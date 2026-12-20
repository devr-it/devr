import { isbot } from 'isbot';
import { renderToReadableStream } from 'react-dom/server';
import { ServerRouter, type EntryContext as RouterEntry, type RouterContextProvider } from 'react-router';
import { pageNeedsIsolation } from '~/lib/.server/project-runtime-choice';
import { getTeamEnv } from '~/lib/.server/team/sql';

/*
 * Renders every page on the server as a stream. Crawlers (and SPA-mode
 * builds) get the finished document in one go; people get it as it renders.
 */

/*
 * Projects run in Devr Sandboxes when the server uses them; the page then needs no
 * cross-origin isolation, and must not have it, so previews from the preview domain load.
 * Otherwise the in-page runtime needs an isolated document (`credentialless`, so the
 * preview frame's third-party resources still load). project-runtime-choice.ts decides.
 */
const ISOLATION_HEADERS = {
  'Cross-Origin-Embedder-Policy': 'credentialless',
  'Cross-Origin-Opener-Policy': 'same-origin',
};

export default async function handleRequest(
  request: Request,
  status: number,
  headers: Headers,
  entry: RouterEntry,
  loadContext: Readonly<RouterContextProvider>,
) {
  let finalStatus = status;

  const html = await renderToReadableStream(<ServerRouter context={entry} url={request.url} />, {
    signal: request.signal,
    onError(renderError: unknown) {
      finalStatus = 500;
      console.error(renderError);
    },
  });

  const waitForAll = entry.isSpaMode || isbot(request.headers.get('user-agent') ?? '');

  if (waitForAll) {
    await html.allReady;
  }

  headers.set('content-type', 'text/html');

  if (pageNeedsIsolation(getTeamEnv(loadContext), new URL(request.url).pathname)) {
    for (const [name, value] of Object.entries(ISOLATION_HEADERS)) {
      headers.set(name, value);
    }
  }

  return new Response(html, { status: finalStatus, headers });
}
