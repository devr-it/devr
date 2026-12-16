import type { ActionFunctionArgs } from 'react-router';
import { billingRoute } from '~/lib/.server/billing-route';

/* POST /api/billing/checkout: a Stripe Checkout page for a plan or a credit pack (owner and admins). */
export const action = (args: ActionFunctionArgs) => billingRoute('checkout', args);
