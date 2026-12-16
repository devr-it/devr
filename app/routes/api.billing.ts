import type { LoaderFunctionArgs } from 'react-router';
import { billingRoute } from '~/lib/.server/billing-route';

/* GET /api/billing: the organization's plan, balance and recent activity (Devr Cloud; 404 in Community). */
export const loader = (args: LoaderFunctionArgs) => billingRoute('summary', args);
