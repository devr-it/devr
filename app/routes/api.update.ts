import type { ActionFunctionArgs } from 'react-router';
import { getTeamEnv } from '~/lib/.server/team/sql';

/* A running server cannot replace its own code, so this only explains how its owner updates it. */

const DOCKER_STEPS = [
  'Open the folder Devr was installed in (it has docker-compose.yaml)',
  'Run: git pull && docker compose up -d --build',
  'Your projects, accounts and settings stay: they live in the database and .env',
];

const SOURCE_STEPS = [
  'Open the folder Devr was installed in',
  'Run: git pull && pnpm install && pnpm run build',
  'Restart the server',
];

const numbered = (steps: string[]) => steps.map((step, index) => `${index + 1}. ${step}`);

export async function action({ request, context }: ActionFunctionArgs) {
  if (request.method !== 'POST') {
    return Response.json({ error: 'Method not allowed' }, { status: 405 });
  }

  // Set in the Dockerfile.
  const inDocker = (getTeamEnv(context) as { RUNNING_IN_DOCKER?: string }).RUNNING_IN_DOCKER === 'true';

  return Response.json(
    { error: 'Devr is updated on its server.', instructions: numbered(inDocker ? DOCKER_STEPS : SOURCE_STEPS) },
    { status: 400 },
  );
}
