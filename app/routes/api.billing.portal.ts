import type { ActionFunctionArgs } from 'react-router';
import { billingRoute } from '~/lib/.server/billing-route';

/* POST /api/billing/portal: the Stripe Customer Portal for card, invoices, plan changes and cancelling (owner and admins). */
export const action = (args: ActionFunctionArgs) => billingRoute('portal', args);
