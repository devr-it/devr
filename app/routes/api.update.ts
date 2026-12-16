import type { ActionFunctionArgs } from 'react-router';

/* A running deployment cannot replace its own code, so this only explains the manual route. */
const MANUAL_STEPS = [
  'Open the folder the app was installed in',
  'Pull the newest code from its source repository',
  'Install dependencies with pnpm install',
  'Rebuild with pnpm run build, then restart the server',
].map((step, index) => `${index + 1}. ${step}`);

export async function action({ request }: ActionFunctionArgs) {
  if (request.method === 'POST') {
    return Response.json(
      { error: 'Updates must be performed manually in a server environment', instructions: MANUAL_STEPS },
      { status: 400 },
    );
  }

  return Response.json({ error: 'Method not allowed' }, { status: 405 });
}
