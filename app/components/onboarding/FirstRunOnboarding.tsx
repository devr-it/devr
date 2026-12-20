import jsCookie from 'js-cookie';
import { lazy, Suspense, useEffect, useState } from 'react';
import { useCloudEdition } from '~/components/team/StudioRail';
import { getTeamDatabase, hasChats, openDatabase } from '~/lib/persistence/storage/db';

/* Set once the setup dialog is done (or found unnecessary), so it never shows again. */
const SETUP_DONE_FLAG = 'devr_onboarding_completed';

/* Any of these local settings means the person has used Devr before. */
const EARLIER_SETTINGS = ['devr_theme', 'provider_settings', 'devr_user_profile'];

const SetupDialog = lazy(() => import('./OnboardingDialog'));

const markSetupDone = () => localStorage.setItem(SETUP_DONE_FLAG, 'true');

function setupSkippedByUrl(): boolean {
  const query = new URL(window.location.href).searchParams;
  return ['skipOnboarding', 'smokeTest'].some((flag) => query.get(flag) === 'true');
}

function hasSavedUsername(): boolean {
  const raw = localStorage.getItem('devr_profile');

  if (!raw) {
    return false;
  }

  return Boolean((JSON.parse(raw) as { username?: string }).username);
}

function looksConfigured(): boolean {
  return (
    hasSavedUsername() ||
    EARLIER_SETTINGS.some((name) => localStorage.getItem(name) !== null) ||
    jsCookie.get('apiKeys') !== undefined
  );
}

async function anyLocalProjects(): Promise<boolean> {
  const database = await openDatabase();

  if (!database) {
    return false;
  }

  try {
    return await hasChats(database);
  } finally {
    database.close();
  }
}

/* Decides once per load whether a brand-new person should see the setup dialog. */
export function FirstRunOnboarding() {
  const [showSetup, setShowSetup] = useState(false);

  // Devr Cloud: AI is included (the platform's keys), so there is no provider key to ask for.
  const cloud = useCloudEdition();

  useEffect(() => {
    if (cloud || setupSkippedByUrl() || localStorage.getItem(SETUP_DONE_FLAG)) {
      return undefined;
    }

    let stale = false;

    (async () => {
      // Team mode: the admin already configured AI on the server, so there is nothing to set up.
      if ((await getTeamDatabase()) || looksConfigured()) {
        markSetupDone();
        return;
      }

      const returning = await anyLocalProjects();

      if (stale) {
        return;
      }

      if (returning) {
        markSetupDone();
      } else {
        setShowSetup(true);
      }
    })().catch((reason: unknown) => {
      console.error('First-run check failed; showing setup:', reason);

      if (!stale) {
        setShowSetup(true);
      }
    });

    return () => {
      stale = true;
    };
  }, [cloud]);

  if (!showSetup) {
    return null;
  }

  const finish = () => {
    markSetupDone();
    setShowSetup(false);
  };

  return (
    <Suspense fallback={null}>
      <SetupDialog onComplete={finish} />
    </Suspense>
  );
}
