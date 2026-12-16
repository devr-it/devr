import type { TeamUser } from '~/lib/.server/team/auth';
import type { DevrCloudflare } from '~/lib/cloudflare-context';

/*
 * The fields workers/app.ts sets on the context each loader and action gets.
 * React Router 8 hands routes a RouterContextProvider (AppLoadContext is gone),
 * so they are merged into that class. Keep the empty export at the bottom: as a
 * plain script this block would replace 'react-router' rather than extend it.
 */
declare module 'react-router' {
  interface RouterContextProvider {
    cloudflare: DevrCloudflare;

    /** The member the team gate let in; null when team mode is off. */
    teamUser?: TeamUser | null;
  }
}

export {};
