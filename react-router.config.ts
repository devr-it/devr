import type { Config } from '@react-router/dev/config';

/** Pages are rendered on the server first: sign-in, roles and shared links are decided there. */
const config: Config = { ssr: true };

export default config;
