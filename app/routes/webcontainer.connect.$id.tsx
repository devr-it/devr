import type { LoaderFunctionArgs } from 'react-router';

const CONNECT_MODULE = 'https://cdn.jsdelivr.net/npm/@webcontainer/api@latest/dist/connect.js';

/** Accepts an http(s) URL and keeps just its origin; anything else is rejected. */
function originOf(candidate: string | null): string | null {
  if (!candidate) {
    return null;
  }

  try {
    const { protocol, origin } = new URL(candidate);
    return protocol === 'http:' || protocol === 'https:' ? origin : null;
  } catch {
    return null;
  }
}

/** Serialises a value for an inline script without letting it close the tag. */
const scriptLiteral = (value: string) => JSON.stringify(value).replace(/</g, '\\u003c');

/**
 * Bridge page the preview tab opens so the in-browser runtime can talk back to
 * the editor window that started it.
 */
export async function loader({ request }: LoaderFunctionArgs) {
  const here = new URL(request.url);
  const editor = originOf(here.searchParams.get('editorOrigin')) ?? here.origin;

  const page = [
    '<!DOCTYPE html>',
    '<html lang="en">',
    '<head><meta charset="UTF-8" /><meta name="viewport" content="width=device-width, initial-scale=1.0" />',
    '<title>Connect to WebContainer</title></head>',
    '<body><script type="module">',
    `import(${scriptLiteral(CONNECT_MODULE)}).then((m) => m.setupConnect({ editorOrigin: ${scriptLiteral(editor)} }));`,
    '</script></body>',
    '</html>',
  ].join('\n');

  return new Response(page, { headers: { 'Content-Type': 'text/html' } });
}
