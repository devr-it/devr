/*
 * Why a page has no project runtime, and what it tells the person. The in-browser runtime only
 * works on an isolated page, and browsers isolate pages only over HTTPS or on localhost.
 */

/**
 * - 'none': this server has no in-browser runtime and nobody is signed in to use a sandbox.
 * - 'insecure': plain http on a name or address other than localhost.
 * - 'not-isolated': a secure page the browser did not isolate (or a server that could not be asked).
 * - 'failed': the runtime did not start.
 */
export type RuntimeProblem = 'none' | 'insecure' | 'not-isolated' | 'failed';

/** The self-hosting guide's chapter on HTTPS (README.md, "Put it on a domain"). */
export const HTTPS_GUIDE_URL = 'https://github.com/devr-it/devr#put-it-on-a-domain-https';

/** What keeps the in-browser runtime from starting on this page, or null when it can start. */
export function inBrowserProblem(page: { isSecureContext?: boolean; crossOriginIsolated?: boolean }) {
  if (page.crossOriginIsolated) {
    return null;
  }

  return page.isSecureContext ? 'not-isolated' : 'insecure';
}

export interface RuntimeProblemText {
  title: string;
  detail: string;
  link?: { label: string; url: string };
}

export const RUNTIME_PROBLEM_TEXT: Record<RuntimeProblem, RuntimeProblemText> = {
  none: {
    title: 'Previews aren’t set up here',
    detail: 'Projects run in Devr Sandboxes. Sign in to open this project’s preview.',
  },
  insecure: {
    title: 'Previews need HTTPS or localhost',
    detail: 'This page is open over plain http, so the browser can’t run projects. Open Devr over HTTPS.',
    link: { label: 'How to set up HTTPS', url: HTTPS_GUIDE_URL },
  },
  'not-isolated': {
    title: 'Previews can’t start here',
    detail: 'Reload the page. If that doesn’t help, open Devr in a recent version of Chrome, Edge or Firefox.',
  },
  failed: {
    title: 'The preview couldn’t start',
    detail: 'Check your connection, then reload the page.',
  },
};
