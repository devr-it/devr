/*
 * What the Worker receives as `env`. Devr has no Cloudflare bindings; it reads
 * its settings by name (provider keys, team and hosting options) and the setup
 * pages can fill unset ones in, so each one is an optional string.
 */
interface Env {
  [setting: string]: string | undefined;
}
