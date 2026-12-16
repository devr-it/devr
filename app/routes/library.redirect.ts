import { redirect, type LoaderFunctionArgs } from 'react-router';

/* The Library is now the Hub: /library and /library/studio (old bookmarks) go to /hub and /hub/studio. */
export function loader({ request }: LoaderFunctionArgs) {
  const url = new URL(request.url);
  return redirect(`${url.pathname.replace(/^\/library/, '/hub')}${url.search}`, 301);
}
