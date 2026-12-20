import type { SmtpConnect, SmtpConnectOptions, SmtpSocket } from './smtp';

/*
 * An in-process SMTP server for tests. It speaks over the same socket shape
 * the SMTP client uses (readable/writable byte streams, close, startTls),
 * so the real client code runs end to end without a network. It records
 * every session: the commands, how it signed in, and each message as
 * received (dot-stuffing undone, as a real server would).
 */

export interface FakeSmtpOptions {
  /** EHLO extensions before STARTTLS (or with implicit TLS). */
  extensions?: string[];

  /** EHLO extensions after STARTTLS. Defaults to `extensions` without STARTTLS. */
  extensionsAfterTls?: string[];
  user?: string;
  password?: string;

  /** A reply such as "550 5.1.1 No such user" refuses that recipient. */
  rejectRecipient?: (address: string) => string | null;

  /** Never says hello (to test timeouts). */
  silent?: boolean;

  /** Sends this right after its 220 to STARTTLS (to test the injection guard). */
  afterStartTls?: string;

  /** Refuses the connection itself. */
  refuse?: boolean;
}

export interface FakeMessage {
  from: string;
  to: string[];

  /** As the client sent it, dot-stuffed. */
  raw: string;

  /** With dot-stuffing undone. */
  data: string;
}

export interface FakeSession {
  options: SmtpConnectOptions;
  tls: boolean;
  commands: string[];
  auth: { mechanism: string; user: string; ok: boolean } | null;
  messages: FakeMessage[];
  closed: boolean;
}

const encoder = new TextEncoder();

function decodeBase64(value: string): string {
  return new TextDecoder().decode(Uint8Array.from(atob(value), (char) => char.charCodeAt(0)));
}

interface Pipe {
  client: { readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array> };
  server: { reader: ReadableStreamDefaultReader<Uint8Array>; writer: WritableStreamDefaultWriter<Uint8Array> };
}

function pipe(): Pipe {
  const toServer = new TransformStream<Uint8Array, Uint8Array>();
  const toClient = new TransformStream<Uint8Array, Uint8Array>();

  return {
    client: { readable: toClient.readable, writable: toServer.writable },
    server: { reader: toServer.readable.getReader(), writer: toClient.writable.getWriter() },
  };
}

export function fakeSmtp(options: FakeSmtpOptions = {}) {
  const sessions: FakeSession[] = [];
  const extensions = options.extensions ?? ['PIPELINING', 'AUTH PLAIN LOGIN', '8BITMIME'];
  const afterTls = options.extensionsAfterTls ?? extensions.filter((line) => line !== 'STARTTLS');

  const connect: SmtpConnect = (connectOptions) => {
    if (options.refuse) {
      throw new Error('connection refused');
    }

    const session: FakeSession = {
      options: connectOptions,
      tls: connectOptions.secureTransport === 'on',
      commands: [],
      auth: null,
      messages: [],
      closed: false,
    };
    sessions.push(session);

    let current = pipe();
    let upgrade: ((next: Pipe) => void) | null = null;

    const makeSocket = (io: Pipe['client']): SmtpSocket => ({
      readable: io.readable,
      writable: io.writable,
      close: () => {
        session.closed = true;
      },
      startTls: () => {
        if (connectOptions.secureTransport !== 'starttls' || !upgrade) {
          throw new Error('startTls is not available on this socket');
        }

        const next = pipe();
        upgrade(next);

        return makeSocket(next.client);
      },
    });

    void serve();

    return makeSocket(current.client);

    async function serve() {
      let { reader, writer } = current.server;

      const send = (line: string) => writer.write(encoder.encode(`${line}\r\n`)).catch(() => undefined);

      if (options.silent) {
        return;
      }

      await send('220 smtp.example.test ESMTP fake');

      let buffer = '';
      let state: 'command' | 'data' | 'login-user' | 'login-pass' = 'command';
      let loginUser = '';
      let envelope: { from: string; to: string[] } = { from: '', to: [] };
      let dataLines: string[] = [];

      const checkAuth = (mechanism: string, user: string, password: string) => {
        const ok = user === options.user && password === options.password;
        session.auth = { mechanism, user, ok };

        return send(ok ? '235 2.7.0 Accepted' : '535 5.7.8 Username and Password not accepted');
      };

      for (;;) {
        const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));

        if (done || !value) {
          return;
        }

        buffer += new TextDecoder().decode(value);

        let end: number;

        while ((end = buffer.indexOf('\r\n')) !== -1) {
          const line = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);

          if (state === 'data') {
            if (line === '.') {
              const raw = dataLines.join('\r\n');
              session.messages.push({
                ...envelope,
                raw,
                data: dataLines.map((item) => (item.startsWith('..') ? item.slice(1) : item)).join('\r\n'),
              });
              dataLines = [];
              state = 'command';
              await send('250 2.0.0 OK queued as FAKE1');
            } else {
              dataLines.push(line);
            }

            continue;
          }

          if (state === 'login-user') {
            loginUser = decodeBase64(line);
            state = 'login-pass';
            await send(`334 ${btoa('Password:')}`);
            continue;
          }

          if (state === 'login-pass') {
            state = 'command';
            await checkAuth('LOGIN', loginUser, decodeBase64(line));
            continue;
          }

          session.commands.push(line.startsWith('AUTH PLAIN ') ? 'AUTH PLAIN ***' : line);

          const verb = line.split(' ')[0].toUpperCase();

          if (verb === 'EHLO') {
            const lines = ['smtp.example.test greets you', ...(session.tls ? afterTls : extensions)];

            for (let index = 0; index < lines.length; index++) {
              await send(`250${index === lines.length - 1 ? ' ' : '-'}${lines[index]}`);
            }
          } else if (verb === 'STARTTLS') {
            const next = new Promise<Pipe>((resolve) => {
              upgrade = resolve;
            });

            await send(`220 2.0.0 Ready to start TLS${options.afterStartTls ? `\r\n${options.afterStartTls}` : ''}`);

            if (options.afterStartTls) {
              continue;
            }

            reader.releaseLock();
            current = await next;
            ({ reader, writer } = current.server);
            session.tls = true;
            buffer = '';
          } else if (verb === 'AUTH') {
            const [, mechanism, initial] = line.split(' ');

            if (mechanism?.toUpperCase() === 'PLAIN' && initial) {
              const [, user, password] = decodeBase64(initial).split('\u0000');
              await checkAuth('PLAIN', user, password);
            } else if (mechanism?.toUpperCase() === 'LOGIN') {
              state = 'login-user';
              await send(`334 ${btoa('Username:')}`);
            } else {
              await send('504 5.5.4 Unrecognized authentication type');
            }
          } else if (verb === 'MAIL') {
            envelope = { from: /<(.*)>/.exec(line)?.[1] ?? '', to: [] };
            await send('250 2.1.0 OK');
          } else if (verb === 'RCPT') {
            const address = /<(.*)>/.exec(line)?.[1] ?? '';
            const refusal = options.rejectRecipient?.(address);

            if (refusal) {
              await send(refusal);
            } else {
              envelope.to.push(address);
              await send('250 2.1.5 OK');
            }
          } else if (verb === 'DATA') {
            state = 'data';
            await send('354 Go ahead');
          } else if (verb === 'QUIT') {
            await send('221 2.0.0 Bye');
            await writer.close().catch(() => undefined);

            return;
          } else {
            await send('502 5.5.1 Unrecognized command');
          }
        }
      }
    }
  };

  return { connect, sessions };
}
