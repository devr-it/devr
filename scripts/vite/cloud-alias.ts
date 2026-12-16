import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/*
 * `@devr/cloud/*` points at app/cloud/ (Devr Cloud: billing, credits, Stripe)
 * when that folder is present, and at app/lib/cloud-absent/ otherwise. The
 * public Community tree ships without app/cloud/, and the same imports then
 * load small stand-ins, so it builds and runs exactly as before.
 * tsconfig.json lists both folders under the same path for the type checker.
 */

const root = new URL('../../', import.meta.url);

export function cloudFolder(): string {
  const cloud = fileURLToPath(new URL('app/cloud/', root));

  return existsSync(cloud) ? cloud : fileURLToPath(new URL('app/lib/cloud-absent/', root));
}

export function cloudAlias() {
  return [{ find: /^@devr\/cloud\//, replacement: cloudFolder() }];
}
