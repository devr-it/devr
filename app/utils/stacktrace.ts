/** Matches a sandbox-hosted URL and captures the path after the host. */
const SANDBOX_URL = /https?:\/\/[^/\s]+\.projectRuntime-api\.io\/([^\s)]+)/g;

/**
 * Rewrites absolute sandbox URLs in a stack trace to their relative paths, so
 * an error reads `src/App.tsx:4:2` instead of a long preview-host address.
 */
export function cleanStackTrace(trace: string): string {
  return trace.replace(SANDBOX_URL, (_whole, path: string) => path);
}
