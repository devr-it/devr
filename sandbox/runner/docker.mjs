import http from 'node:http';

export class DockerError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** A minimal Docker Engine API client over the local socket (or DOCKER_HOST=tcp://...). */
export function createDocker({ socketPath = '/var/run/docker.sock', host } = {}) {
  const target = host ? new URL(host.replace(/^tcp:/, 'http:')) : null;

  function request(method, path, body) {
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
      const req = http.request(
        {
          method,
          path,
          ...(target ? { host: target.hostname, port: target.port } : { socketPath }),
          headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {},
        },
        (res) => {
          const chunks = [];
          res.on('data', (chunk) => chunks.push(chunk));
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            const json = text ? safeJson(text) : null;

            if (res.statusCode >= 400) {
              reject(new DockerError(res.statusCode, json?.message ?? text.slice(0, 300)));
            } else {
              resolve(json);
            }
          });
        },
      );

      req.on('error', reject);
      req.end(payload);
    });
  }

  const safeJson = (text) => {
    try {
      return JSON.parse(text);
    } catch {
      return { message: text };
    }
  };

  const quiet = (status) => (error) => {
    if (error instanceof DockerError && error.status === status) {
      return null;
    }

    throw error;
  };

  return {
    request,
    info: () => request('GET', '/info'),
    inspectContainer: (name) => request('GET', `/containers/${encodeURIComponent(name)}/json`).catch(quiet(404)),
    createContainer: (name, spec) => request('POST', `/containers/create?name=${encodeURIComponent(name)}`, spec),
    startContainer: (name) => request('POST', `/containers/${encodeURIComponent(name)}/start`).catch(quiet(304)),
    stopContainer: (name, seconds = 5) =>
      request('POST', `/containers/${encodeURIComponent(name)}/stop?t=${seconds}`)
        .catch(quiet(304))
        .catch(quiet(404)),
    removeContainer: (name) =>
      request('DELETE', `/containers/${encodeURIComponent(name)}?force=true`).catch(quiet(404)),
    listContainers: (labels) =>
      request('GET', `/containers/json?all=true&filters=${encodeURIComponent(JSON.stringify({ label: labels }))}`),
    inspectNetwork: (name) => request('GET', `/networks/${encodeURIComponent(name)}`).catch(quiet(404)),
    createNetwork: (spec) => request('POST', '/networks/create', spec),
    connectNetwork: (network, container) =>
      request('POST', `/networks/${encodeURIComponent(network)}/connect`, { Container: container }).catch((error) => {
        if (error instanceof DockerError && error.status === 403 && /already exists/i.test(error.message)) {
          return null;
        }

        throw error;
      }),
    disconnectNetwork: (network, container) =>
      request('POST', `/networks/${encodeURIComponent(network)}/disconnect`, { Container: container, Force: true })
        .catch(quiet(404))
        .catch((error) => {
          if (error instanceof DockerError && error.status === 403 && /not connected/i.test(error.message)) {
            return null;
          }

          throw error;
        }),
    removeNetwork: (name) => request('DELETE', `/networks/${encodeURIComponent(name)}`).catch(quiet(404)),
    createVolume: (spec) => request('POST', '/volumes/create', spec),
    removeVolume: (name) => request('DELETE', `/volumes/${encodeURIComponent(name)}?force=true`).catch(quiet(404)),
  };
}
