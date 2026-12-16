import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { breadcrumbCrumbs } from './breadcrumb-crumbs';

const WORK_DIR = '/home/project';

describe('breadcrumbCrumbs', () => {
  it('starts at the first part inside the project folder', () => {
    expect(breadcrumbCrumbs('/home/project/src/App.tsx'.split('/'), WORK_DIR)).toEqual([
      { index: 3, name: 'src', parent: '/home/project', isFile: false },
      { index: 4, name: 'App.tsx', parent: '/home/project/src', isFile: true },
    ]);
  });

  it('shows just the file for a file at the project root', () => {
    expect(breadcrumbCrumbs('/home/project/index.html'.split('/'), WORK_DIR).map((crumb) => crumb.name)).toEqual([
      'index.html',
    ]);
  });

  it('shows nothing for paths outside the project, including look-alike folders', () => {
    expect(breadcrumbCrumbs('/home/projects/a.ts'.split('/'), WORK_DIR)).toEqual([]);
    expect(breadcrumbCrumbs('/tmp/a.ts'.split('/'), WORK_DIR)).toEqual([]);
  });

  it('gives one crumb per segment below the project, the last one being the file', () => {
    fc.assert(
      fc.property(fc.array(fc.stringMatching(/^[a-z0-9.]{1,8}$/), { minLength: 1, maxLength: 6 }), (parts) => {
        const crumbs = breadcrumbCrumbs([...WORK_DIR.split('/'), ...parts], WORK_DIR);

        expect(crumbs.map((crumb) => crumb.name)).toEqual(parts);
        expect(crumbs.filter((crumb) => crumb.isFile)).toEqual([crumbs.at(-1)]);
      }),
    );
  });
});
