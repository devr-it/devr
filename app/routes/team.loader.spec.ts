import { CLOUD_CODE_PRESENT } from '@devr/cloud/present';
import type { LoaderFunctionArgs } from 'react-router';
import { describe, expect, it } from 'vitest';
import { loader } from './team';

/* /team?tab=connections: Devr Cloud has no such tab (the platform runs AI and hosting), so it goes to Members. */

const owner = { id: 'u1', name: 'Olivia Owner', email: 'owner@example.com', role: 'owner' };
const cloud = { DATABASE_URL: 'postgres://test', TEAM_SECRET_KEY: 'x'.repeat(40), DEVR_EDITION: 'cloud' };

describe.skipIf(!CLOUD_CODE_PRESENT)('the Team page’s address in Devr Cloud', () => {
  it('sends ?tab=connections to the default tab', async () => {
    const answer = (await loader({
      request: new Request('http://localhost/team?tab=connections&invite=1'),
      context: { cloudflare: { env: cloud }, teamUser: owner },
    } as unknown as LoaderFunctionArgs).catch((thrown: unknown) => thrown)) as Response;

    expect(answer.status).toBe(302);
    expect(answer.headers.get('Location')).toBe('/team');
  });
});
