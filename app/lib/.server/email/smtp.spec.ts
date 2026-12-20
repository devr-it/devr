import { describe, expect, it } from 'vitest';
import { buildMessage } from './mime';
import { authMechanisms, sendSmtp, SmtpError, type SmtpOptions } from './smtp';
import { fakeSmtp } from '~/lib/.server/email/fake-smtp';

/*
 * The SMTP client against an in-process fake server over the socket
 * abstraction: TLS mode selection, STARTTLS, both sign-in methods, refusals,
 * dot-stuffing, the multipart message on the wire, and timeouts.
 */

const USER = 'noreply@example.com';
const PASSWORD = 'abcd efgh ijkl mnop';

const base: SmtpOptions = {
  host: 'smtp.example.test',
  port: 465,
  tls: 'implicit',
  user: USER,
  password: PASSWORD,
  clientName: 'example.com',
  timeoutMs: 500,
};

const message = (text = 'Hello there.') =>
  buildMessage({
    from: { name: 'Devr', address: USER },
    to: 'person@example.test',
    subject: 'Hello',
    text,
    html: '<p>Hello there.</p>',
    date: new Date('2026-12-16T09:30:00Z'),
    messageId: '<fixed@example.com>',
    boundary: 'b1',
  });

const envelope = (data = message()) => ({ from: USER, to: 'person@example.test', data });

describe('SMTP client', () => {
  it('sends over implicit TLS (port 465) with AUTH PLAIN, and says goodbye', async () => {
    const server = fakeSmtp({ user: USER, password: PASSWORD });

    const reply = await sendSmtp(base, envelope(), server.connect);

    expect(reply).toMatch(/^250 /);

    const [session] = server.sessions;
    expect(session.options).toEqual({ hostname: 'smtp.example.test', port: 465, secureTransport: 'on' });
    expect(session.auth).toEqual({ mechanism: 'PLAIN', user: USER, ok: true });
    expect(session.commands).toEqual([
      'EHLO example.com',
      'AUTH PLAIN ***',
      `MAIL FROM:<${USER}>`,
      'RCPT TO:<person@example.test>',
      'DATA',
      'QUIT',
    ]);
    expect(session.messages[0].to).toEqual(['person@example.test']);
    expect(session.closed).toBe(true);
  });

  it('upgrades with STARTTLS (port 587) before signing in, and greets again', async () => {
    const server = fakeSmtp({ user: USER, password: PASSWORD, extensions: ['STARTTLS', 'AUTH PLAIN LOGIN'] });

    await sendSmtp({ ...base, port: 587, tls: 'starttls' }, envelope(), server.connect);

    const [session] = server.sessions;
    expect(session.options.secureTransport).toBe('starttls');
    expect(session.tls).toBe(true);
    expect(session.commands.slice(0, 4)).toEqual([
      'EHLO example.com',
      'STARTTLS',
      'EHLO example.com',
      'AUTH PLAIN ***',
    ]);
  });

  it('refuses to continue when the server does not offer STARTTLS (no silent downgrade)', async () => {
    const server = fakeSmtp({ user: USER, password: PASSWORD, extensions: ['AUTH PLAIN LOGIN'] });

    const error = await sendSmtp({ ...base, port: 587, tls: 'starttls' }, envelope(), server.connect).catch(
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(SmtpError);
    expect((error as SmtpError).stage).toBe('starttls');
    expect(server.sessions[0].commands).not.toContain('AUTH PLAIN ***');
  });

  it('rejects data a server sends between STARTTLS and the handshake', async () => {
    const server = fakeSmtp({
      user: USER,
      password: PASSWORD,
      extensions: ['STARTTLS'],
      afterStartTls: '250 injected',
    });

    await expect(sendSmtp({ ...base, port: 587, tls: 'starttls' }, envelope(), server.connect)).rejects.toThrow(
      /before encryption/,
    );
  });

  it('signs in with AUTH LOGIN when that is all the server offers', async () => {
    const server = fakeSmtp({ user: USER, password: PASSWORD, extensions: ['AUTH LOGIN'] });

    await sendSmtp(base, envelope(), server.connect);

    expect(server.sessions[0].auth).toEqual({ mechanism: 'LOGIN', user: USER, ok: true });
  });

  it('reports a wrong password as a retryable sign-in failure, without the credentials', async () => {
    const server = fakeSmtp({ user: USER, password: 'something else' });

    const error = (await sendSmtp(base, envelope(), server.connect).catch((caught: unknown) => caught)) as SmtpError;

    expect(error).toBeInstanceOf(SmtpError);
    expect(error.stage).toBe('auth');
    expect(error.code).toBe(535);
    expect(error.permanent).toBe(false);
    expect(error.message).not.toContain(PASSWORD);
    expect(error.message).not.toContain(btoa(`\u0000${USER}\u0000${PASSWORD}`));
    expect(server.sessions[0].messages).toHaveLength(0);
  });

  it('marks a refused recipient as permanent', async () => {
    const server = fakeSmtp({
      user: USER,
      password: PASSWORD,
      rejectRecipient: () => '550 5.1.1 The email account that you tried to reach does not exist',
    });

    const error = (await sendSmtp(base, envelope(), server.connect).catch((caught: unknown) => caught)) as SmtpError;

    expect(error.stage).toBe('rcpt');
    expect(error.code).toBe(550);
    expect(error.permanent).toBe(true);
  });

  it('dot-stuffs lines that start with a dot, and the server reads the original back', async () => {
    const server = fakeSmtp({ user: USER, password: PASSWORD });
    const text = '.hidden line\n..two dots\nnormal\n.';

    await sendSmtp(base, envelope(message(text)), server.connect);

    const [received] = server.sessions[0].messages;
    expect(received.raw).toContain('\r\n..hidden line\r\n');
    expect(received.raw).toContain('\r\n...two dots\r\n');
    expect(received.data).toContain('\r\n.hidden line\r\n');
    expect(received.data).toContain('\r\n..two dots\r\n');
    expect(received.data).toBe(message(text).replace(/\r\n$/, ''));
  });

  it('puts a multipart/alternative message with both parts on the wire', async () => {
    const server = fakeSmtp({ user: USER, password: PASSWORD });

    await sendSmtp(base, envelope(), server.connect);

    const { data } = server.sessions[0].messages[0];
    expect(data).toContain('Content-Type: multipart/alternative; boundary="b1"');
    expect(data).toContain('--b1\r\nContent-Type: text/plain; charset=UTF-8');
    expect(data).toContain('--b1\r\nContent-Type: text/html; charset=UTF-8');
    expect(data).toContain('Message-ID: <fixed@example.com>');
    expect(data).toContain('Date: Wed, 16 Dec 2026 09:30:00 +0000');
    expect(data.trimEnd().endsWith('--b1--')).toBe(true);
  });

  it('gives up when the server stays silent', async () => {
    const server = fakeSmtp({ silent: true });

    const error = (await sendSmtp({ ...base, timeoutMs: 50 }, envelope(), server.connect).catch(
      (caught: unknown) => caught,
    )) as SmtpError;

    expect(error.stage).toBe('timeout');
    expect(server.sessions[0].closed).toBe(true);
  });

  it('reports a refused connection', async () => {
    const server = fakeSmtp({ refuse: true });

    await expect(sendSmtp(base, envelope(), server.connect)).rejects.toMatchObject({ stage: 'connect' });
  });

  it('allows an unencrypted connection only to this machine', async () => {
    const server = fakeSmtp({ user: USER, password: PASSWORD });

    await expect(
      sendSmtp({ ...base, host: 'smtp.example.test', tls: 'none' }, envelope(), server.connect),
    ).rejects.toThrow(/only allowed to this machine/);
    expect(server.sessions).toHaveLength(0);

    await sendSmtp({ ...base, host: '127.0.0.1', port: 2525, tls: 'none' }, envelope(), server.connect);
    expect(server.sessions[0].options.secureTransport).toBe('off');
  });

  it('reads AUTH mechanisms from EHLO, in either spelling', () => {
    expect([...authMechanisms({ code: 250, lines: ['x', 'AUTH LOGIN PLAIN XOAUTH2'] })]).toEqual([
      'LOGIN',
      'PLAIN',
      'XOAUTH2',
    ]);
    expect([...authMechanisms({ code: 250, lines: ['AUTH=LOGIN'] })]).toEqual(['LOGIN']);
  });
});
