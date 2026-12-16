/* Helpers for "Sign in with OpenRouter" (OAuth with PKCE). Pure, so they are easy to test. */

const COOKIE = 'sy_openrouter_flow';

function base64url(bytes: Uint8Array): string {
  let text = '';

  for (const byte of bytes) {
    text += String.fromCharCode(byte);
  }

  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function randomToken(size = 32): string {
  return base64url(crypto.getRandomValues(new Uint8Array(size)));
}

export async function pkcePair(): Promise<{ verifier: string; challenge: string }> {
  const verifier = randomToken(48);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));

  return { verifier, challenge: base64url(new Uint8Array(digest)) };
}

export function openRouterAuthUrl({
  callbackUrl,
  challenge,
  state,
}: {
  callbackUrl: string;
  challenge: string;
  state: string;
}): string {
  const params = new URLSearchParams({
    callback_url: callbackUrl,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    key_label: 'Devr',
    state,
  });

  return `https://openrouter.ai/auth?${params.toString()}`;
}

export interface FlowState {
  state: string;
  verifier: string;
  userId: string;
}

export function flowCookie(flow: FlowState, path: string, secure: boolean): string {
  const value = [flow.state, flow.verifier, flow.userId].map(encodeURIComponent).join('.');
  return `${COOKIE}=${value}; Path=${path}; HttpOnly; SameSite=Lax; Max-Age=600${secure ? '; Secure' : ''}`;
}

export function clearFlowCookie(path: string, secure: boolean): string {
  return `${COOKIE}=; Path=${path}; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`;
}

export function readFlowCookie(header: string | null): FlowState | null {
  const raw = header
    ?.split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${COOKIE}=`))
    ?.slice(COOKIE.length + 1);

  const parts = raw ? raw.split('.').map(decodeURIComponent) : [];

  return parts.length === 3 && parts.every(Boolean) ? { state: parts[0], verifier: parts[1], userId: parts[2] } : null;
}
