import { redactSecrets } from '~/utils/redact';

/*
 * Last line of defence for error messages: an error answer (4xx/5xx) whose
 * body is short JSON or text is passed through redactSecrets, so a key that a
 * provider echoed back in its error never reaches the browser. Successful
 * answers and streams are left untouched.
 */

const MAX_BYTES = 64 * 1024;

export async function withRedactedErrors(response: Response): Promise<Response> {
  if (response.status < 400 || !response.body) {
    return response;
  }

  const type = response.headers.get('content-type') ?? '';
  const length = Number(response.headers.get('content-length') ?? NaN);

  if (!/json|text\/plain/i.test(type) || (Number.isFinite(length) && length > MAX_BYTES)) {
    return response;
  }

  const text = await response.text();

  if (text.length > MAX_BYTES) {
    return new Response(text, response);
  }

  const redacted = redactSecrets(text);

  if (redacted === text) {
    return new Response(text, { status: response.status, statusText: response.statusText, headers: response.headers });
  }

  const headers = new Headers(response.headers);
  headers.delete('content-length');

  return new Response(redacted, { status: response.status, statusText: response.statusText, headers });
}
