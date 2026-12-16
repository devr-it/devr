import type { ActionFunctionArgs } from 'react-router';
import { billingRoute } from '~/lib/.server/billing-route';

/*
 * POST /api/stripe/webhook: Stripe's events for Devr Cloud billing. Reached without a
 * session (the team gate lets exactly this path through); every event must carry a
 * valid Stripe signature instead. 404 in Community.
 */
export const action = (args: ActionFunctionArgs) => billingRoute('webhook', args);
