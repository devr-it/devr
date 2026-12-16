import type { PricingCatalog } from '~/lib/pricing';

/* Stand-in for app/cloud/catalog.ts in the Community tree: there is no Devr Cloud price list. */
export function pricingCatalog(): PricingCatalog | null {
  return null;
}
