/*
 * Starter templates shipped inside Devr (templates/, bundled by
 * scripts/build-templates.mjs). New projects start from these without any
 * network call; GitHub is only a fallback for repos not bundled here.
 */
export interface StarterFile {
  name: string;
  path: string;
  content: string;
}

const REPO_PREFIX = 'devr-it/template-';

export function bundledTemplateName(repo: string): string | null {
  return repo.startsWith(REPO_PREFIX) ? repo.slice(REPO_PREFIX.length) : null;
}

export async function bundledTemplateFiles(repo: string): Promise<StarterFile[] | null> {
  const name = bundledTemplateName(repo);

  if (!name || !/^[a-z0-9-]+$/.test(name)) {
    return null;
  }

  const { default: bundle } = (await import('./starter-templates.json')) as {
    default: Record<string, StarterFile[]>;
  };

  return Object.hasOwn(bundle, name) ? bundle[name] : null;
}
