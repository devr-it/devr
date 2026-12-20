import { RouterContextProvider } from 'react-router';

/** The Worker's bindings and execution context, as handed to each request. */
export interface DevrCloudflare {
  env: Env;
  ctx: ExecutionContext;
}

/*
 * Loaders receive a RouterContextProvider, and the request handler refuses any
 * other kind of object. Routes here all read `context.cloudflare.env`, so this
 * subclass carries the Worker bindings (plus the caller's address when known)
 * on the provider itself. `load-context.ts` declares the matching types.
 */
export class DevrRouterContext extends RouterContextProvider {
  constructor(
    readonly cloudflare: DevrCloudflare,
    readonly clientAddress?: string,
  ) {
    super();
  }
}
