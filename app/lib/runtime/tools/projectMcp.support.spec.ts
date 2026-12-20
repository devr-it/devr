import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  appendOutput,
  describeExit,
  errorText,
  findRelatedFiles,
  installGateVerdict,
  isDependencyPath,
  isNotFoundError,
  isNpmInstallMetadata,
  listProjectEntries,
  normalizeRunCommand,
  OUTPUT_TRUNCATION_MARKER,
  renderOutput,
  resolveProjectPath,
  toolFailure,
  toolSuccess,
} from './projectMcp.support';

describe('resolveProjectPath', () => {
  it.each([
    ['src/App.tsx', 'src/App.tsx'],
    ['./src/App.tsx', 'src/App.tsx'],
    ['  src/App.tsx  ', 'src/App.tsx'],
    ['src\\components\\Card.tsx', 'src/components/Card.tsx'],
    ['src//lib/', 'src/lib'],
    ['src/../lib/a.ts', 'lib/a.ts'],
    ['/home/project/src/App.tsx', 'src/App.tsx'],
  ])('resolves %j to %j', (input, relative) => {
    expect(resolveProjectPath(input)).toEqual({ relative, absolute: `/home/project/${relative}` });
  });

  it.each(['', '.', './', '/home/project', '/home/project/'])('treats %j as the root only when allowed', (input) => {
    expect(resolveProjectPath(input || '.', true)).toEqual({ relative: '.', absolute: '/home/project' });

    if (input) {
      expect(() => resolveProjectPath(input)).toThrow('Invalid project path');
    }
  });

  it.each(['../secret', 'src/../../secret', '/home/project/../secret', '/home/project-other/x', '/etc/passwd'])(
    'refuses %j as outside the project',
    (input) => {
      expect(() => resolveProjectPath(input, true)).toThrow(`Path must stay inside the project: ${input}`);
    },
  );

  it.each([undefined, 42, '   ', 'a\0b'])('requires a non-empty string without NUL (%j)', (input) => {
    expect(() => resolveProjectPath(input)).toThrow('A non-empty project-relative path is required.');
  });

  it('never resolves outside the project, whatever the input', () => {
    fc.assert(
      fc.property(fc.string(), (input) => {
        try {
          const { relative, absolute } = resolveProjectPath(input, true);
          expect(absolute === '/home/project' || absolute.startsWith('/home/project/')).toBe(true);
          expect(relative.split('/')).not.toContain('..');
        } catch (error) {
          expect(error).toBeInstanceOf(Error);
        }
      }),
    );
  });
});

describe('dependency paths', () => {
  it.each([
    ['node_modules', true],
    ['node_modules/react/index.js', true],
    ['packages/ui/node_modules/x', true],
    ['my_node_modules/x', false],
    ['src/node_modules_list.ts', false],
  ])('%s is a dependency path: %s', (relative, expected) => {
    expect(isDependencyPath(relative)).toBe(expected);
  });

  it('recognises npm install metadata at any depth', () => {
    expect(isNpmInstallMetadata('node_modules/.package-lock.json')).toBe(true);
    expect(isNpmInstallMetadata('apps/web/node_modules/.package-lock.json')).toBe(true);
    expect(isNpmInstallMetadata('package-lock.json')).toBe(false);
  });
});

describe('listProjectEntries', () => {
  const entries = {
    '/home/project/src': { type: 'folder' as const },
    '/home/project/src/App.tsx': { type: 'file' as const },
    '/home/project/srcset/x.ts': { type: 'file' as const },
    '/home/project/node_modules/a.js': { type: 'file' as const },
    '/elsewhere/file.ts': { type: 'file' as const },
    '/home/project/gone.ts': undefined,
  };

  it('lists the root without dependencies, outside paths or removed entries', () => {
    expect(listProjectEntries(entries, '.', 10)).toEqual({
      entries: [
        { path: 'src', type: 'folder' },
        { path: 'src/App.tsx', type: 'file' },
        { path: 'srcset/x.ts', type: 'file' },
      ],
      truncated: false,
    });
  });

  it('matches a directory prefix by whole segments', () => {
    expect(listProjectEntries(entries, 'src', 10).entries.map((entry) => entry.path)).toEqual(['src', 'src/App.tsx']);
  });

  it('marks a listing cut at its limit', () => {
    expect(listProjectEntries(entries, '.', 2)).toMatchObject({ truncated: true, entries: [{}, {}] });
    expect(listProjectEntries(entries, '.', 3).truncated).toBe(false);
  });
});

describe('findRelatedFiles', () => {
  const file = { type: 'file' as const };

  it('scores a shared stem above a shared directory and orders ties by path', () => {
    const entries = {
      '/home/project/src/Card.tsx': file,
      '/home/project/src/Card.test.tsx': file,
      '/home/project/src/Badge.tsx': file,
      '/home/project/src/Avatar.tsx': file,
      '/home/project/styles/card.css': file,
      '/home/project/src/card': { type: 'folder' as const },
    };

    expect(findRelatedFiles(entries, 'src/Card.tsx', 10)).toEqual({
      related: [
        { path: 'styles/card.css', reasons: ['same filename stem'] },
        { path: 'src/Avatar.tsx', reasons: ['same directory'] },
        { path: 'src/Badge.tsx', reasons: ['same directory'] },
        { path: 'src/Card.test.tsx', reasons: ['same directory'] },
      ],
      truncated: false,
    });
  });

  it('gives both reasons to a same-stem file in the same directory', () => {
    const entries = { '/home/project/a/x.ts': file, '/home/project/a/x.css': file };

    expect(findRelatedFiles(entries, 'a/x.ts', 5).related).toEqual([
      { path: 'a/x.css', reasons: ['same directory', 'same filename stem'] },
    ]);
  });

  it('reports truncation only when results were actually dropped', () => {
    const entries = { '/home/project/a/x.ts': file, '/home/project/a/y.ts': file, '/home/project/a/z.ts': file };

    expect(findRelatedFiles(entries, 'a/x.ts', 2).truncated).toBe(false);
    expect(findRelatedFiles(entries, 'a/x.ts', 1)).toMatchObject({ truncated: true, related: [{ path: 'a/y.ts' }] });
  });
});

describe('normalizeRunCommand', () => {
  it.each([
    ['npm run dev', 'npm run dev'],
    ['  npm run dev  ', 'npm run dev'],
    ['cd /home/project && npm run dev', 'npm run dev'],
    ["cd '/home/project' && npm run dev", 'npm run dev'],
    ['cd "/home/project"&&npm run dev', 'npm run dev'],
    ['cd /home/project/app && npm run dev', 'cd /home/project/app && npm run dev'],
  ])('%j compares as %j', (command, normalized) => {
    expect(normalizeRunCommand(command)).toBe(normalized);
  });
});

describe('command output', () => {
  it('keeps everything while under the limit', () => {
    const buffer = appendOutput(appendOutput({ tail: '', truncated: false }, 'one\n', 100), 'two\n', 100);

    expect(renderOutput(buffer)).toBe('one\ntwo\n');
    expect(buffer.truncated).toBe(false);
  });

  it('never renders more than the limit and always ends with the newest output', () => {
    fc.assert(
      fc.property(fc.array(fc.string({ maxLength: 80 }), { maxLength: 30 }), (chunks) => {
        const limit = 120;

        let buffer = { tail: '', truncated: false };

        for (const chunk of chunks) {
          buffer = appendOutput(buffer, chunk, limit);
        }

        const rendered = renderOutput(buffer);
        const all = chunks.join('');

        expect(rendered.length).toBeLessThanOrEqual(limit);
        expect(buffer.truncated).toBe(all.length > limit);
        expect(rendered).toBe(buffer.truncated ? OUTPUT_TRUNCATION_MARKER + all.slice(-buffer.tail.length) : all);
      }),
    );
  });
});

describe('describeExit', () => {
  it('has nothing to report while running or after success', () => {
    expect(describeExit('npm test', undefined, '')).toBeUndefined();
    expect(describeExit('npm test', 0, 'ok')).toBeUndefined();
  });

  it('names a missing executable for exit 127', () => {
    expect(describeExit('npm run dev', 127, 'jsh: command not found: @scope/cli-x\n')).toBe(
      'Command not found: @scope/cli-x (exit code 127). When a package of this project provides it, complete the install, then run npm run dev.',
    );
  });

  it('falls back to the exit code', () => {
    expect(describeExit('x', 127, 'nothing useful')).toBe('Command exited with code 127.');
    expect(describeExit('x', 2, '')).toBe('Command exited with code 2.');
  });
});

describe('errors and results', () => {
  it('recognises not-found errors in both shapes', () => {
    expect(isNotFoundError({ code: 'ENOENT' })).toBe(true);
    expect(isNotFoundError(new Error('ENOENT: no such file'))).toBe(true);
    expect(isNotFoundError(new Error('EACCES'))).toBe(false);
    expect(isNotFoundError(null)).toBe(false);
  });

  it('reads messages from errors, plain objects, codes and anything else', () => {
    expect(errorText(new Error('boom'))).toBe('boom');
    expect(errorText({ message: 'plain' })).toBe('plain');
    expect(errorText({ code: 'ENOENT' })).toBe('ENOENT');
    expect(errorText('text')).toBe('text');
    expect(errorText('x'.repeat(5000))).toHaveLength(4000);
  });

  it('shapes a success as JSON text plus structured content', () => {
    expect(toolSuccess({ ok: 1 })).toEqual({
      content: [{ type: 'text', text: '{"ok":1}' }],
      structuredContent: { ok: 1 },
    });
  });

  it('shapes a failure with structured details only when given', () => {
    expect(toolFailure(new Error('nope'))).toEqual({ isError: true, content: [{ type: 'text', text: 'nope' }] });
    expect(toolFailure(new Error('nope'), { retry: 'a.ts' })).toEqual({
      isError: true,
      content: [{ type: 'text', text: 'nope' }],
      structuredContent: { retry: 'a.ts', error: 'nope' },
    });
  });
});

describe('installGateVerdict', () => {
  const none = new Set<string>();

  it('is clear without installs, or when only other commands run', () => {
    expect(installGateVerdict([], none)).toEqual({ kind: 'clear' });
    expect(installGateVerdict([['p1', { purpose: 'run' }]], none)).toEqual({ kind: 'clear' });
  });

  it('waits for the first running install', () => {
    const commands = [
      ['p1', { purpose: 'install', exitCode: 0 }],
      ['p2', { purpose: 'install' }],
      ['p3', { purpose: 'install' }],
    ] as const;

    expect(installGateVerdict(commands, none)).toEqual({ kind: 'wait', installId: 'p2' });
  });

  it('fails only for a failed install this command waited for, even while another runs', () => {
    const commands = [
      ['p1', { purpose: 'install', exitCode: 1 }],
      ['p2', { purpose: 'install' }],
    ] as const;

    expect(installGateVerdict(commands, none)).toEqual({ kind: 'wait', installId: 'p2' });
    expect(installGateVerdict(commands, new Set(['p1']))).toEqual({ kind: 'failed', installId: 'p1', exitCode: 1 });
    expect(installGateVerdict([['p1', { purpose: 'install', exitCode: 1 }]], none)).toEqual({ kind: 'clear' });
  });

  it('is clear once every install exited 0', () => {
    fc.assert(
      fc.property(fc.array(fc.boolean(), { maxLength: 6 }), (waited) => {
        const commands = waited.map((_, index) => [`p${index}`, { purpose: 'install', exitCode: 0 }] as const);
        const awaited = new Set(commands.filter((_, index) => waited[index]).map(([id]) => id));

        expect(installGateVerdict(commands, awaited)).toEqual({ kind: 'clear' });
      }),
    );
  });
});
