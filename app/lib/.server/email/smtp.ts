import { dotStuff } from './mime';

/*
 * A small SMTP client (RFC 5321) for one message per connection: greeting,
 * EHLO, STARTTLS when asked for, AUTH PLAIN or LOGIN, MAIL FROM, RCPT TO,
 * DATA (dot-stuffed) and QUIT, each step with a timeout.
 *
 * It talks to an SmtpSocket: the shape of a Cloudflare `cloudflare:sockets`
 * socket (readable and writable byte streams, close, startTls). Production
 * opens one with connect() (socket.ts); tests hand in an in-process fake
 * server. Credentials are never logged, echoed in an error, or sent before
 * the connection is encrypted (plain connections are allowed only to this
 * machine, for local testing).
 */

export interface SmtpSocket {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
  close(): Promise<void> | void;

  /** Upgrades a connection opened with secureTransport "starttls"; returns the encrypted socket. */
  startTls?(): SmtpSocket;
}

/** implicit: TLS from the first byte (port 465). starttls: plain, then upgraded (587). none: loopback only. */
export type TlsMode = 'implicit' | 'starttls' | 'none';

export interface SmtpConnectOptions {
  hostname: string;
  port: number;
  secureTransport: 'on' | 'starttls' | 'off';
}

export type SmtpConnect = (options: SmtpConnectOptions) => SmtpSocket | Promise<SmtpSocket>;

export interface SmtpOptions {
  host: string;
  port: number;
  tls: TlsMode;
  user?: string;
  password?: string;

  /** The name this client gives in EHLO (the sender's domain). */
  clientName: string;

  /** Per step, in milliseconds. */
  timeoutMs?: number;
}

export interface SmtpEnvelope {
  from: string;
  to: string;

  /** The whole message (headers and body) with CRLF line ends. */
  data: string;
}

export type SmtpStage = 'connect' | 'greeting' | 'ehlo' | 'starttls' | 'auth' | 'mail' | 'rcpt' | 'data' | 'timeout';

export class SmtpError extends Error {
  constructor(
    message: string,
    readonly stage: SmtpStage,

    /** The server's reply code, when it gave one. */
    readonly code: number | null = null,

    /** True when trying again cannot help (a 5xx about the message or its recipient). */
    readonly permanent = false,
  ) {
    super(message);
    this.name = 'SmtpError';
  }
}

export interface SmtpReply {
  code: number;
  lines: string[];
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

export function isLoopbackHost(host: string): boolean {
  return LOOPBACK.has(host.trim().toLowerCase());
}

const encoder = new TextEncoder();

function base64Utf8(value: string): string {
  let binary = '';

  for (const byte of encoder.encode(value)) {
    binary += String.fromCharCode(byte);
  }

  return btoa(binary);
}

/** Reads CRLF-terminated SMTP replies, multi-line ("250-...") included, from a byte stream. */
class ReplyReader {
  private _buffer = '';
  private readonly _decoder = new TextDecoder();
  private _reader: ReadableStreamDefaultReader<Uint8Array>;

  constructor(readable: ReadableStream<Uint8Array>) {
    this._reader = readable.getReader();
  }

  private async _line(): Promise<string> {
    for (;;) {
      const end = this._buffer.indexOf('\n');

      if (end !== -1) {
        const line = this._buffer.slice(0, end).replace(/\r$/, '');
        this._buffer = this._buffer.slice(end + 1);

        return line;
      }

      const { value, done } = await this._reader.read();

      if (done) {
        throw new SmtpError('The mail server closed the connection.', 'connect');
      }

      this._buffer += this._decoder.decode(value, { stream: true });

      if (this._buffer.length > 64 * 1024) {
        throw new SmtpError('The mail server sent an unexpectedly long reply.', 'connect');
      }
    }
  }

  async reply(): Promise<SmtpReply> {
    const lines: string[] = [];

    for (;;) {
      const line = await this._line();
      const match = /^(\d{3})([ -])(.*)$/.exec(line);

      if (!match) {
        throw new SmtpError('The mail server sent a reply Devr does not understand.', 'connect');
      }

      lines.push(match[3]);

      if (match[2] === ' ') {
        return { code: Number(match[1]), lines };
      }
    }
  }

  release() {
    this._reader.releaseLock();
  }

  hasBuffered() {
    return this._buffer.length > 0;
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, onTimeout: () => void): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      onTimeout();
      reject(new SmtpError('The mail server did not answer in time.', 'timeout'));
    }, ms);
  });

  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** The AUTH mechanisms an EHLO reply offers, upper case. */
export function authMechanisms(ehlo: SmtpReply): Set<string> {
  const mechanisms = new Set<string>();

  for (const line of ehlo.lines) {
    const match = /^AUTH[ =](.*)$/i.exec(line.trim());

    if (match) {
      for (const name of match[1].split(/\s+/)) {
        if (name) {
          mechanisms.add(name.toUpperCase());
        }
      }
    }
  }

  return mechanisms;
}

export function hasExtension(ehlo: SmtpReply, name: string): boolean {
  return ehlo.lines.some((line) => line.trim().split(/\s+/)[0]?.toUpperCase() === name.toUpperCase());
}

/** A short, safe description of a server reply: the code and first line only, without the server's addresses. */
function describe(reply: SmtpReply): string {
  return `${reply.code} ${(reply.lines[0] ?? '').slice(0, 160)}`.trim();
}

/** Sends one message. Resolves with the server's final reply to DATA; rejects with an SmtpError. */
export async function sendSmtp(options: SmtpOptions, envelope: SmtpEnvelope, connect: SmtpConnect): Promise<string> {
  const timeoutMs = options.timeoutMs ?? 15_000;
  const plainAllowed = options.tls !== 'none' || isLoopbackHost(options.host);

  if (!plainAllowed) {
    throw new SmtpError('Unencrypted SMTP is only allowed to this machine. Use port 465 or 587.', 'connect');
  }

  let socket: SmtpSocket;

  try {
    socket = await connect({
      hostname: options.host,
      port: options.port,
      secureTransport: options.tls === 'implicit' ? 'on' : options.tls === 'starttls' ? 'starttls' : 'off',
    });
  } catch (error) {
    throw new SmtpError(
      `Could not connect to the mail server${error instanceof Error && error.message ? `: ${error.message.slice(0, 120)}` : '.'}`,
      'connect',
    );
  }

  let closed = false;

  const close = () => {
    if (!closed) {
      closed = true;

      try {
        void Promise.resolve(socket.close()).catch(() => undefined);
      } catch {
        // already closed
      }
    }
  };

  let reader = new ReplyReader(socket.readable);
  let writer = socket.writable.getWriter();

  const step = <T>(promise: Promise<T>) => withTimeout(promise, timeoutMs, close);
  const read = () => step(reader.reply());

  const command = async (line: string) => {
    await step(writer.write(encoder.encode(`${line}\r\n`)));
    return read();
  };

  /** Fails unless the reply's code is one of `ok`; 5xx replies are permanent for the given stage. */
  const expect = (reply: SmtpReply, ok: number[], stage: SmtpStage, what: string) => {
    if (!ok.includes(reply.code)) {
      throw new SmtpError(`${what} (${describe(reply)})`, stage, reply.code, reply.code >= 500 && stage !== 'auth');
    }
  };

  try {
    expect(await read(), [220], 'greeting', 'The mail server refused the connection');

    let ehlo = await command(`EHLO ${options.clientName}`);
    expect(ehlo, [250], 'ehlo', 'The mail server refused EHLO');

    if (options.tls === 'starttls') {
      if (!hasExtension(ehlo, 'STARTTLS') || !socket.startTls) {
        throw new SmtpError('The mail server does not offer STARTTLS, so Devr will not send over it.', 'starttls');
      }

      expect(await command('STARTTLS'), [220], 'starttls', 'The mail server refused STARTTLS');

      if (reader.hasBuffered()) {
        // Anything sent before the handshake could have been injected by someone in the middle.
        throw new SmtpError('The mail server sent data before encryption started.', 'starttls');
      }

      reader.release();
      writer.releaseLock();
      socket = socket.startTls();
      reader = new ReplyReader(socket.readable);
      writer = socket.writable.getWriter();

      ehlo = await command(`EHLO ${options.clientName}`);
      expect(ehlo, [250], 'ehlo', 'The mail server refused EHLO after STARTTLS');
    }

    if (options.user && options.password) {
      const mechanisms = authMechanisms(ehlo);

      if (mechanisms.has('PLAIN')) {
        const reply = await command(`AUTH PLAIN ${base64Utf8(`\u0000${options.user}\u0000${options.password}`)}`);
        expect(reply, [235], 'auth', 'The mail server did not accept the username and password');
      } else if (mechanisms.has('LOGIN')) {
        expect(await command('AUTH LOGIN'), [334], 'auth', 'The mail server refused AUTH LOGIN');
        expect(await command(base64Utf8(options.user)), [334], 'auth', 'The mail server refused the username');
        expect(
          await command(base64Utf8(options.password)),
          [235],
          'auth',
          'The mail server did not accept the username and password',
        );
      } else {
        throw new SmtpError('The mail server offers no sign-in method Devr supports (PLAIN or LOGIN).', 'auth');
      }
    }

    expect(await command(`MAIL FROM:<${envelope.from}>`), [250], 'mail', 'The mail server refused the sender');
    expect(await command(`RCPT TO:<${envelope.to}>`), [250, 251], 'rcpt', 'The mail server refused the recipient');
    expect(await command('DATA'), [354], 'data', 'The mail server refused DATA');

    const body = dotStuff(envelope.data.endsWith('\r\n') ? envelope.data.slice(0, -2) : envelope.data);
    await step(writer.write(encoder.encode(`${body}\r\n.\r\n`)));

    const accepted = await read();
    expect(accepted, [250], 'data', 'The mail server refused the message');

    // A failed QUIT does not undo a delivered message.
    await command('QUIT').catch(() => undefined);

    return describe(accepted);
  } finally {
    close();
  }
}
