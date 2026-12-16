import { COMMUNITY_EDITION, editionName, type Edition } from '~/lib/edition';
import { createScopedLogger } from '~/utils/logger';

/*
 * The edition this server runs as (see ~/lib/edition). Community never loads
 * the Cloud module: the import below only happens when DEVR_EDITION=cloud.
 * Without app/cloud/ (the public Community tree) the import resolves to a
 * stand-in that has no Cloud edition, and the server stays Community.
 */

const logger = createScopedLogger('edition');

let cloud: Promise<Edition> | null = null;

async function loadCloud(): Promise<Edition> {
  const module = await import('@devr/cloud/.server/edition');

  if (!module.cloudEdition) {
    logger.error('DEVR_EDITION is cloud, but this build has no Devr Cloud code. Running as Community.');
    return COMMUNITY_EDITION;
  }

  return module.cloudEdition;
}

export function getEdition(env: unknown): Promise<Edition> {
  if (editionName(env) !== 'cloud') {
    return Promise.resolve(COMMUNITY_EDITION);
  }

  cloud ??= loadCloud();

  return cloud;
}

let warned = false;

/**
 * Once per server process, on the first request (a Worker only sees its
 * environment then): the edition logs, by name only, what the server is
 * missing. Community has nothing to check and loads nothing.
 */
export function warnIfEditionMisconfigured(env: unknown): void {
  if (warned) {
    return;
  }

  warned = true;

  if (editionName(env) !== 'cloud') {
    return;
  }

  getEdition(env)
    .then((edition) => edition.warnIfMisconfigured(env as Record<string, unknown>))
    .catch(() => undefined);
}
