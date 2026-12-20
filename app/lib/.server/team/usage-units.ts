import { usageUnits } from '@devr/cloud/usage-units';
import { getEdition } from '~/lib/.server/edition';
import type { ToUnits } from '~/lib/team/usage-units';

/**
 * Turns provider cost into the edition's units the way the edition meters it, or
 * null where people see dollars (Community).
 */
export async function unitsForCost(env: unknown): Promise<ToUnits | null> {
  const edition = await getEdition(env);

  if (edition.name !== 'cloud' || !usageUnits) {
    return null;
  }

  const { fromMetered } = usageUnits;

  return (costUsd) => fromMetered(edition.unitsFor(env as Record<string, unknown>, costUsd));
}
