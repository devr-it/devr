import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/* install.sh against stand-ins for docker and curl that always succeed: what it writes to .env and prints. */

const root = fileURLToPath(new URL('../', import.meta.url));

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'devr-install-'));
  mkdirSync(join(dir, 'bin'));
  mkdirSync(join(dir, 'apphost'));
  writeFileSync(join(dir, 'apphost/server.mjs'), '');

  for (const file of ['install.sh', 'docker-compose.yaml']) {
    copyFileSync(join(root, file), join(dir, file));
  }

  for (const command of ['docker', 'curl']) {
    writeFileSync(join(dir, 'bin', command), '#!/bin/sh\nexit 0\n');
    chmodSync(join(dir, 'bin', command), 0o755);
  }
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

function install(env: Record<string, string> = {}, ...args: string[]): string {
  return execFileSync('sh', ['install.sh', ...args], {
    cwd: dir,
    env: { PATH: `${join(dir, 'bin')}:${process.env.PATH}`, ...env },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

const envText = () => readFileSync(join(dir, '.env'), 'utf8');

/** The value Docker Compose would use: the last line wins. */
const setting = (name: string) =>
  envText()
    .split('\n')
    .filter((line) => line.startsWith(`${name}=`))
    .at(-1)
    ?.slice(name.length + 1);

describe('install.sh', () => {
  it('derives the allowed and public host from an https address, and prints the new setup code', () => {
    const output = install({ DEVR_URL: 'https://devr.example.com/' });

    expect(setting('ALLOWED_HOSTS')).toBe('devr.example.com');
    expect(setting('PUBLIC_HOST')).toBe('devr.example.com');
    expect(setting('SETUP_CODE')).toMatch(/^[0-9a-f]{12}$/);
    expect(output).toContain(`Setup code: ${setting('SETUP_CODE')}`);
    expect(output).not.toContain(setting('TEAM_SECRET_KEY'));
  });

  it('sets no public host for localhost, an IP address or plain http', () => {
    for (const [url, allowed] of [
      ['http://localhost:5173', ''],
      ['http://10.0.0.5:5173', ''],
      ['http://devr.example.com:5173', 'devr.example.com'],
    ]) {
      rmSync(join(dir, '.env'), { force: true });
      install({ DEVR_URL: url });
      expect([setting('ALLOWED_HOSTS'), setting('PUBLIC_HOST')], url).toEqual([allowed, '']);
    }
  });

  it('changes nothing and prints no secret when run again', () => {
    install({ DEVR_URL: 'https://devr.example.com' });

    const before = envText();
    const output = install({ DEVR_URL: 'https://other.example.com' });

    expect(envText()).toBe(before);

    for (const name of ['SETUP_CODE', 'TEAM_SECRET_KEY', 'POSTGRES_PASSWORD']) {
      expect(output).not.toContain(setting(name));
    }
  });

  it('keeps an .env from before these settings as it is', () => {
    const old = 'POSTGRES_PASSWORD=old-one\nTEAM_SECRET_KEY=old-two\nSTUDIO_URL=https://devr.example.com';
    writeFileSync(join(dir, '.env'), old);

    expect(install()).toContain('ALLOWED_HOSTS=devr.example.com');
    expect(envText()).toBe(old);
  });

  it('turns on HTTPS next to what is already on, once', () => {
    install({ DEVR_URL: 'https://devr.example.com', DEVR_APPS_URL: 'https://apps.example.com' }, '--with-connections');
    install({}, '--with-https');

    const before = envText();
    install({}, '--with-https');

    expect(setting('COMPOSE_PROFILES')).toBe('nango,https');
    expect(envText()).toBe(before);
  });

  it('refuses HTTPS for plain http addresses', () => {
    writeFileSync(join(dir, '.env'), 'POSTGRES_PASSWORD=a\nTEAM_SECRET_KEY=b\n');
    appendFileSync(join(dir, '.env'), 'STUDIO_URL=http://localhost:5173\n');
    expect(() => install({}, '--with-https')).toThrow(/https:\/\/ address in STUDIO_URL/);
  });
});
