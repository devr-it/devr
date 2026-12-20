import { CLOUD_CODE_PRESENT } from '@devr/cloud/present';
import type { LoaderFunctionArgs } from 'react-router';
import { describe, expect, it } from 'vitest';
import { loader } from './settings';

/*
 * Settings → Models and Settings → Where your apps go: Devr Cloud runs AI and hosting for its
 * customers, so those addresses (and their old names) go to Settings; Community keeps them.
 */

const owner = { id: 'u1', name: 'Olivia Owner', email: 'owner@example.com', role: 'owner', photoVersion: null };
const community = { DATABASE_URL: 'postgres://test', TEAM_SECRET_KEY: 'x'.repeat(40) };
const cloud = { ...community, DEVR_EDITION: 'cloud' };

function open(env: Record<string, unknown>, section: string) {
  return loader({
    params: { section },
    context: { cloudflare: { env }, teamUser: owner },
    request: new Request(`http://localhost/settings/${section}`),
  } as unknown as LoaderFunctionArgs).catch((thrown: unknown) => thrown);
}

describe('settings sections the platform runs', () => {
  it.skipIf(!CLOUD_CODE_PRESENT).each(['models', 'hosting', 'where-your-apps-go'])(
    '/settings/%s goes to Settings in Devr Cloud',
    async (section) => {
      const answer = (await open(cloud, section)) as Response;
      const location = answer.headers.get('Location');
      expect(answer.status).toBe(302);

      // An old name goes to its section first, which then goes to Settings.
      if (location !== '/settings') {
        expect(location).toMatch(/^\/settings\/(models|hosting)$/);
        expect(((await open(cloud, location!.split('/').pop()!)) as Response).headers.get('Location')).toBe(
          '/settings',
        );
      }
    },
  );

  it.each(['models', 'hosting'])('/settings/%s opens in Community', async (section) => {
    expect(await open(community, section)).toMatchObject({ section, cloud: false });
  });
});
