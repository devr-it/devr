import type { SmtpConnect, SmtpSocket } from './smtp';

/*
 * The real connection for the SMTP client: a TCP socket from workerd's
 * `cloudflare:sockets` (the server runs in workerd under `vite preview`, so
 * Node's `net` is not available). secureTransport "on" is TLS from the first
 * byte (port 465); "starttls" opens plain and upgrades with socket.startTls()
 * (port 587). Imported on first use only, so tests and Node never load it.
 */

export const workerdConnect: SmtpConnect = async ({ hostname, port, secureTransport }) => {
  const { connect } = await import('cloudflare:sockets');
  const socket = connect({ hostname, port }, { secureTransport, allowHalfOpen: false });

  await socket.opened;

  return socket as unknown as SmtpSocket;
};
