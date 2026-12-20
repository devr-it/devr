/*
 * DevTools asks for /.well-known/appspecific/com.chrome.devtools.json each time
 * a page opens. Answering with an empty 404 here keeps that probe from showing
 * up as an unmatched-route error in the dev server output.
 */
export function loader() {
  return new Response(null, { status: 404 });
}
