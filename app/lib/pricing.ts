/*
 * The shape of Devr Cloud's price list, shared by /pricing (both editions) and
 * the Cloud billing screens. The list itself lives with the Cloud code
 * (app/cloud/stripe-config.json); without it there is no list.
 */

export interface PlanOffer {
  lookupKey: string;
  name: string;
  amountUsd: number;
  monthlyCreditsUsd: number;
  description: string;
  image: string;
}

export interface CreditPackOffer {
  lookupKey: string;
  name: string;
  amountUsd: number;
  creditsUsd: number;
  description: string;
  image: string;
}

export interface PricingCatalog {
  currency: string;
  plans: PlanOffer[];
  creditPacks: CreditPackOffer[];

  /** Credits used per dollar of what the AI provider charges. */
  aiMarkup: number;
}

/** "$25" or "$12.50". */
export function formatUsd(amount: number): string {
  const whole = Number.isInteger(amount);

  return `$${amount.toLocaleString('en-US', { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 })}`;
}

/** One credit is worth one US dollar; balances are kept in millionths of a credit. */
export const MICRO_PER_CREDIT = 1_000_000;

/** A micro-credit balance as dollars of credit, e.g. "$12.34". */
export function formatCredits(micro: number): string {
  const credits = micro / MICRO_PER_CREDIT;
  const sign = credits < 0 ? '-' : '';

  return `${sign}$${Math.abs(credits).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
