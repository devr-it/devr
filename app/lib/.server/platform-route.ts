import { data, type ActionFunctionArgs, type LoaderFunctionArgs } from 'react-router';
import { getEdition } from './edition';
import type { BillingRequest } from '~/lib/edition';
import { withSecurity } from '~/lib/security';

/*
 * Devr Cloud's platform pages hand their requests to the edition, like billing:
 * Devr Cloud decides who may see them, Community answers 404 without loading
 * any Cloud code. The usual method, origin and rate checks run first.
 */

type Args = ActionFunctionArgs | LoaderFunctionArgs;

function requestFor({ request, context }: Args): BillingRequest {
  const env = (context.cloudflare?.env ?? {}) as unknown as Record<string, unknown>;
  const member = context.teamUser;
  const ctx = context.cloudflare?.ctx;

  return {
    request,
    env,
    user: member ? { id: member.id, role: member.role, email: member.email, name: member.name } : null,
    waitUntil: ctx ? (promise) => ctx.waitUntil(promise) : undefined,
  };
}

const api = withSecurity(
  async (args: Args) => {
    const call = requestFor(args);
    const edition = await getEdition(call.env);
    const action = typeof args.params.action === 'string' ? args.params.action : '';

    return edition.handlePlatform(action, call);
  },
  { allowedMethods: ['GET', 'POST'] },
);

/** An API call under /api/<page>/<action>. */
export function platformApi(args: Args): Promise<Response> {
  return api(args);
}

/** A page's loader: its JSON answer when the edition lets this person in, else the same 404 as an unknown page. */
export async function platformPage<T>(page: string, args: LoaderFunctionArgs): Promise<T> {
  const call = requestFor(args);
  const edition = await getEdition(call.env);
  const response = await edition.handlePlatform(page, call);

  if (!response.ok) {
    throw data('Not found', { status: 404 });
  }

  return (await response.json()) as T;
}
