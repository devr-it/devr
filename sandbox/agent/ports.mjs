import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';

const LISTEN = '0A';

// Docker's built-in name resolver listens on 127.0.0.11 in every container; it is not the app.
const DOCKER_DNS = '0B00007F';
const LOOPBACK = new Set(['0100007F', '00000000000000000000000001000000']);
const ANY = new Set(['00000000', '00000000000000000000000000000000']);

/** Listening TCP sockets from /proc/net/tcp and tcp6 text (Linux): port and address kind. */
export function parseListeners(...tables) {
  const listeners = [];

  for (const table of tables) {
    for (const line of String(table || '')
      .split('\n')
      .slice(1)) {
      const columns = line.trim().split(/\s+/);

      if (columns.length > 3 && columns[3] === LISTEN) {
        const [address, portHex] = columns[1].split(':');
        const port = Number.parseInt(portHex, 16);

        if (port > 0 && address !== DOCKER_DNS) {
          listeners.push({
            port,
            scope: LOOPBACK.has(address) ? 'loopback' : ANY.has(address) ? 'any' : 'address',
          });
        }
      }
    }
  }

  return listeners;
}

/** Listening ports, sorted. */
export function parseListening(...tables) {
  return [...new Set(parseListeners(...tables).map((listener) => listener.port))].sort((a, b) => a - b);
}

async function readTables() {
  const read = (file) => fs.readFile(file, 'utf8').catch(() => '');
  return Promise.all([read('/proc/net/tcp'), read('/proc/net/tcp6')]);
}

/**
 * The container's own addresses: a server that listens only on 127.0.0.1 (Vite's default) is
 * made reachable on them, so the preview works without asking the app to listen elsewhere.
 */
function containerAddresses() {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter((item) => item && item.family === 'IPv4' && !item.internal)
    .map((item) => item.address);
}

/**
 * Connects to a loopback-only server, which may listen on 127.0.0.1 or on ::1 (Node 18+ resolves
 * "localhost" to ::1 first, so Vite often ends up there). Tries IPv4, then IPv6.
 */
export function connectLoopback(port, done, hosts = ['127.0.0.1', '::1']) {
  const [host, ...rest] = hosts;

  if (!host) {
    done(null);
    return;
  }

  const upstream = net.connect(port, host);

  const failed = () => {
    upstream.destroy();
    connectLoopback(port, done, rest);
  };

  upstream.once('error', failed);
  upstream.once('connect', () => {
    upstream.off('error', failed);
    done(upstream);
  });
}

function forward(port, addresses) {
  const servers = addresses.map((address) => {
    const server = net.createServer((socket) => {
      socket.on('error', () => undefined);
      connectLoopback(port, (upstream) => {
        if (!upstream) {
          socket.destroy();
          return;
        }

        socket.pipe(upstream).pipe(socket);
        socket.on('error', () => upstream.destroy());
        upstream.on('error', () => socket.destroy());
        socket.on('close', () => upstream.destroy());
      });
    });
    server.on('error', () => undefined);
    server.listen(port, address);
    return server;
  });

  return () => servers.forEach((server) => server.close());
}

/**
 * Polls the listening ports; reports each port that opens or closes (except the agent's own).
 * Ports only on loopback get a forwarder; the forwarder's own socket is not counted as the app.
 */
export function watchPorts({
  ignore = [],
  intervalMs = 1000,
  onChange,
  read = readTables,
  addresses = containerAddresses,
  forwardPort = forward,
}) {
  let known = new Set();
  const forwarders = new Map();
  let stopped = false;

  async function tick() {
    if (stopped) {
      return;
    }

    const byPort = new Map();

    for (const listener of parseListeners(...(await read()))) {
      if (ignore.includes(listener.port)) {
        continue;
      }

      const scopes = byPort.get(listener.port) ?? new Set();
      scopes.add(listener.scope);
      byPort.set(listener.port, scopes);
    }

    const now = new Set();

    for (const [port, scopes] of byPort) {
      const forwarded = forwarders.has(port);

      // With a forwarder running, its own specific-address socket does not count.
      if (scopes.has('any') || scopes.has('loopback') || (scopes.has('address') && !forwarded)) {
        now.add(port);
      }

      if (scopes.has('loopback') && !scopes.has('any') && !forwarded) {
        forwarders.set(port, forwardPort(port, addresses()));
      }
    }

    for (const [port, close] of forwarders) {
      if (!now.has(port) || byPort.get(port)?.has('any')) {
        close();
        forwarders.delete(port);
      }
    }

    for (const port of now) {
      if (!known.has(port)) {
        onChange({ type: 'port', port, open: true });
      }
    }

    for (const port of known) {
      if (!now.has(port)) {
        onChange({ type: 'port', port, open: false });
      }
    }

    known = now;
  }

  const timer = setInterval(tick, intervalMs);
  timer.unref();
  tick();

  return {
    current: () => [...known].sort((a, b) => a - b),
    tick,
    stop: () => {
      stopped = true;
      clearInterval(timer);

      for (const close of forwarders.values()) {
        close();
      }
    },
  };
}
