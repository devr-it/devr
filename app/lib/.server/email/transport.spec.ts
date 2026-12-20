import { describe, expect, it, vi } from 'vitest';
import {
  createTransport,
  emailConfigured,
  RESEND_FALLBACK_FROM,
  sanitizeError,
  smtpSettings,
  transportKind,
} from './transport';
import { fakeSmtp } from '~/lib/.server/email/fake-smtp';

/*
 * Which transport the environment selects, and each transport's sending,
 * against a fake SMTP server and a fake fetch. No network.
 */

const SMTP_ENV = { SMTP_USER: 'noreply@example.com', SMTP_PASSWORD: 'app-password-1234' };

describe('choosing a transport', () => {
  it('prefers SMTP, then Resend, else nothing', () => {
    expect(transportKind({})).toBe('none');
    expect(transportKind({ RESEND_API_KEY: 're_test' })).toBe('resend');
    expect(transportKind({ ...SMTP_ENV, RESEND_API_KEY: 're_test' })).toBe('smtp');
    expect(transportKind({ SMTP_USER: 'noreply@example.com' })).toBe('none');
    expect(transportKind({ SMTP_HOST: 'localhost' })).toBe('smtp');
    expect(transportKind({ RESEND_API_KEY: 'your_resend_key_here' })).toBe('none');
    expect(emailConfigured({})).toBe(false);
    expect(emailConfigured(SMTP_ENV)).toBe(true);
  });

  it('defaults to Gmail on 465 with TLS from the start; 587 uses STARTTLS', () => {
    expect(smtpSettings(SMTP_ENV)).toMatchObject({ host: 'smtp.gmail.com', port: 465, tls: 'implicit' });
    expect(smtpSettings({ ...SMTP_ENV, SMTP_PORT: '587' })).toMatchObject({ port: 587, tls: 'starttls' });
    expect(smtpSettings({ ...SMTP_ENV, SMTP_PORT: 'nope' })).toMatchObject({ port: 465 });
    expect(smtpSettings({ ...SMTP_ENV, SMTP_PORT: '2525', SMTP_TLS: 'implicit' })).toMatchObject({ tls: 'implicit' });
  });

  it('describes itself without secrets', () => {
    const smtp = createTransport(SMTP_ENV);

    expect(smtp.kind).toBe('smtp');
    expect(smtp.label).toBe('SMTP · smtp.gmail.com:465 (TLS)');
    expect(smtp.from).toEqual({ name: 'Devr', address: 'noreply@example.com' });
    expect(JSON.stringify({ label: smtp.label, from: smtp.from, problem: smtp.problem })).not.toContain('app-password');

    expect(createTransport({}).label).toBe('Not configured');
    expect(createTransport({ RESEND_API_KEY: 're_x' }).from.address).toBe('onboarding@resend.dev');
    expect(RESEND_FALLBACK_FROM).toContain('resend.dev');
    expect(createTransport({ RESEND_API_KEY: 're_x', DEVR_EMAIL_FROM: 'Acme <apps@example.com>' }).from.address).toBe(
      'apps@example.com',
    );
  });

  it('sends from the signed-in mailbox, else noreply@ this server’s domain, and asks for MAIL_FROM otherwise', () => {
    const relay = { SMTP_HOST: 'smtp.example.test' };

    expect(createTransport({ ...relay, PUBLIC_HOST: 'devr.example.com' }).from.address).toBe(
      'noreply@devr.example.com',
    );
    expect(createTransport({ ...relay, STUDIO_URL: 'https://studio.example.com' }).from.address).toBe(
      'noreply@studio.example.com',
    );
    expect(
      createTransport({ SMTP_USER: 'apikey', SMTP_PASSWORD: 'secret-123', PUBLIC_HOST: 'devr.example.com' }).from
        .address,
    ).toBe('noreply@devr.example.com');

    for (const env of [
      relay,
      { ...relay, PUBLIC_HOST: 'http://localhost:5173' },
      { ...relay, PUBLIC_HOST: '10.0.0.5' },
    ]) {
      expect(createTransport(env).problem).toMatch(/Set MAIL_FROM/);
    }
  });

  it('reports unusable settings instead of sending', async () => {
    const badFrom = createTransport({ ...SMTP_ENV, MAIL_FROM: 'Devr <nope>' });
    expect(badFrom.problem).toMatch(/MAIL_FROM/);
    expect(await badFrom.send({ to: 'a@example.test', subject: 's', html: '', text: '' })).toMatchObject({ ok: false });

    const plain = createTransport({ ...SMTP_ENV, SMTP_HOST: 'smtp.example.test', SMTP_TLS: 'none' });
    expect(plain.problem).toMatch(/only allowed/);
  });
});

describe('sending', () => {
  it('sends over SMTP with MAIL_FROM, MAIL_REPLY_TO and extra headers', async () => {
    const server = fakeSmtp({ user: SMTP_ENV.SMTP_USER, password: SMTP_ENV.SMTP_PASSWORD });

    const transport = createTransport(
      { ...SMTP_ENV, MAIL_FROM: 'Devr <noreply@example.com>', MAIL_REPLY_TO: 'help@example.com' },
      { connect: server.connect },
    );

    const outcome = await transport.send({
      to: 'person@example.test',
      subject: 'Hello',
      html: '<p>Hi</p>',
      text: 'Hi',
      headers: { 'List-Unsubscribe': '<https://example.com/u>' },
    });

    expect(outcome).toMatchObject({ ok: true });

    const [received] = server.sessions[0].messages;
    expect(received.from).toBe('noreply@example.com');
    expect(received.data).toContain('Reply-To: help@example.com');
    expect(received.data).toContain('List-Unsubscribe: <https://example.com/u>');
  });

  it('turns SMTP failures into safe words (no password, masked addresses)', async () => {
    const server = fakeSmtp({ user: SMTP_ENV.SMTP_USER, password: 'different' });
    const transport = createTransport(SMTP_ENV, { connect: server.connect });

    const outcome = await transport.send({ to: 'person@example.test', subject: 's', html: '', text: '' });

    expect(outcome.ok).toBe(false);
    expect(outcome.permanent).toBe(false);
    expect(outcome.detail).toMatch(/535/);
    expect(outcome.detail).not.toContain('app-password-1234');
  });

  it('sends through Resend with headers and reply-to', async () => {
    const fetchImpl = vi.fn(async () => new Response('{"id":"1"}', { status: 200 }));

    const transport = createTransport(
      { RESEND_API_KEY: 're_key', MAIL_REPLY_TO: 'help@example.com' },
      { fetchImpl: fetchImpl as unknown as typeof fetch },
    );

    expect(
      await transport.send({
        to: 'a@example.test',
        subject: 's',
        html: '<p>h</p>',
        text: 't',
        headers: { 'List-Unsubscribe': '<https://example.com/u>' },
      }),
    ).toMatchObject({ ok: true });

    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.resend.com/emails');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer re_key');
    expect(JSON.parse(String(init.body))).toMatchObject({
      from: 'Devr <onboarding@resend.dev>',
      to: ['a@example.test'],
      reply_to: 'help@example.com',
      headers: { 'List-Unsubscribe': '<https://example.com/u>' },
    });
  });

  it('explains Resend failures in plain words', async () => {
    const send = (response: () => Promise<Response>) =>
      createTransport({ RESEND_API_KEY: 're_key' }, { fetchImpl: response as unknown as typeof fetch }).send({
        to: 'a@example.test',
        subject: 's',
        html: '',
        text: '',
      });

    expect((await send(async () => new Response('verify a domain', { status: 403 }))).detail).toMatch(
      /verify a domain/,
    );
    expect((await send(async () => new Response('bad', { status: 401 }))).detail).toMatch(/API key/);
    expect(await send(async () => new Response('bad', { status: 422 }))).toMatchObject({ ok: false, permanent: true });
    expect(
      (
        await send(async () => {
          throw new Error('offline');
        })
      ).detail,
    ).toMatch(/reach Resend/);
  });

  it('sanitizes errors before they are stored', () => {
    expect(sanitizeError(new Error('550 <sara@example.com> no such user'))).toBe('550 <s•••@example.com> no such user');
    expect(sanitizeError(new Error('bad secret-value here'), ['secret-value'])).toBe('bad ••• here');
    expect(sanitizeError(new Error('x'.repeat(500))).length).toBe(300);
  });
});
