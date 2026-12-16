/* Types for app-address.mjs (the one source of truth for addresses of published apps). */

export type AppEnvName = 'dev' | 'prod';
export type AddressMode = 'own' | 'shared';

export interface AppAddressConfig {
  /** APP_HOST_URL without a trailing slash; https://<domain> by default in own-address mode; '' when unset. */
  base: string;

  /** APP_HOST_DOMAIN, '' in shared-origin mode. */
  domain: string;
}

export const DEV_PREFIX: '_dev';
export const DEV_SUFFIX: '--dev';

export function isAppSlug(slug: unknown): slug is string;
export function normalizeDomain(value: unknown): string;
export function appAddressConfig(env?: { APP_HOST_URL?: unknown; APP_HOST_DOMAIN?: unknown }): AppAddressConfig;
export function addressMode(config: AppAddressConfig | null | undefined): AddressMode;
export function appLabel(slug: string, env: AppEnvName): string;
export function parseAppLabel(label: string): { slug: string; env: AppEnvName } | null;
export function appOrigin(config: AppAddressConfig, slug: string, env: AppEnvName): string | null;
export function appUrl(config: AppAddressConfig, slug: string, env: AppEnvName): string | null;
export function appEndpoint(appAddress: string, path: string): string;
export function appApiUrl(config: AppAddressConfig, slug: string, env: AppEnvName): string | null;
export function connectionsServerUrl(config: AppAddressConfig): string | null;
export function mountPath(env: AppEnvName, slug: string, mode?: AddressMode): string;
export function parseFilePath(pathname: string): string | null;
export function parseAppPath(
  pathname: string,
): { env: AppEnvName; slug: string; filePath: string; needsSlash: boolean } | null;
export function hostTarget(
  config: AppAddressConfig,
  host: string | undefined,
): { kind: 'app'; slug: string; env: AppEnvName } | { kind: 'root' } | { kind: 'unknown' };
export function appFromUrl(config: AppAddressConfig, url: string): { slug: string; env: AppEnvName } | null;
export function ownAddressFor(config: AppAddressConfig, pathname: string, search?: string): string | null;
