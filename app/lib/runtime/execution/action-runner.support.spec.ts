import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  applyCommandRepair,
  CommandFailure,
  explainShellFailure,
  failureReason,
  findCommandRepair,
  finishedStatus,
  probePath,
  resolveWriteTarget,
} from './action-runner.support';

const WORKDIR = '/home/project';
const segment = fc.stringMatching(/^[a-z][a-z0-9-]{0,12}$/);

describe('resolveWriteTarget', () => {
  it('resolves relative and absolute spellings of a project file to the same target', () => {
    fc.assert(
      fc.property(fc.array(segment, { maxLength: 4 }), segment, (parents, name) => {
        const relative = [...parents, `${name}.ts`].join('/');

        const expected = {
          relative,
          absolute: `${WORKDIR}/${relative}`,
          folder: parents.length ? parents.join('/') : undefined,
        };

        expect(resolveWriteTarget(WORKDIR, relative)).toEqual(expected);
        expect(resolveWriteTarget(WORKDIR, `${WORKDIR}/${relative}`)).toEqual(expected);
        expect(resolveWriteTarget(WORKDIR, `./x/../${relative}`)).toEqual(expected);
      }),
    );
  });

  it.each(['.', '..', '../outside.ts', 'src/../../outside.ts', '/etc/passwd', WORKDIR, `${WORKDIR}/`])(
    'refuses %j',
    (filePath) => {
      expect(() => resolveWriteTarget(WORKDIR, filePath)).toThrow(/leaves the project folder/);
    },
  );

  it('refuses an action without a path', () => {
    expect(() => resolveWriteTarget(WORKDIR, undefined)).toThrow('the action has no filePath');
    expect(() => resolveWriteTarget(WORKDIR, '')).toThrow('the action has no filePath');
  });
});

describe('probePath', () => {
  it('keeps relative paths and maps absolute project paths into the project', () => {
    expect(probePath(WORKDIR, 'src/a.ts')).toBe('src/a.ts');
    expect(probePath(WORKDIR, `${WORKDIR}/src`)).toBe('src');
    expect(probePath(WORKDIR, WORKDIR)).toBe('.');
    expect(probePath(WORKDIR, '/tmp/x')).toBeUndefined();
  });
});

describe('command repairs', () => {
  it('forces a plain removal', () => {
    const repair = findCommandRepair('  rm src/a.ts src/b.ts ');

    expect(repair).toEqual({ kind: 'remove', targets: ['src/a.ts', 'src/b.ts'], rest: 'src/a.ts src/b.ts' });
    expect(applyCommandRepair(repair!)).toBe('rm -f src/a.ts src/b.ts');
    expect(findCommandRepair('rm -r dist')).toMatchObject({ kind: 'remove', targets: ['dist'] });
  });

  it.each(['rm -f a', 'rm -rf dist', 'rm -fr dist', 'rm --force a', 'rm -r', 'rm a && ls', 'rm *.log', 'rm "a b"'])(
    'leaves %j as written',
    (command) => {
      expect(findCommandRepair(command)).toBeUndefined();
    },
  );

  it('creates a missing folder before entering it, keeping what follows', () => {
    const alone = findCommandRepair('cd my-app');
    const chained = findCommandRepair('cd my-app && npm install');

    expect(applyCommandRepair(alone!)).toBe('mkdir -p my-app && cd my-app');
    expect(chained).toEqual({ kind: 'enter', directory: 'my-app', rest: 'npm install' });
    expect(applyCommandRepair(chained!)).toBe('mkdir -p my-app && cd my-app && npm install');
  });

  it.each(['cd ~', 'cd -', 'cd "$HOME"', 'cd a; ls', 'cd a || ls', 'npm run dev', 'cp a b'])(
    'does not repair %j',
    (command) => {
      expect(findCommandRepair(command)).toBeUndefined();
    },
  );
});

describe('explainShellFailure', () => {
  it.each([
    ["rm: cannot remove 'gone.txt': No such file or directory", 'rm gone.txt', 'File Not Found', "'gone.txt'"],
    ['cd: no such file: No such file or directory', 'cd lost', 'File or Directory Not Found', 'mkdir -p lost'],
    ['sh: ./run.sh: Permission denied', './run.sh', 'Permission Denied', 'chmod +x'],
    ['jsh: command not found: python', 'python app.py', 'Command Not Found', "'python'"],
    ['cat: src: Is a directory', 'cat src', 'Target is a Directory', 'directory'],
    ['mkdir: File exists', 'mkdir src', 'File Already Exists', 'already exists'],
  ])('recognises %j', (output, command, title, hint) => {
    const explained = explainShellFailure(command, 1, output);

    expect(explained.title).toBe(title);
    expect(explained.details).toContain(hint);
  });

  it('falls back to the exit code, the output and a hint for the tool', () => {
    expect(explainShellFailure(' npm run build ', 2, 'boom')).toEqual({
      title: 'Command Failed (exit code: 2)',
      details: 'Command: npm run build\n\nOutput: boom\n\nSuggestion: run "npm install" first, or check package.json.',
    });
    expect(explainShellFailure('make', undefined, '')).toEqual({
      title: 'Command Failed (exit code: unknown)',
      details: 'Command: make\n\nOutput: No output available',
    });
  });
});

describe('statuses and reasons', () => {
  it('keeps a streamed action running, and an aborted one aborted', () => {
    expect(finishedStatus(true, false)).toBe('running');
    expect(finishedStatus(true, true)).toBe('running');
    expect(finishedStatus(false, true)).toBe('aborted');
    expect(finishedStatus(false, false)).toBe('complete');
  });

  it('gives the header of a command failure and the message of any other error', () => {
    const failure = new CommandFailure('Command Not Found', 'details');

    expect(failure.message).toBe('Command Not Found\n\ndetails');
    expect(failureReason(failure)).toBe('Command Not Found');
    expect(failureReason(new Error('disk full'))).toBe('disk full');
    expect(failureReason(new Error(''))).toBe('Action failed');
    expect(failureReason('odd')).toBe('odd');
  });
});
