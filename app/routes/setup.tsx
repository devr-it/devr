import { cloudExtension } from '@devr/cloud/extension';
import { data, Form, Link, redirect, useActionData, useLoaderData, useNavigation } from 'react-router';
import type { ActionFunctionArgs, LoaderFunctionArgs, MetaFunction } from 'react-router';
import { WhereAppsGo } from '~/components/hosting/WhereAppsGo';
import { AiCostNote } from '~/components/setup/AiCostNote';
import { MissingSecretKeyNotice, WorkspaceKeyCard } from '~/components/setup/WorkspaceKeyCard';
import { StudioMark } from '~/components/team/StudioMark';
import { Field, FormError, primaryButtonClass, secondaryButtonClass } from '~/components/team/TeamShell';
import { emailBaseUrl, mailContext } from '~/lib/.server/email';
import { sendWelcome } from '~/lib/.server/email/account-mail';
import { createFirstAdmin, sessionCookie } from '~/lib/.server/team/auth';
import { SETUP_LATER_COOKIE } from '~/lib/.server/team/entry';
import { setAiKeysPolicy } from '~/lib/.server/team/member-keys';
import { MIN_PASSWORD_LENGTH } from '~/lib/.server/team/password';
import { hasSecretKey } from '~/lib/.server/team/secrets';
import { requestMeta } from '~/lib/.server/team/security';
import { getTeamEnv, isTeamModeConfigured, withSql } from '~/lib/.server/team/sql';
import { inOrg } from '~/lib/.server/team/tenant';
import { getSetupStatus, invalidateWorkspaceCache, listWorkspaceKeys } from '~/lib/.server/team/workspace-keys';
import { pageTitle } from '~/lib/brand';
import { editionName } from '~/lib/edition';
import { isAdminRole } from '~/lib/team/roles';
import {
  HOSTING_SERVICE_IDS,
  nextStep,
  previousStep,
  resolveSetupStep,
  SETUP_STEPS,
  type SetupStepId,
} from '~/lib/team/setup-steps';
import { WORKSPACE_SERVICES, type WorkspaceKeyStatus } from '~/lib/team/workspace-keys';
import { classNames } from '~/utils/classNames';

/*
 * First-run setup. Step 1 (create the admin) is open to anyone, but only while
 * the workspace has no admin; createFirstAdmin re-checks that under a database
 * lock. Every later step needs a signed-in admin. Revisiting /setup afterwards
 * lets an admin change keys. In Devr Cloud the AI step only says AI is
 * included: the platform's keys are used, so there is no key to enter.
 */

export const meta: MetaFunction = () => [{ title: pageTitle('Set up') }, { name: 'robots', content: 'noindex' }];

const STEPS = SETUP_STEPS;

type StepId = SetupStepId;

const LATER_HOURS = 12;

export async function loader({ request, context }: LoaderFunctionArgs) {
  const env = getTeamEnv(context);

  if (!isTeamModeConfigured(env)) {
    return redirect('/');
  }

  const status = await getSetupStatus(env);
  const user = context.teamUser ?? null;
  const requiresCode = typeof env.SETUP_CODE === 'string' && env.SETUP_CODE.trim().length > 0;
  const aiIncluded = editionName(env) === 'cloud';

  if (!status.hasAdmin) {
    return {
      aiIncluded,
      step: 'account' as StepId,
      status,
      keys: [] as WorkspaceKeyStatus[],
      canSave: false,
      requiresCode,
      minPasswordLength: MIN_PASSWORD_LENGTH,
      userName: '',
    };
  }

  if (!user) {
    throw redirect('/login?next=/setup');
  }

  if (!isAdminRole(user.role)) {
    throw redirect('/');
  }

  const step: StepId = resolveSetupStep(new URL(request.url).searchParams.get('step'), status);

  return {
    aiIncluded,
    step,
    status,
    keys: await listWorkspaceKeys(env),
    canSave: hasSecretKey(env),
    requiresCode,
    minPasswordLength: MIN_PASSWORD_LENGTH,
    userName: user.name,
  };
}

export async function action({ request, context }: ActionFunctionArgs) {
  const env = getTeamEnv(context);

  if (!isTeamModeConfigured(env)) {
    return redirect('/');
  }

  const form = await request.formData();
  const intent = form.get('intent');

  if (intent === 'create-admin') {
    const result = await createFirstAdmin(
      env,
      {
        name: form.get('name'),
        email: form.get('email'),
        password: form.get('password'),
        setupCode: form.get('setupCode'),
      },
      requestMeta(request),
    );

    if (!result.ok) {
      if (result.closed) {
        return redirect('/login?next=/setup');
      }

      // Slow down guessing a setup code a little.
      await new Promise((resolve) => setTimeout(resolve, 300));

      return data(
        {
          error: result.error,
          name: String(form.get('name') ?? '').slice(0, 80),
          email: String(form.get('email') ?? '').slice(0, 320),
        },
        { status: 400 },
      );
    }

    invalidateWorkspaceCache();

    /*
     * Usually nothing is sent here (email is set up later), but a server with SMTP ready welcomes its owner.
     * Nobody was signed in for this request: the email is queued in the person's organization.
     */
    await inOrg(result.user.orgId, () =>
      sendWelcome(mailContext(context), result.user, emailBaseUrl(env as Record<string, unknown>, request)),
    );

    return redirect('/setup?step=ai', { headers: { 'Set-Cookie': sessionCookie(request, result.sessionToken) } });
  }

  if (intent === 'ai-per-person') {
    const user = context.teamUser;

    if (!user || !isAdminRole(user.role)) {
      return redirect('/');
    }

    // Devr Cloud: AI runs on the platform's keys; nobody brings their own.
    if (editionName(env) === 'cloud') {
      return redirect(`/setup?step=${nextStep('ai')}`);
    }

    await withSql(env, (sql) => setAiKeysPolicy(sql, user, 'byok', requestMeta(request)));
    invalidateWorkspaceCache();

    return redirect(`/setup?step=${nextStep('ai')}`);
  }

  if (intent === 'later') {
    const user = context.teamUser;

    if (!user || !isAdminRole(user.role)) {
      return redirect('/');
    }

    return redirect('/', {
      headers: {
        'Set-Cookie': `${SETUP_LATER_COOKIE}=1; Path=/; HttpOnly; SameSite=Lax; Max-Age=${LATER_HOURS * 60 * 60}`,
      },
    });
  }

  return data({ error: 'Unknown action.', name: '', email: '' }, { status: 400 });
}

function Progress({ current }: { current: StepId }) {
  const currentIndex = STEPS.findIndex((step) => step.id === current);

  return (
    <nav aria-label="Setup progress" className="mb-8">
      <p className="mb-3 text-center text-[12px] font-medium uppercase tracking-[0.08em] text-devr-elements-textTertiary">
        Step {currentIndex + 1} of {STEPS.length}
      </p>
      <ol className="flex items-center gap-2">
        {STEPS.map((step, index) => {
          const done = index < currentIndex;
          const active = index === currentIndex;

          return (
            <li
              key={step.id}
              className={classNames('flex items-center gap-2', index < STEPS.length - 1 ? 'flex-1' : '')}
              aria-current={active ? 'step' : undefined}
            >
              <span
                className={classNames(
                  'flex h-6 shrink-0 items-center justify-center gap-1.5 rounded-full text-[12px] font-semibold transition-all duration-300',
                  active ? 'px-2.5' : 'w-6',
                  done || active
                    ? 'bg-accent-500 text-onaccent'
                    : 'bg-devr-elements-background-depth-3 text-devr-elements-textTertiary',
                )}
                title={step.label}
              >
                {done ? <span className="i-ph:check-bold" aria-hidden="true" /> : <span>{index + 1}</span>}
                <span className={active ? 'whitespace-nowrap font-medium' : 'sr-only'}>
                  {step.label}
                  {done ? ' (done)' : null}
                </span>
              </span>
              {index < STEPS.length - 1 ? (
                <span
                  aria-hidden="true"
                  className={classNames(
                    'h-px min-w-3 flex-1 transition-colors duration-300',
                    done ? 'bg-accent-500' : 'bg-devr-elements-borderColor',
                  )}
                />
              ) : null}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

function StepHeader({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <header className="mb-6">
      <h1 className="text-[26px] font-semibold tracking-[-0.03em] text-devr-elements-textPrimary">{title}</h1>
      <p className="mt-1.5 text-[15px] text-devr-elements-textSecondary">{subtitle}</p>
    </header>
  );
}

function AccountStep({ requiresCode, minPasswordLength }: { requiresCode: boolean; minPasswordLength: number }) {
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();
  const busy = navigation.state !== 'idle';

  return (
    <>
      <StepHeader
        title="Welcome to Devr"
        subtitle="Let’s set up your workspace. First, create your account. You’ll be the admin, so you can invite your team later."
      />
      <Form method="post" replace>
        <input type="hidden" name="intent" value="create-admin" />
        <FormError message={actionData?.error} />
        <Field label="Your name" name="name" autoComplete="name" defaultValue={actionData?.name} />
        <Field label="Work email" name="email" type="email" autoComplete="email" defaultValue={actionData?.email} />
        <Field
          label={`Password (at least ${minPasswordLength} characters)`}
          name="password"
          type="password"
          autoComplete="new-password"
          minLength={minPasswordLength}
        />
        {requiresCode ? <Field label="Setup code (from your server)" name="setupCode" autoComplete="off" /> : null}
        <button type="submit" className={primaryButtonClass + ' w-full mt-1'} disabled={busy}>
          {busy ? 'Creating your account…' : 'Create account and continue'}
        </button>
      </Form>
    </>
  );
}

function LaterButton() {
  return (
    <Form method="post">
      <input type="hidden" name="intent" value="later" />
      <button
        type="submit"
        className="text-[13px] text-devr-elements-textSecondary underline underline-offset-2 hover:text-devr-elements-textPrimary"
      >
        Set up later
      </button>
    </Form>
  );
}

function AiStep({
  statuses,
  canSave,
  hasAiKey,
}: {
  statuses: Record<string, WorkspaceKeyStatus>;
  canSave: boolean;
  hasAiKey: boolean;
}) {
  const [primary, ...others] = WORKSPACE_SERVICES.filter((service) => service.group === 'ai');

  const otherConfigured = others.some((service) =>
    service.fields.some((field) => statuses[field.name]?.source !== 'none'),
  );

  return (
    <>
      <StepHeader
        title="Connect an AI model"
        subtitle="Devr uses AI models to plan and build your apps. Choose who pays: each person with their own AI, or one shared key for the whole team."
      />
      {canSave ? null : <MissingSecretKeyNotice />}
      <div className="space-y-4">
        <section className="rounded-[16px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 p-5">
          <h2 className="text-[15px] font-semibold text-devr-elements-textPrimary">Everyone connects their own AI</h2>
          <p className="mt-1 text-[13px] text-devr-elements-textSecondary">
            Nothing to paste now. Each person signs in with OpenRouter, or adds their own Anthropic or OpenAI key, in
            Settings → Models. Their builds are billed to their own account. (A Claude or ChatGPT subscription can’t be
            used by other apps; these are pay-as-you-go.)
          </p>
          <Form method="post" className="mt-4">
            <input type="hidden" name="intent" value="ai-per-person" />
            <button type="submit" className={primaryButtonClass}>
              Each person connects their own
            </button>
          </Form>
        </section>
        <h2 className="pt-2 text-[14px] font-medium text-devr-elements-textSecondary">
          Or share one key with the whole team
        </h2>
        <WorkspaceKeyCard service={primary} statuses={statuses} canSave={canSave} />
        <details className="group rounded-[16px]" open={otherConfigured}>
          <summary className="cursor-pointer list-none text-[14px] font-medium text-devr-elements-textSecondary hover:text-devr-elements-textPrimary flex items-center gap-1.5">
            <span className="i-ph:caret-right transition-transform group-open:rotate-90" aria-hidden="true" />
            Or use Anthropic or OpenAI directly
          </summary>
          <div className="mt-4 space-y-4">
            {others.map((service) => (
              <WorkspaceKeyCard key={service.id} service={service} statuses={statuses} canSave={canSave} compact />
            ))}
          </div>
        </details>
        <AiCostNote />
      </div>
      <footer className="mt-8 flex items-center justify-between gap-3">
        {hasAiKey ? <span /> : <LaterButton />}
        <Link
          to={`/setup?step=${nextStep('ai')}`}
          aria-disabled={!hasAiKey}
          onClick={(event) => {
            if (!hasAiKey) {
              event.preventDefault();
            }
          }}
          className={classNames(primaryButtonClass, hasAiKey ? '' : 'opacity-50 cursor-not-allowed')}
        >
          Continue
        </Link>
      </footer>
      {hasAiKey ? null : (
        <p className="mt-3 text-right text-[12px] text-devr-elements-textTertiary">
          Choose “Each person connects their own”, or save a key, to continue.
        </p>
      )}
    </>
  );
}

/** Fallback wording for the AI step when the platform's keys are used (the Cloud code has its own). */
const AI_INCLUDED = {
  title: 'AI is included',
  subtitle: 'This server runs your builds on its own AI models, so there is no key to add.',
  note: 'Devr picks the right model for each step.',
};

/** An edition that runs AI on the platform's keys: nothing to add here. */
function AiIncludedStep() {
  const copy = cloudExtension.copy.aiIncluded ?? AI_INCLUDED;

  return (
    <>
      <StepHeader title={copy.title} subtitle={copy.subtitle} />
      <section className="rounded-[16px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 p-5">
        <p className="text-[13px] text-devr-elements-textSecondary">{copy.note}</p>
      </section>
      <footer className="mt-8 flex items-center justify-end gap-3">
        <Link to={`/setup?step=${nextStep('ai')}`} className={primaryButtonClass}>
          Continue
        </Link>
      </footer>
    </>
  );
}

function HostingStep() {
  return (
    <>
      <StepHeader
        title="Where your apps go"
        subtitle="When someone presses Publish, where should the app go? Pick for me (recommended) works right away: Devr chooses for each app. You can change this later in Settings."
      />
      <WhereAppsGo variant="setup" />
      <footer className="mt-8 flex flex-wrap items-center justify-between gap-3">
        <Link to={`/setup?step=${previousStep('hosting')}`} className={secondaryButtonClass}>
          Back
        </Link>
        <div className="flex items-center gap-3">
          <Link
            to={`/setup?step=${nextStep('hosting')}`}
            className="text-[13px] text-devr-elements-textSecondary underline underline-offset-2 hover:text-devr-elements-textPrimary"
          >
            Skip for now
          </Link>
          <Link to={`/setup?step=${nextStep('hosting')}`} className={primaryButtonClass}>
            Continue
          </Link>
        </div>
      </footer>
    </>
  );
}

function ConnectionsStep({ statuses, canSave }: { statuses: Record<string, WorkspaceKeyStatus>; canSave: boolean }) {
  return (
    <>
      <StepHeader
        title="Optional connections"
        subtitle="Each one is optional. Skip any you don’t use; you can add them later from the Team page. GitHub and Railway are on the previous step."
      />
      {canSave ? null : <MissingSecretKeyNotice />}
      <div className="space-y-4">
        {WORKSPACE_SERVICES.filter(
          (service) => service.group === 'integration' && !HOSTING_SERVICE_IDS.includes(service.id),
        ).map((service) => (
          <WorkspaceKeyCard key={service.id} service={service} statuses={statuses} canSave={canSave} compact />
        ))}
      </div>
      <footer className="mt-8 flex items-center justify-between gap-3">
        <Link to={`/setup?step=${previousStep('connections')}`} className={secondaryButtonClass}>
          Back
        </Link>
        <Link to="/setup?step=done" className={primaryButtonClass}>
          Continue
        </Link>
      </footer>
    </>
  );
}

function DoneStep({
  name,
  hasAiKey,
  aiPerPerson,
  aiIncluded,
}: {
  name: string;
  hasAiKey: boolean;
  aiPerPerson: boolean;
  aiIncluded: boolean;
}) {
  return (
    <>
      <div className="flex justify-center mb-5" aria-hidden="true">
        <span className="flex h-14 w-14 items-center justify-center rounded-full bg-green-500/12 text-green-600 dark:text-green-400">
          <span className="i-ph:check-bold text-[28px]" />
        </span>
      </div>
      <header className="mb-6 text-center">
        <h1 className="text-[26px] font-semibold tracking-[-0.03em] text-devr-elements-textPrimary">
          {hasAiKey ? 'You’re all set' : 'Almost there'}
          {name ? `, ${name.split(' ')[0]}` : ''}
        </h1>
        <p className="mt-1.5 text-[15px] text-devr-elements-textSecondary">
          {aiPerPerson
            ? 'Your workspace is ready. Connect your own AI, then describe your first app and invite your team.'
            : hasAiKey
              ? 'Your workspace is ready. Describe your first app, then invite your team.'
              : 'Add an AI model key so Devr can build. Everything else is ready.'}
        </p>
      </header>
      <div className="flex flex-col gap-2.5">
        {aiPerPerson ? (
          <a href="/settings/models" className={primaryButtonClass + ' w-full'}>
            Connect your AI
          </a>
        ) : hasAiKey ? (
          <a href="/" className={primaryButtonClass + ' w-full'}>
            Start building
          </a>
        ) : (
          <Link to="/setup?step=ai" className={primaryButtonClass + ' w-full'}>
            Add an AI key
          </Link>
        )}
        <a href="/team" className={classNames(secondaryButtonClass, 'w-full h-11 text-[15px]')}>
          Invite your team
        </a>
        {aiIncluded ? null : (
          <Link
            to="/setup?step=ai"
            className="mt-2 text-center text-[13px] text-devr-elements-textSecondary underline underline-offset-2 hover:text-devr-elements-textPrimary"
          >
            Change workspace keys
          </Link>
        )}
      </div>
    </>
  );
}

export default function SetupRoute() {
  const { step, status, keys, canSave, requiresCode, minPasswordLength, userName, aiIncluded } =
    useLoaderData<typeof loader>();

  const statuses = Object.fromEntries(keys.map((key) => [key.name, key]));

  return (
    <main className="min-h-full w-full overflow-y-auto bg-devr-elements-background-depth-2 bg-[radial-gradient(900px_420px_at_50%_0%,rgba(128,128,128,0.08),transparent_70%)] px-4 py-10 sm:py-14">
      <div
        className={classNames(
          'mx-auto w-full',
          step === 'account' || step === 'done'
            ? 'max-w-[440px]'
            : step === 'hosting'
              ? 'max-w-[720px]'
              : 'max-w-[620px]',
        )}
      >
        <div className="mb-8 flex justify-center">
          <StudioMark size="md" />
        </div>
        <Progress current={step} />
        <div className="studio-glass rounded-[22px] p-6 sm:p-8 shadow-[var(--studio-shadow-lg)]">
          {step === 'account' ? (
            <AccountStep requiresCode={requiresCode} minPasswordLength={minPasswordLength} />
          ) : null}
          {step === 'ai' ? (
            aiIncluded ? (
              <AiIncludedStep />
            ) : (
              <AiStep statuses={statuses} canSave={canSave} hasAiKey={status.hasAiKey} />
            )
          ) : null}
          {step === 'hosting' ? <HostingStep /> : null}
          {step === 'connections' ? <ConnectionsStep statuses={statuses} canSave={canSave} /> : null}
          {step === 'done' ? (
            <DoneStep
              name={userName}
              hasAiKey={status.hasAiKey}
              aiPerPerson={Boolean(status.aiPerPerson)}
              aiIncluded={aiIncluded}
            />
          ) : null}
        </div>
      </div>
    </main>
  );
}
