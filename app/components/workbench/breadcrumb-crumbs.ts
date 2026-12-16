/** One clickable part of the editor's file path. */
export interface Crumb {
  /** Position of the segment in the full path, used as a stable key. */
  index: number;
  name: string;

  /** The folder holding this segment; its siblings are listed in the crumb's menu. */
  parent: string;
  isFile: boolean;
}

/**
 * The crumbs for a file path split on '/': only the parts inside the project
 * folder, so `/home/project/src/App.tsx` gives `src` and `App.tsx`.
 */
export function breadcrumbCrumbs(pathSegments: string[], workDir: string): Crumb[] {
  const crumbs: Crumb[] = [];

  pathSegments.forEach((name, index) => {
    const parent = pathSegments.slice(0, index).join('/');
    const insideProject = parent === workDir || parent.startsWith(`${workDir}/`);

    if (insideProject) {
      crumbs.push({ index, name, parent, isFile: index === pathSegments.length - 1 });
    }
  });

  return crumbs;
}
