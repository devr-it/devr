import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONNECTIONS, PROVIDERS } from './hosting';
import { logoKeyFor, logoKeyForUrl, logoSrc } from './service-logos';
import { WORKSPACE_SERVICES } from './workspace-keys';

const fileFor = (key: string) => join(process.cwd(), 'public', logoSrc(key));

describe('service logos', () => {
  it('finds logos by id, name and alias', () => {
    expect(logoKeyFor('anthropic')).toBe('anthropic');
    expect(logoKeyFor('Anthropic (Claude)')).toBe('anthropic');
    expect(logoKeyFor('Google Sheets')).toBe('google-sheets');
    expect(logoKeyFor('railway-postgres')).toBe('postgres');
    expect(logoKeyFor('aws-rds')).toBe('aws');
    expect(logoKeyFor('AmazonBedrock')).toBe('bedrock');
    expect(logoKeyFor('LMStudio')).toBe('lmstudio');
    expect(logoKeyFor('something-new')).toBeNull();
  });

  it('recognises connectors by their address', () => {
    expect(logoKeyForUrl('https://mcp.stripe.com/')).toBe('stripe');
    expect(logoKeyForUrl('https://mcp.linear.app/sse')).toBe('linear');
    expect(logoKeyForUrl('https://evil-stripe.com.example.org/')).toBeNull();
    expect(logoKeyForUrl('not a url')).toBeNull();
  });

  it('has a logo file for every workspace service and hosting provider it names', () => {
    const ids = [
      ...WORKSPACE_SERVICES.map((service) => service.id),
      ...CONNECTIONS.map((connection) => connection.id),
      ...PROVIDERS.map((provider) => provider.id),
    ];

    for (const id of ids) {
      const key = logoKeyFor(id);

      if (key) {
        expect(existsSync(fileFor(key)), `${id} → ${key}`).toBe(true);
      }
    }
  });

  it('registers every logo file, and every file is a plain SVG without scripts or links', () => {
    const files = readdirSync(join(process.cwd(), 'public', 'logos')).filter((file) => file.endsWith('.svg'));
    expect(files.length).toBeGreaterThan(60);

    for (const file of files) {
      const key = file.replace(/\.svg$/, '');
      expect(logoKeyFor(key), file).toBe(key);

      const svg = readFileSync(join(process.cwd(), 'public', 'logos', file), 'utf8');
      expect(svg, file).toMatch(/<svg[\s>]/);
      expect(svg, file).not.toMatch(/<script|\son[a-z]+=|xlink:href="(?!#)|\shref="(?!#)/i);
    }
  });

  it('covers the AI providers in the Models settings', () => {
    for (const name of [
      'Cerebras',
      'Fireworks',
      'Moonshot',
      'Z.ai',
      'Groq',
      'xAI',
      'Mistral',
      'Deepseek',
      'Perplexity',
    ]) {
      expect(logoKeyFor(name), name).not.toBeNull();
    }
  });

  it('covers the services people see most', () => {
    for (const id of ['openrouter', 'anthropic', 'openai', 'google', 'railway', 'github', 'resend', 'vercel', 'aws']) {
      expect(logoKeyFor(id), id).not.toBeNull();
    }
  });
});
