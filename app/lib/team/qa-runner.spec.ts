import { describe, expect, it } from 'vitest';
import type { QaCheck, QaPlan } from './qa-plan';
import { QaCommandError, QaPageChangedError, QaTimeoutError, type QaArgs, type QaCommand } from './qa-protocol';
import { qaEvidence } from './qa-report';
import { BROWSER_DIALOG_NOTE, DATA_NOT_PROTECTED_NOTE, describeStep, runQaPlan, type QaDriver } from './qa-runner';

/*
 * A fake app: a list of items on one page, a form that adds them, and knobs
 * for the ways real apps break.
 */
function fakeApp(
  options: {
    saves?: 'server' | 'browser' | 'nowhere';
    crashOnSubmit?: boolean;

    /** Deleting asks with the browser's own confirm(). */
    browserConfirm?: boolean;
    wide?: number;
    hang?: QaCommand;
    missing?: string[];

    /** reload(): the page loads again but its agent never says it is ready. */
    reloadNeverReady?: boolean;

    /** The storage copy can't be made. */
    storageFails?: boolean;

    /** A click on this name loads a new page (a form post) before the agent can answer. */
    navigatesOn?: string;
  } = {},
) {
  let items: string[] = [];
  let saved: string[] = [];
  let draft = '';
  let width = 1280;

  const log = {
    errors: [] as string[],
    console: [] as string[],
    failed: [] as string[],
    writes: [] as string[],
    storage: [] as string[],
    dialogs: [] as string[],
  };

  const calls: string[] = [];
  const storageOps: string[] = [];

  const driver: QaDriver = {
    async send(cmd: QaCommand, args: QaArgs = {}) {
      calls.push(cmd);

      if (cmd === options.hang) {
        return new Promise(() => undefined);
      }

      switch (cmd) {
        case 'storage':
          storageOps.push(String(args.op));

          if (options.storageFails) {
            throw new QaCommandError('QuotaExceededError');
          }

          return {};
        case 'ping':
          return { path: '/' };
        case 'snapshot':
          return { blank: false, text: items.join(' ') };
        case 'findText': {
          const found = items.some((item) => item.includes(String(args.text)));
          return { found };
        }
        case 'click':
          if (options.navigatesOn && String(args.name).includes(options.navigatesOn)) {
            items.push(draft);
            saved = [...items];
            throw new QaPageChangedError('click');
          }

          if (options.missing?.some((name) => String(args.name).includes(name))) {
            throw new Error(`NOT_FOUND: no button or link named "${String(args.name)}"`);
          }

          if (/Delete/.test(String(args.name))) {
            if (options.browserConfirm) {
              log.dialogs.push('confirm: Delete this item?');
            }

            items = items.filter((item) => !item.includes(String(args.near)));
          }

          return { clicked: args.name };
        case 'fillForm':
          draft = String(args.value);
          return { filled: ['Title'] };
        case 'submit':
          if (options.crashOnSubmit) {
            log.errors.push("TypeError: Cannot read properties of undefined (reading 'map')");
            return { submitted: 'form' };
          }

          items.push(draft);

          if (options.saves === 'server' || !options.saves) {
            saved = [...items];
            log.writes.push('POST /api/items 201');
          } else if (options.saves === 'browser') {
            log.storage.push('items');
          }

          return { submitted: 'form' };
        case 'diagnostics': {
          const copy = JSON.parse(JSON.stringify(log));

          if (args.reset) {
            Object.values(log).forEach((list) => list.splice(0));
          }

          return copy;
        }
        case 'layout':
          return {
            scrollWidth: options.wide && width < 500 ? options.wide : width,
            viewportWidth: width,
            wide: ['table.grid is 640px wide'],
          };
        case 'request':
          return { status: 200, body: '{"ok":true}' };
        case 'contrast':
          return { checked: 10, low: [], lowCount: 0 };
        case 'validation':
          return { hasForm: true, invalid: 1, ariaInvalid: 0, alerts: [] };
        default:
          return {};
      }
    },
    async open() {
      return undefined;
    },
    async reload() {
      if (options.reloadNeverReady) {
        throw new QaTimeoutError('the page to load', 20_000);
      }

      // Only what the server kept survives a reload.
      items = options.saves === 'server' || !options.saves ? [...saved] : options.saves === 'browser' ? [...items] : [];
    },
    async setViewport(next: number) {
      width = next;
    },
    async setScheme() {
      return undefined;
    },
  };

  return { driver, calls, storageOps };
}

const check = (id: string, steps: QaCheck['steps'], kind: QaCheck['kind'] = 'flow'): QaCheck => ({
  id,
  title: id,
  kind,
  steps,
  source: 'model',
});

const flow = check('add-item', [
  { do: 'goto', path: '/' },
  { do: 'fillForm', value: '{token}' },
  { do: 'submit' },
  { do: 'expectText', text: '{token}' },
  { do: 'expectSavedOnServer' },
  { do: 'reload' },
  { do: 'expectText', text: '{token}' },
  { do: 'click', name: 'Delete', near: '{token}' },
  { do: 'expectText', text: '{token}', absent: true },
  { do: 'expectNoErrors' },
]);

const plan = (...checks: QaCheck[]): QaPlan => ({ checks, source: 'model' });

describe('QA runner', () => {
  it('passes a working create → list → reload → delete flow', async () => {
    const { driver } = fakeApp();
    const report = await runQaPlan(plan(flow), driver, { files: {} });

    expect(report.results).toEqual([{ id: 'add-item', title: 'add-item', kind: 'flow', status: 'passed' }]);
    expect(report.scope).toBe('full');
  });

  it('fails with evidence when data is kept only in the browser', async () => {
    const { driver } = fakeApp({ saves: 'browser' });
    const [result] = (await runQaPlan(plan(flow), driver, { files: {} })).results;

    expect(result.status).toBe('failed');
    expect(result.evidence).toMatchObject({
      step: 'Check it was saved by the server',
      observed: expect.stringContaining('only in this browser (localStorage: items)'),
    });
  });

  it('fails a flow that works but asks through the browser’s own dialog', async () => {
    const { driver } = fakeApp({ browserConfirm: true });
    const report = await runQaPlan(plan(flow), driver, { files: {} });
    const [result] = report.results;

    expect(result).toMatchObject({ status: 'failed', note: BROWSER_DIALOG_NOTE });
    expect(result.evidence?.observed).toContain('confirm: Delete this item?');
    expect(qaEvidence(report)).toContain('own pop-up');
  });

  it('fails when the item is gone after a reload', async () => {
    const { driver } = fakeApp({ saves: 'nowhere' });

    const noServerCheck = check(
      'saved',
      flow.steps.filter((step) => step.do !== 'expectSavedOnServer'),
      'persistence',
    );

    const [result] = (await runQaPlan(plan(noServerCheck), driver, { files: {}, random: () => 0.5 })).results;

    expect(result.status).toBe('failed');
    expect(result.evidence?.step).toBe('Check “Devr test 54999” is shown');
    expect(result.evidence?.observed).toContain("It isn't there");
  });

  it('fails a check when the app throws, and includes the console errors', async () => {
    const { driver } = fakeApp({ crashOnSubmit: true });
    const [result] = (await runQaPlan(plan(flow), driver, { files: {} })).results;

    expect(result.status).toBe('failed');
    expect(result.evidence?.consoleErrors[0]).toContain('Cannot read properties of undefined');
  });

  it('skips (not fails) a soft step whose target is a guess, and moves past optional ones', async () => {
    const { driver } = fakeApp({ missing: ['Settings', 'New'] });

    const report = await runQaPlan(
      plan(
        check(
          'screen',
          [{ do: 'goto', path: '/' }, { do: 'click', name: 'Settings', soft: true }, { do: 'expectNotBlank' }],
          'screen',
        ),
        check(
          'optional',
          [{ do: 'goto', path: '/' }, { do: 'click', name: 'New', optional: true }, { do: 'expectNotBlank' }],
          'screen',
        ),
        check(
          'hard',
          [
            { do: 'goto', path: '/' },
            { do: 'click', name: 'Settings' },
          ],
          'screen',
        ),
      ),
      driver,
      { files: {} },
    );

    expect(report.results.map((result) => result.status)).toEqual(['skipped', 'passed', 'failed']);
    expect(report.results[0].note).toContain('Couldn\'t find a button or link named "Settings"');
  });

  it('measures phone width and reports what spills over', async () => {
    const { driver } = fakeApp({ wide: 640 });

    const mobile = check(
      'mobile',
      [{ do: 'viewport', width: 375 }, { do: 'goto', path: '/' }, { do: 'expectNoOverflow' }],
      'mobile',
    );

    const [result] = (await runQaPlan(plan(mobile), driver, { files: {} })).results;

    expect(result.status).toBe('failed');
    expect(result.evidence?.observed).toContain('640px wide');
  });

  it('never hangs: a step without an answer is not checked (not an app failure) and the run goes on', async () => {
    const { driver } = fakeApp({ hang: 'layout' });
    const mobile = check('mobile', [{ do: 'viewport', width: 375 }, { do: 'expectNoOverflow' }], 'mobile');

    const report = await runQaPlan(
      plan(mobile, check('load', [{ do: 'goto', path: '/' }, { do: 'expectNotBlank' }], 'load')),
      driver,
      {
        files: {},
        stepTimeoutMs: 50,
      },
    );

    expect(report.results[0]).toMatchObject({
      status: 'skipped',
      note: expect.stringMatching(/^Not checked: the page didn't answer .*No answer/),
    });
    expect(report.results[0].evidence).toBeUndefined();
    expect(report.results[1].status).toBe('passed');
  });

  it('a reload step passes once the reloaded page reports ready, even when that takes longer than other steps', async () => {
    const { driver } = fakeApp();
    const slowReload = driver.reload.bind(driver);

    // The page takes 120ms to come back; ordinary steps get 50ms, page loads their own longer budget.
    driver.reload = async () => {
      await new Promise((resolve) => setTimeout(resolve, 120));
      await slowReload();
    };

    const [result] = (await runQaPlan(plan(flow), driver, { files: {}, stepTimeoutMs: 50, navTimeoutMs: 1000 }))
      .results;

    expect(result.status).toBe('passed');
  });

  it('reports a reload the tester got no answer to as not checked, so no fix round starts', async () => {
    const { driver } = fakeApp({ reloadNeverReady: true });
    const [result] = (await runQaPlan(plan(flow), driver, { files: {} })).results;

    expect(result).toMatchObject({ status: 'skipped', note: expect.stringContaining('Reload the page') });
    expect(result.evidence).toBeUndefined();
  });

  it('counts an action that loads a new page (a form post) as done', async () => {
    const { driver } = fakeApp({ navigatesOn: 'Save' });

    const posted = check('post', [
      { do: 'goto', path: '/' },
      { do: 'fillForm', value: '{token}' },
      { do: 'click', name: 'Save' },
      { do: 'expectText', text: '{token}' },
    ]);

    expect((await runQaPlan(plan(posted), driver, { files: {} })).results[0].status).toBe('passed');
  });

  it('keeps a copy of the browser storage before checks that change things and puts it back after', async () => {
    const { driver, storageOps } = fakeApp();
    await runQaPlan(plan(flow), driver, { files: {} });

    expect(storageOps).toEqual(['save', 'restore']);

    const readOnly = fakeApp();
    await runQaPlan(
      plan(check('load', [{ do: 'goto', path: '/' }, { do: 'expectNotBlank' }], 'load')),
      readOnly.driver,
      {
        files: {},
      },
    );
    expect(readOnly.storageOps).toEqual([]);
  });

  it("skips checks that change things when the app's data couldn't be protected, and still runs the rest", async () => {
    const load = check('load', [{ do: 'goto', path: '/' }, { do: 'expectNotBlank' }], 'load');

    const blocked = fakeApp();

    const report = await runQaPlan(plan(flow, load), blocked.driver, {
      files: {},
      writesBlocked: DATA_NOT_PROTECTED_NOTE,
    });

    expect(report.results.map((result) => [result.status, result.note])).toEqual([
      ['skipped', DATA_NOT_PROTECTED_NOTE],
      ['passed', undefined],
    ]);
    expect(blocked.calls).not.toContain('fillForm');

    // The same when the browser storage copy can't be made.
    const noCopy = fakeApp({ storageFails: true });
    const second = await runQaPlan(plan(flow, load), noCopy.driver, { files: {} });

    expect(second.results.map((result) => result.status)).toEqual(['skipped', 'passed']);
    expect(noCopy.calls).not.toContain('fillForm');
  });

  it('stops starting checks when the run budget is spent', async () => {
    const { driver } = fakeApp();

    let clock = 0;

    const report = await runQaPlan(plan(flow, check('later', [{ do: 'goto', path: '/' }])), driver, {
      files: {},
      budgetMs: 100,
      now: () => (clock += 80),
    });

    expect(report.results[1]).toMatchObject({ status: 'skipped', note: 'Not checked: ran out of time.' });
    expect(report.timedOut).toBe(true);
  });

  it('re-runs only the listed checks, and lists criteria with no steps as not checked', async () => {
    const { driver } = fakeApp();
    const criterion = check('criterion', [], 'criterion');
    const recheck = await runQaPlan(plan(flow, criterion), driver, { files: {}, only: ['criterion'] });

    expect(recheck.scope).toBe('recheck');
    expect(recheck.results).toEqual([
      {
        id: 'criterion',
        title: 'criterion',
        kind: 'criterion',
        status: 'skipped',
        note: 'Not checked automatically yet.',
      },
    ]);
  });

  it('checks for empty-list messages in the code', async () => {
    const { driver } = fakeApp();
    const empty = check('empty', [{ do: 'expectEmptyStateInCode' }], 'empty-state');

    expect(
      (
        await runQaPlan(plan(empty), driver, {
          files: { 'src/List.tsx': 'items.length === 0 ? <p>No items yet</p> : null' },
        })
      ).results[0].status,
    ).toBe('passed');
    expect(
      (await runQaPlan(plan(empty), driver, { files: { 'src/List.tsx': 'items.map(x => x)' } })).results[0].status,
    ).toBe('failed');
  });

  it('describes every step in plain language', () => {
    expect(describeStep({ do: 'click', name: 'Delete|Remove', near: 'Milk' })).toBe('Click “Delete” next to “Milk”');
    expect(describeStep({ do: 'viewport', width: 375 })).toBe('Use a 375px wide screen');
  });
});
