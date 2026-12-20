import { Link, redirect, useLoaderData } from 'react-router';
import type { LoaderFunctionArgs, MetaFunction } from 'react-router';
import { AiCostNote } from '~/components/setup/AiCostNote';
import { MissingSecretKeyNotice, WorkspaceKeyCard } from '~/components/setup/WorkspaceKeyCard';
import { StudioMark } from '~/components/team/StudioMark';
import { secondaryButtonClass } from '~/components/team/TeamShell';
import { hasSecretKey } from '~/lib/.server/team/secrets';
import { getTeamEnv, isTeamModeConfigured } from '~/lib/.server/team/sql';
import { listWorkspaceKeys, platformAiOnly } from '~/lib/.server/team/workspace-keys';
import { pageTitle } from '~/lib/brand';
import { isAdminRole } from '~/lib/team/roles';
import { WORKSPACE_SERVICES } from '~/lib/team/workspace-keys';

/*
 * Workspace keys (admins): the AI and service keys the whole team shares.
 * Same cards as first-run setup. Values never come back to the browser.
 */

export const meta: MetaFunction = () => [{ title: pageTitle('Workspace keys') }];

export async function loader({ context }: LoaderFunctionArgs) {
  const env = getTeamEnv(context);

  if (!isTeamModeConfigured(env)) {
    return redirect('/');
  }

  const user = context.teamUser;

  if (!user) {
    throw redirect('/login?next=/workspace-keys');
  }

  if (!isAdminRole(user.role)) {
    throw redirect('/team');
  }

  // Devr Cloud runs AI, hosting, email and connections on the platform's accounts: nothing to set here.
  if (platformAiOnly(env as Record<string, unknown>)) {
    throw redirect('/team');
  }

  return { keys: await listWorkspaceKeys(env), canSave: hasSecretKey(env), aiIncluded: platformAiOnly(env) };
}

export default function WorkspaceKeysRoute() {
  const { keys, canSave, aiIncluded } = useLoaderData<typeof loader>();
  const statuses = Object.fromEntries(keys.map((key) => [key.name, key]));

  return (
    <main className="min-h-full w-full bg-devr-elements-background-depth-2 px-4 py-10 overflow-y-auto">
      <div className="mx-auto max-w-3xl space-y-6">
        <a href="/" className="inline-flex" aria-label="Devr home">
          <StudioMark />
        </a>
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-[32px] font-semibold tracking-[-0.03em] text-devr-elements-textPrimary">
              Workspace keys
            </h1>
            <p className="text-sm text-devr-elements-textSecondary max-w-xl">
              Keys your whole team uses. They’re stored encrypted and never shown again; you’ll only see the last four
              characters. Anything set in the server’s own settings takes priority.
            </p>
          </div>
          <Link to="/team" className={secondaryButtonClass}>
            Back to Team
          </Link>
        </header>

        {canSave ? null : <MissingSecretKeyNotice />}

        {aiIncluded ? null : (
          <section aria-labelledby="ai-heading" className="space-y-4">
            <h2 id="ai-heading" className="text-[17px] font-semibold tracking-[-0.02em] text-devr-elements-textPrimary">
              AI models
            </h2>
            <p className="-mt-2 text-[13px] text-devr-elements-textSecondary">
              One OpenRouter key is enough. Already have Anthropic or OpenAI keys? Add them too: Devr uses whatever you
              add and picks the right model for each step.
            </p>
            {WORKSPACE_SERVICES.filter((service) => service.group === 'ai').map((service) => (
              <WorkspaceKeyCard key={service.id} service={service} statuses={statuses} canSave={canSave} />
            ))}
            <AiCostNote />
          </section>
        )}

        <section aria-labelledby="connections-heading" className="space-y-4 pb-10">
          <h2
            id="connections-heading"
            className="text-[17px] font-semibold tracking-[-0.02em] text-devr-elements-textPrimary"
          >
            Connections
          </h2>
          {WORKSPACE_SERVICES.filter((service) => service.group === 'integration').map((service) => (
            <WorkspaceKeyCard key={service.id} service={service} statuses={statuses} canSave={canSave} />
          ))}
        </section>
      </div>
    </main>
  );
}
