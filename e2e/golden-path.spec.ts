import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

/*
 * Devr's golden path, end to end, against a running Studio in team mode:
 *
 *   @smoke  (no AI key, about a minute): the Studio answers, first-run setup
 *           creates the admin, Settings opens, Settings → Help reports the
 *           database as working and Copy diagnostics gives a redacted block.
 *   golden  (needs DEVR_E2E_ANTHROPIC_KEY, 10–30 minutes): save the key,
 *           build "a simple to-do list for my team", wait for the preview and
 *           the app check, publish to the built-in app host, open the published
 *           address, add a to-do and check it is still there after a reload.
 *
 * Timeouts are generous because builds are. Only network calls retry; a
 * failed step fails the run so the nightly job can open an issue.
 * See e2e/README.md.
 */

const ADMIN = {
  name: process.env.DEVR_E2E_ADMIN_NAME || 'Golden Path',
  email: process.env.DEVR_E2E_ADMIN_EMAIL || 'golden-path@example.com',
  password: process.env.DEVR_E2E_ADMIN_PASSWORD || 'golden-path-password-1234',
};

const AI_KEY = process.env.DEVR_E2E_ANTHROPIC_KEY?.trim() || '';
const PROMPT = 'a simple to-do list for my team';

const MINUTE = 60_000;

test.describe.configure({ mode: 'serial' });

/* ---------- helpers ---------- */

const NETWORK_ERROR = /ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up|net::ERR_|fetch failed/i;

/** Retries only network failures (connection refused, reset, DNS), never a wrong answer. */
async function retryNetwork<T>(what: string, fn: () => Promise<T>, tries = 4): Promise<T> {
  let lastError: unknown;

  for (let attempt = 1; attempt <= tries; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;

      if (!(error instanceof Error) || !NETWORK_ERROR.test(error.message) || attempt === tries) {
        throw error;
      }

      console.log(`${what}: network error (${error.message.split('\n')[0]}), retrying (${attempt}/${tries - 1})`);
      await new Promise((resolve) => setTimeout(resolve, 2_000 * attempt));
    }
  }

  throw lastError;
}

async function waitForStudio(request: APIRequestContext) {
  await expect
    .poll(
      async () => {
        try {
          return (await request.get('/api/health', { timeout: 10_000 })).status();
        } catch {
          return 0;
        }
      },
      { timeout: 3 * MINUTE, intervals: [1_000, 2_000, 5_000], message: 'The Studio never answered /api/health' },
    )
    .toBe(200);
}

/** Creates the first admin on a fresh database, or signs in as them on later runs. */
async function signIn(page: Page) {
  await retryNetwork('open /setup', () => page.goto('/setup'));

  const create = page.getByRole('button', { name: 'Create account and continue' });
  const signInButton = page.getByRole('button', { name: 'Sign in', exact: true });
  const setupNav = page.getByRole('navigation', { name: 'Setup progress' });

  await expect(create.or(signInButton).or(setupNav).first()).toBeVisible({ timeout: 60_000 });

  if (await create.isVisible()) {
    await page.getByLabel('Your name').fill(ADMIN.name);
    await page.getByLabel('Work email').fill(ADMIN.email);
    await page.getByLabel(/^Password/).fill(ADMIN.password);
    await create.click();
    await page.waitForURL(/\/setup\?step=/, { timeout: 60_000 });

    return;
  }

  if (await signInButton.isVisible()) {
    await page.getByLabel('Email').fill(ADMIN.email);
    await page.getByLabel('Password').fill(ADMIN.password);
    await signInButton.click();
    await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 60_000 });
  }
}

/** The Copy diagnostics text: from the clipboard when the browser allows it, otherwise from the page. */
async function copiedDiagnostics(page: Page): Promise<string> {
  await page.getByRole('button', { name: 'Copy diagnostics' }).click();

  const fromClipboard = await page.evaluate(() => navigator.clipboard.readText()).catch(() => '');

  if (fromClipboard.includes('Devr diagnostics')) {
    return fromClipboard;
  }

  await page.getByText('Show the diagnostics text').click();

  return (await page.getByLabel('Diagnostics').textContent()) ?? '';
}

/* ---------- smoke: no AI key needed ---------- */

test('@smoke the Studio answers its health check', async ({ request }) => {
  await waitForStudio(request);

  const health = await retryNetwork('health', () => request.get('/api/health'));
  expect(health.status()).toBe(200);
  expect(await health.json()).toMatchObject({ status: 'healthy', product: 'devr' });
});

test('@smoke setup creates the admin (or signs them in)', async ({ page }) => {
  await signIn(page);

  // Signed in as an admin: setup shows its steps rather than the account form.
  await retryNetwork('open /setup', () => page.goto('/setup'));
  await expect(page.getByRole('navigation', { name: 'Setup progress' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Create account and continue' })).toHaveCount(0);
});

test('@smoke Settings opens with every section an admin sees', async ({ page }) => {
  await signIn(page);
  await retryNetwork('open /settings', () => page.goto('/settings/account'));

  const nav = page.getByRole('navigation', { name: 'Settings' });

  for (const label of ['Account', 'Models', 'Connectors', 'Where your apps go', 'Usage', 'Help']) {
    await expect(nav.getByRole('link', { name: label, exact: true }).first()).toBeAttached();
  }
});

test('@smoke Settings → Help shows health and copies redacted diagnostics', async ({ page }) => {
  await signIn(page);
  await retryNetwork('open Help', () => page.goto('/settings/help'));

  await expect(page.getByRole('heading', { name: 'Help', exact: true })).toBeVisible();
  await expect(page.getByText('Studio database', { exact: true })).toBeVisible();
  await expect(page.getByText('App host', { exact: true })).toBeVisible();
  await expect(page.getByText('Background worker', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Recent server errors' })).toBeVisible();
  await expect(page.getByRole('link', { name: /Report a bug/ })).toHaveAttribute(
    'href',
    /\/issues\/new\?template=bug_report\.yml$/,
  );

  const report = await retryNetwork('GET /api/help', () => page.request.get('/api/help'));
  expect(report.status()).toBe(200);

  const json = (await report.json()) as {
    teamMode: boolean;
    isAdmin: boolean;
    checks: { id: string; status: string }[];
    recentErrors: unknown[] | null;
  };

  expect(json.teamMode).toBe(true);
  expect(json.isAdmin).toBe(true);
  expect(json.checks.find((check) => check.id === 'database')?.status).toBe('ok');
  expect(Array.isArray(json.recentErrors)).toBe(true);

  // When the app host was started alongside (e2e/serve.sh --apphost), Help must see it.
  if (process.env.DEVR_E2E_EXPECT_APPHOST === '1') {
    expect(json.checks.find((check) => check.id === 'apphost')?.status).toBe('ok');
  }

  const text = await copiedDiagnostics(page);

  expect(text).toContain('### Devr diagnostics');
  expect(text).toMatch(/Version: \S+ \(commit \S+\)/);
  expect(text).toContain('Studio database: OK');
  expect(text).toContain('#### AI keys');
  expect(text).not.toContain(ADMIN.password);
  expect(text).not.toMatch(/postgres(ql)?:\/\//);

  for (const secret of [process.env.TEAM_SECRET_KEY, AI_KEY]) {
    if (secret) {
      expect(text).not.toContain(secret);
    }
  }
});

/* ---------- golden path: needs an AI key ---------- */

test('golden path: build a to-do list, check it, publish it, use it', async ({ page }) => {
  test.skip(
    !AI_KEY,
    'DEVR_E2E_ANTHROPIC_KEY is not set: the AI build, app check and publish were skipped. The smoke part ran.',
  );
  test.setTimeout(50 * MINUTE);

  await signIn(page);

  await test.step('save the AI key', async () => {
    const saved = await retryNetwork('save key', () =>
      page.request.post('/api/workspace-keys', {
        multipart: { intent: 'save', name: 'ANTHROPIC_API_KEY', value: AI_KEY },
      }),
    );

    const body = (await saved.json()) as { ok: boolean; message: string };
    expect(body.ok, `Saving the key: ${body.message}`).toBe(true);
  });

  let chatId = '';

  await test.step('describe the app and wait for the first build', async () => {
    await retryNetwork('open home', () => page.goto('/'));

    const input = page.getByPlaceholder(/Describe what to build or change/);
    await expect(input).toBeVisible({ timeout: 2 * MINUTE });
    await input.fill(PROMPT);
    await input.press('Enter');

    // The address becomes /chat/<id> once the first build has been saved.
    await page.waitForURL(/\/chat\/[^/?#]+/, { timeout: 25 * MINUTE });
    chatId = decodeURIComponent(new URL(page.url()).pathname.split('/chat/')[1] ?? '');
    expect(chatId).not.toBe('');
  });

  await test.step('wait for the preview', async () => {
    const preview = page.locator('iframe[title="preview"]');
    await expect(preview).toBeVisible({ timeout: 15 * MINUTE });
    await expect(page.frameLocator('iframe[title="preview"]').locator('body *').first()).toBeVisible({
      timeout: 5 * MINUTE,
    });
  });

  await test.step('check the app check (QA card)', async () => {
    const card = page.locator('section[aria-label="App check"]');

    // Finished, whatever the result: the dismiss button only shows when the check is done.
    await expect(card.getByRole('button', { name: 'Dismiss the app check' })).toBeVisible({ timeout: 25 * MINUTE });

    const summary = (await card.innerText()).replace(/\s+/g, ' ').trim();
    test.info().annotations.push({ type: 'App check', description: summary });
    console.log(`App check: ${summary}`);

    expect(summary, 'The app check could not run').not.toMatch(/Couldn.t check the app/);
    expect(summary).toMatch(/Checked \d+ things?/);
    expect.soft(summary, 'The app check found problems it could not fix').not.toMatch(/need fixing/);

    // Nothing may still be streaming before publishing.
    await expect(page.getByRole('button', { name: 'Stop generation' })).toHaveCount(0, { timeout: 10 * MINUTE });
  });

  let publishedUrl = '';

  await test.step('publish to the built-in app host', async () => {
    await page.getByRole('button', { name: 'Publish', exact: true }).click();
    await page.getByRole('button', { name: /^Publish (to Dev|new Dev release)$/ }).click({ timeout: 2 * MINUTE });

    await expect
      .poll(
        async () => {
          const response = await page.request.get(`/api/apps?project=${encodeURIComponent(chatId)}`).catch(() => null);

          if (!response?.ok()) {
            return '';
          }

          const state = (await response.json()) as { envs?: { dev?: { url?: string | null } } };

          return state.envs?.dev?.url ?? '';
        },
        { timeout: 10 * MINUTE, intervals: [2_000, 5_000, 10_000], message: 'The app never went live on Dev' },
      )
      .toMatch(/^https?:\/\//);

    const state = (await (await page.request.get(`/api/apps?project=${encodeURIComponent(chatId)}`)).json()) as {
      envs: { dev: { url: string } };
    };
    publishedUrl = state.envs.dev.url;
    test.info().annotations.push({ type: 'Published', description: publishedUrl });
  });

  await test.step('open the published address', async () => {
    const direct = await retryNetwork('GET published app', () => page.request.get(publishedUrl));
    expect(direct.status(), `GET ${publishedUrl}`).toBe(200);

    const response = await retryNetwork('open published app', () => page.goto(publishedUrl));
    expect(response?.status()).toBe(200);
    await getPastSignIn(page, publishedUrl);
  });

  await test.step('add a to-do and see it persist after a reload', async () => {
    const item = `Golden path check ${Date.now()}`;

    const field = page
      .locator('input[type="text"]:visible, input:not([type]):visible, input[type="search"]:visible, textarea:visible')
      .first();
    await expect(field, 'The published app shows no field to type a to-do into').toBeVisible({ timeout: 2 * MINUTE });
    await field.fill(item);
    await field.press('Enter');

    const shown = page.getByText(item).first();

    if (!(await appears(shown, 5_000))) {
      await page
        .getByRole('button', { name: /^(\+\s*)?(add|create|save|new)\b/i })
        .first()
        .click({ timeout: 30_000 });
    }

    await expect(shown).toBeVisible({ timeout: 60_000 });

    await page.waitForTimeout(2_000); // let the write land before reloading
    await retryNetwork('reload published app', () => page.reload());
    await getPastSignIn(page, publishedUrl);
    await expect(page.getByText(item).first(), 'The to-do was gone after a reload').toBeVisible({ timeout: 60_000 });
  });
});

/**
 * Published team tools usually ask people to sign in with Devr: the app
 * sends the browser to the Studio's /app-signin, where Continue approves it
 * (this browser is already signed in to the Studio).
 */
async function getPastSignIn(page: Page, appUrl: string) {
  const appOrigin = new URL(appUrl).origin;

  const signInWithDevr = page
    .getByRole('link', { name: /sign in with devr/i })
    .or(page.getByRole('button', { name: /sign in with devr/i }))
    .first();

  const approve = page.getByRole('button', { name: 'Continue', exact: true });

  // Either the app shows its own "Sign in with Devr" button, or it sends the browser straight to the Studio.
  if (await appears(signInWithDevr.or(approve).first(), 15_000)) {
    if (await signInWithDevr.isVisible()) {
      await signInWithDevr.click();
    }

    if (await appears(approve, 30_000)) {
      await approve.click();
    }
  }

  await page.waitForURL((url) => url.origin === appOrigin, { timeout: 60_000 });
  await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => undefined);
}

/** Waits up to `timeout` for a locator to show; false instead of failing. */
async function appears(locator: ReturnType<Page['locator']>, timeout: number): Promise<boolean> {
  return locator
    .waitFor({ state: 'visible', timeout })
    .then(() => true)
    .catch(() => false);
}
