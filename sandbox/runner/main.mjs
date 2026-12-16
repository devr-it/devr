import { createDocker } from './docker.mjs';
import { createSandboxes } from './sandboxes.mjs';
import { createRunnerServer } from './server.mjs';

const env = process.env;
const secret = env.SANDBOX_RUNNER_SECRET ?? '';

if (secret.length < 32) {
  console.error('SANDBOX_RUNNER_SECRET must be set (at least 32 characters).');
  process.exit(1);
}

const docker = createDocker({ host: env.DOCKER_HOST?.startsWith('tcp://') ? env.DOCKER_HOST : undefined });
const info = await docker.info();
const runtime = env.SANDBOX_RUNTIME ?? (info.Runtimes?.runsc ? 'runsc' : '');

const sandboxes = createSandboxes({
  docker,
  secret,
  image: env.SANDBOX_IMAGE || 'devr-sandbox:latest',
  // Production: run on the host's network and leave this unset. Locally (a runner inside a
  // container without host networking) name that container to join it to each sandbox network.
  self: env.SANDBOX_RUNNER_CONTAINER || '',
  runtime,
  idleMinutes: Number(env.SANDBOX_IDLE_MINUTES) || 20,
});

const server = createRunnerServer({
  sandboxes,
  secret,
  previewDomain: env.SANDBOX_PREVIEW_DOMAIN ?? '',
  previewScheme: env.SANDBOX_PREVIEW_SCHEME === 'http' ? 'http' : 'https',
  previewPort: env.SANDBOX_PREVIEW_PORT ?? '',
});
const port = Number(env.PORT) || 7171;

server.listen(port, '0.0.0.0', () => {
  console.log(
    `Devr sandbox runner on :${port}${runtime ? ` (runtime ${runtime})` : ' (no gVisor on this host: standard container isolation)'}`,
  );
});

setInterval(() => {
  sandboxes.reapIdle().then(
    (stopped) => stopped.length && console.log(`Stopped idle sandboxes: ${stopped.join(', ')}`),
    (error) => console.error('[sandbox-runner] idle check failed:', error.message),
  );
}, 60_000).unref();

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
