import * as fc from 'fast-check';
import { it, expect, describe } from 'vitest';
import * as sb from './starterBuild';
import type { AnyMessage as Msg } from '~/lib/common/messages/conversation';

type State = ReturnType<typeof sb.getStarterBuildProgress>;

const CAP = sb.MAX_STARTER_BUILD_STEPS;

/** The hidden turn the template import sends once the starter files are in place. */
const start = (...moreFlags: string[]): Msg => ({
  role: 'user',
  metadata: { flags: [sb.STARTER_BUILD_FLAG, ...moreFlags] },
  parts: [{ type: 'text', text: 'Now build the thing I originally described.' }],
});

const reply = (...parts: object[]): Msg => ({ role: 'assistant', parts });

let callNo = 0;

const result = (tool: string, output: Record<string, unknown>, state = 'output' + '-available') => ({
  ...{ type: 'tool-' + tool, toolCallId: `call-${(callNo += 1)}` },
  ...{ state, output },
});

const marker = () => ({ type: 'step-start' });
const write = (extra: Record<string, unknown> = {}) => result('workspace_write_file', { written: true, ...extra });
const live = (extra: Record<string, unknown> = {}) => result('workspace_run_command', { previewReady: true, ...extra });

/** `n` steps, each a marker followed by a harmless listing call. */
const busy = (n: number) =>
  Array.from({ length: n }).flatMap(() => [marker(), result('workspace_list_paths', { paths: ['a'] })]);

const read = (...history: Msg[]) => sb.getStarterBuildProgress(history);

const idle: State = { status: 'inactive', edited: false, previewReady: false, steps: 0 };
const fresh: State = { ...idle, status: 'pending' };

describe('starter build detection', () => {
  it('is inactive for an empty history', () => {
    expect(read()).toEqual(idle);
  });

  it('is inactive for a normal request', () => {
    const normal: Msg = { role: 'user', parts: [{ type: 'text', text: 'Make the header sticky' }] };

    expect(read(normal, reply(write())).status).toBe('inactive');
  });

  it('ends once the person types something new after the kickoff', () => {
    const question: Msg = { role: 'user', content: 'Why is the list empty?' };
    const s = read(start(), reply(marker()), question);

    expect(s.status).toBe('inactive');
    expect(sb.getStarterBuildToolChoice(s)).toBe('auto');
    expect(sb.getStarterBuildInstructions(s)).toBe('');
  });

  it('carries on through an automatic continuation', () => {
    const resumeTurn: Msg = {
      role: 'user',
      metadata: { flags: ['hidden', 'auto-continue'] },
      parts: [{ type: 'text', text: 'Keep going.' }],
    };

    const s = read(start('hidden'), reply(marker(), write()), resumeTurn);

    expect(s).toMatchObject({ status: 'pending', edited: true, steps: 1 });
  });

  it('accepts the old unflagged kickoff sentence', () => {
    const oldStyle: Msg = {
      role: 'user',
      content: 'Starter in place. Now that the Template is imported please continue with my original request.',
    };

    expect(read(oldStyle).status).toBe('pending');
  });

  it('accepts the flag delivered through legacy annotations', () => {
    expect(read({ role: 'user', annotations: [sb.STARTER_BUILD_FLAG], content: 'build' }).status).toBe('pending');
  });
});

describe('starter build evidence', () => {
  it('stays pending after words alone', () => {
    expect(read(start(), reply({ type: 'text', text: 'Here is my plan for the app.' }))).toEqual(fresh);
  });

  it('stays pending after reading files only', () => {
    expect(read(start(), reply(result('workspace_read_file', { content: 'abc' }))).status).toBe('pending');
  });

  it('records an edit from a successful write', () => {
    expect(read(start(), reply(write()))).toMatchObject({ status: 'pending', edited: true, previewReady: false });
  });

  it.each(['workspace_patch_file', 'workspace_replace_lines'])('records an edit from a patched %s', (tool) => {
    expect(read(start(), reply(result(tool, { patched: true }))).edited).toBe(true);
  });

  it('needs the right success key for each edit tool', () => {
    const crossed = reply(
      result('workspace_write_file', { patched: true }),
      result('workspace_replace_lines', { written: true }),
    );

    expect(read(start(), crossed).edited).toBe(false);
  });

  it('does not count a delete as an edit', () => {
    expect(read(start(), reply(result('workspace_delete_path', { deleted: true }))).edited).toBe(false);
  });

  it.each(['workspace_run_command', 'workspace_get_process_output'])(
    'records a live preview reported by %s',
    (tool) => {
      expect(read(start(), reply(result(tool, { previewReady: true }))).previewReady).toBe(true);
    },
  );

  it('ignores previewReady from tools that do not run processes', () => {
    expect(read(start(), reply(result('workspace_list_paths', { previewReady: true }))).previewReady).toBe(false);
  });

  it('is ready once an edit and a live preview have both happened, in any reply', () => {
    const s = read(
      start(),
      reply(result('workspace_patch_file', { patched: true })),
      reply(result('workspace_get_process_output', { status: 'running', previewReady: true })),
    );

    expect(s.status).toBe('ready');
    expect(sb.getStarterBuildToolChoice(s)).toBe('auto');
    expect(sb.getStarterBuildInstructions(s)).toBe('');
  });

  it.each([
    ['isError', { isError: true }],
    ['a failing exit code', { exitCode: 127 }],
    ['a negative exit code', { exitCode: -1 }],
  ])('discards results flagged with %s', (_why, failure) => {
    const s = read(start(), reply(write(failure), live(failure)));

    expect(s.edited).toBe(false);
    expect(s.previewReady).toBe(false);
  });

  it('accepts an explicit zero exit code', () => {
    expect(read(start(), reply(live({ exitCode: 0 }))).previewReady).toBe(true);
  });

  it('ignores calls still awaiting output or ending in an error state', () => {
    const s = read(
      start(),
      reply(
        result('workspace_write_file', { written: true }, 'input-available'),
        result('workspace_run_command', { previewReady: true }, 'output-error'),
      ),
    );

    expect(s.edited || s.previewReady).toBe(false);
  });

  it('understands v4 tool-invocation parts', () => {
    const invocation = { toolName: 'workspace_write_file', state: 'result', result: { written: true } };
    const v4 = { type: 'tool-invocation', toolInvocation: invocation };

    expect(read(start(), reply(v4)).edited).toBe(true);
  });

  it('ignores tool parts placed in user messages', () => {
    const misplaced: Msg = { role: 'user', parts: [write()] };

    expect(read(start(), misplaced).status).toBe('inactive');
  });
});

describe('starter build denial', () => {
  it('is denied by an output-denied call', () => {
    expect(read(start(), reply(result('workspace_run_command', {}, 'output-denied'))).status).toBe('denied');
  });

  it('is denied by a denied flag even on an error result', () => {
    const s = read(start(), reply(result('workspace_write_file', { denied: true, isError: true })));

    expect(s.status).toBe('denied');
    expect(sb.getStarterBuildToolChoice(s)).toBe('auto');
  });

  it('wins over an otherwise finished build', () => {
    const s = read(start(), reply(write(), live(), result('workspace_delete_path', { denied: true })));

    expect(s.edited).toBe(true);
    expect(s.previewReady).toBe(true);
    expect(s.status).toBe('denied');
  });
});

describe('starter build steps', () => {
  it('counts every step marker', () => {
    expect(read(start(), reply(marker(), marker(), marker(), marker())).steps).toBe(4);
  });

  it('counts several calls inside one step once', () => {
    const parallel = reply(
      marker(),
      result('workspace_read_file', {}),
      result('workspace_read_file', {}),
      result('project_search', {}),
    );

    expect(read(start(), parallel).steps).toBe(1);
  });

  it('counts a marker-less reply with calls as one step', () => {
    expect(read(start(), reply(result('project_search', {}), result('workspace_list_paths', {}))).steps).toBe(1);
  });

  it('counts a marker-less text reply as zero steps', () => {
    expect(read(start(), reply({ type: 'text', text: 'thinking' })).steps).toBe(0);
  });

  it('adds up steps across replies', () => {
    expect(read(start(), reply(...busy(4)), reply(...busy(1))).steps).toBe(5);
  });

  it('becomes limited at the cap and forbids tools', () => {
    const s = read(start(), reply(...busy(CAP)));

    expect(s.status).toBe('limited');
    expect(sb.getStarterBuildToolChoice(s)).toBe('none');
  });

  it('is still pending just below the cap', () => {
    expect(read(start(), reply(...busy(CAP - 1))).status).toBe('pending');
  });

  it('reports ready rather than limited for a finished build over the cap', () => {
    expect(read(start(), reply(...busy(CAP + 3)), reply(write(), live())).status).toBe('ready');
  });

  it('equals the marker total, and turns limited exactly at the cap', () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 1, max: 5 }), { maxLength: 7 }), (sizes) => {
        const total = sizes.reduce((a, b) => a + b, 0);
        const s = sb.getStarterBuildProgress([start(), ...sizes.map((n) => reply(...busy(n)))]);

        expect(s.steps).toBe(total);
        expect(s.status).toBe(total < CAP ? 'pending' : 'limited');
      }),
    );
  });
});

describe('getStarterBuildToolChoice', () => {
  it.each([
    ['pending', 'required'],
    ['limited', 'none'],
    ['ready', 'auto'],
    ['denied', 'auto'],
    ['inactive', 'auto'],
  ] as const)('gives %s → %s', (status, expected) => {
    expect(sb.getStarterBuildToolChoice({ ...fresh, status })).toBe(expected);
  });
});

describe('getStarterBuildInstructions', () => {
  it('says nothing when inactive or ready', () => {
    expect(sb.getStarterBuildInstructions(idle)).toBe('');
    expect(sb.getStarterBuildInstructions({ ...fresh, status: 'ready', edited: true, previewReady: true })).toBe('');
  });

  it('asks to honour a denial and name what is unfinished', () => {
    const text = sb.getStarterBuildInstructions({ ...fresh, status: 'denied' });

    expect(text).toMatch(/declined/);
    expect(text).toMatch(/unfinished/);
  });

  it('at the cap asks to stop, be honest, and not ask the person to reply', () => {
    const text = sb.getStarterBuildInstructions({ ...fresh, status: 'limited', steps: CAP });

    expect(text).toContain(`${CAP}-step limit`);
    expect(text).toMatch(/Stop using tools/);
    expect(text).toMatch(/do not ask the person to type/);
    expect(text).toMatch(/Do not claim the requested app is complete/);
  });

  it('while pending insists on a real tool call and an early preview', () => {
    const text = sb.getStarterBuildInstructions(read(start()));

    expect(text).toMatch(/make a real tool call/);
    expect(text).toMatch(/Start the app early/);
    expect(text).toMatch(/previewReady/);
  });

  it('reports what has been confirmed so far', () => {
    const text = sb.getStarterBuildInstructions({ ...fresh, edited: false, previewReady: true });

    expect(text).toContain('Confirmed project changes: no');
    expect(text).toContain('Confirmed running preview: yes');
  });

  it('states the remaining budget as the cap minus steps used', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: CAP - 1 }), (used) => {
        expect(sb.getStarterBuildInstructions({ ...fresh, steps: used })).toContain(
          `Steps left for this first build: ${CAP - used}`,
        );
      }),
    );
  });
});
