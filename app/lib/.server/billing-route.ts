import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';
import { getEdition } from './edition';
import type { BillingRoute } from '~/lib/edition';
import { withSecurity } from '~/lib/security';

/*
 * The billing routes hand their request to the edition: Devr Cloud answers
 * them, Community answers 404 without loading any billing code. The usual
 * method, origin and rate checks run first (withSecurity).
 */

type Args = ActionFunctionArgs | LoaderFunctionArgs;

const METHODS: Record<BillingRoute, string[]> = {
  summary: ['GET'],
  checkout: ['POST'],
  portal: ['POST'],
  webhook: ['POST'],
};

const handlers = new Map<BillingRoute, (args: Args) => Promise<Response>>();

export function billingRoute(route: BillingRoute, args: Args): Promise<Response> {
  let handler = handlers.get(route);

  if (!handler) {
    handler = withSecurity(
      async ({ request, context }: Args) => {
        const env = (context.cloudflare?.env ?? {}) as unknown as Record<string, unknown>;
        const edition = await getEdition(env);
        const member = context.teamUser;

        const ctx = context.cloudflare?.ctx;

        return edition.handleBilling(route, {
          request,
          env,
          user: member ? { id: member.id, role: member.role, email: member.email, name: member.name } : null,
          waitUntil: ctx ? (promise) => ctx.waitUntil(promise) : undefined,
        });
      },

      // The webhook carries Stripe's signature instead of a session or one of our origins.
      { allowedMethods: METHODS[route], signedRequestsOnly: route === 'webhook' },
    );
    handlers.set(route, handler);
  }

  return handler(args);
}
