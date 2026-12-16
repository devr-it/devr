import { createHash, createHmac } from 'node:crypto';

export class RunnerError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const ID = /^[a-z0-9][a-z0-9-]{2,62}$/;
export const AGENT_PORT = 7070;

export const DEFAULT_LIMITS = { memoryMb: 2048, cpus: 2, pids: 1024 };
export const MAX_LIMITS = { memoryMb: 16_384, cpus: 8, pids: 4096 };

export function checkId(value) {
  const id = String(value ?? '').toLowerCase();

  if (!ID.test(id)) {
    throw new RunnerError(400, 'bad_id', 'Sandbox ids are 3-63 letters, digits and dashes.');
  }

  return id;
}

export const names = (id) => ({
  container: `devr-sb-${id}`,
  network: `devr-sb-${id}`,
  volume: `devr-ws-${id}`,
  // Linux interface names are at most 15 characters. The host firewall matches `devr+`.
  bridge: `devr${createHash('sha256').update(id).digest('hex').slice(0, 11)}`,
});

/** The agent token of one sandbox: derived, so a restarted runner still knows it, and never stored. */
export const agentToken = (secret, id) => createHmac('sha256', secret).update(`agent:${id}`).digest('hex');

export function clampLimits(input = {}, defaults = DEFAULT_LIMITS, max = MAX_LIMITS) {
  const pick = (key) => {
    const value = Number(input[key]);
    return Number.isFinite(value) && value > 0 ? Math.min(value, max[key]) : Math.min(defaults[key], max[key]);
  };

  return { memoryMb: pick('memoryMb'), cpus: pick('cpus'), pids: Math.round(pick('pids')) };
}

/**
 * The container spec. Everything that makes a sandbox safe to hand to a stranger lives here:
 * read-only system, non-root, no capabilities, no privilege gain, limits, its own network.
 */
export function containerSpec({ id, image, secret, limits, runtime, resolvConf = '' }) {
  const { network, volume } = names(id);

  return {
    Image: image,
    Hostname: 'sandbox',
    User: '1000:1000',
    Env: [`SANDBOX_TOKEN=${agentToken(secret, id)}`],
    Labels: { 'devr.sandbox': '1', 'devr.project': id },
    ExposedPorts: { [`${AGENT_PORT}/tcp`]: {} },
    HostConfig: {
      ReadonlyRootfs: true,
      Tmpfs: {
        '/tmp': 'rw,exec,nosuid,size=1g',
        '/home/devr': 'rw,exec,nosuid,size=1g,uid=1000,gid=1000',
      },
      Mounts: [
        { Type: 'volume', Source: volume, Target: '/workspace' },
        // gVisor cannot reach Docker's built-in resolver (127.0.0.11) on a sandbox network, so a
        // host file naming public resolvers replaces it (SANDBOX_RESOLV_CONF).
        ...(resolvConf ? [{ Type: 'bind', Source: resolvConf, Target: '/etc/resolv.conf', ReadOnly: true }] : []),
      ],
      CapDrop: ['ALL'],
      SecurityOpt: ['no-new-privileges'],
      PidsLimit: limits.pids,
      Memory: limits.memoryMb * 1024 * 1024,
      MemorySwap: limits.memoryMb * 1024 * 1024,
      NanoCpus: Math.round(limits.cpus * 1e9),
      NetworkMode: network,
      RestartPolicy: { Name: 'no' },
      LogConfig: { Type: 'json-file', Config: { 'max-size': '1m', 'max-file': '1' } },
      ...(runtime ? { Runtime: runtime } : {}),
    },
  };
}

/**
 * Creates, wakes, stops and removes sandboxes. The runner reaches each sandbox by its address on
 * the sandbox's own network: in production it runs on the host's network, so its connections are
 * outbound from the host and the firewall (host/firewall.sh) still stops sandboxes reaching in.
 * `self` (a container name) instead joins the runner to every sandbox network, for local use.
 */
export function createSandboxes({
  docker,
  image,
  secret,
  self,
  runtime = '',
  idleMinutes = 20,
  defaultLimits = DEFAULT_LIMITS,
  maxLimits = MAX_LIMITS,
  // How many sandboxes may run at once (0: no cap), so one host cannot be overcommitted.
  maxRunning = 0,
  resolvConf = '',
  fetchImpl = fetch,
  now = () => Date.now(),
}) {
  const locks = new Map();
  const lastUse = new Map();

  const addresses = new Map();

  /** The sandbox's address on its network (changes when it restarts, so re-read on start). */
  async function host(id) {
    if (!addresses.has(id)) {
      const found = await docker.inspectContainer(names(id).container);
      const address = found?.NetworkSettings?.Networks?.[names(id).network]?.IPAddress;

      if (!address) {
        throw new RunnerError(409, 'not_running', 'The sandbox is not running.');
      }

      addresses.set(id, address);
    }

    return addresses.get(id);
  }

  const agentUrl = async (id) => `http://${await host(id)}:${AGENT_PORT}`;

  function locked(id, fn) {
    const previous = locks.get(id) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(fn);
    const settled = next.then(
      () => undefined,
      () => undefined,
    );
    locks.set(id, settled);
    settled.then(() => locks.get(id) === settled && locks.delete(id));

    return next;
  }

  async function waitForAgent(id, timeoutMs = 30_000) {
    const until = now() + timeoutMs;

    while (now() < until) {
      try {
        const response = await fetchImpl(`${await agentUrl(id)}/health`, { signal: AbortSignal.timeout(2000) });

        if (response.ok) {
          return;
        }
      } catch {
        // not up yet
      }

      await new Promise((resolve) => setTimeout(resolve, 250));
    }

    throw new RunnerError(504, 'start_timeout', 'The sandbox did not start in time.');
  }

  async function status(input) {
    const id = checkId(input);
    const found = await docker.inspectContainer(names(id).container);

    return {
      id,
      status: !found ? 'absent' : found.State?.Running ? 'running' : 'stopped',
      lastUsedAt: lastUse.has(id) ? new Date(lastUse.get(id)).toISOString() : null,
    };
  }

  function ensure(input, requested) {
    const id = checkId(input);

    return locked(id, async () => {
      const { container, network, volume } = names(id);
      let found = await docker.inspectContainer(container);

      if (maxRunning > 0 && !found?.State?.Running) {
        const running = (await docker.listContainers(['devr.sandbox=1'])) ?? [];

        if (running.filter((item) => item.State === 'running').length >= maxRunning) {
          throw new RunnerError(503, 'at_capacity', 'Every sandbox slot on this server is in use. Try again shortly.');
        }
      }

      if (!found) {
        if (!(await docker.inspectNetwork(network))) {
          await docker.createNetwork({
            Name: network,
            Driver: 'bridge',
            Options: { 'com.docker.network.bridge.name': names(id).bridge },
            Labels: { 'devr.sandbox': '1', 'devr.project': id },
          });
        }

        await docker.createVolume({ Name: volume, Labels: { 'devr.sandbox': '1', 'devr.project': id } });
        await docker.createContainer(
          container,
          containerSpec({ id, image, secret, limits: clampLimits(requested, defaultLimits, maxLimits), runtime, resolvConf }),
        );
        found = await docker.inspectContainer(container);
      }

      if (self) {
        await docker.connectNetwork(network, self);
      }

      if (!found.State?.Running) {
        addresses.delete(id);
        await docker.startContainer(container);
      }

      await waitForAgent(id);
      lastUse.set(id, now());

      return { id, status: 'running' };
    });
  }

  function stop(input) {
    const id = checkId(input);

    return locked(id, async () => {
      await docker.stopContainer(names(id).container);
      lastUse.delete(id);
      addresses.delete(id);

      return { id, status: 'stopped' };
    });
  }

  /** Removes the container, its network and its files. */
  function destroy(input) {
    const id = checkId(input);

    return locked(id, async () => {
      const { container, network, volume } = names(id);
      await docker.removeContainer(container);

      if (self) {
        await docker.disconnectNetwork(network, self);
      }

      await docker.removeNetwork(network);
      await docker.removeVolume(volume);
      lastUse.delete(id);
      addresses.delete(id);

      return { id, status: 'absent' };
    });
  }

  const touch = (id) => lastUse.set(id, now());

  /** Stops sandboxes nobody used for `idleMinutes`; their files stay on the volume. */
  async function reapIdle() {
    const stopped = [];
    const running = await docker.listContainers(['devr.sandbox=1']);

    for (const item of running ?? []) {
      const id = item.Labels?.['devr.project'];

      if (!id || item.State !== 'running') {
        continue;
      }

      const used = lastUse.get(id);

      if (used === undefined) {
        // Running from before this runner started: give it a full idle period from now.
        lastUse.set(id, now());
      } else if (now() - used > idleMinutes * 60_000) {
        await stop(id);
        stopped.push(id);
      }
    }

    return stopped;
  }

  return { ensure, stop, destroy, status, touch, reapIdle, host, agentUrl, agentToken: (id) => agentToken(secret, id) };
}
