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

/** How long a sandbox seen answering is taken as running without asking Docker again. */
const WARM_MS = 30_000;

/** An app that does not answer this soon after its sandbox started is still starting. */
const STARTING_MS = 60_000;

/** A place in line is kept this long after its owner last asked. */
const WAITING_MS = 45_000;

/** A build nobody watches may run for this many idle periods before its sandbox is stopped. */
const MOST_IDLE = 6;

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
  // When every slot is taken: stop a sandbox nobody has open and nobody used for this long (0: never).
  evictIdleMinutes = 5,
  resolvConf = '',
  fetchImpl = fetch,
  now = () => Date.now(),
}) {
  const locks = new Map();
  const lastUse = new Map();
  const addresses = new Map();

  // When each sandbox was last started, and last seen answering.
  const startedAt = new Map();
  const seenUp = new Map();

  // Connections passing through now, per sandbox: `open` all of them, `active` the ones that by
  // themselves show the sandbox is in use (see `hold`).
  const held = new Map();

  // Starts under way, and who waits for a slot: id → { since, seen }.
  const starting = new Set();
  const line = new Map();
  let gate = Promise.resolve();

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

  const touch = (id) => lastUse.set(id, now());

  /**
   * Counts a connection while it is open; returns the function that ends it. A `passive` one (a
   * viewer's event feed, a dev server's log) may stay open in a forgotten tab, so it does not
   * keep the sandbox from pausing, but a sandbox with any open connection is never evicted.
   */
  function hold(id, { passive = false } = {}) {
    const count = held.get(id) ?? { open: 0, active: 0 };
    held.set(id, count);
    count.open += 1;
    count.active += passive ? 0 : 1;

    let open = true;

    return () => {
      if (!open) {
        return;
      }

      open = false;
      count.open -= 1;
      count.active -= passive ? 0 : 1;

      if (!passive) {
        touch(id);
      }

      if (count.open === 0 && held.get(id) === count) {
        held.delete(id);
      }
    };
  }

  /** Runs one capacity decision at a time, for all sandboxes. */
  function gated(fn) {
    const next = gate.then(fn);
    gate = next.then(
      () => undefined,
      () => undefined,
    );

    return next;
  }

  /**
   * Whether a command other than the dev server runs in there: true, false, or undefined when
   * the sandbox cannot say (an older image, no answer).
   */
  async function working(id) {
    try {
      const response = await fetchImpl(`${await agentUrl(id)}/exec`, {
        headers: { Authorization: `Bearer ${agentToken(secret, id)}` },
        signal: AbortSignal.timeout(3000),
      });
      const { busy } = response.ok ? await response.json() : {};

      return typeof busy === 'boolean' ? busy : undefined;
    } catch {
      return undefined;
    }
  }

  /** Stops the container. Only inside the sandbox's lock. */
  async function halt(id) {
    // First, so a request arriving now waits for the lock instead of taking the fast path.
    addresses.delete(id);
    seenUp.delete(id);
    await docker.stopContainer(names(id).container);
    lastUse.delete(id);
    startedAt.delete(id);
  }

  const idleFor = (id, ms) => lastUse.has(id) && now() - lastUse.get(id) > ms;

  /** Stops the longest-unused sandbox that nobody has open and that is not working. */
  async function evictOne(running) {
    if (!(evictIdleMinutes > 0)) {
      return null;
    }

    const free = (id) => !held.get(id)?.open && idleFor(id, evictIdleMinutes * 60_000);

    for (const id of running) {
      if (!lastUse.has(id)) {
        // Running from before this runner started: its idle time starts counting now.
        touch(id);
      }
    }

    const candidates = running.filter(free).sort((a, b) => lastUse.get(a) - lastUse.get(b));

    for (const id of candidates) {
      // One that is being started or stopped is left alone (waiting for it here could deadlock).
      if (locks.has(id)) {
        continue;
      }

      const stopped = await locked(id, async () => {
        // Someone may have come back while it was asked.
        if ((await working(id)) !== false || !free(id)) {
          return false;
        }

        await halt(id);

        return true;
      });

      if (stopped) {
        return id;
      }
    }

    return null;
  }

  /** Takes a slot for a start, first come first served, or says how many wait ahead. */
  function takeSlot(id) {
    return gated(async () => {
      const list = (await docker.listContainers(['devr.sandbox=1'])) ?? [];
      const running = list
        .filter((item) => item.State === 'running')
        .map((item) => item.Labels?.['devr.project'] ?? item.Id);

      for (const [other, place] of line) {
        if (now() - place.seen > WAITING_MS) {
          line.delete(other);
        }
      }

      const mine = line.get(id) ?? { since: now() };
      const ahead = [...line].filter(([other]) => other !== id).filter(([, place]) => place.since < mine.since).length;
      let free = maxRunning - new Set([...running, ...starting]).size;

      if (free <= ahead && (await evictOne(running))) {
        free += 1;
      }

      if (free <= ahead) {
        line.set(id, { ...mine, seen: now() });

        throw new RunnerError(
          503,
          'at_capacity',
          `Every sandbox slot on this server is in use. You're number ${ahead + 1} in line.`,
        );
      }

      line.delete(id);
      starting.add(id);
    });
  }

  function ensure(input, requested) {
    const id = checkId(input);

    return locked(id, async () => {
      const { container, network, volume } = names(id);
      let found = await docker.inspectContainer(container);
      const wasRunning = Boolean(found?.State?.Running);

      if (maxRunning > 0 && !wasRunning) {
        await takeSlot(id);
      }

      try {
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
            containerSpec({
              id,
              image,
              secret,
              limits: clampLimits(requested, defaultLimits, maxLimits),
              runtime,
              resolvConf,
            }),
          );
          found = await docker.inspectContainer(container);
        }

        if (self) {
          await docker.connectNetwork(network, self);
        }

        if (!found.State?.Running) {
          addresses.delete(id);
          await docker.startContainer(container);
          startedAt.set(id, now());
        }
      } finally {
        // From here Docker lists it as running.
        starting.delete(id);
      }

      await waitForAgent(id);
      seenUp.set(id, now());

      // Being looked at is not being used: callers say so themselves (`touch`, `hold`).
      if (!wasRunning || !lastUse.has(id)) {
        touch(id);
      }

      return { id, status: 'running' };
    });
  }

  const warm = (id) => addresses.has(id) && now() - (seenUp.get(id) ?? -Infinity) < WARM_MS;
  const waking = new Map();

  /**
   * Makes sure the sandbox runs. A page load is hundreds of requests, so a sandbox seen up
   * moments ago is taken as up (no lock, no Docker call), and requests that find it asleep
   * share one start.
   */
  async function ready(input) {
    const id = checkId(input);

    if (warm(id)) {
      return;
    }

    let start = waking.get(id);

    if (!start) {
      start = ensure(id).finally(() => waking.delete(id));
      waking.set(id, start);
    }

    await start;
  }

  /** Whether it runs, without starting it. One that is just starting counts once it is up. */
  async function awake(input) {
    const id = checkId(input);

    if (warm(id)) {
      return true;
    }

    await locks.get(id);

    return (await status(id)).status === 'running';
  }

  /** The sandbox did not answer: look at it properly next time. */
  const doubt = (id) => {
    seenUp.delete(id);
    addresses.delete(id);
  };

  const justStarted = (id) => now() - (startedAt.get(id) ?? -Infinity) < STARTING_MS;

  function stop(input) {
    const id = checkId(input);

    return locked(id, async () => {
      await halt(id);

      return { id, status: 'stopped' };
    });
  }

  /** Removes the container, its network and its files. */
  function destroy(input) {
    const id = checkId(input);

    return locked(id, async () => {
      const { container, network, volume } = names(id);
      addresses.delete(id);
      seenUp.delete(id);
      await docker.removeContainer(container);

      if (self) {
        await docker.disconnectNetwork(network, self);
      }

      await docker.removeNetwork(network);
      await docker.removeVolume(volume);
      lastUse.delete(id);
      startedAt.delete(id);
      line.delete(id);

      return { id, status: 'absent' };
    });
  }

  /** Stops sandboxes nobody used for `idleMinutes`; their files stay on the volume. */
  async function reapIdle() {
    const stopped = [];
    const running = await docker.listContainers(['devr.sandbox=1']);

    for (const item of running ?? []) {
      const id = item.Labels?.['devr.project'];

      if (!id || item.State !== 'running') {
        continue;
      }

      // Running from before this runner started (a full idle period from now), or in use now.
      if (!lastUse.has(id) || held.get(id)?.active) {
        touch(id);
        continue;
      }

      const idle = () => !held.get(id)?.active && idleFor(id, idleMinutes * 60_000);

      if (!idle()) {
        continue;
      }

      const halted = await locked(id, async () => {
        // A build left running may finish, within reason; a request may have come in meanwhile.
        const finishing = (await working(id)) === true && !idleFor(id, idleMinutes * MOST_IDLE * 60_000);

        if (finishing || !idle()) {
          return false;
        }

        await halt(id);

        return true;
      });

      if (halted) {
        stopped.push(id);
      }
    }

    return stopped;
  }

  return {
    ensure,
    ready,
    warm,
    awake,
    doubt,
    justStarted,
    stop,
    destroy,
    status,
    touch,
    hold,
    reapIdle,
    host,
    agentUrl,
    agentToken: (id) => agentToken(secret, id),
  };
}
