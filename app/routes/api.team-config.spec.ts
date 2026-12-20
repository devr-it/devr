import { CLOUD_CODE_PRESENT } from '@devr/cloud/present';
import type { LoaderFunctionArgs } from 'react-router';
import { describe, expect, it } from 'vitest';
import { loader } from './api.team-config';

/* The team's AI settings for the browser say whether personal keys apply (never in Devr Cloud). */

const config = async (env: Record<string, unknown>) =>
  (await (
    await loader({
      request: new Request('http://localhost/api/team-config'),
      context: { cloudflare: { env } },
    } as unknown as LoaderFunctionArgs)
  ).json()) as { platformKeysOnly?: boolean };

describe('/api/team-config', () => {
  it('Community: personal keys apply', async () => {
    expect(await config({ DATABASE_URL: 'postgres://test', ANTHROPIC_API_KEY: 'k' })).toMatchObject({
      platformKeysOnly: false,
    });
  });

  it.skipIf(!CLOUD_CODE_PRESENT)('Devr Cloud: AI runs on the platform’s keys only', async () => {
    expect(
      await config({ DATABASE_URL: 'postgres://test', ANTHROPIC_API_KEY: 'k', DEVR_EDITION: 'cloud' }),
    ).toMatchObject({ platformKeysOnly: true });
  });
});
